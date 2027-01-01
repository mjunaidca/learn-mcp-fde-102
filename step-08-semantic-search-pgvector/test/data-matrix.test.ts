import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { BUSINESS_TABLES } from "../src/schema-info";
import { postMcp, readReply } from "./helpers";
import { type Company, NOT_ALLOWED, type Reply, asConnectorWithoutCompany, call, errorCode, ownerSql } from "./sales-helpers";
import { BETA_MARK, NOBODY_HAS, ONLY_BETA_HAS, READS, WRITES, twoCompanies } from "./two-companies";

// The data matrix (book lesson 19.12): act as company Alpha, as the connector role,
// against every table and every tool, and find nothing of company Beta's.

let alpha: Company, beta: Company, empty: Company;
beforeAll(async () => {
  ({ alpha, beta, empty } = await twoCompanies());
});

const asAlpha = <T>(work: Parameters<typeof forTenant<T>>[2]) => forTenant(env, alpha, work);

// A valid new row for each table. Only the company in $1 decides whether it may be
// saved; the numbers differ from every row that exists.
const NEW_ROW: Record<(typeof BUSINESS_TABLES)[number], string> = {
  customers: "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'New', 'new@example.com', 'Multan')",
  categories: "INSERT INTO categories (org_id, name) VALUES ($1, 'New')",
  products: "INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, 1, 'New', 10)",
  orders: "INSERT INTO orders (org_id, order_ref, customer_id, ordered_on) VALUES ($1, 'NEW-1', 1, '2026-12-01')",
  order_items:
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     VALUES ($1, 1, (SELECT product_id FROM products WHERE name = 'Green Tea 25 bags'), 1, 1)`,
  policy_documents: "INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'new', 'New')",
  policy_passages:
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, 'discounts', 99, 'New', embedding, embedding_model FROM policy_passages LIMIT 1`,
};

describe.each(BUSINESS_TABLES)("the table %s", (table) => {
  it("shows Alpha its own rows and none of Beta's, even when the query forgets to filter", async () => {
    const { rows } = await asAlpha((db) => db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`));
    expect(rows).toEqual([{ org_id: alpha.orgId }]);
    const asked = await asAlpha((db) => db.query(`SELECT * FROM ${table} WHERE org_id = $1`, [beta.orgId]));
    expect(asked.rows).toEqual([]);
  });

  it("shows nothing at all when no company is set", async () => {
    expect((await asConnectorWithoutCompany((db) => db.query(`SELECT * FROM ${table}`))).rows).toEqual([]);
  });

  it("doesn't let Alpha change or delete Beta's rows", async () => {
    const changed = await asAlpha((db) => db.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [beta.orgId]));
    expect(changed.rowCount).toBe(0);
    const deleted = await asAlpha((db) => db.query(`DELETE FROM ${table} WHERE org_id = $1`, [beta.orgId]));
    expect(deleted.rowCount).toBe(0);
  });

  it("doesn't let Alpha write a row into Beta, or hand one of its own over", async () => {
    expect(await errorCode(asAlpha((db) => db.query(NEW_ROW[table], [beta.orgId]))), "insert").toBe(NOT_ALLOWED);
    expect(await errorCode(asAlpha((db) => db.query(`UPDATE ${table} SET org_id = $1`, [beta.orgId]))), "hand over").toBe(NOT_ALLOWED);
  });
});

describe("the company set for one call", () => {
  it("is gone in the next transaction on the same connection", async () => {
    const left = await asConnectorWithoutCompany(async (db) => {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [alpha.orgId]);
      await db.query("COMMIT");
      await db.query("BEGIN");
      return (await db.query("SELECT * FROM orders")).rows;
    });
    expect(left).toEqual([]);
  });

  it("undoes everything when a tool's work fails halfway", async () => {
    const work = asAlpha(async (db) => {
      await db.query(NEW_ROW.categories, [alpha.orgId]);
      throw new Error("halfway");
    });
    await expect(work).rejects.toThrow("halfway");
    expect(await ownerSql("SELECT 1 FROM categories WHERE org_id = $1 AND name = 'New'", [alpha.orgId])).toEqual([]);
  });
});

describe("the tools", () => {
  it("are all in this matrix", async () => {
    const { result } = await readReply<Reply>(await postMcp(alpha.token, "tools/list"));
    expect(result!.tools!.map((t) => t.name).sort()).toEqual([...new Set([...READS.map(([tool]) => tool), ...WRITES])].sort());
  });

  it.each(READS)("%s %j gives Alpha its own data and nothing of Beta's", async (tool, args) => {
    const [mine, nothing] = await Promise.all([call(alpha.token, tool, args), call(empty.token, tool, args)]);
    expect(mine.result!.isError, mine.result!.content[0]!.text).toBeFalsy();
    expect(JSON.stringify(mine)).not.toContain(BETA_MARK);
    // Alpha has sales, so its answer must differ from a company's that has none.
    // Without this, a tool that finds nothing for anyone would pass.
    expect(mine.result!.structuredContent).not.toEqual(nothing.result!.structuredContent);
  });

  it("find nothing when Alpha searches for Beta's names", async () => {
    for (const filter of [{ customer: BETA_MARK }, { product: BETA_MARK }]) {
      const [theirs, nobodys] = [await call(alpha.token, "list_orders", filter), await call(empty.token, "list_orders", filter)];
      expect(theirs.result).toEqual(nobodys.result);
    }
  });

  it("say the same about Beta's IDs as about IDs nobody has", async () => {
    const order = (customerId: number, productId: number) =>
      call(alpha.token, "create_order", { customerId, items: [{ productId, quantity: 1 }] });
    for (const attempt of [(id: number) => order(id, 1), (id: number) => order(1, id)]) {
      const [theirs, nobodys] = [await attempt(ONLY_BETA_HAS), await attempt(NOBODY_HAS)];
      expect(theirs.result!.isError).toBe(true);
      expect(theirs.result!.content[0]!.text).toBe(nobodys.result!.content[0]!.text.replaceAll(String(NOBODY_HAS), String(ONLY_BETA_HAS)));
    }
  });

  it("save Alpha's new order in Alpha only, at Alpha's price", async () => {
    const countBeta = () => ownerSql("SELECT count(*)::int AS n FROM order_items WHERE org_id = $1", [beta.orgId]);
    const before = await countBeta();
    const created = (await call(alpha.token, "create_order", { customerId: 1, items: [{ productId: 1, quantity: 1 }] })).result!.structuredContent!;
    const saved = await ownerSql(
      `SELECT o.org_id, i.unit_price = p.list_price AS alphas_price
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       JOIN products p ON p.org_id = $2 AND p.product_id = i.product_id WHERE o.order_ref = $1`, [created.orderRef, alpha.orgId]);
    expect(saved).toEqual([{ org_id: alpha.orgId, alphas_price: true }]);
    expect(await countBeta()).toEqual(before);
  });
});
