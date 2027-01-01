// Applies the numbered SQL files in db/migrations/ in order, each one once.
//
//   npm run db:migrate          -> the database in DATABASE_URL (the step-08 branch)
//   npm run db:migrate -- DEV_DATABASE_URL   -> the dev branch, to try things first
//
// A table called schema_migrations remembers which files have run. Each file runs
// inside a transaction together with its row in that table, so a file either
// applies completely and is recorded, or fails and leaves nothing behind.
//
// From 005 on, every business table has FORCE ROW LEVEL SECURITY, which covers the
// owner too. A later migration that changes business ROWS must first set the company:
//   SELECT set_config('app.tenant_id', '<company>', true);
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { devVar } from "./dev-vars.ts";

export const MIGRATIONS_DIR = "db/migrations";

export async function migrate(connectionString: string, log: (line: string) => void = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => log(`database connection error: ${error.message}`));
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const done = new Set((await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    // Files are named 001_..., 002_..., so sorting by name is sorting by number.
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file} failed, nothing from it was kept: ${(error as Error).message}`);
      }
      log(`applied ${file}`);
      applied.push(file);
    }
    if (applied.length === 0) log("nothing to do: every migration has already run");
    return applied;
  } finally {
    await client.end();
  }
}

// Run from the command line (not when a test imports this file).
if (import.meta.url === `file://${process.argv[1]}`) {
  const variable = process.argv[2] ?? "DATABASE_URL";
  migrate(devVar(variable)).catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
