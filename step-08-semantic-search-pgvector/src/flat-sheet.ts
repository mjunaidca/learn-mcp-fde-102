// What the old flat spreadsheet (staging.flat_sales) answers to each comparison.
//
// The sheet has no org_id, so no row-level security policy could protect it, and
// the server's database role may not read the staging schema at all. The sheet
// never changes, so the four answers are kept here instead. Each sits beside the
// SQL that produced it, and test/sales.test.ts runs that SQL as the owner to prove
// the answers are still right.
import type { Row } from "./sales-questions";

export const FLAT_SHEET = {
  customer_cities: {
    sql: `SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ', ') AS cities,
                 count(DISTINCT customer_city)::int AS city_count
          FROM staging.flat_sales GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1 ORDER BY 1`,
    rows: [{ customer: "Ali Traders", cities: "Karachi, Lahore", city_count: 2 }],
  },
  product_prices: {
    sql: `SELECT trim(p) AS product, string_agg(DISTINCT trim(pr), ', ') AS prices_seen
          FROM staging.flat_sales,
               unnest(string_to_array(product, ';'), string_to_array(unit_price, ';')) AS x(p, pr)
          GROUP BY trim(p) HAVING count(DISTINCT trim(pr)) > 1 ORDER BY 1`,
    rows: [
      { product: "Basmati Rice 5kg", prices_seen: "2400, 2650" },
      { product: "Bath Soap x4", prices_seen: "560, 600" },
      { product: "Black Tea 950g", prices_seen: "1650, 1800" },
      { product: "Chocolate Biscuits x12", prices_seen: "720, 780" },
      { product: "Laundry Powder 2kg", prices_seen: "1050, 980" },
      { product: "Mango Juice 1L", prices_seen: "310, 330" },
      { product: "Red Lentils 1kg", prices_seen: "340, 360" },
      { product: "Sugar 1kg", prices_seen: "165, 180" },
    ],
  },
  // The simple sum skips the rows whose cells hold lists, because "180; 1650" is
  // not a number. That is the 1NF problem in money terms.
  revenue_total: {
    sql: `SELECT count(*)::int AS rows_total,
                 count(*) FILTER (WHERE product LIKE '%;%')::int AS rows_with_packed_cells,
                 round(sum(unit_price::numeric * quantity::int) FILTER (WHERE product NOT LIKE '%;%'), 2)::float8 AS revenue_readable_rows_only
          FROM staging.flat_sales`,
    rows: [{ rows_total: 313, rows_with_packed_cells: 7, revenue_readable_rows_only: 1261770 }],
  },
  repeated_facts: {
    sql: `SELECT customer_email AS email, count(*)::int AS rows_storing_name_and_city
          FROM staging.flat_sales GROUP BY customer_email ORDER BY 2 DESC, 1 LIMIT 5`,
    rows: [
      { email: "buying@karachifoods.pk", rows_storing_name_and_city: 51 },
      { email: "orders@alitraders.pk", rows_storing_name_and_city: 43 },
      { email: "hello@islamabadfresh.pk", rows_storing_name_and_city: 41 },
      { email: "orders@rawalretail.pk", rows_storing_name_and_city: 30 },
      { email: "sana@lahoregrocers.pk", rows_storing_name_and_city: 30 },
    ],
  },
} satisfies Record<string, { sql: string; rows: Row[] }>;
