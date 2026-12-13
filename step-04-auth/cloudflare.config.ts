import { bindings, defineConfig } from "cf/config";

// This server's own public address. Better Auth puts it in every token and link,
// so it must match exactly where the server is running.
function serverAddress(mode: string | undefined): string {
  if (mode === "development") return "http://localhost:5173"; // npm run dev
  if (mode === "test") return "https://example.com"; // npm test
  return "https://learn-mcp-step-04.mr-junaid-ca.workers.dev";
}

export default defineConfig(({ mode }) => ({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-04",
    // Today's date in UTC. Node.js compatibility is on by default from 2026-08-04,
    // so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // The notes live in Workers KV, in this step's own namespace
      // (learn-mcp-step-04-notes), so step 03's notes are never touched.
      // Local dev and tests use a local copy, not this remote one.
      NOTES: bindings.kv({
        id: "cecfd97af4724ff5ac45fcbe1c13bf7a",
      }),
      // Sign-in data only (users, sessions, companies, roles), kept apart from the
      // notes, in this step's own D1 database (learn-mcp-step-04-auth).
      // Local dev and tests use a local copy, not this remote one.
      AUTH_DB: bindings.d1({
        id: "117ceb24-f9ba-4e43-86e4-cab2b5657eda",
      }),
      BETTER_AUTH_URL: bindings.text(serverAddress(mode)),
      // Signs the sign-in cookies and locks away the token-signing keys. Only its
      // name is here: the value lives in .dev.vars, or in Cloudflare's secrets.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
