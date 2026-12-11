# Tool design: a bad tool versus a good toolset

Both versions let a model save, read and delete customer notes. The bad one is in `src/bad/notes-bad.ts` (never registered on the server). The good ones are `list_notes`, `get_note`, `create_note` and `delete_note` in `src/index.ts`.

| What the model sees | Bad: `notes` | Good: four notes tools | Why the good version gets called correctly more often |
| --- | --- | --- | --- |
| Name | `notes`, a vague noun | A verb plus the thing: `list_notes`, `create_note` | Some clients (claude.ai among them) search tool names and first words for the user's words. "Save a note" matches `create_note`; nothing tells the model what `notes` does |
| Description | None | Says what it does, when to use it, and what to call first ("If you don't know the ID, call list_notes first") | The description is the prompt the model reads before it chooses. No description means guessing |
| Input schema | `action` is any string, `data` is one unlimited blob | Required fields with limits, `kind` as an enum (`call`, `meeting`, `email`, `other`), a date format, an ID pattern | A bad call ("phone call", "latest") is refused before any code runs, with a message naming the field, so the model fixes it on the next try |
| Granularity | One tool does everything through `action` | One tool per job | Each tool gets its own schema and its own annotations, so a harmless list and a permanent delete are not treated alike |
| Annotations | None | Read tools are `readOnlyHint`, `delete_note` is `destructiveHint` | The host can run reads freely and ask the user before a delete |
| Output | `"ok"` or raw text | Structured content that matches an output schema, plus a one-line summary | The model gets the new note's ID to use next, and a later widget can read the same fields |
| Errors | `ERR_404`, or a thrown `bad action` | "No note has the ID …. Call list_notes to see the notes that exist" | The model knows what went wrong and what to do next, instead of telling the user the server is down |
| Untrusted text | Returned bare | Fenced and labelled as data, not instructions | An instruction hidden inside a note is less likely to be obeyed |
| Where notes live | A `Map` in the Worker's memory | Workers KV (`NOTES`) | Cloudflare runs many copies of the Worker; a note kept in one copy's memory is missing from the next call answered by another copy |
