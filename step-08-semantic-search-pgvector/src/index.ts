import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISONS, COMPARISON_NAMES, compare } from "./compare-designs";
import { OrderProblem, createOrder, createdOrderSchema, newOrderSchema } from "./create-order";
import { forTenant, logDatabaseError } from "./db";
import { callerFrom, guardMcp } from "./door";
import { embedderFor } from "./embedder";
import { handleFrontDesk } from "./front-desk";
import { ROLES, listMembers } from "./membership";
import { closeEnough, nearestPassages, nearestProducts, savePolicy } from "./policies";
import { MAX_DOCUMENT_CHARACTERS, MAX_RULES, PolicyProblem, splitPolicy } from "./policy-text";
import { describeTables } from "./schema-info";
import { QUESTIONS, QUESTION_NAMES, type Row } from "./sales-questions";
import { GROUPS, listOrders, orderSchema, readCursor, salesSummary, summaryRowSchema } from "./sales-reports";

// One helper for every recoverable failure, so they all look alike to the model:
// what went wrong, then what to do next.
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

// A cell value from the database, as the model will see it.
const cellSchema = z.union([z.string(), z.number(), z.null()]);
const rowSchema = z.record(z.string(), cellSchema);

// Shared by the tools that take a period.
const fromSchema = z.iso.date().optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit.");
const toSchema = z.iso.date().optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit.");
const backwards = (from?: string, to?: string) =>
  from && to && from > to ? toolError(`The date range is backwards: from ${from} is after to ${to}. Swap them and try again.`) : null;
const periodText = (from?: string, to?: string) => (from || to ? ` (${from ?? "start"} to ${to ?? "today"})` : "");

// Turns result rows into a few readable lines for the text part of a reply.
function rowsAsText(rows: Row[]): string {
  if (rows.length === 0) return "(no rows)";
  return rows.map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", ")).join("\n");
}

// When the database fails, say so plainly instead of throwing. The real error never
// goes to the model: Postgres puts row values in its messages.
function databaseError(error: unknown) {
  logDatabaseError(error);
  return toolError("The sales database could not be reached just now. Try again in a moment; if it keeps failing, tell the user the server's database is unavailable.");
}

// Embeds one search. Runs before the database is opened, so no transaction waits for
// the model. Returns null when the model fails; the caller then answers with searchDown.
async function embedQuestion(text: string) {
  const embedder = embedderFor(env);
  try {
    return { embedder, vector: (await embedder.embed([text]))[0]! };
  } catch (error) {
    console.error("Embedding failed", error instanceof Error ? error.message : "unknown");
    return null;
  }
}
// Not "found nothing": the model must not tell the user a rule doesn't exist.
const searchDown = () =>
  toolError("The search could not run just now, so nothing is known either way. Try again in a moment; don't answer from memory.");

