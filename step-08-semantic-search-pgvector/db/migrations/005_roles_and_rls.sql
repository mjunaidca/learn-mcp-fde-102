-- 005: two database roles, and row-level security on every business table.
--
-- The owner role (neondb_owner, the one running this file) changes the schema.
-- The connector role (stockroom_app) is who the Worker logs in as. It can read
-- and write business rows and nothing else.
--
-- The connector is created HERE, in SQL, and not in the Neon console: a role made
-- in the console joins neon_superuser and gets BYPASSRLS, which makes Postgres
-- skip every policy below without a word.

-- A role belongs to the whole Postgres server, not to one database, so it may
-- already exist (the tests build a second database on the same server).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    -- No password here, because this file is in git. Until a person sets one by
    -- hand, nobody can log in as this role.
    CREATE ROLE stockroom_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_app'
                AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
    RAISE EXCEPTION 'stockroom_app already exists with too much power. Was it made in the Neon console?';
  END IF;
END
$$;

-- Least privilege: only these five tables. Nothing on staging.* (the old
-- spreadsheet has no org_id, so no policy could protect it) or schema_migrations.
GRANT USAGE ON SCHEMA public TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items TO stockroom_app;

-- TRUNCATE empties a table for every company at once, and row-level security
-- doesn't apply to it. So neither role keeps the right to use it.
REVOKE TRUNCATE ON customers, categories, products, orders, order_items
  FROM PUBLIC, stockroom_app, CURRENT_USER;

-- After a transaction, a pooled connection can report app.tenant_id as '' instead
-- of null. No row may belong to the company '', so '' matches nothing as well.
ALTER TABLE customers   ADD CONSTRAINT customers_org_id_not_empty   CHECK (org_id <> '');
ALTER TABLE categories  ADD CONSTRAINT categories_org_id_not_empty  CHECK (org_id <> '');
ALTER TABLE products    ADD CONSTRAINT products_org_id_not_empty    CHECK (org_id <> '');
ALTER TABLE orders      ADD CONSTRAINT orders_org_id_not_empty      CHECK (org_id <> '');
ALTER TABLE order_items ADD CONSTRAINT order_items_org_id_not_empty CHECK (org_id <> '');

-- ENABLE turns the policies on; FORCE applies them to the table's owner too.
-- USING decides which rows a query can see, change or delete. WITH CHECK decides
-- which rows it may write. With no company set, current_setting(..., true) is
-- null, "org_id = null" is never true, and the query finds nothing: it fails closed.
-- The policies are for every role (TO PUBLIC), so a new role starts out limited.
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON customers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON categories FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON products FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON orders FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON order_items FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- list_orders reads newest first, one page at a time. With this index Postgres
-- jumps straight to the page instead of sorting every order the company has.
CREATE INDEX orders_newest_first_idx ON orders (org_id, ordered_on DESC, order_id DESC);
