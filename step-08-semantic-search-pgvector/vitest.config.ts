import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { LOCAL_HYPERDRIVE_VARIABLE } from "./scripts/dev-vars.ts";
import { testConnectorUrl, testOwnerUrl } from "./test/database-url.ts";

// The HYPERDRIVE binding in tests: a real Postgres database that this test run owns
// (see test/global-setup.ts), reached as the CONNECTOR role, like the real server.
process.env[LOCAL_HYPERDRIVE_VARIABLE] = testConnectorUrl();

// Runs the tests inside the real Workers runtime, using this step's cloudflare.config.ts.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      config: true,
      // Workers AI is a remote service. Off, so tests need no network and no Cloudflare login.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // A throwaway value, so tests never need (or see) your real secret.
          BETTER_AUTH_SECRET: "test-only-secret-that-protects-nothing-real",
          // The same database as its OWNER, for setting up test data and for the
          // query check. The server itself never gets this.
          TEST_OWNER_DATABASE_URL: testOwnerUrl(),
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: {
    // There is no Hyperdrive pool in front of the tests, so each tool call opens its own
    // connection to a distant Neon server and needs far longer than the default 5 seconds.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
  },
}));
