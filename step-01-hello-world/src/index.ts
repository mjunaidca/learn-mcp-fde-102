import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Builds a brand-new MCP server for ONE request. The handler below calls this
// factory on every request, so no request can see another request's server.
function buildServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks you to greet, welcome or say hi to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example 'Ayesha'."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      // Text for the model to read, plus structured data that matches outputSchema.
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, optionally in a specific time zone. Use this when the user asks what time or date it is, anywhere in the world.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe(
            "An IANA time zone name such as 'Asia/Karachi' or 'America/New_York'. Leave it out for UTC.",
          ),
      }),
      outputSchema: z.object({ timezone: z.string(), time: z.string(), iso: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();
      let time: string;
      try {
        time = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A clear, recoverable error the model can act on, instead of a crash.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA time zone. Try a name like "Asia/Karachi" or "Europe/London".`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `It is ${time} (${zone}).` }],
        structuredContent: { timezone: zone, time, iso: now.toISOString() },
      };
    },
  );

  return server;
}

// Created ONCE when the Worker starts. It holds no request data, only the
// factory, so sharing it between requests is safe. It serves /mcp only.
const handler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
