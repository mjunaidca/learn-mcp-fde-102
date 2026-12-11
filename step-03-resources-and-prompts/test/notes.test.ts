import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

type ToolReply = {
  id: number;
  result?: {
    isError?: boolean;
    content: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    tools?: { name: string; annotations?: Record<string, boolean> }[];
  };
  error?: { code: number; message: string };
};

let nextId = 1;

// Sends one JSON-RPC request to /mcp, the way an MCP client would.
async function rpc(method: string, params: Record<string, unknown>): Promise<ToolReply> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  expect(response.status).toBe(200);
  const body = await response.text();
  // The reply may come as plain JSON or as one server-sent event ("data: {...}").
  const json = body.trimStart().startsWith("{")
    ? body
    : body.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as ToolReply;
}

const callTool = (name: string, args: Record<string, unknown>) => rpc("tools/call", { name, arguments: args });

async function createNote(customer: string) {
  const reply = await callTool("create_note", { customer, kind: "call", text: `Called ${customer}.` });
  expect(reply.result?.isError).toBeFalsy();
  return reply.result!.structuredContent!.id as string;
}

describe("step 02 notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool("create_note", {
      customer: "Karachi Foods",
      kind: "call",
      text: "Called Ali, wants a price list on Friday.",
      followUpOn: "2026-12-11",
    });
    const id = created.result!.structuredContent!.id as string;
    expect(id).toMatch(/^n-[0-9a-z]{12}-[0-9a-f]{8}$/);

    const read = await callTool("get_note", { id });
    expect(read.result!.structuredContent).toMatchObject({
      id, customer: "Karachi Foods", kind: "call", followUpOn: "2026-12-11",
    });
    // The note text comes back fenced and labelled as data, not instructions.
    expect(read.result!.content[0]!.text).toContain("not instructions");

    const listed = await callTool("list_notes", {});
    const notes = listed.result!.structuredContent!.notes as { id: string; text?: string }[];
    expect(notes.some((n) => n.id === id)).toBe(true);
    // Summaries only: list_notes never sends the full text.
    expect(notes.every((n) => n.text === undefined)).toBe(true);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result!.structuredContent).toEqual({ id, deleted: true });
    const again = await callTool("get_note", { id });
    expect(again.result!.isError).toBe(true);
  });

  it("pages through every note with a cursor, never more than the limit", async () => {
    const ids = [
      await createNote("Alpha Traders"),
      await createNote("Beta Mart"),
      await createNote("Gamma Stores"),
    ];
    // Follow nextCursor until it is null, the way the model is told to.
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const reply = await callTool("list_notes", cursor ? { limit: 2, cursor } : { limit: 2 });
      const page = reply.result!.structuredContent as { notes: { id: string }[]; nextCursor: string | null };
      expect(page.notes.length).toBeLessThanOrEqual(2);
      seen.push(...page.notes.map((n) => n.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    for (const id of ids) expect(seen.filter((s) => s === id)).toHaveLength(1);
  });

  it("returns recoverable errors for a missing note", async () => {
    const missing = "n-000000000000-00000000";
    for (const tool of ["get_note", "delete_note"]) {
      const reply = await callTool(tool, { id: missing });
      expect(reply.result!.isError).toBe(true);
      expect(reply.result!.content[0]!.text).toContain("list_notes");
    }
  });

  it("rejects bad input before it reaches KV", async () => {
    const badKind = await callTool("create_note", { customer: "Karachi Foods", kind: "phone call", text: "Hi" });
    const badId = await callTool("get_note", { id: "latest" });
    // The SDK checks the Zod schema first and returns an error result that names
    // the bad field, so the model can correct its call and try again.
    expect(badKind.result!.isError).toBe(true);
    expect(badKind.result!.content[0]!.text).toContain("kind");
    expect(badId.result!.isError).toBe(true);
    expect(badId.result!.content[0]!.text).toContain("list_notes");
  });

  it("annotates read tools as read-only and delete_note as destructive", async () => {
    const reply = await rpc("tools/list", {});
    const byName = Object.fromEntries(reply.result!.tools!.map((t) => [t.name, t.annotations]));
    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    expect(byName.list_notes?.readOnlyHint).toBe(true);
    expect(byName.get_note?.readOnlyHint).toBe(true);
    expect(byName.create_note).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });
});
