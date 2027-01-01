import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { Db } from "../src/db";
import { copyDemo } from "../src/demo-copy";
import { testEmbedder } from "../src/embeddings";
import { type PolicyDocument, embedProducts, savePolicy } from "../src/policies";
import { claimsOf, connect, postMcp, readReply, registerApp } from "./helpers";

export type Reply = {
  result?: {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: Record<string, any>; // loose on purpose: each test checks the fields it needs
    tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[];
  };
  error?: { message: string };
};

export type Company = { token: string; orgId: string };

export async function newCompany(): Promise<Company> {
  const { tokens } = await connect(await registerApp());
  const { org_id: orgId } = claimsOf(tokens.access_token) as { org_id: string };
  return { token: tokens.access_token, orgId };
}

export const call = async (token: string, name: string, args: object = {}) =>
  readReply<Reply>(await postMcp(token, "tools/call", { name, arguments: args }));

// One transaction on any connection, to set up data or to try things the server
// never does. The server's own way in is forTenant.
async function transaction<T>(connectionString: string, work: (db: Db) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } finally {
    await client.end();
  }
}

export const OWNER_URL = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;

export const asOwner = <T>(work: (db: Db) => Promise<T>) => transaction(OWNER_URL, work);
// The connector role with no company set: what a query outside forTenant gets.
export const asConnectorWithoutCompany = <T>(work: (db: Db) => Promise<T>) => transaction(env.HYPERDRIVE.connectionString, work);

export const ownerSql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  asOwner(async (db) => (await db.query<T>(text, params)).rows);

// Gives a test company its own copy of the demo sales data, as `npm run db:seed` does.
export const seed = (orgId: string) => asOwner((db) => copyDemo(db, orgId));

// Gives a test company policies, and embeds its products, as `npm run embed` does.
export const seedSearch = (orgId: string, documents: PolicyDocument[]) =>
  asOwner(async (db) => {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const document of documents) {
      await savePolicy(db, orgId, document, await testEmbedder.embed(document.passages.map((p) => p.content)), testEmbedder.model);
    }
    await embedProducts(db, orgId, testEmbedder);
  });

// The code Postgres gives a refusal, for example 42501 for "not allowed".
export const errorCode = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "it was allowed",
    (error: { code?: string }) => error.code ?? String(error),
  );
export const NOT_ALLOWED = "42501";
