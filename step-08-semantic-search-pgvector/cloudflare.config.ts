import { bindings, defineConfig } from "cf/config";
import { LOCAL_HYPERDRIVE_VARIABLE, optionalDevVar } from "./scripts/dev-vars.ts";

// This server's own public address. Better Auth puts it in every token and link,
// so it must match exactly where the server is running.
function serverAddress(mode: string | undefined): string {
  if (mode === "development") return "http://localhost:5173"; // npm run dev
  if (mode === "test") return "https://example.com"; // npm test
  return "https://learn-mcp-step-08.mr-junaid-ca.workers.dev";
}

// On your computer there is no Hyperdrive, so the binding goes straight to the dev
// branch. That address holds a password, so it is read from .dev.vars, only for
// local work, and is never written here or deployed.
function localDatabase(): string | undefined {
  const url = optionalDevVar(LOCAL_HYPERDRIVE_VARIABLE);
  // The owner skips row-level security on Neon, so with it everything would seem to
  // work locally while nothing was being protected. Refuse it.
  if (url && new URL(url).username !== "stockroom_app") {
    throw new Error(`${LOCAL_HYPERDRIVE_VARIABLE} in .dev.vars must log in as stockroom_app, not as the owner.`);
  }
  return url;
}

export default defineConfig(({ mode }) => ({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-08",
    // The newest date this step's pinned Workers runtime supports (it was created on
    // 2026-12-25; the tests refuse a later date). Node.js compatibility is on by default from 2026-08-04,
    // so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-22",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // Sign-in data only (users, sessions, companies, roles), in this step's own
      // D1 database (learn-mcp-step-08-auth). Business data lives in Neon.
      // Local dev and tests use a local copy, not this remote one.
      AUTH_DB: bindings.d1({
        id: "241932a9-0950-4cfd-b247-cca34a7de04c",
      }),
      BETTER_AUTH_URL: bindings.text(serverAddress(mode)),
      // Signs the sign-in cookies and locks away the token-signing keys. Only its
      // name is here: the value lives in .dev.vars, or in Cloudflare's secrets.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Workers AI, for embeddings. It always runs on Cloudflare, even in `npm run dev`,
      // so local searches need a Cloudflare login. Tests never call it.
      AI: bindings.ai(),
      // Which embedder to use (src/embedder.ts). Only the tests use the pretend one.
      EMBEDDINGS: bindings.text(mode === "test" ? "test" : "workers-ai"),
      // Hyperdrive keeps a pool of open connections to this step's Neon branch
      // (step-08) and logs in as stockroom_app, never as the owner. Query caching is
      // off, because its cache doesn't know which company a query was for.
      HYPERDRIVE: bindings.hyperdrive({
        // TODO before deploying: the ID that `npx cf hyperdrive create` prints.
        id: "REPLACE-WITH-HYPERDRIVE-ID",
        dev: mode === "development" ? { connectionString: localDatabase() } : undefined,
      }),
    },
  },
}));
