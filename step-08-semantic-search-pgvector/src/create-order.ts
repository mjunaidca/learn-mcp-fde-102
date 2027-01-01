// The one tool that writes. Everything here runs inside forTenant's transaction,
// so throwing at any point leaves no order and no half-saved lines behind.
import { z } from "zod";
import type { Db } from "./db";

const MAX_LINES = 50;

const itemSchema = z.strictObject({
  productId: z.number().int().positive().describe("The product's ID: id from get_sales_summary grouped by product."),
  quantity: z.number().int().min(1).max(100_000).describe("How many units, a whole number of 1 or more."),
});

// strictObject refuses unknown fields. A model that sends unitPrice or orgId is told
// so, instead of believing they were used.
export const newOrderSchema = z.strictObject({
  customerId: z.number().int().positive().describe("The customer's ID: customerId from list_orders, or id from get_sales_summary grouped by customer."),
  items: z
    .array(itemSchema)
    .min(1)
    .max(MAX_LINES)
    .refine((items) => new Set(items.map((i) => i.productId)).size === items.length, {
      error: "The same productId appears twice. Send one item per product, with the quantities added together.",
    })
    .describe(`The order lines, 1 to ${MAX_LINES}, each product once.`),
});
export type NewOrder = z.infer<typeof newOrderSchema>;

export const createdOrderSchema = z.object({
  orderId: z.number(),
  orderRef: z.string(),
  orderedOn: z.string(),
  customer: z.string(),
  items: z.array(z.object({ productId: z.number(), product: z.string(), quantity: z.number(), unitPrice: z.number() })),
  total: z.number(),
});
export type CreatedOrder = z.infer<typeof createdOrderSchema>;

// A problem the model can fix. Its message is written for the model, so it is safe to
// show. "Not in your company" is all we ever say: whether the ID belongs to nobody or
// to another company, the words are the same, so they can't be used to find out.
export class OrderProblem extends Error {}

export async function createOrder(db: Db, orgId: string, order: NewOrder): Promise<CreatedOrder> {
  const customer = await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, order.customerId]);
  if (!customer.rows[0]) {
    throw new OrderProblem(`customerId: there is no customer ${order.customerId} in your company. Find the right ID with get_sales_summary grouped by customer.`);
  }

  // A random reference: a running number would need a lock to stay unique, and
  // would tell anyone who sees it how many orders there are.
  const ref = crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();
  const inserted = await db.query<{ id: number; ref: string; day: string }>(
    `INSERT INTO orders (org_id, order_ref, customer_id, ordered_on)
     SELECT $1, 'SO-' || to_char(today, 'YYYY') || '-' || $3::text, $2, today
     FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS today) AS d
     RETURNING order_id::float8 AS id, order_ref AS ref, to_char(ordered_on, 'YYYY-MM-DD') AS day`,
    [orgId, order.customerId, ref],
  );
  const { id: orderId, ref: orderRef, day: orderedOn } = inserted.rows[0]!;

  // The price is copied from the catalog in the same statement that saves the line,
  // so it can't change in between, and it never comes from the model.
  const lines = await db.query<{ productId: number; quantity: number; unitPrice: number }>(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT p.org_id, $2, p.product_id, wanted.quantity, p.list_price
     FROM unnest($3::bigint[], $4::int[]) AS wanted(product_id, quantity)
     JOIN products p ON p.org_id = $1 AND p.product_id = wanted.product_id
     RETURNING product_id::float8 AS "productId", quantity, unit_price::float8 AS "unitPrice"`,
    [orgId, orderId, order.items.map((i) => i.productId), order.items.map((i) => i.quantity)],
  );
  // A product we couldn't find has no line. Say which, and let the throw undo the rest.
  const saved = new Set(lines.rows.map((line) => line.productId));
  const missing = order.items.filter((item) => !saved.has(item.productId)).map((item) => item.productId);
  if (missing.length > 0) {
    throw new OrderProblem(`items.productId: there is no product ${missing.join(", ")} in your company. Find the right ID with get_sales_summary grouped by product. Nothing was saved.`);
  }

  // Read back what was saved, names and total included, rather than adding up money here.
  const items = await db.query<{ productId: number; product: string; quantity: number; unitPrice: number; total: number }>(
    `SELECT p.product_id::float8 AS "productId", p.name AS product, i.quantity, i.unit_price::float8 AS "unitPrice",
            (sum(i.quantity * i.unit_price) OVER ())::float8 AS total
     FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY p.name`,
    [orgId, orderId],
  );
  return {
    orderId,
    orderRef,
    orderedOn,
    customer: customer.rows[0].name,
    items: items.rows.map(({ total: _, ...item }) => item),
    total: items.rows[0]!.total,
  };
}
