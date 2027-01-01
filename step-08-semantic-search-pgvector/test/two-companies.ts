import type { PolicyDocument } from "../src/policies";
import { asOwner, type Company, newCompany, seed, seedSearch } from "./sales-helpers";

// Two companies for the isolation tests, plus one with no sales at all.
//
// Alpha and Beta start from the same demo data, so they share customer, product and
// order IDs. That is the dangerous case: a join that forgets the company finds
// somebody else's row with the right ID. Then every name of Beta's is marked, its
// prices are doubled, and it gets a customer and a product whose IDs only it has.
export const BETA_MARK = "BETA";
export const ONLY_BETA_HAS = 900_001; // a customer ID and a product ID of Beta's
export const NOBODY_HAS = 900_002;

// Both companies get these. Beta gets one more, which answers a question Alpha's
// policies don't, so Alpha's search has a perfect match that it must not see.
const SHARED_POLICY: PolicyDocument = {
  document: "discounts",
  title: "Discount policy",
  passages: [
    { line: 3, content: "Salespeople may give a discount of up to 15% on any order without asking anyone." },
    { line: 4, content: "A discount above 15% needs written approval from the sales manager." },
  ],
};
export const ONLY_BETA_ANSWERS = "How many days of annual leave do staff have?";
const BETAS_POLICY: PolicyDocument = { document: "beta-leave", title: "Leave", passages: [{ line: 3, content: ONLY_BETA_ANSWERS }] };

export async function twoCompanies(): Promise<{ alpha: Company; beta: Company; empty: Company }> {
  const [alpha, beta, empty] = [await newCompany(), await newCompany(), await newCompany()];
  await seed(alpha.orgId);
  await seed(beta.orgId);
  await seedSearch(alpha.orgId, [SHARED_POLICY]);
  await seedSearch(beta.orgId, [SHARED_POLICY, BETAS_POLICY]);
  await asOwner(async (db) => {
    const change = (sql: string) => db.query(sql, [beta.orgId]);
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [beta.orgId]);
    await change(`UPDATE customers SET name = '${BETA_MARK} ' || name, email = '${BETA_MARK}-' || email, city = '${BETA_MARK} ' || city WHERE org_id = $1`);
    await change(`UPDATE categories SET name = '${BETA_MARK} ' || name WHERE org_id = $1`);
    await change(`UPDATE products SET name = '${BETA_MARK} ' || name, description = '${BETA_MARK} ' || description, list_price = list_price * 2 WHERE org_id = $1`);
    await change(`UPDATE orders SET order_ref = '${BETA_MARK}-' || order_ref WHERE org_id = $1`);
    await change("UPDATE order_items SET unit_price = unit_price * 2 WHERE org_id = $1");
    // Only the words are marked. The embeddings stay equal to Alpha's, so for any
    // question Beta's rules are exactly as near as Alpha's own.
    await change(`UPDATE policy_documents SET title = '${BETA_MARK} ' || title WHERE org_id = $1`);
    await change(`UPDATE policy_passages SET content = '${BETA_MARK} ' || content WHERE org_id = $1`);
    await change(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, ${ONLY_BETA_HAS}, '${BETA_MARK} Secret', 'secret@beta.example', '${BETA_MARK}')`);
    await change(`INSERT INTO products (org_id, product_id, category_id, name, list_price)
                  SELECT $1, ${ONLY_BETA_HAS}, min(category_id), '${BETA_MARK} Secret', 1 FROM categories WHERE org_id = $1`);
  });
  return { alpha, beta, empty };
}

// Every way to read through the tools. The matrix test checks that every tool in
// tools/list appears here or in WRITES, so a new tool can't be left out.
const QUESTIONS = [
  "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city",
  "average_order_value", "repeat_customers", "products_not_sold", "largest_orders", "price_changes",
];
const COMPARISONS = ["customer_cities", "product_prices", "revenue_total", "repeated_facts"];

export const READS: [tool: string, args: object][] = [
  ["describe_schema", {}],
  ["list_company_members", {}],
  ...QUESTIONS.map((question): [string, object] => ["answer_business_question", { question, limit: 50 }]),
  ...COMPARISONS.map((comparison): [string, object] => ["compare_designs", { comparison }]),
  ["list_orders", { limit: 50 }],
  ["list_orders", { limit: 50, cursor: btoa(JSON.stringify(["2026-06-30", 100])) }],
  ["list_orders", { limit: 50, customer: "traders", product: "sugar", from: "2026-01-01" }],
  ...["month", "product", "customer"].map((groupBy): [string, object] => ["get_sales_summary", { groupBy, limit: 50 }]),
  ["search_sales_policy", { question: "How much discount can I give without permission?" }],
  ["find_products", { need: "powder for washing clothes", limit: 10 }],
];
export const WRITES = ["create_order", "add_policy_document"];
