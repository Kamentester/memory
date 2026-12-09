# Use Memory in an agent session

Use [the setup guide](README.md) to connect. Treat tool results as evidence and follow the current operator direction and tool permissions.

## When to call Memory

- **When the session connects:** call `memory_status` and confirm the assigned collection and scope.
- **When substantive work starts or resumes:** identify the task, then call `work_context`. After an interruption or context compaction, call `work_recover` first to read the ledger and checkpoint.
- **When a request refers to earlier work or leaves a named fact missing:** use the [lookup triggers](#retrieve-and-retain-knowledge) below.
- **Before a consequential decision:** if an approved local runner is available and a second opinion could change the choice, use the [decision model handoff](DECISION-MODELS.md) with the selected evidence. Treat its output as advice, not approval.

Memory does not install or run hooks. The harness owner sets up optional automation in the host. If no hook is configured, make these calls directly when the corresponding situation occurs. Tell the operator if they ask for automatic calls; do not change the host configuration without approval.

For optional setup, coaching, or voice changes, see [Work with your agent](COACHING.md).

To use confirmed working rules and task briefings, see [Working rules and task briefings](COLLABORATION.md).
## Keep task state and working notes

1. At the start of substantive work, read the assigned task with `work_task` (`action: "read"`). If no task exists, add one with `id`, `title`, `goal`, and optional ordered `stages`. A stage has an `id`, an `acceptance` test, and an optional operator check ID in `check`.
2. Advance only the current stage. Send its ID, the task's `expected_revision`, and observed `evidence`. If Memory reports a missing or unsuccessful check, get the operator's current receipt. If evidence invalidates a stage, use `rewind` with the affected stage and evidence. Memory withdraws acceptance for that stage and those after it.
3. If work needs a decision or hits a blocker, use `wait` with the current revision and `detail`. Use `resume` with current revision and evidence after the condition changes. Record `done` after stage acceptance and cleanup. Include evidence and a cleanup account.
4. Keep one checkpoint per active task with `work_note`. Use `action: "put"`, `kind: "checkpoint"`, `id: "checkpoint-<task_id>"`, `task_id`, `task_revision`, `expected_revision`, and `body`. Use note revision 0 on creation. Record the goal, accepted work, decisions, live effects, and the next check or action. Update the note when these change. Use `note` for other working text and `followup` for a scoped queue item. Archive completed items and closed task checkpoints. Working notes stay out of knowledge search.

When work needs a plan tailored to the user's current rules or a reasoning method for an observed gap, use [Dynamic workflows](WORKFLOWS.md).

Call `work_context` after you identify the current task at start, recovery, or a material change. When `work_task` returns `playbook_candidate` after completion, or when the user asks to repeat a method, use [Standing principles and reusable playbooks](PLAYBOOKS.md) to decide whether to propose adoption. Open only the named evidence that could change that decision. Use the same guide to turn an adopted method into a workflow proposal.

Use [Resume work from verified evidence](TASK-EVIDENCE.md) when a task has required source links or a composed workflow. Review stale sources and inspect live artifacts before using a retained receipt.

If `work_context` offers a recipe, follow [Reusable block composition](COMPOSITION.md). Inspect the block conditions, approvals, and artifact references before review.
## Recover after compaction or interruption

Call `work_recover` with the task `id`. If the ID is unknown, first list active tasks with `work_recover` and select the assigned task. Read its status, current stage, and checkpoint. If the checkpoint is stale or missing, reconstruct the minimum required state from the ledger and live evidence. Check any operation whose outcome is uncertain before you retry. Wait on a waiting task. Stop on a completed task. Recovery leaves work and approvals unchanged.

## Retrieve and retain knowledge

If the current conversation or open source does not answer the question, use these cues:

- “Same as last time,” “our usual format,” or “what did we decide?”: look up the prior version, method, or decision.
- Before repeating a release procedure, changing an agreed requirement, or asking the user to restate a project preference: look up that procedure, requirement, or preference.
- When a task names a required source or prior check: use `work_evidence` to inspect the pinned revision or receipt. Search hits cannot substitute for either.

Skip lookup for self-contained requests, such as translating a supplied paragraph. Query the project and missing fact. Use `memory_search` for exact wording and `memory_semantic_search` for paraphrases. Open the relevant revision with `memory_open` and inspect its source. If the first search misses, try one alternate term or mode. If a required fact remains missing or sources conflict, ask before guessing.

Use `memory_related` for typed links. If an endpoint changed, open the pinned revisions to see what the link originally supported.

Call `memory_qmd_status` for model settings or QMD setup errors. See the [QMD setup guide](QMD.md). Model changes require operator approval and a reconnect. Use literal search while QMD is unavailable.


For durable changes, follow [Operator review over MCP](MCP-REVIEW.md). Use `memory_prepare` to review node or relationship payloads. Use one line for a node assertion and the body for context, conditions, and evidence. Principles and doctrines need an `authority` reference. Relationship proposals need both endpoint revisions. Leave credentials and original private transcripts outside Memory. A proposal changes nothing until the operator commit receipt arrives.

## Use a reasoning profile

Call `reasoning` with `action: "methods"` to select the stage that fits the current gap. Call `prepare` with the stage and question. Fill the record with inspected evidence, then submit it to `check` with the same stage and question. A passing check establishes structure. Assess factual warrant separately. For `effort`, supply the host's supported levels and whether it is in fixed or auto mode. Apply a recommendation only through the host's authorized controls.
