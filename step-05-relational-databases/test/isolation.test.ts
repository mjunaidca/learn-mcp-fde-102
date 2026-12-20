import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { Browser, allow, authorizePath, claimsOf, connect, postMcp, readReply, registerApp, swapCode } from "./helpers";

type Reply = {
  result?: {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
    resources?: { uri: string }[];
  };
  error?: { message: string };
};

async function newUser() {
  const clientId = await registerApp();
  const { browser, tokens } = await connect(clientId);
  const { sub: userId, org_id: orgId } = claimsOf(tokens.access_token) as { sub: string; org_id: string };
  return { browser, clientId, token: tokens.access_token, userId, orgId };
}

const call = async (token: string, name: string, args: object = {}) =>
  readReply<Reply>(await postMcp(token, "tools/call", { name, arguments: args }));

// Connects the same person again, picking another company on the Allow page.
async function connectTo(browser: Browser, clientId: string, orgId: string): Promise<string> {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const response = await browser.request(await authorizePath(clientId, verifier));
  expect((await browser.request("/api/auth/organization/set-active", { organizationId: orgId })).status).toBe(200);
  const tokens = await swapCode(clientId, await allow(browser, response.headers.get("location")!), verifier);
  return tokens.access_token;
}

const joinCompany = (userId: string, orgId: string, role: string) =>
  env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();

const setRole = (userId: string, orgId: string, role: string) =>
  env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind(role, userId, orgId).run();

describe("list_company_members", () => {
  it("shows an admin only their own company, a page at a time", async () => {
    const [admin, ali, stranger] = [await newUser(), await newUser(), await newUser()];
    await joinCompany(ali.userId, admin.orgId, "member");
    const first = await call(admin.token, "list_company_members", { limit: 1 });
    expect(first.result!.structuredContent).toMatchObject({ members: [{ role: "admin" }], nextOffset: 1 });
    const second = await call(admin.token, "list_company_members", { limit: 1, offset: 1 });
    expect(second.result!.structuredContent).toMatchObject({ members: [{ role: "member" }], nextOffset: null });

    const theirs = await call(stranger.token, "list_company_members");
    expect(theirs.result!.structuredContent!.members).toHaveLength(1);
  });

  it("refuses a member, without naming anyone", async () => {
    const [admin, ali] = [await newUser(), await newUser()];
    await joinCompany(ali.userId, admin.orgId, "member");
    const reply = await call(await connectTo(ali.browser, ali.clientId, admin.orgId), "list_company_members");
    expect(reply.result!.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain("403");
    expect(JSON.stringify(reply)).not.toContain("@example.com");
  });

  it("refuses an admin on the first call after their role is changed", async () => {
    const { token, userId, orgId } = await newUser();
    expect((await call(token, "list_company_members")).result!.isError).toBeFalsy();
    await setRole(userId, orgId, "member");
    expect((await call(token, "list_company_members")).result!.isError).toBe(true);
  });
});
