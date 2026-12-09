# Memory architecture

Memory is a local, multi-client service for revisioned knowledge and working state. The canonical store is SQLite. Each harness starts a stdio MCP process against an explicitly selected database and work scope. The CLI calls the same store for setup and diagnostics. There is no hosted service or persistent daemon.

```text
Agent MCP client ──────────┐
Trusted operator client ───┼── tool dispatch ── SQLite
Diagnostic CLI ────────────┘                        │
                                       active node projection
                                                    │
                                            local QMD index
```

## Storage and identity

| Layer | Owns | What can change |
| --- | --- | --- |
| Knowledge graph | Assertions, typed relationships, and source-backed accounts | Reviewed writes add revisions. Relationships and accounts pin exact node revisions. Retirement keeps history. |
| Working state | Tasks, checkpoints, follow-ups, stages, and receipts | Working writes use a project/branch scope and expected revisions. Verified stage acceptance requires current evidence. |
| Methods | Confirmed rules, adopted principles, playbooks, reusable blocks, and recipes | Adoption is reviewed. A task binds a plan to current definitions and sources rather than silently following later edits. |
| QMD | Derived corpus, searchable documents, and model-specific indexes | Rebuilt on demand. Nothing in the index is canonical. |

A database has a stable collection ID. Project/branch scopes separate working state inside it; they do not partition the durable graph. Use another database when the durable knowledge or administration must be separate. Schema migrations keep the collection ID and run in a transaction.

## From proposal to change

The caller uses `memory_review_schema` and `memory_prepare` to validate and preview a typed operation. Preparation does not save the change. The operator reads the preview, then submits the reviewed package and its approval ID through a separate `--operator` connection. The server checks the bound payload and previews it again against current state inside the commit transaction. A stale or changed proposal fails rather than silently replacing a newer record. A knowledge batch can revise nodes, relationships, and accounts together.

The trust boundary is the **local launcher and file ownership**. Keep operator mode away from agent-controlled connections and OS commands. Regular MCP connections default to read-only working state. `--working-write` permits scoped ledger and note updates; it does not expose operator commit or verification tools. `--shared-read` exposes only shared graph and account reads, with no QMD or task access. A process with direct filesystem access under the same account is outside these tool-level restrictions. Memory checks private store permissions; it does not encrypt the database.

## Resumption and selective reuse

A task can pin required sources at task or stage level. `work_evidence` reports their current revisions separately from optional search suggestions. The agent checks the ledger, checkpoint, and live artifacts before resuming. A composed workflow pins block revisions and maps typed inputs to their producers. An operator receipt ties a check to its block and artifact evidence. After replan, reuse requires matching block and input evidence, compatible output references, and unchanged dependencies. If a producer changes, dependent work reopens. An independent block can keep its verified result.

The server checks references, revisions, and stated digests. It does not inspect arbitrary artifacts or execute workflow steps. Operators and harnesses still own the checks themselves. Portable workflow exports omit task goals, receipts, and bound artifacts, but the exported instruction text and definition IDs still need a sharing review.

## Retrieval and model selection

`memory_search` reads current graph rows directly. `memory_semantic_search` projects active knowledge into a private QMD corpus, checks an index stamp, and maps ranked results back to current node revisions. Working notes and task ledgers stay out of that corpus. Treat a hit as a lead: open the exact revision and inspect its sources before using it.

The [three QMD model roles](QMD.md) accept independent local GGUF files. A custom model set gets a separate index identity so its vectors are not queried with a different model set. Model changes affect retrieval only. Literal search, approved knowledge, and task receipts continue to work without QMD.

A harness can use [the decision handoff](DECISION-MODELS.md) to pass selected current revisions to a local model and validate the citations it returns. Memory does not own the model runner or grant authority to its recommendation.

## Read the code

Start at [MCP dispatch and CLI](memory.mjs), [store](store.mjs), and [operator review](review.mjs). Follow [graph](graph.mjs) and [knowledge accounts](knowledge-maintenance.mjs) for durable records. See [work](work.mjs), [workflow](workflow.mjs), [blocks](blocks.mjs), and [task evidence](task-evidence.mjs) for resumption. [QMD](qmd.mjs) owns the derived projection. The [regression suite](memory.test.mjs) exercises separate MCP clients, stale reviews, migrations, model selection, and receipt reuse.
