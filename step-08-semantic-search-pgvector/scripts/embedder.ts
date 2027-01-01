// The embedder for scripts, which run on your computer and have no AI binding.
//
//   EMBEDDINGS=test            -> the test embedder: no network, no account
//   WORKERS_AI_API_TOKEN set   -> bge-m3 over Cloudflare's REST API, with that token
//   otherwise                  -> bge-m3 through the cf command, with your cf login
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BGE_M3, type Embedder, bgeM3, testEmbedder } from "../src/embeddings.ts";
import { devVar, optionalDevVar } from "./dev-vars.ts";

export function scriptEmbedder(): Embedder {
  if (process.env.EMBEDDINGS === "test") return testEmbedder;
  // Not called CLOUDFLARE_API_TOKEN: cf would pick that up and deploy with it.
  const token = optionalDevVar("WORKERS_AI_API_TOKEN");
  // .dev.vars starts as a copy of the example, whose value is "replace-with-...".
  if (!token || token.startsWith("replace-with-")) return bgeM3(runWithCf);
  const account = devVar("WORKERS_AI_ACCOUNT_ID");
  return bgeM3((text) => runWithToken(account, token, text));
}

async function runWithCf(text: string[]): Promise<unknown> {
  // execFile starts cf directly, without a shell, so nothing in a policy's text can
  // be read as a command. 50 embeddings are over 1 MB of JSON, Node's usual limit.
  const args = ["ai", "run", BGE_M3, "--quiet", "--body", JSON.stringify({ text })];
  const { stdout } = await promisify(execFile)("node_modules/.bin/cf", args, { maxBuffer: 50 * 1024 * 1024 }).catch(
    (error: Error & { stderr?: string }) => {
      // error.message repeats the whole command, policies included, so show cf's own words.
      throw new Error(`cf could not run Workers AI. Are you logged in (npx cf auth whoami)? ${error.stderr?.trim() || "No details."}`);
    },
  );
  return JSON.parse(stdout);
}

async function runWithToken(account: string, token: string, text: string[]): Promise<unknown> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${BGE_M3}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  const reply = (await response.json().catch(() => null)) as { result?: unknown; errors?: { message: string }[] } | null;
  if (!response.ok) {
    throw new Error(`Workers AI answered ${response.status}: ${reply?.errors?.map((e) => e.message).join("; ") || "no details"}`);
  }
  return reply?.result;
}
