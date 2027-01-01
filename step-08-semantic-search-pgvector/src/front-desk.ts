import { authFor } from "./auth";
import { consentPage, signInPage } from "./auth-pages";

const AUTHORIZE_PATH = "/api/auth/oauth2/authorize";

// Ask "Allow?" every time an app connects, even one allowed before. Otherwise a
// returning user would skip the page, and with it the choice of company.
function alwaysAskConsent(request: Request): Request {
  const url = new URL(request.url);
  const prompt = (url.searchParams.get("prompt") ?? "").split(" ").filter(Boolean);
  // "none" means "don't show any page", so it can't be combined with consent.
  if (prompt.includes("none") || prompt.includes("consent")) return request;
  url.searchParams.set("prompt", [...prompt, "consent"].join(" "));
  return new Request(url, request);
}

// Everything to do with signing in. Returns null when the address is not ours.
export async function handleFrontDesk(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/sign-in" || pathname === "/consent") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
    return pathname === "/sign-in" ? signInPage() : consentPage();
  }
  if (!pathname.startsWith("/api/auth/") && !pathname.startsWith("/.well-known/")) return null;

  if (pathname === AUTHORIZE_PATH) {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } });
    request = alwaysAskConsent(request);
  }
  return authFor(env).handler(request);
}
