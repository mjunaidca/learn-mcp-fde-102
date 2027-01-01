import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";

// Builds the sign-in tables in the local test database before the tests run.
const { AUTH_DB, TEST_MIGRATIONS } = env as unknown as { AUTH_DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(AUTH_DB, TEST_MIGRATIONS);
