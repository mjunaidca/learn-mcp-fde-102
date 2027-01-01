// Loads one company's policies, and embeds them and its product descriptions.
//
//   npm run embed -- karachi-wholesale <company-id>                    -> the step-08 branch
//   npm run embed -- lahore-retail <company-id> DEV_DATABASE_URL       -> the dev branch
//
// The first word is a folder in policies/. Running it again replaces those documents.
// Copy the sales data in first (npm run db:seed), or there are no products to embed.
import pg from "pg";
import { embedProducts, savePolicy } from "../src/policies.ts";
import { devVar } from "./dev-vars.ts";
import { scriptEmbedder } from "./embedder.ts";
import { readPolicies } from "./policy-files.ts";

async function main(folder: string, orgId: string, variable: string): Promise<void> {
  const embedder = scriptEmbedder();
  // Embed the policies before opening the transaction, to keep it short.
  const documents = readPolicies(folder);
  const vectors = await Promise.all(documents.map((d) => embedder.embed(d.passages.map((p) => p.content))));

  const client = new pg.Client({ connectionString: devVar(variable) });
  client.on("error", (error) => console.error(`database connection error: ${error.message}`));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const [i, document] of documents.entries()) {
      const { replaced } = await savePolicy(client, orgId, document, vectors[i]!, embedder.model);
      console.log(`${replaced ? "replaced" : "added"} ${document.document}: ${document.passages.length} rules`);
    }
    console.log(`embedded ${await embedProducts(client, orgId, embedder)} product descriptions with ${embedder.model}`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

const [folder, orgId, variable = "DATABASE_URL"] = process.argv.slice(2);
if (!folder || !orgId || !/^[A-Za-z0-9_-]+$/.test(orgId)) {
  console.error("Usage: npm run embed -- <folder in policies/> <company-id> [DEV_DATABASE_URL]");
  process.exit(1);
}
main(folder, orgId, variable).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
