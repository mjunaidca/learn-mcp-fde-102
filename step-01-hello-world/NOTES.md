# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.mr-junaid-ca.workers.dev/mcp

## What this server does

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet` takes a `name` and returns a greeting.
- `get_time` takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time. An unknown time zone returns a clear error instead of crashing.

`src/index.ts` creates the `createMcpHandler` once, and its factory builds a fresh `McpServer` for every request, so nothing is shared between requests.

## Run, test and deploy

Run these inside `step-01-hello-world/` (Node 24.22.1 or later):

```
npm install
npm run typecheck   # wrangler types && tsc (type-check only)
npm test            # Vitest in the Workers runtime: 20 concurrent greet calls + bad time zone
npm run dev         # local server at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # Transport: Streamable HTTP, URL: http://localhost:8787/mcp
npx wrangler login
npm run deploy      # publishes the Worker learn-mcp-step-01
```

## Evidence

- `inspector.png`: both tools listed in the MCP Inspector against the local server
- `claude.png`: Claude calling `greet` and `get_time` through the custom connector
- `chatgpt.png`: ChatGPT calling `greet` through the custom MCP server

## Practice questions

Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C (10 of 10 correct)

## Reflection

- What I learned: how to build mcp servers, deploy them on cloudflare workers, concept of stateless and the impact of description of a tool to how claude picks to a tool
- What was hard and how I got past it: Most difficult part was reading code, using mcp inspector and cloud concept
- What I will learn next on my own: I will try to add athird tool and retest in claude and chatgpt
