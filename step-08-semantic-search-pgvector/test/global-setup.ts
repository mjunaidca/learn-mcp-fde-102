// Runs once, in Node, before any test: builds a fresh test database from the
// migrations, the same way a new Neon branch would be built, and a login that acts
// as the connector role. Returns the clean-up that runs after the last test.
import pg from "pg";
import { migrate } from "../scripts/migrate.ts";
import { TEST_DATABASE_NAME, TEST_LOGIN, adminDatabaseUrl, testLoginPassword, testOwnerUrl } from "./database-url.ts";

async function asAdmin(...statements: string[]): Promise<void> {
  const admin = new pg.Client({ connectionString: adminDatabaseUrl() });
  admin.on("error", () => {});
  await admin.connect();
  try {
    for (const statement of statements) await admin.query(statement);
  } finally {
    await admin.end();
  }
}

export default async function setup(): Promise<() => Promise<void>> {
  // Only ever the test run's own database and login, never ones you work with.
  await asAdmin(`DROP DATABASE IF EXISTS ${TEST_DATABASE_NAME} WITH (FORCE)`, `CREATE DATABASE ${TEST_DATABASE_NAME}`);
  await migrate(testOwnerUrl(), () => {}); // migration 005 creates stockroom_app
  await asAdmin(
    `DROP ROLE IF EXISTS ${TEST_LOGIN}`,
    `CREATE ROLE ${TEST_LOGIN} LOGIN NOBYPASSRLS PASSWORD '${testLoginPassword()}'`,
    `GRANT stockroom_app TO ${TEST_LOGIN}`,
    // From its first query on, this login IS stockroom_app, with exactly its rights.
    `ALTER ROLE ${TEST_LOGIN} SET role = 'stockroom_app'`,
  );
  return () => asAdmin(`DROP ROLE IF EXISTS ${TEST_LOGIN}`);
}
