// The SQL that copies the demo company's sales data into another company.
// Used by scripts/seed.ts (for your own company) and by the tests (for each
// test company). $1 is the target company's ID. Re-running it skips rows that
// already exist.
export const COPY_DEMO_SQL = [
  `INSERT INTO categories (org_id, category_id, name)
     SELECT $1, category_id, name FROM categories WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
  `INSERT INTO customers (org_id, customer_id, name, email, city)
     SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
  `INSERT INTO products (org_id, product_id, category_id, name, list_price)
     SELECT $1, product_id, category_id, name, list_price FROM products WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
  `INSERT INTO orders (org_id, order_id, order_ref, customer_id, ordered_on)
     SELECT $1, order_id, order_ref, customer_id, ordered_on FROM orders WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
  `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo' ON CONFLICT DO NOTHING`,
] as const;
