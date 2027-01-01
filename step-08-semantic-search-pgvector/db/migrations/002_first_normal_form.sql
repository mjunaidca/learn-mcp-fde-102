-- 002: first normal form (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
-- What breaks it in flat_sales: the product, category, unit_price and quantity
-- cells of a few rows hold lists ("Sugar 1kg; Black Tea 950g"), and because of
-- those lists, price and quantity had to be stored as text.
--
-- The fix: one row per product per order, with real number types. The key of
-- the new table is (order_ref, product): one order line.

CREATE TABLE staging.sales_1nf (
  order_ref       text          NOT NULL,
  order_date      date          NOT NULL,
  customer_name   text          NOT NULL,
  customer_email  text          NOT NULL,
  customer_city   text          NOT NULL,
  product         text          NOT NULL,
  category        text          NOT NULL,
  unit_price      numeric(12,2) NOT NULL,
  quantity        integer       NOT NULL,
  PRIMARY KEY (order_ref, product)
);

-- Split each packed cell on "; " and line the pieces up by position: the 2nd
-- product goes with the 2nd category, 2nd price and 2nd quantity. A row with
-- one value in each cell simply becomes one row.
INSERT INTO staging.sales_1nf
  (order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
SELECT f.order_ref, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(p.product), trim(p.category), trim(p.unit_price)::numeric(12,2), trim(p.quantity)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) AS p(product, category, unit_price, quantity);