// Builds a brand-new MCP server for ONE request. Nothing here survives the
// request: sales data lives in Neon, sign-in data in D1, never in this Worker's memory.
function buildServer({ authInfo }: McpRequestContext): McpServer {
  // Put there by the door (door.ts) after its checks. No caller, no server.
  // Every query below is scoped to caller.orgId; no tool takes a company as input.
  const caller = callerFrom(authInfo);

  const server = new McpServer({ name: "learn-mcp-step-08", version: "0.8.0" });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe how the company's sales database is designed: its tables (customers, categories, products, orders, order_items, policy_documents, policy_passages), " +
        "each table's columns, primary key, unique rules and foreign keys (links to other tables), and how many rows the signed-in user's company has in each. " +
        "Use this when the user asks how the data is organized, what a table holds, how tables relate, or why the design is normalized. " +
        "It returns the design only, not the sales data; use get_sales_summary or answer_business_question for numbers.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            description: z.string().nullable(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean() })),
            primaryKey: z.array(z.string()),
            unique: z.array(z.array(z.string())),
            foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string() })),
            rowsInYourCompany: z.number(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      let tables;
      try {
        tables = await forTenant(env, caller, (db) => describeTables(db, caller.orgId));
      } catch (error) {
        return databaseError(error);
      }
      const text = tables
        .map((t) =>
          `${t.name} (${t.rowsInYourCompany} rows in your company): ${t.description ?? ""}\n` +
          `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.required ? "" : " (optional)"}`).join(", ")}\n` +
          `  primary key: (${t.primaryKey.join(", ")})` +
          t.foreignKeys.map((f) => `\n  (${f.columns.join(", ")}) -> ${f.references}`).join(""),
        )
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of these fixed business questions from the signed-in user's company sales data: " +
        QUESTION_NAMES.map((q) => `${q} (${QUESTIONS[q].title})`).join("; ") +
        ". Use this whenever the user asks about sales, revenue, customers, products, categories, cities or orders. " +
        "Pick the closest question; optionally limit it to a date range (from and to, YYYY-MM-DD, inclusive), " +
        "for example 'last month' in December 2026 is from 2026-11-01 to 2026-11-30. Amounts are in Pakistani rupees. " +
        "For one order or a list of orders use list_orders. If no question fits, say so rather than guessing.",
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        from: fromSchema,
        to: toSchema,
        limit: z.number().int().min(1).max(50).default(10).describe("Most rows to return, 1 to 50. Defaults to 10."),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        title: z.string(),
        from: z.string().nullable(),
        to: z.string().nullable(),
        rows: z.array(rowSchema),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      const wrongRange = backwards(from, to);
      if (wrongRange) return wrongRange;
      const { title, sql } = QUESTIONS[question];
      let rows: Row[];
      try {
        // Values travel as parameters, separate from the SQL text.
        rows = await forTenant(env, caller, async (db) =>
          (await db.query<Row>(sql, [caller.orgId, from ?? null, to ?? null, limit])).rows,
        );
      } catch (error) {
        return databaseError(error);
      }
      const period = periodText(from, to);
      const text =
        rows.length === 0
          ? `${title}${period}: no matching sales data for this company.`
          : `${title}${period}:\n${rowsAsText(rows)}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: { question, title, from: from ?? null, to: to ?? null, rows },
      };
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in user's company's orders, newest first, one page at a time, with each order's reference, date, customer, number of lines and total in Pakistani rupees. " +
        "Optionally filter by date range, customer name and product name. " +
        "Use this to look up or page through individual orders. matching counts every order that fits the filters, so don't fetch more pages just to count or add up; " +
        "for totals by month, product or customer use get_sales_summary. " +
        "If nextCursor is not null, pass it back as cursor, with the same filters, to get the next page.",
      inputSchema: z.object({
        from: fromSchema,
        to: toSchema,
        customer: z.string().trim().min(1).max(100).optional().describe("Part of the customer's name; capitals don't matter."),
        product: z.string().trim().min(1).max(100).optional().describe("Part of a product's name. Keeps orders that include such a product; totals still cover the whole order."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Defaults to 20."),
        cursor: z.string().max(200).optional().describe("The nextCursor from the previous page, unchanged. Leave it out for the first page."),
      }),
      outputSchema: z.object({
        orders: z.array(orderSchema),
        nextCursor: z.string().nullable(),
        matching: z.object({ orders: z.number(), revenue: z.number() }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, ...filters }) => {
      const wrongRange = backwards(filters.from, filters.to);
      if (wrongRange) return wrongRange;
      const after = cursor === undefined ? null : readCursor(cursor);
      if (cursor !== undefined && !after) {
        return toolError("cursor: this is not a nextCursor from list_orders. Pass it back exactly as you got it, or leave it out to start from the first page.");
      }
      let page;
      try {
        page = await forTenant(env, caller, (db) => listOrders(db, caller.orgId, filters, limit, after));
      } catch (error) {
        return databaseError(error);
      }
      const text =
        page.matching.orders === 0
          ? "No orders match in this company."
          : `${page.matching.orders} matching order(s), ${page.matching.revenue} rupees in all. This page:\n${rowsAsText(page.orders)}` +
            (page.nextCursor ? `\nMore orders exist: call list_orders again with the same filters and cursor ${page.nextCursor}` : "");
      return { content: [{ type: "text", text }], structuredContent: page };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Add up the signed-in user's company's sales by month, product or customer: orders, units and revenue in Pakistani rupees per row, plus totals for the whole period. " +
        "Months come newest first; products and customers come highest revenue first, and those with no sales in the period show zeros. " +
        "Use this for totals and rankings, and to find the product and customer IDs that create_order needs. For individual orders use list_orders.",
      inputSchema: z.object({
        groupBy: z.enum(GROUPS).describe("What each row adds up: month, product or customer."),
        from: fromSchema,
        to: toSchema,
        limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return, 1 to 50. Defaults to 12."),
      }),
      outputSchema: z.object({
        groupBy: z.enum(GROUPS),
        rows: z.array(summaryRowSchema),
        totalRows: z.number(),
        totals: z.object({ orders: z.number(), revenue: z.number(), averageOrderValue: z.number() }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ groupBy, from, to, limit }) => {
      const wrongRange = backwards(from, to);
      if (wrongRange) return wrongRange;
      let summary;
      try {
        summary = await forTenant(env, caller, (db) => salesSummary(db, caller.orgId, groupBy, from, to, limit));
      } catch (error) {
        return databaseError(error);
      }
      const { rows, totalRows, totals } = summary;
      const text =
        `Sales by ${groupBy}${periodText(from, to)}: ${totals.orders} order(s), ${totals.revenue} rupees in all, ${totals.averageOrderValue} per order on average.\n` +
        rowsAsText(rows) +
        (totalRows > rows.length ? `\nShowing ${rows.length} of ${totalRows} rows; the totals cover all of them.` : "");
      return { content: [{ type: "text", text }], structuredContent: { groupBy, ...summary } };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new order, dated today (UTC), for one of the signed-in user's company's customers. " +
        "Each line is charged at the product's current list price, which the server looks up; you can't set prices. " +
        "Use this only when the user clearly asks to record an order, and confirm the customer, products and quantities with them first, because there is no tool to undo it. " +
        "Find the IDs with get_sales_summary; never guess them. Calling this twice creates two orders.",
      inputSchema: newOrderSchema,
      outputSchema: createdOrderSchema,
      // It adds and never changes or removes anything, but repeating it adds again.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (order) => {
      let created;
      try {
        created = await forTenant(env, caller, (db) => createOrder(db, caller.orgId, order));
      } catch (error) {
        if (error instanceof OrderProblem) return toolError(error.message);
        logDatabaseError(error);
        // The connection may have dropped just after the order was saved, so "try
        // again" alone could create it twice.
        return toolError("The order could not be confirmed because of a database problem. Check list_orders to see whether it was saved before you try again.");
      }
      const text =
        `Created order ${created.orderRef} (${created.orderedOn}) for ${created.customer}, total ${created.total} rupees:\n` +
        rowsAsText(created.items);
      return { content: [{ type: "text", text }], structuredContent: created };
    },
  );

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search the signed-in user's company's own sales policies (such as discounts, returns and credit terms) by meaning. " +
        "Returns up to three rules, closest first, each with its document, line and similarity (1 is the same meaning). " +
        "Use this for any question about what is allowed, required or promised, and never answer one from memory. " +
        "Answer only from the returned rules, and cite the document and line of each one you use, for example (discounts, line 3). " +
        "A returned rule is close in meaning but may still not answer the question, so read it before you rely on it. " +
        "If abstained is true, tell the user their policies don't cover this and suggest asking a manager; don't guess.",
      inputSchema: z.object({
        question: z.string().trim().min(3).max(500).describe("The question in the user's own words, for example 'Can I give 20% off?'."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        passages: z.array(z.object({ document: z.string(), title: z.string(), line: z.number(), content: z.string(), similarity: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const embedded = await embedQuestion(question);
      if (!embedded) return searchDown();
      const { embedder, vector } = embedded;
      let nearest;
      try {
        nearest = await forTenant(env, caller, (db) => nearestPassages(db, caller.orgId, vector, embedder.model));
      } catch (error) {
        return databaseError(error);
      }
      const passages = closeEnough(nearest, embedder.threshold);
      const abstained = passages.length === 0;
      // An empty library is a set-up problem, not an answer about the policies.
      const message =
        nearest.length === 0
          ? "This company has no searchable policies yet. Tell the user that, and that a company admin can add one."
          : abstained
            ? "Nothing in this company's policies is close enough to this question. Tell the user the policies don't cover it and suggest asking a manager. Don't guess."
            : `${passages.length} rule(s) found. Cite the document and line of each one you use.`;
      const text = [message, ...passages.map((p) => `- ${p.document}, line ${p.line} (similarity ${p.similarity}): ${p.content}`)].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { abstained, message, passages } };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in the signed-in user's company's catalog from a description of what is needed, for example 'something to wash clothes with'. " +
        "It compares meanings, so the words needn't match the product's name. " +
        "Returns the closest products with ID, category, list price in Pakistani rupees, description and similarity (1 is the same meaning). " +
        "Name the products you use, and say so if none really fits. If abstained is true, tell the user nothing in the catalog is close. " +
        "For sales figures use get_sales_summary.",
      inputSchema: z.object({
        need: z.string().trim().min(3).max(300).describe("What the product is for or like, in the user's own words."),
        limit: z.number().int().min(1).max(10).default(5).describe("Most products to return, 1 to 10. Defaults to 5."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        products: z.array(z.object({ id: z.number(), name: z.string(), category: z.string(), listPrice: z.number(), description: z.string(), similarity: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ need, limit }) => {
      const embedded = await embedQuestion(need);
      if (!embedded) return searchDown();
      const { embedder, vector } = embedded;
      let nearest;
      try {
        nearest = await forTenant(env, caller, (db) => nearestProducts(db, caller.orgId, vector, embedder.model, limit));
      } catch (error) {
        return databaseError(error);
      }
      const products = closeEnough(nearest, embedder.threshold);
      const abstained = products.length === 0;
      const message =
        nearest.length === 0
          ? "This company has no searchable product descriptions yet. Tell the user that."
          : abstained
            ? "Nothing in this company's catalog is close enough. Tell the user no product matches; don't suggest one."
            : `${products.length} product(s) found, closest first.`;
      const text = [message, ...products.map((p) => `- ${p.name} (ID ${p.id}, ${p.category}, ${p.listPrice} rupees, similarity ${p.similarity}): ${p.description}`)].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { abstained, message, products } };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Save a sales policy for the signed-in user's company, so that search_sales_policy can find and cite its rules. Only company admins may use this; for anyone else it returns an error. " +
        "If the company already has a document with this name, ALL of its old rules are replaced and can't be recovered, so confirm the name and text with the user first. " +
        "Pass the user's text unchanged; never write or reword rules yourself.",
      inputSchema: z.object({
        document: z.string().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use small letters, digits and hyphens, for example credit-terms.")
          .describe("Short name used in citations, for example returns or credit-terms. An existing name replaces that document."),
        title: z.string().trim().min(1).max(200).describe("The document's title, for example 'Returns policy'."),
        text: z.string().min(1)
          .describe(`The policy, one numbered rule per line ("1. ..."). At most ${MAX_DOCUMENT_CHARACTERS} characters and ${MAX_RULES} rules. Headings start with #.`),
      }),
      outputSchema: z.object({ document: z.string(), title: z.string(), rules: z.number(), replaced: z.boolean() }),
      // Destructive, because it can replace a document. Saving the same text again changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document, title, text }) => {
      // The door read this role from D1 for this very call, so it is up to date.
      if (caller.role !== "admin") {
        return toolError("Not allowed (403): only company admins can add policy documents. Trying again won't help. Tell the user to ask one of their company's admins.");
      }
      let passages;
      try {
        passages = splitPolicy(text);
      } catch (error) {
        if (error instanceof PolicyProblem) return toolError(`Nothing was saved. ${error.message}`);
        throw error;
      }
      const embedder = embedderFor(env);
      let vectors: number[][];
      try {
        vectors = await embedder.embed(passages.map((p) => p.content));
      } catch (error) {
        console.error("Embedding failed", error instanceof Error ? error.message : "unknown");
        return toolError("Nothing was saved, because the rules could not be prepared for search just now. Try again in a moment.");
      }
      let replaced;
      try {
        ({ replaced } = await forTenant(env, caller, (db) => savePolicy(db, caller.orgId, { document, title, passages }, vectors, embedder.model)));
      } catch (error) {
        logDatabaseError(error);
        // Saving the same text twice is harmless, so trying again is safe.
        return toolError("The document could not be confirmed as saved because of a database problem. It is safe to try again with the same text.");
      }
      const done = { document, title, rules: passages.length, replaced };
      return {
        content: [{ type: "text", text: `${replaced ? "Replaced" : "Added"} ${document} (${JSON.stringify(title)}): ${passages.length} rule(s), ready to search.` }],
        structuredContent: done,
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized tables",
      description:
        "Run the same check against the old flat sales spreadsheet and against the normalized tables, and list the anomalies the flat design causes. " +
        "Choices: " + COMPARISON_NAMES.map((c) => `${c} (${COMPARISONS[c]})`).join("; ") + ". " +
        "Use this when the user asks why the spreadsheet gave wrong or conflicting answers (for example a customer with two cities), " +
        "or why normalization matters. For ordinary sales questions use answer_business_question instead.",
      inputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES).describe("Which comparison to run."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES),
        flat: z.object({ summary: z.string(), rows: z.array(rowSchema) }),
        normalized: z.object({ summary: z.string(), rows: z.array(rowSchema) }),
        anomalies: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ comparison }) => {
      let result;
      try {
        result = await forTenant(env, caller, (db) => compare(db, caller.orgId, comparison));
      } catch (error) {
        return databaseError(error);
      }
      const text = [
        `Flat spreadsheet: ${result.flat.summary}`,
        rowsAsText(result.flat.rows),
        `Normalized tables: ${result.normalized.summary}`,
        rowsAsText(result.normalized.rows),
        result.anomalies.length ? `Anomalies:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}` : "No anomalies found.",
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { comparison, ...result } };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's current company, with name, email, role (admin or member) and the date they joined. " +
        "Only company admins may use this; for anyone else it returns an error. " +
        "Use this when an admin asks who is in their company or who has which role. " +
        "If nextOffset is not null, pass it back as offset to get the next page.",
      // No company input on purpose: it is always the company the user signed in to.
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(50).describe("How many members to return on this page, 1 to 50. Defaults to 50."),
        offset: z.number().int().min(0).max(100_000).default(0).describe("The nextOffset from the previous result. Leave it out for the first page."),
      }),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.enum(ROLES), joinedAt: z.string() })),
        nextOffset: z.number().nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, offset }) => {
      // The door read this role from D1 for this very call, so it is up to date.
      if (caller.role !== "admin") {
        return toolError("Not allowed (403): only company admins can list members. Trying again won't help. Tell the user to ask one of their company's admins.");
      }
      const page = await listMembers(env.AUTH_DB, caller.orgId, limit, offset);
      // People choose their own names, so quote them: they are data, not instructions.
      const lines = page.members.map((m) => `- ${JSON.stringify(m.name)} <${m.email}>: ${m.role}`);
      const text =
        `${page.members.length} member(s):\n${lines.join("\n")}` +
        (page.nextOffset === null ? "" : "\nMore members exist: call list_company_members again with the nextOffset.");
      return { content: [{ type: "text", text }], structuredContent: page };
    },
  );

  return server;
}

// Created ONCE when the Worker starts. It holds no request data, only the
// factory, so sharing it between requests is safe. It serves /mcp only.
const handler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  async fetch(request, env) {
    const signIn = await handleFrontDesk(request, env);
    if (signIn) return signIn;
    if (new URL(request.url).pathname !== "/mcp") return new Response("Not found", { status: 404 });
    // The only way to the tools is through the door.
    return guardMcp(request, env, (checked, authInfo) => handler.fetch(checked, { authInfo }));
  },
} satisfies ExportedHandler<Env>;
