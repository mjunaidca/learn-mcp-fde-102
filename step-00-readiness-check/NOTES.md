# Step 00: Readiness check notes

Done When I have passed all 7 checks and documented them here.

## Tool versions (macOS, 4 Dec 2026)

| Tool | Version | OK? |
| --- | --- | --- |
| node | v24.18.0 | **Not yet**: needs 24.22.1 or later before Step 01 (`nvm install 24 && nvm alias default 24`) |
| npm | 11.16.0 | Yes |
| git | 2.50.1 (Apple Git-155) | Yes |
| wrangler (`npx wrangler --version`) | 4.171.0 | Yes |

Clone: `~/Documents/GitHub/learn-mcp-fde-102`, `origin` = my fork, `upstream` = panaversity/learn-mcp.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending: passes when this file is committed, tagged `step-00-done` and pushed in GitHub Desktop | — |
| 2. The terminal | Yes | — |
| 3. Reading TypeScript | Not yet (skipped; async/await and zod `safeParse` explained in the thread) | To read: 14.4 "What is a schema?", 14.8 "What does await do?" |
| 4. HTTP, JSON and APIs | Yes (Bearer header explained: it proves who the client is) | — |
| 5. SQL basics | Yes | — |
| 6. Keeping secrets safe | Yes, on second try (`.dev.vars` locally, `wrangler secret put` in production, rotate a leaked key first) | Explained in the thread |
| 7. Working with Claude in a Claude project | Mostly: project, instructions, plan-first and permission checks done; trying the `build-mcp-server` skill still to do | — |

## Open items before Step 01

- [ ] Upgrade Node to 24.22.1 or later
- [ ] Retake check 3 after reading 14.4 and 14.8
- [ ] Try the `build-mcp-server` skill (check 7)

## Reflection (in my own words)

- What I learned: I have learned to read typescript, call apis and terminal commands
- What was hard and how I got past it: Yes teminal command and typescript was tough
- What I will learn next on my own: I will read typescript lessons by 5 th decemeber and start step
