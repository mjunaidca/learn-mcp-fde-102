import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { testEmbedder } from "../src/embeddings";
import { nearestPassages } from "../src/policies";
import { claimsOf } from "./helpers";
import { type Company, call, newCompany, ownerSql } from "./sales-helpers";
import { BETA_MARK, ONLY_BETA_ANSWERS, twoCompanies } from "./two-companies";

let alpha: Company, beta: Company, empty: Company;
beforeAll(async () => {
  ({ alpha, beta, empty } = await twoCompanies());
});

const search = async (company: Company, question: string) =>
  (await call(company.token, "search_sales_policy", { question })).result!.structuredContent!;
const rulesOf = (company: Company) =>
  ownerSql("SELECT document_id, line, content FROM policy_passages WHERE org_id = $1 ORDER BY 1, 2", [company.orgId]);

describe("search_sales_policy", () => {
  it("returns the nearest rule first, with its document and line", async () => {
    const { abstained, passages } = await search(alpha, "How much discount can I give without asking?");
    expect(abstained).toBe(false);
    expect(passages[0]).toMatchObject({ document: "discounts", title: "Discount policy", line: 3 });
    expect(passages[0].similarity).toBeGreaterThanOrEqual(passages.at(-1).similarity);
  });

  it("gives each company its own rule for the same question", async () => {
    const question = "How much discount can I give without asking?";
    expect((await search(alpha, question)).passages[0].content).not.toContain(BETA_MARK);
    expect((await search(beta, question)).passages[0].content).toContain(BETA_MARK);
  });

  it("abstains when only another company's policies have the answer", async () => {
    expect(await search(beta, ONLY_BETA_ANSWERS)).toMatchObject({ abstained: false, passages: [{ document: "beta-leave" }] });
    const mine = await search(alpha, ONLY_BETA_ANSWERS);
    expect(mine).toMatchObject({ abstained: true, passages: [] });
    expect(mine.message).toContain("don't cover");
  });

  it("says there are no policies, rather than that they don't cover it, when there are none", async () => {
    const none = await search(empty, "How much discount can I give?");
    expect(none).toMatchObject({ abstained: true, passages: [] });
    expect(none.message).toContain("no searchable policies");
  });

  it("never compares numbers made by another model", async () => {
    const [vector] = await testEmbedder.embed(["discount"]);
    const nearest = (model: string) => forTenant(env, alpha, (db) => nearestPassages(db, alpha.orgId, vector!, model));
    expect(await nearest(testEmbedder.model)).toHaveLength(2);
    expect(await nearest("another-model")).toEqual([]);
  });

  it("ignores a company slipped in with the tool's input", async () => {
    const reply = await call(alpha.token, "search_sales_policy", { question: ONLY_BETA_ANSWERS, orgId: beta.orgId });
    expect(JSON.stringify(reply)).not.toContain(BETA_MARK);
  });
});

describe("find_products", () => {
  it("finds a product by what it is for", async () => {
    const { products } = (await call(alpha.token, "find_products", { need: "powder for washing my shirts" })).result!.structuredContent!;
    expect(products[0]).toMatchObject({ name: "Laundry Powder 2kg", category: "Household", listPrice: 1050 });
  });

  it("abstains when nothing in the catalog is close", async () => {
    const found = (await call(alpha.token, "find_products", { need: "replacement tyre valve" })).result!.structuredContent!;
    expect(found).toMatchObject({ abstained: true, products: [] });
  });
});

describe("add_policy_document", () => {
  const add = (company: Company, text: string, document = "discounts") =>
    call(company.token, "add_policy_document", { document, title: "Discounts", text });

  it("adds a document that can be searched at once, then replaces every old rule", async () => {
    const company = await newCompany();
    expect((await add(company, "1. Staff may give 5% off.\n2. Ask the owner for more.")).result!.structuredContent).toEqual(
      { document: "discounts", title: "Discounts", rules: 2, replaced: false });
    expect((await search(company, "staff discount")).passages[0]).toMatchObject({ document: "discounts", line: 1 });

    expect((await add(company, "# New\n1. Staff may give 8% off.")).result!.structuredContent).toMatchObject({ rules: 1, replaced: true });
    expect(await rulesOf(company)).toEqual([{ document_id: "discounts", line: 2, content: "Staff may give 8% off." }]);
  });

  it("leaves another company's document of the same name alone", async () => {
    const before = await rulesOf(beta);
    const company = await newCompany();
    await add(company, "1. Mine.");
    expect(await rulesOf(beta)).toEqual(before);
  });

  it("refuses a member, on the first call after a demotion, and saves nothing", async () => {
    const company = await newCompany();
    const { sub } = claimsOf(company.token) as { sub: string };
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ?').bind("member", sub).run();
    const reply = await add(company, "1. A rule.");
    expect(reply.result!.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain("403");
    expect(await rulesOf(company)).toEqual([]);
  });

  it("keeps the old version when the new one is too large", async () => {
    const company = await newCompany();
    await add(company, "1. The old rule.");
    const reply = await add(company, "1. A rule.\n".repeat(5000));
    expect(reply.result!.isError).toBe(true);
    expect(reply.result!.content[0]!.text).toContain("too large");
    expect(await rulesOf(company)).toHaveLength(1);
  });
});
