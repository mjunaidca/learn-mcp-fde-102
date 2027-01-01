import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadata } from "../src/client-metadata-fetch";
import {
  BASE,
  Browser,
  CALLBACK,
  PASSWORD,
  allow,
  authorizePath,
  claimsOf,
  connect,
  registerApp,
  swapCode,
  tokenRequest,
  type Tokens,
} from "./helpers";

afterEach(() => vi.restoreAllMocks());

const countMembers = (userId: string) =>
  env.AUTH_DB.prepare('SELECT role, "organizationId" FROM "member" WHERE "userId" = ?').bind(userId).all();

describe("finding the front desk", () => {
  it("says which sign-in server protects /mcp", async () => {
    const response = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(await response.json()).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [`${BASE}/api/auth`] });
  });

  it("describes the sign-in server, including client ID documents", async () => {
    const response = await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    expect(await response.json()).toMatchObject({
      issuer: `${BASE}/api/auth`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
    });
  });
});

describe("signing in", () => {
  it("gives a new user one personal company, as its admin, and reuses it", async () => {
    const browser = new Browser();
    const { email, response } = await browser.signUp();
    const { user } = (await response.json()) as { user: { id: string } };
    expect((await browser.request("/api/auth/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
    const { results } = await countMembers(user.id);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ role: "admin" });
  });

  it("refuses a wrong password, and slows down repeated guesses", async () => {
    const browser = new Browser();
    const { email } = await browser.signUp();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await browser.request("/api/auth/sign-in/email", { email, password: "wrong-password-here" })).status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
  });

  it("serves both pages so no other site can put them in a frame", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const response = await SELF.fetch(BASE + path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
  });
});

describe("getting a token", () => {
  it("makes it for this server, this user and the chosen company", async () => {
    const { tokens } = await connect(await registerApp());
    const claims = claimsOf(tokens.access_token);
    const { results } = await countMembers(claims.sub);
    expect([claims.aud].flat()).toContain(`${BASE}/mcp`);
    expect(claims.iss).toBe(`${BASE}/api/auth`);
    expect(claims.org_id).toBe(results[0]!.organizationId);
  });

  it("asks Allow again on a second connect, and uses the company picked then", async () => {
    const clientId = await registerApp();
    const { browser } = await connect(clientId);
    const created = await browser.request("/api/auth/organization/create", { name: "Karachi Foods", slug: crypto.randomUUID() });
    const { id } = (await created.json()) as { id: string };
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const response = await browser.request(await authorizePath(clientId, verifier));
    await browser.request("/api/auth/organization/set-active", { organizationId: id });
    const tokens = await swapCode(clientId, await allow(browser, response.headers.get("location")!), verifier);
    expect(claimsOf(tokens.access_token).org_id).toBe(id);
  });

  it("refuses to pick a company the user doesn't belong to", async () => {
    const { tokens } = await connect(await registerApp());
    const outsider = new Browser();
    await outsider.signUp();
    const response = await outsider.request("/api/auth/organization/set-active", {
      organizationId: claimsOf(tokens.access_token).org_id,
    });
    expect(response.status).toBe(403);
  });

  it("refreshes for a member, but not once they have been removed", async () => {
    const clientId = await registerApp();
    const { tokens } = await connect(clientId);
    const refresh = (token: string) =>
      tokenRequest({ grant_type: "refresh_token", client_id: clientId, refresh_token: token, resource: `${BASE}/mcp` });
    const first = await refresh(tokens.refresh_token);
    expect(first.status).toBe(200);
    const next = (await first.json()) as Tokens;
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(claimsOf(next.access_token).sub).run();
    const second = await refresh(next.refresh_token);
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ error: "invalid_grant" });
  });
});

describe("apps that introduce themselves with a web address", () => {
  it("connects one whose document checks out", async () => {
    const clientId = `https://app.example/${crypto.randomUUID()}.json`;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({
        client_id: clientId,
        client_name: "Document app",
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    );
    const { tokens } = await connect(clientId);
    expect(claimsOf(tokens.access_token).org_id).toBeTruthy();
  });

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status, headers: { location: "https://evil.example" } }));
    await expect(fetchClientMetadata("https://app.example/client.json")).rejects.toThrow("must not redirect");
  });

  it("lets 304 Not Modified through, and refuses plain http", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
    expect((await fetchClientMetadata("https://app.example/client.json")).status).toBe(304);
    await expect(fetchClientMetadata("http://app.example/client.json")).rejects.toThrow("https");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
