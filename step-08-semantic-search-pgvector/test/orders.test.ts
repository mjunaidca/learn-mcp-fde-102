import { beforeAll, describe, expect, it } from "vitest";
import { type Company, call, newCompany, ownerSql, seed } from "./sales-helpers";

let company: Company;
beforeAll(async () => {
  company = await newCompany();
  await seed(company.orgId);
});

const ok = async (name: string, args: object = {}) => {
  const { result } = await call(company.token, name, args);
  expect(result!.isError, result!.content[0]!.text).toBeFalsy();
  return result!.structuredContent!;
};
const refused = async (name: string, args: object) => {
  const { result } = await call(company.token, name, args);
  expect(result!.isError).toBe(true);
  return result!.content[0]!.text;
};
const countOrders = async () =>
  (await ownerSql<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [company.orgId]))[0]!.n;
const idOf = async (groupBy: "product" | "customer", name: string) =>
  ((await ok("get_sales_summary", { groupBy, limit: 50 })).rows as { id: number; name: string }[]).find((r) => r.name === name)!.id;

describe("list_orders", () => {
  it("pages through every order once, newest first", async () => {
    const seen: { orderId: number; orderedOn: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await ok("list_orders", { limit: 50, cursor });
      expect(page.matching.orders).toBe(150);
      seen.push(...page.orders);
      cursor = page.nextCursor ?? undefined;
    } while (cursor && seen.length < 1000);
    expect(seen).toHaveLength(150);
    expect(new Set(seen.map((o) => o.orderId)).size).toBe(150);
    const inOrder = [...seen].sort((a, b) => b.orderedOn.localeCompare(a.orderedOn) || b.orderId - a.orderId);
    expect(seen).toEqual(inOrder);
  });

  it("returns 20 orders by default and refuses more than 50", async () => {
    expect((await ok("list_orders")).orders).toHaveLength(20);
    expect(await refused("list_orders", { limit: 51 })).toContain("limit");
  });

  it("filters by date, customer and product, together", async () => {
    const page = await ok("list_orders", { from: "2026-11-01", to: "2026-11-30", customer: "karachi", product: "rice", limit: 50 });
    // Worked out separately, from the orders' references in the original sheet.
    const expected = await ownerSql<{ order_ref: string }>(
      `SELECT DISTINCT order_ref FROM staging.flat_sales
       WHERE order_date BETWEEN '2026-11-01' AND '2026-11-30' AND customer_name ILIKE '%karachi%' AND product ILIKE '%rice%'`);
    expect(expected.length).toBeGreaterThan(0);
    expect(page.orders.map((o: { orderRef: string }) => o.orderRef).sort()).toEqual(expected.map((r) => r.order_ref).sort());
    expect(page.matching.orders).toBe(expected.length);
  });

  it("treats % in a name as a plain character, not as 'anything'", async () => {
    expect((await ok("list_orders", { customer: "%" })).orders).toEqual([]);
  });

  it("explains a broken cursor and a backwards date range", async () => {
    expect(await refused("list_orders", { cursor: "not-a-cursor" })).toContain("cursor");
    expect(await refused("list_orders", { from: "2026-12-01", to: "2026-11-01" })).toContain("backwards");
  });
});

describe("get_sales_summary", () => {
  it("adds up to the same total whichever way it is grouped", async () => {
    for (const groupBy of ["month", "product", "customer"]) {
      const { rows, totals, totalRows } = await ok("get_sales_summary", { groupBy, limit: 50 });
      expect(rows).toHaveLength(totalRows);
      expect(rows.reduce((sum: number, r: { revenue: number }) => sum + r.revenue, 0), groupBy).toBeCloseTo(totals.revenue, 2);
      expect(totals.orders).toBe(150);
    }
  });

  it("limits the rows but not the totals, and respects the period", async () => {
    const top = await ok("get_sales_summary", { groupBy: "customer", limit: 2 });
    expect(top.rows).toHaveLength(2);
    expect(top.totalRows).toBeGreaterThan(2);
    expect(top.totals.orders).toBe(150);
    const november = await ok("get_sales_summary", { groupBy: "month", from: "2026-11-01", to: "2026-11-30" });
    expect(november.rows.map((r: { name: string }) => r.name)).toEqual(["2026-11"]);
    expect(november.totals.revenue).toBeCloseTo(november.rows[0].revenue, 2);
  });

  it("shows a product that never sold, with its ID and price", async () => {
    const { rows } = await ok("get_sales_summary", { groupBy: "product", limit: 50 });
    expect(rows.find((r: { name: string }) => r.name === "Green Tea 25 bags")).toMatchObject(
      { id: expect.any(Number), orders: 0, units: 0, revenue: 0, listPrice: 450 },
    );
  });
});

describe("create_order", () => {
  it("saves the order with today's list prices, and list_orders shows it first", async () => {
    const customerId = await idOf("customer", "Ali Traders");
    const [tea, rice] = [await idOf("product", "Green Tea 25 bags"), await idOf("product", "Basmati Rice 5kg")];
    const created = await ok("create_order", { customerId, items: [{ productId: tea, quantity: 2 }, { productId: rice, quantity: 3 }] });
    expect(created).toMatchObject({
      customer: "Ali Traders",
      items: [
        { product: "Basmati Rice 5kg", quantity: 3, unitPrice: 2650 },
        { product: "Green Tea 25 bags", quantity: 2, unitPrice: 450 },
      ],
      total: 3 * 2650 + 2 * 450,
    });
    expect(created.orderRef).toMatch(/^SO-\d{4}-[0-9A-F]{10}$/);
    const { orders } = await ok("list_orders", { limit: 1 });
    expect(orders[0]).toMatchObject({ orderRef: created.orderRef, lines: 2, total: created.total });
  });

  it("names the field that is wrong, and saves nothing", async () => {
    const before = await countOrders();
    const customerId = await idOf("customer", "Ali Traders");
    const good = { productId: await idOf("product", "Sugar 1kg"), quantity: 1 };
    const cases: [string, object][] = [
      ["customerId", { items: [good] }],
      ["items", { customerId, items: [] }],
      ["items", { customerId, items: Array.from({ length: 51 }, (_, i) => ({ productId: i + 1, quantity: 1 })) }],
      ["quantity", { customerId, items: [{ ...good, quantity: 0 }] }],
      ["quantity", { customerId, items: [{ ...good, quantity: 1.5 }] }],
      ["same productId appears twice", { customerId, items: [good, good] }],
      ["unitPrice", { customerId, items: [{ ...good, unitPrice: 1 }] }],
      ["orgId", { customerId, items: [good], orgId: "demo" }],
      ["customerId", { customerId: 999_999, items: [good] }],
      // The good line is saved first here; the bad one must undo it, and the order.
      ["items.productId", { customerId, items: [good, { productId: 999_999, quantity: 1 }] }],
    ];
    for (const [field, args] of cases) expect(await refused("create_order", args)).toContain(field);
    expect(await countOrders()).toBe(before);
  });
});
