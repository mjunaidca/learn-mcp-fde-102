import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC request to /mcp, the way an MCP client would.
async function callTool(id: number, name: string, args: Record<string, unknown>) {
  const response = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(response.status).toBe(200);
  const body = await response.text();
  // The reply may come as plain JSON or as one server-sent event ("data: {...}").
  const json = body.trimStart().startsWith("{")
    ? body
    : body.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as {
    id: number;
    result: { isError?: boolean; structuredContent?: Record<string, string> };
  };
}

describe("step 01 server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Learner ${i + 1}`);
    // Promise.all fires all 20 requests at once, so any shared state would show up as a mix-up.
    const replies = await Promise.all(names.map((name, i) => callTool(i + 1, "greet", { name })));
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent?.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`,
      );
    });
  });

  it("returns a recoverable error for an unknown time zone", async () => {
    const reply = await callTool(99, "get_time", { timezone: "Mars/Base" });
    expect(reply.result.isError).toBe(true);
  });
});
