// The embedder for scripts, which run on your computer and have no AI binding.
//
//   EMBEDDINGS=test   -> the test embedder: no network, no account
//   otherwise         -> bge-m3 over Cloudflare's REST API, with your API token
import { BGE_M3, type Embedder, bgeM3, testEmbedder } from "../src/embeddings.ts";
import { devVar } from "./dev-vars.ts";

export function scriptEmbedder(): Embedder {
  if (process.env.EMBEDDINGS === "test") return testEmbedder;
  // Not called CLOUDFLARE_API_TOKEN: cf would pick that up and deploy with it.
  const account = devVar("WORKERS_AI_ACCOUNT_ID");
  const token = devVar("WORKERS_AI_API_TOKEN");
  return bgeM3(async (text) => {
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
  });
}
