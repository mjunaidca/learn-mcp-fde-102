import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    // One Worker per step, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-03",
    // Today's date in UTC. Node.js compatibility is on by default from 2026-08-04,
    // so no nodejs_compat flag is needed.
    compatibilityDate: "2026-12-11",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    env: {
      // The notes live in Workers KV, in this step's own namespace
      // (learn-mcp-step-03-notes), so step 02's notes are never touched.
      // Local dev and tests use a local copy, not this remote one.
      NOTES: bindings.kv({
        id: "d29630eca34e434db3ab3b74a9712f01",
      }),
    },
  },
});
