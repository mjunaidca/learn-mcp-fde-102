import { bindings, defineConfig } from "cf/config";

// This server's own public address. Better Auth puts it in every token and link,
// so it must match exactly where the server is running.
function serverAddress(mode: string | undefined): string {
  if (mode === "development") return "http://localhost:5173"; // npm run dev
  if (mode === "test") return "https://example.com"; // npm test
  return "https://learn-mcp-step-05.mr-junaid-ca.workers.dev";
}

export default defineConfig(({ mode }) => ({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-05",
    // Today's date in UTC. Node.js compatibility is on by default from 2026-08-04,
    // so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-18",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (users, sessions, companies, roles), in this step's own
      // D1 database (learn-mcp-step-05-auth). Business data lives in Neon.
      // Local dev and tests use a local copy, not this remote one.
      AUTH_DB: bindings.d1({
        id: "69cac259-fa46-4b9a-8af4-27353ac9bb9e",
      }),
      BETTER_AUTH_URL: bindings.text(serverAddress(mode)),
      // Signs the sign-in cookies and locks away the token-signing keys. Only its
      // name is here: the value lives in .dev.vars, or in Cloudflare's secrets.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The Neon connection string for this step's branch (step-05). It holds a
      // password, so it is a secret: .dev.vars locally, Cloudflare's secrets when
      // deployed. Step 06 replaces it with Hyperdrive.
      DATABASE_URL: bindings.secret(),
    },
  },
}));
