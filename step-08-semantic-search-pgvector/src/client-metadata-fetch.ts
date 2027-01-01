// How our sign-in server reads the "here is who I am" document that Claude or
// ChatGPT publishes at its client ID URL. Better Auth's ready-made version needs
// Node's networking, so on Workers we supply our own small one.
//
// The address comes from whoever is knocking, so it is untrusted:
// - https only;
// - redirects are never followed, so a harmless address can't bounce us elsewhere.
// 304 Not Modified is not a redirect: it means "your saved copy is still good".
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, { ...init, redirect: "manual" });
  if (new URL(request.url).protocol !== "https:") {
    throw new TypeError("A client metadata address must use https");
  }
  const response = await fetch(request);
  if (REDIRECTS.has(response.status)) {
    throw new TypeError("A client metadata address must not redirect");
  }
  return response;
}
