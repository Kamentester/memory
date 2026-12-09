# Operator review over MCP

Connect an agent to the stdio server as shown in the [quick start](GETTING-STARTED.md#try-it-without-model-downloads). Add `--working-write` only if that agent may maintain the scoped task ledger and working notes. Check the collection ID and scope with `memory_status`.

For a node change, use [`memory_tools`](MEMORY-TOOLS.md) to prepare the review directly. Submit its returned review through the same operator connection below.

Connect a **separate operator-controlled MCP client** to the same database and explicit scope. Use the same launch arguments, with `--operator` instead of `--working-write`. Only this connection exposes `memory_commit`. Keep its configuration and pipes outside the agent's control. The operator client must show the exact pending change and obtain a human approval before calling the tool. If a host cannot isolate the operator connection, leave it unconfigured in that host. Use the CLI fallback or a separate trusted MCP client.

The operator flag is a local launch capability. It is not a password, a remote authentication mechanism, or a sandbox against programs with unrestricted access to the account or database. Do not proxy the operator connection into an agent's tool list. An approval ID identifies the reviewed content; it is not a secret or proof of consent.

## Prepare, approve, commit

1. Call `memory_review_schema` with an operation to discover its payload schema. Check operation-specific requirements in the linked guides.
2. Call `memory_prepare` with `operation` and `payload`. The result contains the validated change, its preview, and its `approval_id`. It makes no durable change.
3. Pass that complete result to the operator client. Show the collection, scope, operation, targets, fields that change, relevant evidence, and exact approval ID. For a verification receipt, inspect the check result and its source separately. If approved, call `memory_commit` on the operator connection with the original result as `review` and the exact ID as `approved_id`.
4. Read the receipt. If the response was lost, retry the same approved request. If already committed, Memory returns the saved result without applying the change again. If the task, record, or receipt changed before commit, prepare and review a new change. Never use a receipt to authorize a separate action.

| Operation | Payload |
|---|---|
| `node`, `relationship` | The input to `memory_plan` or `memory_edge_plan`, respectively. |
| `workflow` | The complete plan from `work_workflow` or `work_playbook`. See [Dynamic workflows](WORKFLOWS.md). |
| `working-rule` | The [working rule](COLLABORATION.md) change with its expected revision. |
| `guidance` | The [principle or playbook adoption](PLAYBOOKS.md) change. |
| `block`, `recipe` | A [reusable block or composition recipe](COMPOSITION.md) with its expected revision. |
| `session-profile` | The [coaching and voice](COACHING.md) change with its expected revision. |
| `check-receipt` | The task `id`, current `expected_revision`, `stage`, `check`, boolean `success`, and observed `evidence`. |
| `task-evidence` | The [task’s required source links](TASK-EVIDENCE.md), scoped to the whole task or to a stage. |
| `knowledge-batch` | A [source-backed knowledge change](KNOWLEDGE-MAINTENANCE.md) with up to 16 records. |
| `starter-pack` | The [neutral starter pack](PORTABLE.md) ID, version, and digest. |

MCP tools return JSON text content. Clients on protocol version 2025-06-18 or later can read successful objects from `structuredContent`. For a tool failure, check `isError` and the `error.code` in the JSON text. Common codes include `wrong_scope`, `plan_mismatch`, `conflict`, and `review_changed`. Keep privately reviewed payloads out of shared logs and source control.

If your harness has no trusted operator review screen, use the [reference operator client](OPERATOR-CLIENT.md). Run it yourself. It uses MCP for the approved commit.
## CLI fallback

Use the existing `apply`, `workflow-apply`, `rule-set`, `guidance-set`, `profile-set`, and `receipt` commands if the operator has no trusted MCP client. These commands use their existing inputs, not the MCP review envelope. Do not switch interfaces to retry an uncertain MCP commit. Retry the same request on the operator MCP connection.
