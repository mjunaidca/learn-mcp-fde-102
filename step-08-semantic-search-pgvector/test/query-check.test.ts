import { env, withEnv } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import worker from "../src/index";
import { mcpRequest, readReply } from "./helpers";
import { type Company, OWNER_URL, type Reply, call, ownerSql } from "./sales-helpers";
import { BETA_MARK, ONLY_BETA_HAS, READS, twoCompanies } from "./two-companies";

// A check of the queries themselves. Row-level security hides other companies' rows
// even from a query that forgot its org_id filter, so the data matrix can't see that
// mistake. Here the same tools run as the database owner, which on Neon skips every
// policy. Now only the queries' own filters keep the companies apart.

let alpha: Company, beta: Company;
beforeAll(async () => {
  ({ alpha, beta } = await twoCompanies());
});

// Swaps the HYPERDRIVE binding for the owner's connection, and counts how often the
// server really used it. If the swap ever stopped reaching the tools, every test here
// would pass while checking nothing, so that count must not stay at zero.
async function withoutPolicies<T>(work: () => Promise<T>): Promise<{ result: T; connections: number }> {
  let connections = 0;
  const HYPERDRIVE = {
    get connectionString() {
      connections++;
      return OWNER_URL;
    },
  };
  const result = (await withEnv({ ...env, HYPERDRIVE }, work)) as T;
  return { result, connections };
}

// Calls the Worker's own fetch, because a swapped binding doesn't reach SELF.fetch.
async function callBare(token: string, tool: string, args: object): Promise<Reply> {
  const { result, connections } = await withoutPolicies(async () =>
    readReply<Reply>(await worker.fetch(mcpRequest(token, "tools/call", { name: tool, arguments: args }) as Parameters<typeof worker.fetch>[0], env)));
  // Members live in D1, so that one tool never opens the sales database.
  expect(connections, "connections opened as the owner").toBe(tool === "list_company_members" ? 0 : 1);
  return result;
}

describe("with row-level security out of the way", () => {
  it("really is out of the way (or the tests below would prove nothing)", async () => {
    const { result } = await withoutPolicies(() =>
      forTenant(env, alpha, (db) => db.query<{ n: number }>("SELECT count(DISTINCT org_id)::int AS n FROM orders")));
    expect(result.rows[0]!.n).toBeGreaterThan(1);
  });

  it.each(READS)("%s %j still answers exactly the same", async (tool, args) => {
    const protectedReply = await call(alpha.token, tool, args);
    const bareReply = await callBare(alpha.token, tool, args);
    expect(bareReply.result!.isError).toBeFalsy();
    expect(bareReply.result).toEqual(protectedReply.result);
  });

  it("create_order still refuses Beta's IDs, and uses Alpha's own rows", async () => {
    const order = (customerId: number, productId: number) =>
      callBare(alpha.token, "create_order", { customerId, items: [{ productId, quantity: 1 }] });
    expect((await order(ONLY_BETA_HAS, 1)).result!.content[0]!.text).toContain("there is no customer");
    expect((await order(1, ONLY_BETA_HAS)).result!.content[0]!.text).toContain("there is no product");

    const created = await order(1, 1);
    expect(created.result!.structuredContent!.items).toHaveLength(1);
    expect(JSON.stringify(created)).not.toContain(BETA_MARK);
    expect(await ownerSql("SELECT org_id FROM orders WHERE order_ref = $1", [created.result!.structuredContent!.orderRef])).toEqual([{ org_id: alpha.orgId }]);
    expect(beta.orgId).not.toBe(alpha.orgId);
  });
});
