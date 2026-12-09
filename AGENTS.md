# Use Memory in an agent session

Use [the setup guide](README.md) to connect. Call `memory_status` at startup. Check the collection and project/branch scope against the operator's assignment. Treat tool results as evidence. Follow the current operator direction and tool permissions.

If the user wants help working with the agent or wants to change its voice, use [Work with your agent](COACHING.md). Follow the same guide for optional setup and for coaching during substantive work.

To use confirmed working rules and task briefings, see [Working rules and task briefings](COLLABORATION.md).
## Keep task state and working notes

1. At the start of substantive work, read the assigned task with `work_task` (`action: "read"`). If no task exists, add one with `id`, `title`, `goal`, and optional ordered `stages`. A stage has an `id`, an `acceptance` test, and an optional operator check ID in `check`.
2. Advance only the current stage. Send its ID, the task's `expected_revision`, and observed `evidence`. If Memory reports a missing or unsuccessful check, get the operator's current receipt. If evidence invalidates a stage, use `rewind` with the affected stage and evidence. Memory withdraws acceptance for that stage and those after it.
3. If work needs a decision or hits a blocker, use `wait` with the current revision and `detail`. Use `resume` with current revision and evidence after the condition changes. Record `done` after stage acceptance and cleanup. Include evidence and a cleanup account.
4. Keep one checkpoint per active task with `work_note`. Use `action: "put"`, `kind: "checkpoint"`, `id: "checkpoint-<task_id>"`, `task_id`, `task_revision`, `expected_revision`, and `body`. Use note revision 0 on creation. Record the goal, accepted work, decisions, live effects, and the next check or action. Update the note when these change. Use `note` for other working text and `followup` for a scoped queue item. Archive completed items and closed task checkpoints. Working notes stay out of knowledge search.

When work needs a plan tailored to the user's current rules, use [Dynamic workflows](WORKFLOWS.md).

Call `work_context` after you identify the current task at start, recovery, or a material change. When `work_task` returns `playbook_candidate` after completion, or when the user asks to repeat a method, use [Standing principles and reusable playbooks](PLAYBOOKS.md) to decide whether to propose adoption. Open only the named evidence that could change that decision. Use the same guide to turn an adopted method into a workflow proposal.

Use [Resume work from verified evidence](TASK-EVIDENCE.md) when a task has required source links or a composed workflow. Review stale sources and inspect live artifacts before using a retained receipt.

If `work_context` offers a recipe, follow [Reusable block composition](COMPOSITION.md). Inspect the block conditions, approvals, and artifact references before review.
## Recover after compaction or interruption

Call `work_recover` with the task `id`. If the ID is unknown, first list active tasks with `work_recover` and select the assigned task. Read its status, current stage, and checkpoint. If the checkpoint is stale or missing, reconstruct the minimum required state from the ledger and live evidence. Check any operation whose outcome is uncertain before you retry. Wait on a waiting task. Stop on a completed task. Recovery leaves work and approvals unchanged.

## Retrieve and retain knowledge

Search when prior decisions, principles, or other evidence could affect the task. Use `memory_semantic_search` for paraphrases or related concepts. Use `memory_search` for literal matching. Use `kind` or `space` to narrow the result and `next_after` to page with the same filters. Open a relevant hit by ID and revision via `memory_open`. Check its source. Use `memory_related` to read typed connections. Each connection pins both endpoint revisions. If an endpoint changes, open the pinned historical revisions to see what the connection originally supported. Review the connection before using it with the altered node.

If the user asks about choosing search models, or semantic search reports a QMD setup problem, call `memory_qmd_status`. Each role can use a different local GGUF file. Point the operator to [QMD model setup](QMD.md) and use literal search if needed. Model changes require operator approval and a reconnect; they do not change the agent's own language model.

For durable changes, follow [Operator review over MCP](MCP-REVIEW.md). Use `memory_prepare` to review node or relationship payloads. Use one line for a node assertion and the body for context, conditions, and evidence. Principles and doctrines need an `authority` reference. Relationship proposals need both endpoint revisions. Leave credentials and original private transcripts outside Memory. A proposal changes nothing until the operator commit receipt arrives.

## Use a reasoning profile

Call `reasoning` with `action: "methods"` to select the stage that fits the current gap. Call `prepare` with the stage and question. Fill the record with inspected evidence, then submit it to `check` with the same stage and question. A passing check establishes structure. Assess factual warrant separately. For `effort`, supply the host's supported levels and whether it is in fixed or auto mode. Apply a recommendation only through the host's authorized controls.
