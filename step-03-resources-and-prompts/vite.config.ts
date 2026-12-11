import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// The Cloudflare Vite plugin reads cloudflare.config.ts, runs the Worker in the
// real Workers runtime during `cf dev`, and builds it for `cf deploy`.
export default defineConfig({
  plugins: [cloudflare()],
});
