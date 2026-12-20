// Runs once, in Node, before any test: builds a fresh test database from the
// migrations, the same way a new Neon branch would be built.
import pg from "pg";
import { migrate } from "../scripts/migrate.ts";
import { TEST_DATABASE_NAME, adminDatabaseUrl, testDatabaseUrl } from "./database-url.ts";

export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminDatabaseUrl() });
  admin.on("error", () => {});
  await admin.connect();
  try {
    // Only ever the test run's own database, never one you work in.
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE_NAME}`);
  } finally {
    await admin.end();
  }
  await migrate(testDatabaseUrl(), () => {});
}
