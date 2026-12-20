import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

// Proves the AUTH_DB binding reaches a real (local) D1 database before Better
// Auth builds its tables there.
it("reaches the sign-in database through the AUTH_DB binding", async () => {
  const row = await env.AUTH_DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
  expect(row).toEqual({ ok: 1 });
});
