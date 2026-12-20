import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/database-url.ts";

// Runs the tests inside the real Workers runtime, using this step's cloudflare.config.ts.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: {
          // A throwaway value, so tests never need (or see) your real secret.
          BETTER_AUTH_SECRET: "test-only-secret-that-protects-nothing-real",
          // A real Postgres database that this test run owns (see test/global-setup.ts),
          // not a mock: a mock can't tell us a SQL statement is wrong.
          DATABASE_URL: testDatabaseUrl(),
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: {
    // Each tool call opens its own connection to a distant Neon server, so some tests
    // need far longer than the default 5 seconds. Step 06 (Hyperdrive) makes this cheap.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
  },
}));
