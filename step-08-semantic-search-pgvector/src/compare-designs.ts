// Sets the old flat spreadsheet's answer to a question beside the normalized
// tables' answer, so the model can show what the flat design gets wrong. All SQL
// is fixed; the model only picks a comparison by name.
//
// The spreadsheet's side is sample teaching data, kept in flat-sheet.ts. The
// normalized side always reads the caller's own company (org_id = $1).
import type { Db } from "./db";
import { FLAT_SHEET } from "./flat-sheet";
import type { Row } from "./sales-questions";

type Side = { rows: Row[]; summary: string };
export type Comparison = { flat: Side; normalized: Side; anomalies: string[] };

export const COMPARISONS = {
  customer_cities: "Which city each customer is in: the flat sheet can give one customer two cities (update anomaly).",
  product_prices: "What each product costs: the flat sheet mixes old and new prices with no single catalog price.",
  revenue_total: "Total revenue: the flat sheet's packed cells can't be summed without first splitting them (1NF).",
  repeated_facts: "How many times each customer's details are stored: once per order line in the flat sheet, once in total when normalized.",
} as const;
export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

const rows = async (db: Db, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;

export async function compare(db: Db, orgId: string, name: ComparisonName): Promise<Comparison> {
  switch (name) {
    case "customer_cities": {
      const flat: Row[] = FLAT_SHEET.customer_cities.rows;
      const normalized = await rows(db,
        `SELECT name AS customer, city FROM customers
         WHERE org_id = $1 AND name = ANY($2) ORDER BY 1`, [orgId, flat.map((r) => r.customer)]);
      return {
        flat: { rows: flat, summary: `${flat.length} customer(s) have more than one city in the flat sheet.` },
        normalized: { rows: normalized, summary: "Each customer has exactly one row, so exactly one city." },
        anomalies: flat.map((r) =>
          `Update anomaly: ${r.customer} appears with ${r.city_count} cities (${r.cities}). The city was copied onto every order line, and only some copies were updated when they moved.`),
      };
    }
    case "product_prices": {
      const flat: Row[] = FLAT_SHEET.product_prices.rows;
      const normalized = await rows(db,
        `SELECT p.name AS product, p.list_price::float8 AS list_price_today,
                string_agg(DISTINCT i.unit_price::text, ', ') AS prices_paid
         FROM products p JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
         WHERE p.org_id = $1 AND p.name = ANY($2)
         GROUP BY p.product_id, p.name, p.list_price ORDER BY 1`, [orgId, flat.map((r) => r.product)]);
      return {
        flat: { rows: flat, summary: `${flat.length} product(s) show more than one price, with no way to tell which is today's.` },
        normalized: { rows: normalized, summary: "products.list_price holds today's price once; order_items.unit_price keeps what was actually paid on each sale (a copy kept on purpose)." },
        anomalies: flat.length ? ["Without a products table, nobody can say what a product costs today: the flat sheet only has the price written on each past sale."] : [],
      };
    }
    case "revenue_total": {
      const [flat] = FLAT_SHEET.revenue_total.rows;
      const [normalized] = await rows(db,
        `SELECT count(*)::int AS order_lines, round(coalesce(sum(quantity * unit_price), 0), 2)::float8 AS revenue
         FROM order_items WHERE org_id = $1`, [orgId]);
      const missing = Number(normalized?.revenue ?? 0) - Number(flat?.revenue_readable_rows_only ?? 0);
      return {
        flat: { rows: flat ? [flat] : [], summary: `A simple SUM only works on rows with one value per cell; ${flat?.rows_with_packed_cells ?? 0} row(s) hold several products in one cell and are left out.` },
        normalized: { rows: normalized ? [normalized] : [], summary: "One row per order line with real number columns, so SUM counts everything." },
        anomalies: missing > 0 ? [`The flat sheet's simple total is short by ${missing.toFixed(2)} rupees because of the packed cells (first normal form).`] : [],
      };
    }
    case "repeated_facts": {
      const flat: Row[] = FLAT_SHEET.repeated_facts.rows;
      const [normalized] = await rows(db, `SELECT count(*)::int AS customer_rows FROM customers WHERE org_id = $1`, [orgId]);
      return {
        flat: { rows: flat, summary: "The five customers whose name and city are copied the most times in the flat sheet." },
        normalized: { rows: normalized ? [normalized] : [], summary: "Each customer's name and city are stored once, in customers." },
        anomalies: [
          "Update anomaly: changing a customer's city means editing every one of their rows.",
          "Insert anomaly: a new product or customer can't be recorded until it has an order line.",
          "Delete anomaly: deleting a product's only order line also deletes the only record of that product and its price.",
        ],
      };
    }
  }
}
