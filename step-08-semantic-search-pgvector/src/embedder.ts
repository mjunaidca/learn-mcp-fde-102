// Picks the embedder for the Worker. EMBEDDINGS is set in cloudflare.config.ts: the
// real model everywhere, except in tests.
import { type Embedder, BGE_M3, bgeM3, testEmbedder } from "./embeddings";

export function embedderFor(env: Pick<Env, "AI" | "EMBEDDINGS">): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder;
  return bgeM3((text) => env.AI.run(BGE_M3, { text }));
}
