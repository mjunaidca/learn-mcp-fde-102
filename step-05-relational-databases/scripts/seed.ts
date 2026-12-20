// Copies the demo company's sales data into YOUR company, so your signed-in
// account sees it in Claude and ChatGPT.
//
//   npm run db:seed -- <your-company-id>
//
// Your company ID is the org_id your sign-in uses (list_company_members works,
// or ask Claude to read it from the D1 "organization" table). Running it twice
// is safe: rows that already exist are skipped.
import pg from "pg";
import { COPY_DEMO_SQL } from "../src/demo-copy.ts";
import { devVar } from "./dev-vars.ts";


export async function seedCompany(connectionString: string, orgId: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error(`database connection error: ${error.message}`));
  await client.connect();
  try {
    // All or nothing: a half-copied company would give wrong answers.
    await client.query("BEGIN");
    for (const sql of COPY_DEMO_SQL) await client.query(sql, [orgId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const orgId = process.argv[2];
  if (!orgId || !/^[A-Za-z0-9_-]+$/.test(orgId) || orgId === "demo") {
    console.error("Usage: npm run db:seed -- <your-company-id>");
    process.exit(1);
  }
  seedCompany(devVar("DATABASE_URL"), orgId)
    .then(() => console.log(`copied the demo sales data into company ${orgId}`))
    .catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
}
