// The two pages a person sees at the front desk: sign in, then "Allow?".
// Plain HTML and a little script, so there is nothing to build. Names that come
// from an app or a user are only ever written with textContent, never as HTML.

const STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { display: grid; min-height: 100vh; margin: 0; place-items: center; }
  main { width: min(22rem, calc(100vw - 2rem)); }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: 1rem 0; }
  input, select { box-sizing: border-box; width: 100%; padding: .6rem; margin-top: .3rem; font: inherit; }
  button { padding: .6rem 1rem; margin-right: .5rem; font: inherit; cursor: pointer; }
  [hidden] { display: none !important; }
  [role=alert] { color: light-dark(#b00020, #ff8a9a); }
`;

// Shared by both pages. The address bar carries the signed OAuth request; we hand
// it back unchanged so the server knows which app this sign-in belongs to.
const SHARED_SCRIPT = `
  const $ = (id) => document.getElementById(id);
  const oauthQuery = location.search.slice(1);
  async function call(path, body) {
    const response = await fetch("/api/auth" + path, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(response.status === 429
        ? "Too many tries. Wait a moment and try again."
        : data?.message || data?.error_description || "Something went wrong. Start again from your AI app.");
    }
    return data;
  }
  function showError(error) { $("error").textContent = error.message; }
`;

const SIGN_IN_BODY = `
  <h1 id="title">Sign in to Stockroom Notes</h1>
  <form id="form">
    <label id="name-row" hidden>Your name <input id="name" autocomplete="name" maxlength="100"></label>
    <label>Email <input id="email" type="email" autocomplete="email" required></label>
    <label>Password <input id="password" type="password" autocomplete="current-password" minlength="12" maxlength="128" required></label>
    <p id="error" role="alert"></p>
    <button id="submit">Sign in</button>
    <button id="switch" type="button">Create an account</button>
  </form>
  <p id="done" hidden>You're signed in. To use your notes, add this server as a connector in Claude or ChatGPT.</p>
`;

const SIGN_IN_SCRIPT = `
  let creating = false;
  $("switch").onclick = () => {
    creating = !creating;
    $("name-row").hidden = !creating;
    $("name").required = creating;
    $("password").autocomplete = creating ? "new-password" : "current-password";
    $("title").textContent = creating ? "Create your Stockroom Notes account" : "Sign in to Stockroom Notes";
    $("submit").textContent = creating ? "Create account" : "Sign in";
    $("switch").textContent = creating ? "I have an account" : "Create an account";
    $("error").textContent = "";
  };
  $("form").onsubmit = async (event) => {
    event.preventDefault();
    $("submit").disabled = true;
    $("error").textContent = "";
    try {
      const body = { email: $("email").value, password: $("password").value };
      if (creating) body.name = $("name").value;
      if (oauthQuery) body.oauth_query = oauthQuery;
      const result = await call(creating ? "/sign-up/email" : "/sign-in/email", body);
      if (oauthQuery && result.url) return location.assign(result.url);
      $("form").hidden = true;
      $("done").hidden = false;
    } catch (error) { showError(error); }
    $("submit").disabled = false;
  };
`;

const CONSENT_BODY = `
  <h1>Allow <span id="app">this app</span> to use your notes?</h1>
  <p>It will be able to read, add and delete notes as you, in the company you choose.</p>
  <p>Signed in as <strong id="who"></strong>. <a id="not-you" href="#">Not you?</a></p>
  <p>You'll be sent back to <strong id="destination"></strong>.</p>
  <label>Company <select id="company"></select></label>
  <p id="error" role="alert"></p>
  <button id="allow" disabled>Allow</button>
  <button id="deny">Cancel</button>
`;

const CONSENT_SCRIPT = `
  const request = new URLSearchParams(oauthQuery);
  async function answer(accept) {
    $("allow").disabled = $("deny").disabled = true;
    $("error").textContent = "";
    try {
      // The server refuses a company the user doesn't belong to.
      if (accept) await call("/organization/set-active", { organizationId: $("company").value });
      const result = await call("/oauth2/consent", { accept, oauth_query: oauthQuery });
      return location.assign(result.url);
    } catch (error) { showError(error); }
    $("allow").disabled = $("deny").disabled = false;
  }
  $("allow").onclick = () => answer(true);
  $("deny").onclick = () => answer(false);
  $("not-you").onclick = async (event) => {
    event.preventDefault();
    try { await call("/sign-out", {}); location.assign("/sign-in" + location.search); } catch (error) { showError(error); }
  };
  (async () => {
    try {
      const [session, companies, app] = await Promise.all([
        call("/get-session"),
        call("/organization/list"),
        call("/oauth2/public-client?client_id=" + encodeURIComponent(request.get("client_id") ?? "")),
      ]);
      $("who").textContent = session.user.email;
      $("app").textContent = app.client_name || "this app";
      $("destination").textContent = new URL(request.get("redirect_uri")).host || request.get("redirect_uri");
      for (const company of companies) {
        $("company").add(new Option(company.name, company.id, false, company.id === session.session.activeOrganizationId));
      }
      $("allow").disabled = companies.length === 0;
    } catch (error) { showError(error); }
  })();
`;

function page(title: string, body: string, script: string): Response {
  // Only the script carrying this one-time number may run.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main>${body}</main><script nonce="${nonce}">${SHARED_SCRIPT}${script}</script></body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      // frame-ancestors stops another site hiding our Allow button inside its page.
      "content-security-policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
        "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

export const signInPage = () => page("Sign in", SIGN_IN_BODY, SIGN_IN_SCRIPT);
export const consentPage = () => page("Allow access", CONSENT_BODY, CONSENT_SCRIPT);
