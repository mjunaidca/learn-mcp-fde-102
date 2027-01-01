// Copies the demo company's sales data into another company. Used by
// scripts/seed.ts (for your own company) and by the tests.
//
// Row-level security lets a transaction see ONE company at a time, so a single
// "INSERT ... SELECT ... WHERE org_id = 'demo'" can't work any more: while it can
// read the demo rows it isn't allowed to write yours. So each table takes two
// steps: read as 'demo', then write as the target company.
//
// Run it inside a transaction. Running it twice skips rows that already exist.
type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }; // any: the rows are only passed through

// In this order, because products point at categories, orders at customers, and so on.
const TABLES = {
  categories: "category_id, name",
  customers: "customer_id, name, email, city",
  products: "product_id, category_id, name, list_price, description",
  orders: "order_id, order_ref, customer_id, ordered_on",
  order_items: "order_id, product_id, quantity, unit_price",
} as const;

const actAs = (db: Db, orgId: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

export async function copyDemo(db: Db, orgId: string): Promise<void> {
  for (const [table, columns] of Object.entries(TABLES)) {
    await actAs(db, "demo");
    // As text, so prices are never turned into JavaScript numbers on the way.
    const { rows } = await db.query(`SELECT coalesce(json_agg(t), '[]')::text AS data FROM ${table} t WHERE org_id = 'demo'`);
    await actAs(db, orgId);
    await db.query(
      `INSERT INTO ${table} (org_id, ${columns})
       SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)
       ON CONFLICT DO NOTHING`,
      [orgId, rows[0].data],
    );
  }
}
