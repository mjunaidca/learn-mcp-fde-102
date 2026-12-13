import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callerFrom } from "../src/door";
import { BASE, claimsOf, connect, postMcp, readReply, registerApp } from "./helpers";

afterEach(() => vi.useRealTimers());

const newUser = async () => (await connect(await registerApp())).tokens;

// 401 is only useful if it also says where to sign in.
function expectSignInFirst(response: Response) {
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain(
    `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );
}

describe("the door in front of /mcp", () => {
  it("lets a signed-in member use the tools", async () => {
    const { access_token } = await newUser();
    const reply = await readReply<{ result: { tools: unknown[] } }>(await postMcp(access_token, "tools/list"));
    expect(reply.result.tools.length).toBeGreaterThan(0);
  });

  it("check 1: answers 401 without a card, whatever the request", async () => {
    expectSignInFirst(await postMcp(undefined, "tools/list"));
    expectSignInFirst(await SELF.fetch(`${BASE}/mcp`));
  });

  it("check 2: refuses a card whose company was changed", async () => {
    const { access_token } = await newUser();
    const [header, , signature] = access_token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...claimsOf(access_token), org_id: "another-company" })).toString("base64url");
    expectSignInFirst(await postMcp(`${header}.${forged}.${signature}`, "tools/list"));
  });

  it("check 2: refuses a genuine card made for something else", async () => {
    // The ID token is signed by our own front desk, but it is meant for the app,
    // not for /mcp.
    const { id_token } = await newUser();
    expect(claimsOf(id_token).aud).not.toBe(`${BASE}/mcp`);
    expectSignInFirst(await postMcp(id_token, "tools/list"));
  });

  it("check 2: refuses an expired card", async () => {
    const { access_token } = await newUser();
    vi.useFakeTimers({ toFake: ["Date"], now: (claimsOf(access_token).exp + 60) * 1000 });
    expectSignInFirst(await postMcp(access_token, "tools/list"));
  });

  it("check 3: refuses a removed member on the next call, though the card is still valid", async () => {
    const { access_token } = await newUser();
    expect((await postMcp(access_token, "tools/list")).status).toBe(200);
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(claimsOf(access_token).sub).run();
    const response = await postMcp(access_token, "tools/list");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("not a member of this company any more");
  });

  it("never builds the tools without a caller", () => {
    expect(() => callerFrom(undefined)).toThrow();
  });
});
