import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISONS, COMPARISON_NAMES, compare } from "./compare-designs";
import { withDb } from "./db";
import { callerFrom, guardMcp } from "./door";
import { handleFrontDesk } from "./front-desk";
import { ROLES, listMembers } from "./membership";
import { describeTables } from "./schema-info";
import { QUESTIONS, QUESTION_NAMES, type Row } from "./sales-questions";

// One helper for every recoverable failure, so they all look alike to the model:
// what went wrong, then what to do next.
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

// A cell value from the database, as the model will see it.
const cellSchema = z.union([z.string(), z.number(), z.null()]);
const rowSchema = z.record(z.string(), cellSchema);

// Turns result rows into a few readable lines for the text part of a reply.
function rowsAsText(rows: Row[]): string {
  if (rows.length === 0) return "(no rows)";
  return rows.map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", ")).join("\n");
}

// When the database can't be reached, say so plainly instead of throwing.
function databaseError(error: unknown) {
  console.error("Database query failed:", error);
  return toolError("The sales database could not be reached just now. Try again in a moment; if it keeps failing, tell the user the server's database is unavailable.");
}

// Builds a brand-new MCP server for ONE request. Nothing here survives the
// request: sales data lives in Neon, sign-in data in D1, never in this Worker's memory.
function buildServer({ authInfo }: McpRequestContext): McpServer {
  // Put there by the door (door.ts) after its checks. No caller, no server.
  // Every query below is scoped to caller.orgId; no tool takes a company as input.
  const caller = callerFrom(authInfo);

  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe how the company's sales database is designed: its tables (customers, categories, products, orders, order_items), " +
        "each table's columns, primary key, unique rules and foreign keys (links to other tables), and how many rows the signed-in user's company has in each. " +
        "Use this when the user asks how the data is organized, what a table holds, how tables relate, or why the design is normalized. " +
        "It returns the design only, not the sales data; use answer_business_question for numbers.",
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
        tables = await withDb(env.DATABASE_URL, (db) => describeTables(db, caller.orgId));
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
        "If no question fits, say so rather than guessing.",
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        from: z.iso.date().optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
        to: z.iso.date().optional().describe("Last day to include, YYYY-MM-DD. Leave out for no end limit."),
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
      if (from && to && from > to) {
        return toolError(`The date range is backwards: from ${from} is after to ${to}. Swap them and try again.`);
      }
      const { title, sql } = QUESTIONS[question];
      let rows: Row[];
      try {
        // Values travel as parameters, separate from the SQL text.
        rows = await withDb(env.DATABASE_URL, async (db) =>
          (await db.query<Row>(sql, [caller.orgId, from ?? null, to ?? null, limit])).rows,
        );
      } catch (error) {
        return databaseError(error);
      }
      const period = from || to ? ` (${from ?? "start"} to ${to ?? "today"})` : "";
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
        result = await withDb(env.DATABASE_URL, (db) => compare(db, caller.orgId, comparison));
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
