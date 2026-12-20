# Step 05 notes

Live MCP URL: https://learn-mcp-step-05.mr-junaid-ca.workers.dev/mcp

## Goal

Done when the business can ask a question and Claude can answer from the sales database. The data is well designed and normalized and data is correct.

## From a flat spreadsheet to 3NF

The sales history arrived as one flat sheet, `staging.flat_sales` (migration 001): 313 rows, 150 orders, December 2025 to November 2026. Each row is one order line and repeats the customer's name, email and city and the product's name, category and price.

### The three anomalies in the flat sheet

- **Update anomaly.** Ali Traders moved from Karachi to Lahore in June 2026, and only the newer rows were changed. The same customer now has two cities:
  ```sql
  SELECT customer_name, array_agg(DISTINCT customer_city)
  FROM staging.flat_sales GROUP BY customer_name
  HAVING count(DISTINCT customer_city) > 1;   -- Ali Traders | {Karachi,Lahore}
  ```
- **Insert anomaly.** A new product, such as Green Tea 25 bags, can't be added until somebody orders it, because every row has to be an order line (order_ref, order_date and the customer are all NOT NULL).
- **Delete anomaly.** If you delete a product's only order line, the only record of that product, its category and its price goes with it.

### 1NF: one value per cell (migration 002)

- **Rule:** every cell holds one value, and there are no repeating groups.
- **What breaks it:** in 7 rows, `product`, `category`, `unit_price` and `quantity` each hold a list such as `Sugar 1kg; Black Tea 950g`. Because of those rows, price and quantity had to be stored as text.
- **Fix:** `staging.sales_1nf` has one row per product per order, with real `numeric` and `integer` columns, and its key is `(order_ref, product)`. The 313 rows become 324 order lines.

### 2NF: every column depends on the whole key (migration 003)

- **Rule:** when the key has more than one column, each of the other columns must depend on all of the key, not just part of it.
- **What breaks it:** the key of `sales_1nf` is `(order_ref, product)`.
  - `order_date` and the customer columns depend on `order_ref` alone.
  - `category` depends on `product` alone.
  - Only `unit_price` and `quantity` need both parts of the key.
- **Fix:** split it into `orders_2nf` (key `order_ref`), `products_2nf` (key `product`) and `order_lines_2nf` (key `order_ref, product`).

### 3NF: no column depends on another non-key column (migration 004)

- **Rule:** no column may depend on the key only by way of another column (key → A → B).
- **What breaks it:** in `orders_2nf`, `order_ref → customer_email → customer_name, customer_city`. The name and the city are facts about the customer, not the order, and that is exactly how Ali Traders ended up with two cities.
- **Fix:** a `customers` table with one row per customer, and `orders` points to it with `customer_id`. For Ali Traders we keep the city from their latest order, Lahore.
- **Categories** get their own table too. Strictly speaking, product → category is already fine in 3NF. The table is there so that each category is a single row that products point to: a rename then happens in one place, and a typo can't quietly create a new category.

### The copy we keep on purpose

`order_items.unit_price` repeats a price that `products.list_price` also holds, which breaks 3NF on purpose. `list_price` is today's catalog price, while `unit_price` is what the customer actually paid on the day. Several prices went up on 1 July 2026 (Basmati Rice went from 2400 to 2650), and an old invoice must not change when the catalog does. The `price_changes` question shows both prices.

### Companies and constraints

- Every business row has an `org_id`, the company from the step 04 sign-in. The company is part of every primary key, for example `(org_id, order_id)`.
- Every foreign key includes `org_id`, so a row can't point at another company's row.
- The database enforces the rules itself, whatever code is doing the writing:
  - `NOT NULL` on every column.
  - `CHECK (quantity > 0)` and `CHECK (unit_price >= 0)`.
  - `UNIQUE (org_id, email)`.
  - No `ON DELETE CASCADE`, so a customer who has orders can't be deleted.
- The demo data is loaded into the company `demo`, and `npm run db:seed -- <company-id>` copies it into a real company.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per org"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per org"
        text city
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per org"
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_ref "UNIQUE per org"
        bigint customer_id FK
        date ordered_on
    }
    order_items {
        text org_id PK
        bigint order_id PK
        bigint product_id PK
        integer quantity "CHECK > 0"
        numeric unit_price "price paid, copy on purpose"
    }
```

## The tools

- `describe_schema` returns the tables, columns, keys and links, plus how many rows your company has in each table.
- `answer_business_question` answers one of ten fixed questions (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, products_not_sold, largest_orders, price_changes), with an optional date range and row limit. The SQL is fixed and takes parameters, and it always filters on the caller's company.
- `compare_designs` runs customer_cities, product_prices, revenue_total or repeated_facts against both the flat sheet and the normalized tables, then lists the anomalies.

## Prompts to try in Claude and ChatGPT

1. "Explain how my sales database is designed and how the tables link together."
2. "Who were our best customers last month?"
3. "What were our top 5 products this year, and how much revenue did each bring in?"
4. "Which product category earns the most?"
5. "Why did the old spreadsheet show Ali Traders in two different cities?"

## Practice questions

Practice: (write your answers here before opening the answers)

## Reflection

(Yours to write: what you learned, what was hard and how you got past it, and what you will learn next on your own.)
