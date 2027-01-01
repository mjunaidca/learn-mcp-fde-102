// The ten business questions the model may ask. Each one is a fixed SQL query
// that we wrote and reviewed. The model only picks a question by name and may
// narrow it with a date range and a row limit; it never writes SQL.
//
// Every query takes the same four parameters, always passed separately from the
// SQL text, so no value can change what the query does:
//   $1 = the caller's company (from the verified sign-in, never from the model)
//   $2 = first day to include, or NULL for no limit
//   $3 = last day to include, or NULL for no limit
//   $4 = how many rows at most
// and every query filters on org_id = $1, so a company only ever sees its own rows.

// Revenue of one order line: what the customer actually paid (the copy of the
// price kept on the line), times how many.
export const LINE_REVENUE = "i.quantity * i.unit_price";
// The date filter, shared by every question that looks at orders.
export const IN_PERIOD = "($2::date IS NULL OR o.ordered_on >= $2) AND ($3::date IS NULL OR o.ordered_on <= $3)";

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue and orders per month",
    sql: `SELECT to_char(o.ordered_on, 'YYYY-MM') AS month,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY 1 ORDER BY 1 LIMIT $4`,
  },
  top_products: {
    title: "Best-selling products by revenue",
    sql: `SELECT p.name AS product, sum(i.quantity)::int AS units,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY p.product_id, p.name ORDER BY revenue DESC, product LIMIT $4`,
  },
  best_customers: {
    title: "Customers who spent the most",
    sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, customer LIMIT $4`,
  },
  revenue_by_category: {
    title: "Revenue per product category",
    sql: `SELECT k.name AS category, sum(i.quantity)::int AS units,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN categories k  ON k.org_id = p.org_id AND k.category_id = p.category_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY k.category_id, k.name ORDER BY revenue DESC, category LIMIT $4`,
  },
  revenue_by_city: {
    title: "Revenue per customer city",
    sql: `SELECT c.city, count(DISTINCT c.customer_id)::int AS customers,
                 round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY c.city ORDER BY revenue DESC, city LIMIT $4`,
  },
  average_order_value: {
    title: "Number of orders, total revenue and average order value",
    sql: `SELECT count(*)::int AS orders,
                 coalesce(round(sum(t.total), 2), 0)::float8 AS revenue,
                 coalesce(round(avg(t.total), 2), 0)::float8 AS average_order_value
          FROM (SELECT o.order_id, sum(${LINE_REVENUE}) AS total
                FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
                WHERE o.org_id = $1 AND ${IN_PERIOD}
                GROUP BY o.order_id) AS t
          LIMIT $4`,
  },
  repeat_customers: {
    title: "Customers who ordered more than once",
    sql: `SELECT c.name AS customer, count(*)::int AS orders,
                 to_char(min(o.ordered_on), 'YYYY-MM-DD') AS first_order,
                 to_char(max(o.ordered_on), 'YYYY-MM-DD') AS last_order
          FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY c.customer_id, c.name HAVING count(*) > 1
          ORDER BY orders DESC, customer LIMIT $4`,
  },
  products_not_sold: {
    title: "Products in the catalog with no sales in the period",
    sql: `SELECT p.name AS product, k.name AS category, p.list_price::float8 AS list_price
          FROM products p JOIN categories k ON k.org_id = p.org_id AND k.category_id = p.category_id
          WHERE p.org_id = $1
            AND NOT EXISTS (
              SELECT 1 FROM order_items i
              JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
              WHERE i.org_id = p.org_id AND i.product_id = p.product_id AND ${IN_PERIOD})
          ORDER BY product LIMIT $4`,
  },
  largest_orders: {
    title: "The biggest orders by value",
    sql: `SELECT o.order_ref, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on, c.name AS customer,
                 count(*)::int AS lines, round(sum(${LINE_REVENUE}), 2)::float8 AS total
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY o.order_id, o.order_ref, o.ordered_on, c.name
          ORDER BY total DESC, o.order_ref LIMIT $4`,
  },
  price_changes: {
    title: "Products sold at more than one price (today's list price vs prices actually paid)",
    sql: `SELECT p.name AS product, p.list_price::float8 AS list_price_today,
                 min(i.unit_price)::float8 AS lowest_price_paid, max(i.unit_price)::float8 AS highest_price_paid
          FROM orders o
          JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          JOIN products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE o.org_id = $1 AND ${IN_PERIOD}
          GROUP BY p.product_id, p.name, p.list_price HAVING min(i.unit_price) <> max(i.unit_price)
          ORDER BY product LIMIT $4`,
  },
} as const satisfies Record<string, { title: string; sql: string }>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export type Row = Record<string, string | number | null>;
