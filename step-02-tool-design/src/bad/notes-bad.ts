import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ A DELIBERATELY BAD tool, kept only for the comparison in
// tool-design-comparison.md. It is never registered, so the deployed server
// does not offer it. Compare it with the four notes tools in ../index.ts.

const memory = new Map<string, string>(); // Bad: lost whenever another copy of the Worker answers

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    "notes", // Bad: a vague noun. Which notes? Read them, write them, delete them?
    {
      // Bad: no description, so the model must guess when and how to call it.
      inputSchema: z.object({
        action: z.string(), // Bad: free text, so "remove", "Delete" and "nuke" all reach the code
        data: z.string().optional(), // Bad: one blob for every action, no limits, no meaning
      }),
      // Bad: no annotations, so the host cannot tell a harmless read from a delete.
    },
    async ({ action, data }) => {
      if (action === "add") {
        memory.set(String(memory.size + 1), data ?? "");
        return { content: [{ type: "text", text: "ok" }] }; // Bad: no ID, nothing structured
      }
      if (action === "get") {
        return { content: [{ type: "text", text: memory.get(data ?? "") ?? "ERR_404" }] }; // Bad: an unexplained code
      }
      if (action === "delete") {
        memory.delete(data ?? "");
        return { content: [{ type: "text", text: "ok" }] }; // Bad: "ok" even if nothing was there
      }
      throw new Error("bad action"); // Bad: an opaque failure with no hint of what to send instead
    },
  );
}
