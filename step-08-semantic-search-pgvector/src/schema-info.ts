// Reads the live design of the business tables from Postgres's own catalog, so
// describe_schema always matches what the migrations really built. It returns
// only what the model needs to explain the design: columns, keys and links, with
// no sample rows and no internal details.
import type { Db } from "./db";

export const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items", "policy_documents", "policy_passages"] as const;

export type TableInfo = {
  name: string;
  description: string | null;
  columns: { name: string; type: string; required: boolean }[];
  primaryKey: string[];
  unique: string[][];
  foreignKeys: { columns: string[]; references: string }[];
  rowsInYourCompany: number;
};

export async function describeTables(db: Db, orgId: string): Promise<TableInfo[]> {
  const tables = [...BUSINESS_TABLES];
  const columns = await db.query<{ table: string; name: string; type: string; required: boolean }>(
    `SELECT table_name AS table, column_name AS name, CASE data_type WHEN 'USER-DEFINED' THEN udt_name ELSE data_type END AS type, is_nullable = 'NO' AS required
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1)
     ORDER BY table_name, ordinal_position`,
    [tables],
  );
  const constraints = await db.query<{ table: string; kind: "p" | "u" | "f"; columns: string[]; ref_table: string | null; ref_columns: string[] }>(
    `SELECT c.relname AS table, con.contype AS kind,
            ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY AS k(num, pos)
                  JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num ORDER BY k.pos) AS columns,
            r.relname::text AS ref_table,
            ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY AS k(num, pos)
                  JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.num ORDER BY k.pos) AS ref_columns
     FROM pg_constraint con
     JOIN pg_class c ON c.oid = con.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_class r ON r.oid = con.confrelid
     WHERE n.nspname = 'public' AND c.relname = ANY($1) AND con.contype IN ('p', 'u', 'f')
     ORDER BY c.relname, con.contype, con.conname`,
    [tables],
  );
  const comments = await db.query<{ table: string; description: string | null }>(
    `SELECT c.relname AS table, obj_description(c.oid, 'pg_class') AS description
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1)`,
    [tables],
  );
  // Row counts for the caller's company only. The table names come from our own
  // fixed list above, never from input, so building this text is safe.
  const counts = await db.query<Record<string, number>>(
    `SELECT ${tables.map((t) => `(SELECT count(*)::int FROM ${t} WHERE org_id = $1) AS ${t}`).join(", ")}`,
    [orgId],
  );

  return tables.map((name) => {
    const mine = constraints.rows.filter((c) => c.table === name);
    return {
      name,
      description: comments.rows.find((c) => c.table === name)?.description ?? null,
      columns: columns.rows.filter((c) => c.table === name).map(({ name, type, required }) => ({ name, type, required })),
      primaryKey: mine.find((c) => c.kind === "p")?.columns ?? [],
      unique: mine.filter((c) => c.kind === "u").map((c) => c.columns),
      foreignKeys: mine
        .filter((c) => c.kind === "f")
        .map((c) => ({ columns: c.columns, references: `${c.ref_table}(${c.ref_columns.join(", ")})` })),
      rowsInYourCompany: counts.rows[0]?.[name] ?? 0,
    };
  });
}
