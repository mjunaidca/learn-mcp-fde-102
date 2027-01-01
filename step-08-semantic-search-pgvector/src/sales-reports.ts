// The queries behind list_orders and get_sales_summary. Like sales-questions.ts,
// the SQL is fixed, values travel as parameters, $1 is always the caller's company,
// and $2 and $3 are the first and last day (or null for no limit).
//
// Each query filters on org_id itself even though row-level security would hide
// other companies' rows anyway. Two guards: one bug can't open both.
import { z } from "zod";
import type { Db } from "./db";
import { IN_PERIOD, LINE_REVENUE, QUESTIONS } from "./sales-questions";

// ---------------------------------------------------------------------------
// list_orders
// ---------------------------------------------------------------------------

// A cursor is a bookmark: the date and ID of the last order on the page. The next
// page is "the orders after this one", which stays right when a new order arrives
// between two calls (counting rows with OFFSET would repeat or skip one). It holds
// no company, so a cursor from another company only marks a place in your own list.
const cursorSchema = z.tuple([z.iso.date(), z.number().int().positive()]);
type Cursor = z.infer<typeof cursorSchema>;

const writeCursor = (cursor: Cursor) => btoa(JSON.stringify(cursor));

export function readCursor(text: string): Cursor | null {
  try {
    return cursorSchema.parse(JSON.parse(atob(text)));
  } catch {
    return null; // cut short or made up: the tool asks the model to start again
  }
}

export type OrderFilters = { from?: string; to?: string; customer?: string; product?: string };

export const orderSchema = z.object({
  orderId: z.number(),
  orderRef: z.string(),
  orderedOn: z.string(),
  customerId: z.number(),
  customer: z.string(),
  lines: z.number(),
  total: z.number(),
});
type Order = z.infer<typeof orderSchema>;

// $4 and $5 are parts of a customer's and a product's name, or null for any.
const MATCHES = `o.org_id = $1 AND ${IN_PERIOD}
  AND ($4::text IS NULL OR position(lower($4) IN lower(c.name)) > 0)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items x JOIN products p ON p.org_id = x.org_id AND p.product_id = x.product_id
        WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND position(lower($5) IN lower(p.name)) > 0))`;

export async function listOrders(db: Db, orgId: string, filters: OrderFilters, limit: number, after: Cursor | null) {
  const params = [orgId, filters.from ?? null, filters.to ?? null, filters.customer ?? null, filters.product ?? null];
  // First pick the page, then add up the lines of those few orders only.
  const { rows } = await db.query<Order>(
    `WITH page AS (
       SELECT o.org_id, o.order_id, o.order_ref, o.ordered_on, c.customer_id, c.name AS customer
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE ${MATCHES} AND ($6::date IS NULL OR (o.ordered_on, o.order_id) < ($6::date, $7::bigint))
       ORDER BY o.ordered_on DESC, o.order_id DESC LIMIT $8)
     SELECT page.order_id::float8 AS "orderId", page.order_ref AS "orderRef",
            to_char(page.ordered_on, 'YYYY-MM-DD') AS "orderedOn",
            page.customer_id::float8 AS "customerId", page.customer,
            count(*)::int AS lines, round(sum(${LINE_REVENUE}), 2)::float8 AS total
     FROM page JOIN order_items i ON i.org_id = page.org_id AND i.order_id = page.order_id
     GROUP BY page.order_id, page.order_ref, page.ordered_on, page.customer_id, page.customer
     ORDER BY page.ordered_on DESC, page.order_id DESC`,
    // One extra row tells us whether there is another page.
    [...params, after?.[0] ?? null, after?.[1] ?? null, limit + 1],
  );
  // Counts every matching order, not just this page, so the model never has to
  // fetch all the pages to answer "how many?" or "how much?".
  const summary = await db.query<{ orders: number; revenue: number }>(
    `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(round(sum(${LINE_REVENUE}), 2), 0)::float8 AS revenue
     FROM orders o
     JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE ${MATCHES}`,
    params,
  );

  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  return {
    orders,
    nextCursor: rows.length > limit && last ? writeCursor([last.orderedOn, last.orderId]) : null,
    matching: summary.rows[0]!,
  };
}

// ---------------------------------------------------------------------------
// get_sales_summary
// ---------------------------------------------------------------------------

export const GROUPS = ["month", "product", "customer"] as const;
export type Group = (typeof GROUPS)[number];

export const summaryRowSchema = z.object({
  id: z.number().nullable(), // what create_order needs; months have none
  name: z.string(),
  orders: z.number(),
  units: z.number(),
  revenue: z.number(),
  listPrice: z.number().nullable(), // products only
});
type SummaryRow = z.infer<typeof summaryRowSchema>;

const SUMS = `count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::float8 AS units,
              coalesce(round(sum(${LINE_REVENUE}), 2), 0)::float8 AS revenue, count(*) OVER ()::int AS groups`;

// LEFT JOIN keeps products and customers with no sales in the period, as zeros. That
// is worth knowing, and it is how the model finds the ID of one that never sold.
const SUMMARY_SQL: Record<Group, string> = {
  month: `SELECT NULL AS id, to_char(o.ordered_on, 'YYYY-MM') AS name, NULL AS "listPrice", ${SUMS}
          FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY 2 ORDER BY 2 DESC LIMIT $4`,
  product: `SELECT p.product_id::float8 AS id, p.name, p.list_price::float8 AS "listPrice", ${SUMS}
          FROM products p
          LEFT JOIN (order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id AND ${IN_PERIOD})
            ON i.org_id = p.org_id AND i.product_id = p.product_id
          WHERE p.org_id = $1
          GROUP BY p.product_id, p.name, p.list_price ORDER BY revenue DESC, p.name LIMIT $4`,
  customer: `SELECT c.customer_id::float8 AS id, c.name, NULL AS "listPrice", ${SUMS}
          FROM customers c
          LEFT JOIN (orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id AND ${IN_PERIOD})
            ON o.org_id = c.org_id AND o.customer_id = c.customer_id
          WHERE c.org_id = $1
          GROUP BY c.customer_id, c.name ORDER BY revenue DESC, c.name LIMIT $4`,
};

export async function salesSummary(db: Db, orgId: string, groupBy: Group, from: string | undefined, to: string | undefined, limit: number) {
  const { rows } = await db.query<SummaryRow & { groups: number }>(SUMMARY_SQL[groupBy], [orgId, from ?? null, to ?? null, limit]);
  // The totals are the step 05 question, reused: they cover every order in the
  // period, not only the rows shown.
  const totals = await db.query<{ orders: number; revenue: number; average_order_value: number }>(
    QUESTIONS.average_order_value.sql,
    [orgId, from ?? null, to ?? null, 1],
  );
  const { orders, revenue, average_order_value: averageOrderValue } = totals.rows[0]!;
  return {
    rows: rows.map(({ groups: _, ...row }) => row),
    totalRows: rows[0]?.groups ?? 0,
    totals: { orders, revenue, averageOrderValue },
  };
}
