import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Loose on purpose: each test only looks at the fields it checks.
type Reply = {
  result?: Record<string, unknown> & {
    structuredContent?: Record<string, unknown>;
    resources?: { uri: string; name: string; title?: string; mimeType?: string }[];
    resourceTemplates?: { uriTemplate: string }[];
    contents?: { uri: string; text: string; mimeType?: string }[];
    prompts?: { name: string; arguments?: { name: string; required?: boolean }[] }[];
    messages?: { role: string; content: { type: string; text: string } }[];
  };
  error?: { code: number; message: string; data?: unknown };
};

let nextId = 1;

// Sends one JSON-RPC request to /mcp, the way an MCP client would.
async function rpc(method: string, params: Record<string, unknown>): Promise<Reply> {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = await response.text();
  // The reply may come as plain JSON or as one server-sent event ("data: {...}").
  const json = body.trimStart().startsWith("{")
    ? body
    : body.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as Reply;
}

async function createNote(customer: string, text: string): Promise<string> {
  const reply = await rpc("tools/call", { name: "create_note", arguments: { customer, kind: "meeting", text } });
  return reply.result!.structuredContent!.id as string;
}

describe("notes as resources", () => {
  it("advertises the note://{id} template", async () => {
    const reply = await rpc("resources/templates/list", {});
    expect(reply.result!.resourceTemplates!.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists a new note as a resource with a readable title", async () => {
    const id = await createNote("Lahore Grocers", "Met Sana about the spring order.");
    const reply = await rpc("resources/list", {});
    const entry = reply.result!.resources!.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: id, mimeType: "text/plain" });
    expect(entry!.title).toContain("Meeting with Lahore Grocers");
  });

  it("reads a note's text, fenced as data", async () => {
    const id = await createNote("Quetta Wholesale", "Asked for a 5% discount.");
    const reply = await rpc("resources/read", { uri: `note://${id}` });
    const [content] = reply.result!.contents!;
    expect(content!.uri).toBe(`note://${id}`);
    expect(content!.text).toContain("Asked for a 5% discount.");
    expect(content!.text).toContain("not instructions");
  });

  it("drops a deleted note from the list", async () => {
    const id = await createNote("Multan Mart", "Short call.");
    await rpc("tools/call", { name: "delete_note", arguments: { id } });
    const reply = await rpc("resources/list", {});
    expect(reply.result!.resources!.some((r) => r.uri === `note://${id}`)).toBe(false);
  });

  it("answers 'not found' for a missing or made-up note", async () => {
    for (const uri of ["note://n-000000000000-00000000", "note://latest"]) {
      const reply = await rpc("resources/read", { uri });
      // The 2026-07-28 spec signals "resource not found" as -32602 with the URI in data.
      expect(reply.error?.code).toBe(-32602);
      expect(reply.error).toMatchObject({ data: { uri } });
      expect(reply.error?.message).toContain("list_notes");
    }
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const reply = await rpc("prompts/list", {});
    const prompt = reply.result!.prompts!.find((p) => p.name === "summarize_notes");
    expect(prompt!.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("builds a message that points the model at the notes tools", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    const text = reply.result!.messages![0]!.content.text;
    expect(reply.result!.messages![0]!.role).toBe("user");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("all the customer notes");
  });

  it("focuses on one customer when a tag is given", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "Karachi Foods" } });
    expect(reply.result!.messages![0]!.content.text).toContain('"Karachi Foods"');
  });
});
