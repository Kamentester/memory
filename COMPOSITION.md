# Compose workflows from reusable blocks

Use a block for one independently checkable job. A block owns its action, named input and output types, applicability, approval boundary, check ID, and acceptance condition. A recipe owns a recurring goal and names the block revisions that can fill each required slot. Use the same block ID in different recipes. Existing playbooks remain available for methods that do not need shared blocks.

## Adopt a block and recipe

Use `memory_review_schema` with `operation: "block"` or `"recipe"` to find the record fields. Send the record as `payload` to `memory_prepare`, then use [operator review](MCP-REVIEW.md) to commit it. Use `action: "adopt"`, revision 0 for a new record, and the current `expected_revision` for a change. Retirement takes the ID, current revision, and confirmation. Read a current or historical record with `work_components` and `action: "read"`, its `kind`, ID, and optional revision.

Example block payload:

```json
{
  "action": "adopt",
  "id": "verify-live",
  "expected_revision": 0,
  "confirmation": "The operator approved this definition.",
  "when": "The operator has confirmed the live target.",
  "signals": ["live-access"],
  "action_text": "Run the agreed access check against the confirmed target.",
  "approval": "Use only the target the operator confirmed for this task.",
  "inputs": [{ "name": "target", "type": "approved-target" }],
  "outputs": [{ "name": "access", "type": "access-receipt" }],
  "check": "access-check",
  "acceptance": "Record a passing receipt for the confirmed target."
}
```

In a recipe, set `when` and at least one trigger in `signals`. Declare the external `inputs` and required final `outputs`. Each entry in `slots` names a stage ID and its `options`, in preference order. An option pins a block `id` and `revision`. Add `after` with any required predecessor slot IDs that the artifacts do not already imply.

For example, a release recipe can use a block that produces `target: approved-target` before `verify-live`. A maintenance recipe can take that input from an operator record and reuse `verify-live` directly. Both can select a different verification block if its conditions and input types fit.

## Compose and bind

1. At task start or after a material change, call `work_context` with observed signals. If it offers a recipe, read it. You can also call `work_components` with `action: "route"`. If tied recipes match, decide which applies with the user. For a stale recipe, review its block references before continuing.
2. Call `work_components` with `action: "compose"`, the recipe `id` and `revision`, `task_id`, the current task `expected_revision`, the observed `signals`, and external `inputs`. Each supplied input has a `name`, `type`, and `evidence` reference to an inspected record. Confirm applicability and approvals from the actual work.
3. Inspect the selected block revisions, artifact dependencies, approval conditions, and checks. Memory chooses the first compatible combination in the recipe's preference order and puts producers before consumers. It rejects missing inputs, conflicting producers, type mismatches, and cycles that prevent assembly. Review the plan with `memory_prepare` and `operation: "workflow"`. Bind it through the operator connection.
4. Before running a step, verify its inputs and obtain any separate approval it requires. Run the declared check and record its receipt before advancing. Composition proves wiring, not the existence, contents, or quality of an artifact. It does not execute tools or grant authority.
5. If a bound recipe or selected block changes, Memory pauses advancement. Review the current definitions, adopt updated recipe references, and bind a replacement plan. Keep existing protected checks. You can add separate steps to a reviewed plan if the composed blocks still run in order with the same actions and checks.

The registry is scoped to a project and branch. It supports up to 64 IDs per kind, eight slots per recipe, three options per slot, and 256 candidate combinations per recipe. Use one block per checkable job, not one block per line of prose.
