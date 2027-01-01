import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { FLAT_SHEET } from "../src/flat-sheet";
import { env } from "cloudflare:workers";
import { copyDemo } from "../src/demo-copy";
import { QUESTION_NAMES } from "../src/sales-questions";
import { postMcp, readReply } from "./helpers";
import { type Company, type Reply, call, newCompany, ownerSql as sql, seed } from "./sales-helpers";

// These tests talk to a real Postgres database built from db/migrations by
// test/global-setup.ts, so a wrong SQL statement fails here, not in production.

const ask = (token: string, question: string, extra: object = {}) =>
  call(token, "answer_business_question", { question, ...extra });

// One seeded company shared by the read-only tests below.
let shared: Promise<Company> | undefined;
const seededCompany = () =>
  (shared ??= newCompany().then(async (company) => {
    await seed(company.orgId);
    return company;
  }));

describe("the tools on offer", () => {
  it("lists the sales tools, with two that write", async () => {
    const { token } = await seededCompany();
    const reply = await readReply<Reply>(await postMcp(token, "tools/list"));
    const tools = reply.result!.tools!;
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["add_policy_document", "answer_business_question", "compare_designs", "create_order", "describe_schema", "find_products", "get_sales_summary",
       "list_company_members", "list_orders", "search_sales_policy"],
    );
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort()).toEqual(["add_policy_document", "create_order"]);
    expect(tools.find((t) => t.name === "create_order")!.annotations).toEqual(
      { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    );
    expect(tools.find((t) => t.name === "add_policy_document")!.annotations).toMatchObject({ destructiveHint: true, idempotentHint: true });
  });
});

describe("answer_business_question", () => {
  it("answers every one of the ten questions without a database error", async () => {
    const { token } = await seededCompany();
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const question of QUESTION_NAMES) {
      const reply = await ask(token, question);
      expect(reply.result!.isError, question).toBeFalsy();
      expect(reply.result!.structuredContent!.rows.length, question).toBeGreaterThan(0);
    }
  });

  it("gives a monthly revenue that adds up to the spreadsheet's total, worked out another way", async () => {
    const { token } = await seededCompany();
    const months = (await ask(token, "monthly_revenue", { limit: 50 })).result!.structuredContent!.rows as { revenue: number }[];
    expect(months).toHaveLength(12); // December 2025 to November 2026

    // An independent check: split the raw spreadsheet's packed cells here, in
    // TypeScript, and add up price x quantity ourselves.
    const flat = await sql<{ unit_price: string; quantity: string }>("SELECT unit_price, quantity FROM staging.flat_sales");
    let expected = 0;
    for (const row of flat) {
      const prices = row.unit_price.split(";").map(Number);
      const quantities = row.quantity.split(";").map(Number);
      prices.forEach((price, i) => (expected += price * quantities[i]!));
    }
    const total = months.reduce((sum, m) => sum + m.revenue, 0);
    expect(total).toBeCloseTo(expected, 2);

    const overall = (await ask(token, "average_order_value")).result!.structuredContent!.rows[0];
    expect(overall).toMatchObject({ orders: 150 });
    expect(overall.revenue).toBeCloseTo(expected, 2);
  });

  it("limits a question to a date range, such as last month", async () => {
    const { token } = await seededCompany();
    const reply = await ask(token, "monthly_revenue", { from: "2026-11-01", to: "2026-11-30" });
    const rows = reply.result!.structuredContent!.rows as { month: string }[];
    expect(rows.map((r) => r.month)).toEqual(["2026-11"]);
  });

  it("respects the row limit and sorts top products by revenue", async () => {
    const { token } = await seededCompany();
    const rows = (await ask(token, "top_products", { limit: 3 })).result!.structuredContent!.rows as { revenue: number }[];
    expect(rows).toHaveLength(3);
    expect(rows[0]!.revenue).toBeGreaterThanOrEqual(rows[1]!.revenue);
    expect(rows[1]!.revenue).toBeGreaterThanOrEqual(rows[2]!.revenue);
  });

  it("finds the product that has never been sold", async () => {
    const { token } = await seededCompany();
    const rows = (await ask(token, "products_not_sold")).result!.structuredContent!.rows;
    expect(rows).toEqual([{ product: "Green Tea 25 bags", category: "Beverages", list_price: 450 }]);
  });

  it("refuses a backwards date range with a clear message", async () => {
    const { token } = await seededCompany();
    const reply = await ask(token, "monthly_revenue", { from: "2026-11-30", to: "2026-11-01" });
    expect(reply.result!.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain("backwards");
  });

  it("refuses a question that isn't on the list, so the model can't send SQL", async () => {
    const { token } = await seededCompany();
    const reply = await ask(token, "SELECT * FROM customers");
    expect(reply.result?.isError ?? Boolean(reply.error)).toBe(true);
    expect(JSON.stringify(reply)).not.toContain("@");
  });
});

