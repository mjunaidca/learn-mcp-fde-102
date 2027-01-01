// Measures the search with the fixed questions in evals/retrieval.json, and fails
// when it does worse than the pass mark for the model it used.
//
//   npm run eval:retrieval                       -> bge-m3, on the DEV_DATABASE_URL server
//   npm run eval:retrieval -- TEST_DATABASE_URL  -> another database (migrations applied)
//   EMBEDDINGS=test npm run eval:retrieval ...   -> the test embedder, as CI does
//
// It loads the policies in a transaction and rolls it back, so it leaves nothing behind.
import { readFileSync } from "node:fs";
import pg from "pg";
import { type Match, closeEnough, nearestPassages, savePolicy } from "../src/policies.ts";
import { devVar } from "./dev-vars.ts";
import { scriptEmbedder } from "./embedder.ts";
import { readPolicies } from "./policy-files.ts";

type Question = { company: string; question: string; expect: "abstain" | { document: string; line: number } };
type Score = { foundInTopThree: number; abstained: number };
type EvalFile = { passMarks: Record<string, Score | null>; questions: Question[] };

const isExpected = (match: Match, expect: Question["expect"]) =>
  expect !== "abstain" && match.document === expect.document && match.line === expect.line;

function score(results: { expect: Question["expect"]; matches: Match[] }[], threshold: number): Score {
  let [foundInTopThree, abstained] = [0, 0];
  for (const { expect, matches } of results) {
    const kept = closeEnough(matches, threshold);
    if (expect === "abstain") abstained += kept.length === 0 ? 1 : 0;
    else foundInTopThree += kept.some((m) => isExpected(m, expect)) ? 1 : 0;
  }
  return { foundInTopThree, abstained };
}

async function main(variable: string): Promise<boolean> {
  const { passMarks, questions } = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as EvalFile;
  const embedder = scriptEmbedder();
  const questionVectors = await embedder.embed(questions.map((q) => q.question));
  const companies = await Promise.all(
    [...new Set(questions.map((q) => q.company))].map(async (company) => {
      const documents = readPolicies(company);
      return { company, documents, vectors: await Promise.all(documents.map((d) => embedder.embed(d.passages.map((p) => p.content)))) };
    }),
  );

  const results: (Question & { matches: Match[] })[] = [];
  const client = new pg.Client({ connectionString: devVar(variable) });
  client.on("error", (error) => console.error(`database connection error: ${error.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const { company, documents, vectors } of companies) {
      const orgId = `eval-${company}`; // no real company has such an ID
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      for (const [i, document] of documents.entries()) await savePolicy(client, orgId, document, vectors[i]!, embedder.model);
      for (const [i, question] of questions.entries()) {
        if (question.company !== company) continue;
        results.push({ ...question, matches: await nearestPassages(client, orgId, questionVectors[i]!, embedder.model) });
      }
    }
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }

  const totals = { foundInTopThree: questions.filter((q) => q.expect !== "abstain").length, abstained: questions.filter((q) => q.expect === "abstain").length };
  const show = (s: Score) => `found in top three ${s.foundInTopThree}/${totals.foundInTopThree}, abstained ${s.abstained}/${totals.abstained}`;

  console.log(`Model ${embedder.model}, threshold ${embedder.threshold}\n`);
  for (const { company, question, expect, matches } of results) {
    const kept = closeEnough(matches, embedder.threshold);
    const right = expect === "abstain" ? kept.length === 0 : kept.some((m) => isExpected(m, expect));
    const wanted = expect === "abstain" ? "abstain" : `${expect.document} line ${expect.line}`;
    console.log(`${right ? "ok  " : "MISS"} [${company}] ${question}\n       wanted ${wanted}; nearest: ${matches.map((m) => `${m.document} line ${m.line} (${m.similarity})`).join(", ")}`);
  }

  // Each row is the same search with a different cut-off, to help choose one.
  console.log("\nOther thresholds:");
  for (let t = 0.2; t < 0.81; t += 0.05) console.log(`  ${t.toFixed(2)}  ${show(score(results, t))}`);

  const result = score(results, embedder.threshold);
  console.log(`\nResult: ${show(result)}`);
  const mark = passMarks[embedder.model];
  if (!mark) {
    console.log("No pass mark for this model yet. Choose a threshold, then record these numbers under passMarks in evals/retrieval.json.");
    return true;
  }
  const passed = result.foundInTopThree >= mark.foundInTopThree && result.abstained >= mark.abstained;
  console.log(`${passed ? "PASS" : "FAIL"}: the pass mark is ${show(mark)}`);
  return passed;
}

main(process.argv[2] ?? "DEV_DATABASE_URL").then(
  (passed) => process.exit(passed ? 0 : 1),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
