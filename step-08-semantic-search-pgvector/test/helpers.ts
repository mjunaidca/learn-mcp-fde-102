import { SELF } from "cloudflare:test";
import { expect } from "vitest";

export const BASE = "https://example.com";
export const CALLBACK = "https://app.example/callback";
export const PASSWORD = "correct-horse-battery";

// A pretend browser: remembers cookies, and has its own IP address so one test
// never uses up another's password tries.
export class Browser {
  private cookies = new Map<string, string>();
  private ip = `203.0.113.${Math.floor(Math.random() * 250)}`;

  async request(path: string, body?: unknown): Promise<Response> {
    const response = await SELF.fetch(new URL(path, BASE), {
      method: body === undefined ? "GET" : "POST",
      redirect: "manual",
      headers: {
        origin: BASE,
        "cf-connecting-ip": this.ip,
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  }

  async signUp(extra: object = {}) {
    const email = `${crypto.randomUUID()}@example.com`;
    const response = await this.request("/api/auth/sign-up/email", { name: "Test", email, password: PASSWORD, ...extra });
    expect(response.status).toBe(200);
    return { email, response };
  }
}

export async function registerApp(): Promise<string> {
  const response = await new Browser().request("/api/auth/oauth2/register", {
    client_name: "Test app",
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: "none",
  });
  expect(response.ok).toBe(true);
  return ((await response.json()) as { client_id: string }).client_id;
}

const toBase64Url = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64url");

export async function authorizePath(clientId: string, verifier: string): Promise<string> {
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return `/api/auth/oauth2/authorize?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: "code",
    scope: "openid offline_access",
    state: "some-state",
    code_challenge: toBase64Url(challenge),
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  })}`;
}

export async function tokenRequest(fields: Record<string, string>): Promise<Response> {
  return SELF.fetch(`${BASE}/api/auth/oauth2/token`, { method: "POST", body: new URLSearchParams(fields) });
}

// Clicks Allow on the consent page and returns the one-time code.
export async function allow(browser: Browser, consentUrl: string): Promise<string> {
  const url = new URL(consentUrl, BASE);
  expect(url.pathname).toBe("/consent");
  const response = await browser.request("/api/auth/oauth2/consent", { accept: true, oauth_query: url.search.slice(1) });
  expect(response.status).toBe(200);
  const target = new URL(((await response.json()) as { url: string }).url);
  expect(target.origin + target.pathname).toBe(CALLBACK);
  expect(target.searchParams.get("state")).toBe("some-state");
  return target.searchParams.get("code")!;
}

export type Tokens = { access_token: string; refresh_token: string; id_token: string };

export async function swapCode(clientId: string, code: string, verifier: string): Promise<Tokens> {
  const response = await tokenRequest({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: CALLBACK,
    resource: `${BASE}/mcp`,
  });
  expect(response.status).toBe(200);
  return response.json();
}

export const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());

// Signs up and connects the app, the way a new user would from Claude.
export async function connect(clientId: string) {
  const browser = new Browser();
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const toSignIn = await browser.request(await authorizePath(clientId, verifier));
  const signIn = new URL(toSignIn.headers.get("location")!, BASE);
  expect(signIn.pathname).toBe("/sign-in");
  const { response } = await browser.signUp({ oauth_query: signIn.search.slice(1) });
  const { url } = (await response.json()) as { url: string };
  const tokens = await swapCode(clientId, await allow(browser, url), verifier);
  return { browser, tokens };
}

// Sends one JSON-RPC request to /mcp, the way an MCP client would.
let nextId = 1;
export function mcpRequest(token: string | undefined, method: string, params: Record<string, unknown> = {}): Request {
  return new Request(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
}

export const postMcp = (...request: Parameters<typeof mcpRequest>): Promise<Response> => SELF.fetch(mcpRequest(...request));

// The reply may come as plain JSON or as one server-sent event ("data: {...}").
export async function readReply<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  const body = await response.text();
  const json = body.trimStart().startsWith("{")
    ? body
    : body.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as T;
}

// One signed-in user shared by a test file that doesn't care who is calling.
let shared: Promise<string> | undefined;
export function anyToken(): Promise<string> {
  return (shared ??= registerApp().then(connect).then(({ tokens }) => tokens.access_token));
}
