# Use Memory tools without a skill

Connect through MCP and read `tools/list`. Memory supplies tool schemas, descriptions, and startup guidance. Hooks, recipes, and agent instruction files are optional. From the CLI, `node memory.mjs tools --db "$DB"` provides the same discovery.

## Choose the record you need

| Need | Tool |
| --- | --- |
| A durable fact, decision, principle, or doctrine | Search with `memory_search`. Open the exact revision with `memory_open` and inspect typed links with `memory_related`. |
| Current project work | Use `work_task` for stages, blockers, and completion. Recover the checkpoint and current route with `work_recover`. |
| Working notes and checkpoints | Use `work_note`. Keep context in the connected project and branch. |
| A reminder to follow up | Use `work_followup`. List pending reminders on resumption and archive resolved ones. An optional task link does not change the task. |
| A plan or a reasoning step | Use `work_workflow` to inspect, propose, or choose a reasoning method. Use `work_evidence` to check required sources and earlier receipts. |
| An applicable working rule or playbook | Use `work_context`, `working_rule`, or `work_playbook`. Adoption is scoped and requires review. |

Working writes require `--working-write` in the selected scope. They do not authorize graph changes. Read-only connections can still prepare a graph proposal for a separate operator.

## Propose a durable change

Call `memory_tools` and pass the complete returned review to the [operator review flow](MCP-REVIEW.md). The proposal does not save a change.

- **`write`:** Supply a new ID and `content` with a title, body, and source reference. A principle or doctrine also needs an authority reference. Set audience only on creation. The default is private.
- **`patch`:** Supply the current `expected_revision` and only the content `changes` you intend. Unspecified fields, status, and audience stay as they were.
- **`delete`:** Supply the current `expected_revision`. Call `memory_account` with `action: "impact"` first if the node is linked or its impact is unknown. Deletion retires the node and retains its history.
- **`promote`:** Supply the current `expected_revision`, the target status, and a reason. Supported statuses are `active`, `needs_review`, and `satisfied`. Omitted status on an existing node means `active`.

```json
{
  "action": "promote",
  "id": "visitor-access",
  "expected_revision": 2,
  "status": "needs_review",
  "reason": "The site owner asked for a fresh access check."
}
```

Promotion creates a new revision without editing the node's contents, kind, or audience. The reason follows the node’s audience. Recheck consumers that pin the old revision. Promotion does not adopt the node as a working rule, complete a task, or establish that a claim is true. To turn a task finding into reusable knowledge, use `write` and link the new node to its evidence.
