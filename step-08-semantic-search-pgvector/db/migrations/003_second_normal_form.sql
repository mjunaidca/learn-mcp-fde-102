-- 003: second normal form (2NF).
--
-- The rule: when the key has more than one column, every other column must
-- depend on the WHOLE key, not on part of it.
-- What breaks it in sales_1nf (key = order_ref + product):
--   * order_date, customer_name, customer_email and customer_city depend on
--     order_ref alone: they are facts about the order, repeated on every line;
--   * category depends on product alone: a fact about the product, repeated on
--     every line that sells it.
--   * unit_price and quantity need both columns (this product, in this order),
--     so they stay with the order line.
--
-- The fix: split into three tables, one per thing the facts describe.

CREATE TABLE staging.orders_2nf (
  order_ref       text NOT NULL PRIMARY KEY,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL
);

CREATE TABLE staging.products_2nf (
  product   text NOT NULL PRIMARY KEY,
  category  text NOT NULL
);

CREATE TABLE staging.order_lines_2nf (
  order_ref   text          NOT NULL REFERENCES staging.orders_2nf (order_ref),
  product     text          NOT NULL REFERENCES staging.products_2nf (product),
  unit_price  numeric(12,2) NOT NULL,
  quantity    integer       NOT NULL,
  PRIMARY KEY (order_ref, product)
);

-- Every line of one order carries the same date and customer, so DISTINCT
-- leaves exactly one row per order.
INSERT INTO staging.orders_2nf
SELECT DISTINCT order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf
SELECT DISTINCT product, category
FROM staging.sales_1nf;

INSERT INTO staging.order_lines_2nf
SELECT order_ref, product, unit_price, quantity
FROM staging.sales_1nf;
