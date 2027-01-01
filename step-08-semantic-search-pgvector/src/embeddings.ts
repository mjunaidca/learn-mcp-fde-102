// Turns text into embeddings: lists of 1,024 numbers, where texts with similar
// meaning get similar numbers.
//
// The question and the passages MUST go through the same model. Each model lays
// meaning out in its own way, so comparing numbers from two models is like using the
// grid reference from one map on another: you get an answer, and it means nothing.
// That is why an Embedder carries its model's name, and every stored row keeps it.
//
// Used by the Worker and by the scripts, so it imports nothing from either.

export const DIMENSIONS = 1024; // must match vector(1024) in migration 006

export type Embedder = {
  model: string;
  // The lowest similarity a search accepts. It belongs to the model, because each
  // model spreads its scores differently. Tune it with `npm run eval:retrieval`.
  threshold: number;
  embed(texts: string[]): Promise<number[][]>;
};

// Fails loudly rather than storing or comparing something that isn't an embedding.
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) {
      throw new Error(`Every embedding must be ${DIMENSIONS} numbers; got ${Array.isArray(vector) ? vector.length : typeof vector}.`);
    }
  }
  return vectors as number[][];
}

// pgvector reads a vector written as text: [0.1,0.2,...]
export const toVector = (numbers: number[]) => `[${numbers.join(",")}]`;

// ---------------------------------------------------------------------------
// The real model, on Cloudflare Workers AI
// ---------------------------------------------------------------------------

export const BGE_M3 = "@cf/baai/bge-m3";
const TEXTS_PER_CALL = 50;

// `run` sends one batch to the model. The Worker uses its AI binding for that, and
// the scripts use your cf login or an API token; everything else is the same.
export function bgeM3(run: (texts: string[]) => Promise<unknown>): Embedder {
  return {
    model: BGE_M3,
    // The book's starting point for this model. It got all 12 of our questions right
    // (see NOTES.md), which is a small set: measure again as policies are added.
    threshold: 0.5,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += TEXTS_PER_CALL) {
        const batch = texts.slice(i, i + TEXTS_PER_CALL);
        const reply = (await run(batch)) as { data?: unknown } | null;
        vectors.push(...checkVectors(reply?.data, batch.length));
      }
      return vectors;
    },
  };
}

// ---------------------------------------------------------------------------
// The test embedder: no model, no network, always the same numbers
// ---------------------------------------------------------------------------

// It counts words, after swapping a few synonyms for one shared word. That is enough
// to test the wiring (right company, right citation, abstaining), and says NOTHING
// about how well the real model understands a question.
const SYNONYMS: Record<string, string> = Object.fromEntries(
  [
    ["return", "returned", "back"],
    ["damaged", "faulty", "broken", "smashed"],
    ["discount", "off", "cheaper"],
    ["approval", "approve", "approves", "permission", "manager", "owner"],
    ["pay", "paid", "payment", "pays"],
    ["overdue", "late"],
    ["clothes", "laundry", "shirts"],
    ["opened", "open"],
    ["tea", "chai"],
    ["biscuit", "cookie"],
    ["refund", "money"],
    ["goods", "bottle"],
    ["reported", "arrived"],
  ].flatMap((group) => group.map((word) => [word, group[0]!])),
);
const IGNORED = new Set(
  ("a an and any are as at be been before by can cannot could do does for from get give has have how i if in is it its me may more most much my need not of on or our " +
    "per something that the their them they this to unless until up was we what when which who will with without within you your").split(" "),
);

const singular = (word: string) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

function wordsOf(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return words.filter((word) => !IGNORED.has(word)).map((word) => SYNONYMS[word] ?? SYNONYMS[singular(word)] ?? singular(word));
}

// Gives each word its own place in the list (FNV-1a hash). Place 0 is kept free.
function placeOf(word: string): number {
  let hash = 0x811c9dc5;
  for (const char of word) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return 1 + (hash % (DIMENSIONS - 1));
}

export const testEmbedder: Embedder = {
  model: "test-words-v1",
  threshold: 0.3,
  async embed(texts) {
    return texts.map((text) => {
      const vector = new Array<number>(DIMENSIONS).fill(0);
      const words = new Set(wordsOf(text));
      for (const word of words) vector[placeOf(word)] = 1;
      // An all-zero vector has no direction, so its cosine distance isn't a number.
      if (words.size === 0) vector[0] = 1;
      return vector;
    });
  },
};
