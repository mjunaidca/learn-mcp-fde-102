import { describe, expect, it } from "vitest";
import { DIMENSIONS, bgeM3, testEmbedder } from "../src/embeddings";
import { MAX_DOCUMENT_CHARACTERS, MAX_RULES, PolicyProblem, splitPolicy } from "../src/policy-text";

const good = () => new Array(DIMENSIONS).fill(0.1);

describe("the real model's replies", () => {
  it("are returned in order, in batches", async () => {
    const sizes: number[] = [];
    const embedder = bgeM3(async (texts) => {
      sizes.push(texts.length);
      return { data: texts.map((t) => [Number(t), ...good().slice(1)]) };
    });
    const vectors = await embedder.embed(Array.from({ length: 120 }, (_, i) => String(i)));
    expect(sizes).toEqual([50, 50, 20]);
    expect(vectors.map((v) => v[0])).toEqual(Array.from({ length: 120 }, (_, i) => i));
  });

  it.each([
    ["the wrong number of dimensions", { data: [good().slice(1)] }],
    ["too few vectors", { data: [] }],
    ["something that isn't a number", { data: [[...good().slice(1), null]] }],
    ["no data at all", {}],
    ["nothing", null],
  ])("are refused when they hold %s", async (_, reply) => {
    await expect(bgeM3(async () => reply).embed(["one text"])).rejects.toThrow();
  });
});

describe("the test embedder", () => {
  it("gives the same text the same usable numbers every time, even with no known words", async () => {
    const [a, b, empty] = await testEmbedder.embed(["Refunds take a week", "Refunds take a week", "is it"]);
    expect(a).toEqual(b);
    for (const vector of [a!, empty!]) {
      expect(vector).toHaveLength(DIMENSIONS);
      expect(vector.some((n) => n !== 0)).toBe(true);
    }
  });
});

describe("splitting a policy", () => {
  it("makes one passage per rule, with the line it starts on", () => {
    expect(splitPolicy("# Returns\r\n\r\n1. First rule.\r\n2) Second rule\r\n   carries on.\r\n\r\n3. Third.")).toEqual([
      { line: 3, content: "First rule." },
      { line: 4, content: "Second rule carries on." },
      { line: 7, content: "Third." },
    ]);
  });

  it.each([
    ["text that isn't a rule", "1. A rule.\nA stray sentence.", "Line 2"],
    ["no rules", "# Only a title", "no rules"],
    ["too much text", `1. ${"x".repeat(MAX_DOCUMENT_CHARACTERS)}`, "too large"],
    ["too many rules", "1. A rule.\n".repeat(MAX_RULES + 1), "too large"],
    ["one huge rule", `1. ${"x".repeat(1001)}`, "line 1 is too long"],
  ])("refuses %s, and says what to fix", (_, text, message) => {
    expect(() => splitPolicy(text)).toThrow(PolicyProblem);
    expect(() => splitPolicy(text)).toThrow(message);
  });
});
