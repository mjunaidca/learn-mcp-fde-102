import { describe, expect, it } from "vitest";
import { BUSINESS_TABLES } from "../src/schema-info";
import { NOT_ALLOWED, asConnectorWithoutCompany, asOwner, errorCode, ownerSql } from "./sales-helpers";

// What the two database roles may do, read from Postgres itself.

const TENANT_RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

describe("the connector role", () => {
  it("is who the server logs in as, and can't skip row-level security", async () => {
    const { rows } = await asConnectorWithoutCompany((db) =>
      db.query("SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user"));
    expect(rows).toEqual([{ rolname: "stockroom_app", rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it("is a member of no other role, whose rights it could borrow", async () => {
    expect(await ownerSql("SELECT roleid::regrole::text AS role FROM pg_auth_members WHERE member = 'stockroom_app'::regrole")).toEqual([]);
  });

  it("can't change the schema, or read anything but the business tables", async () => {
    for (const statement of [
      "CREATE TABLE extra (id int)",
      "ALTER TABLE orders ADD COLUMN note text",
      "ALTER TABLE orders DISABLE ROW LEVEL SECURITY",
      "DROP POLICY one_company ON orders",
      "DROP TABLE order_items",
      "SELECT * FROM staging.flat_sales",
      "SELECT * FROM schema_migrations",
    ]) {
      expect(await errorCode(asConnectorWithoutCompany((db) => db.query(statement))), statement).toBe(NOT_ALLOWED);
    }
  });

  it("can't reach a function or view that would run with someone else's rights", async () => {
    const functions = await ownerSql(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND has_schema_privilege('stockroom_app', n.oid, 'USAGE') AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')`);
    expect(functions, "SECURITY DEFINER functions").toEqual([]);
    const views = await ownerSql(
      `SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND has_schema_privilege('stockroom_app', n.oid, 'USAGE') AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
         AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false)))`);
    expect(views, "materialized views, and views that aren't security_invoker").toEqual([]);
  });
});

describe("every business table", () => {
  it("has row-level security enabled, forced, and one rule for reading and writing", async () => {
    // Found by their org_id column, so a table added later can't be forgotten.
    const tables = await ownerSql<{ name: string }>(
      `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1`);
    expect(tables).toEqual([...BUSINESS_TABLES].sort().map((name) => ({ name, enabled: true, forced: true })));

    const policies = await ownerSql(
      "SELECT tablename, permissive, roles::text, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename");
    expect(policies).toEqual([...BUSINESS_TABLES].sort().map((tablename) => (
      { tablename, permissive: "PERMISSIVE", roles: "{public}", cmd: "ALL", qual: TENANT_RULE, with_check: TENANT_RULE }
    )));
  });

  it("can't be emptied with TRUNCATE, by either role", async () => {
    for (const table of BUSINESS_TABLES) {
      expect(await errorCode(asOwner((db) => db.query(`TRUNCATE ${table} CASCADE`))), `owner, ${table}`).toBe(NOT_ALLOWED);
      expect(await errorCode(asConnectorWithoutCompany((db) => db.query(`TRUNCATE ${table} CASCADE`))), `connector, ${table}`).toBe(NOT_ALLOWED);
    }
  });

  it("refuses a row that belongs to no company", async () => {
    const CHECK_VIOLATION = "23514";
    expect(await errorCode(ownerSql("INSERT INTO categories (org_id, name) VALUES ('', 'Nobody')"))).toBe(CHECK_VIOLATION);
  });
});
