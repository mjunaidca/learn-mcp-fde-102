# Step 08 notes

Live MCP URL: (not deployed yet)

## Built on step 06, not step 07

The README starts this step from step 07. Step 07 isn't built yet, so this code is a copy of step 06 (taken 25 December 2026, before step 06 was deployed). That leaves these gaps until step 07 is added:

- One shared database only: no tenant router and no dedicated database for an enterprise company.
- No company settings, `list_my_companies`, `invite_member` or `remove_member`.
- No `test/tenancy/` suite. The step 06 isolation tests (data matrix and query check) were extended to cover the new tables and tools.

What step 06 already does: the company comes only from the token, and membership and role are read again on every request.

## How a search works

1. The question goes to the embeddings model, which returns 1,024 numbers. This happens before the database is opened.
2. `forTenant` starts a transaction with the company set, and Postgres returns that company's three nearest rules.
3. Rules below the threshold are dropped. If none is left, the tool abstains.
4. What remains is returned with its document and line, so a person can check it.

- **The line is the line in the file**, not the rule's number: rule 1 is on line 3, after the title and a blank line.
- **Each row stores its model's name.** Numbers from two models can't be compared, so a search reads only rows made by the model it is using.
- **"No policies yet" and "not covered" are different answers.** So is "the search failed": the model must not turn a failure into "there is no such rule".

## Isolation: which guard catches which bug

Each bug was planted alone in a scratch copy, and the tests were run.

| Bug | Data matrix | Query check | Policy test |
| --- | --- | --- | --- |
| The search query has no `org_id` filter | Missed (row-level security covers for it) | **Caught** | - |
| The passages policy lets every company read (`USING (true)`) | **Caught** | - | **Caught** |

In the test data, Beta's rules have the same embeddings as Alpha's, and Beta alone has a perfect answer to one question. Alpha must abstain on it.

## Measuring retrieval

| Embedder | Threshold | Found in top three | Abstained |
| --- | --- | --- | --- |
| Test embedder (word matching, used in CI) | 0.30 | 10 of 10 | 2 of 2 |
| `bge-m3` (the real model, 1 January 2027) | 0.50 | 10 of 10 | 2 of 2 |

- **The test embedder's score says nothing about real quality.** Its word list was extended until it passed these questions. Its job is to notice when the wiring breaks: shifting one policy file by a line made the check fail with 8 of 10.
- **Why 0.50 for `bge-m3`:** the highest score on a question it should abstain on was 0.463, and the lowest score of a right answer was 0.562. The threshold sits between them. It is only 12 questions, two of them abstain questions, so measure again as policies are added.
- **How it was measured:** with exact cosine ranking in a temporary script, outside the database. `npm run eval:retrieval` on Neon is still to do.
- **Hybrid search: left out.** Searching for three exact product names put the right product first each time. Three made-up product codes (such as `BR-5KG`) all scored below the threshold, and two of them had the wrong product first. The demo data has no codes, so nothing needs hybrid search yet. If a client's products have codes, match those exactly, beside the search by meaning.

## Indexes and cost

Measured on Postgres 16 with pgvector 0.8.1, with made-up vectors: 20 companies with 500 passages each.

- **At this size Postgres ignores the HNSW index.** It finds the company's 500 rows by primary key and compares them all, in about 4 ms. That is exact.
- **When forced to use the index**, asking for 50 passages returned only 1, because the index first picks near rows from every company and the filter then drops the others. With `hnsw.iterative_scan` on, it returned all 50. The searches set this for each transaction.
- **Storage:** about 5 MB of table and 8 MB of index per thousand passages.
- **Workers AI:** at about 30 tokens a rule, a thousand passages is about 30,000 tokens, or 32 of the 10,000 free neurons a day.

## How to run things

```bash
npm run typecheck
npm test                                                  # its own database, no network to Cloudflare
npm run db:migrate:dev                                    # migrations on step-08-dev
npm run db:seed -- <company-id> DEV_DATABASE_URL          # demo sales first
npm run embed -- karachi-wholesale <company-id> DEV_DATABASE_URL
npm run eval:retrieval                                    # the real model, on step-08-dev
```

The last two commands call Workers AI with your `cf` login, so they need no API token. `WORKERS_AI_API_TOKEN` in `.dev.vars` is optional.

`ci/step-08.yml` runs the typecheck, tests and question set on GitHub once it is copied to `.github/workflows/`.

## Reflection

(Yours to write: what you learned, what was hard and how you got past it, and what you will learn next on your own.)