describe("company isolation", () => {
  it("shows a company with no sales nothing, even while another company has sales", async () => {
    await seededCompany();
    const { token } = await newCompany();
    const reply = await ask(token, "best_customers");
    expect(reply.result!.structuredContent!.rows).toEqual([]);
    expect(reply.result!.content[0]!.text).toContain("no matching sales data");
  });

  it("ignores a company slipped in with the tool's input", async () => {
    const seeded = await seededCompany();
    const { token } = await newCompany();
    const reply = await ask(token, "best_customers", { orgId: seeded.orgId });
    expect(reply.result!.structuredContent?.rows ?? []).toEqual([]);
  });

  it("keeps each company's own changes to itself", async () => {
    const [a, b] = [await newCompany(), await newCompany()];
    await seed(a.orgId);
    await seed(b.orgId);
    await sql("UPDATE customers SET city = 'Gwadar' WHERE org_id = $1 AND name = 'Karachi Foods'", [b.orgId]);
    const cityOf = async (token: string) =>
      ((await ask(token, "best_customers", { limit: 50 })).result!.structuredContent!.rows as { customer: string; city: string }[])
        .find((r) => r.customer === "Karachi Foods")!.city;
    expect(await cityOf(a.token)).toBe("Karachi");
    expect(await cityOf(b.token)).toBe("Gwadar");
  });
});

describe("describe_schema", () => {
  it("returns every table with keys that include the company", async () => {
    const { token } = await seededCompany();
    const { tables } = (await call(token, "describe_schema")).result!.structuredContent! as {
      tables: { name: string; primaryKey: string[]; foreignKeys: { columns: string[]; references: string }[]; rowsInYourCompany: number }[];
    };
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items", "policy_documents", "policy_passages"]);
    const items = tables.find((t) => t.name === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(items.foreignKeys).toContainEqual({ columns: ["org_id", "order_id"], references: "orders(org_id, order_id)" });
    expect(tables.find((t) => t.name === "orders")!.rowsInYourCompany).toBe(150);
  });
});

describe("compare_designs", () => {
  it("shows the customer with two cities in the flat sheet and one when normalized", async () => {
    const { token } = await seededCompany();
    const result = (await call(token, "compare_designs", { comparison: "customer_cities" })).result!.structuredContent!;
    expect(result.flat.rows).toEqual([{ customer: "Ali Traders", cities: "Karachi, Lahore", city_count: 2 }]);
    expect(result.normalized.rows).toEqual([{ customer: "Ali Traders", city: "Lahore" }]);
    expect(result.anomalies[0]).toContain("Update anomaly");
  });

  it("shows that the flat sheet's simple total misses the packed rows", async () => {
    const { token } = await seededCompany();
    const result = (await call(token, "compare_designs", { comparison: "revenue_total" })).result!.structuredContent!;
    expect(result.flat.rows[0].rows_with_packed_cells).toBeGreaterThan(0);
    expect(result.normalized.rows[0].revenue).toBeGreaterThan(result.flat.rows[0].revenue_readable_rows_only);
  });

  it("still gives the answers the flat sheet itself gives", async () => {
    for (const [name, { sql: text, rows }] of Object.entries(FLAT_SHEET)) expect(await sql(text), name).toEqual(rows);
  });

  it("runs every comparison", async () => {
    const { token } = await seededCompany();
    for (const comparison of ["customer_cities", "product_prices", "revenue_total", "repeated_facts"]) {
      expect((await call(token, "compare_designs", { comparison })).result!.isError, comparison).toBeFalsy();
    }
  });
});

describe("the database refuses bad data itself", () => {
  const rejects = (text: string, params: unknown[] = []) => expect(sql(text, params)).rejects.toThrow();

  it("refuses an order line with a quantity below one", async () => {
    await rejects("UPDATE order_items SET quantity = -3 WHERE org_id = 'demo' AND order_id = 1");
  });

  it("refuses to delete a customer who still has orders", async () => {
    await rejects("DELETE FROM customers WHERE org_id = 'demo' AND email = 'orders@alitraders.pk'");
  });

  it("refuses an order that points at another company's customer", async () => {
    // Customer 1 exists in 'demo'; the same ID in a company that has no customers must not link to it.
    await rejects("INSERT INTO orders (org_id, order_ref, customer_id, ordered_on) VALUES ('empty-co', 'X-1', 1, '2026-12-01')");
  });

  it("refuses a second customer with the same email in one company", async () => {
    await rejects("INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'Copy', 'orders@alitraders.pk', 'Karachi')");
  });
});

describe("copying the demo data", () => {
  it("works under the policies themselves, and twice in a row", async () => {
    // As the connector, which can't skip row-level security. On Neon the owner can, so
    // running this as the owner would not prove that the script sets the company.
    const { orgId } = await newCompany();
    await forTenant(env, { orgId }, (db) => copyDemo(db, orgId));
    await forTenant(env, { orgId }, (db) => copyDemo(db, orgId));
    expect(await sql("SELECT count(*)::int AS orders FROM orders WHERE org_id = $1", [orgId])).toEqual([{ orders: 150 }]);
  });
});
