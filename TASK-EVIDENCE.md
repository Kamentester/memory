# Resume work from verified evidence

Use `work_evidence` with a task ID at start, after an interruption, or after a source changes. Read the required source revisions, workflow sources, current stage, and check state. The packet marks stale results, blocked dependants, and retained evidence. Open only the referenced records needed for the next decision. A packet with no ready stage does not authorize a retry.

Supply an optional `query` if related knowledge might help. QMD matches appear under discovery as suggestions, separate from pinned sources. Missing QMD does not hide required evidence. The packet is bounded. If it omits stage detail, use `work_recover` or `work_workflow` for that detail.

## Require evidence

Use `memory_prepare` with `operation: "task-evidence"` and a payload containing the task `id`, its `expected_revision`, and the complete `links` list. Each link pins a current graph node `id` and `revision`. Include the `stage` ID if only that stage depends on the source. An unqualified link applies to the whole task. Review and commit on the [operator connection](MCP-REVIEW.md).

If a required source changes, inspect its current and historical revisions. Prepare and review the updated links before continuing. Removing a link changes the evidence requirement and requires the same review.

## Record block evidence

When composing a recipe, include the SHA-256 digest as `sha256` for each external input that should support future receipt reuse. The external input's `evidence` field identifies what the operator inspected.

When a composed block passes its check, use the normal `check-receipt` operation with an additional `artifacts` object. Its `inputs` and `outputs` arrays must contain the block's declared names and types. Record each actual artifact as `name`, `type`, `ref`, and `sha256`. Use an empty array for a block with no inputs or outputs. Memory checks that inputs match the reviewed external references or an upstream block's accepted output. The operator inspects the actual artifacts and check result. Memory does not open artifact paths or verify their bytes independently.

A receipt without artifact records still works for an ordinary stage gate, but cannot qualify for selective reuse. On a reviewed source change or rebind, Memory keeps a block's result only when its operation, requirements, input identities, and prerequisite receipts still match. It holds independent later results until the task reaches them. A dependant of a reopened block needs fresh evidence. Explicit rewind discards pending reuse.

After any interruption, inspect live effects and approval before acting. A reusable receipt avoids repeating an unchanged check; it does not prove an external artifact still exists.
