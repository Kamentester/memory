# Dynamic workflows

A workflow is a reviewed plan for one task. The agent uses the current request, the user's working rules, and observed results to decide what steps to propose. Memory records the plan and checks its revision. The agent performs each authorized step through its host.

## Turn working rules into steps

1. Call `work_workflow` with `action: "context"` and the task `id`. Check the goal, current revision, accepted work, and outstanding checks. After an interruption, also call `work_recover` and inspect live effects.
2. Read the user's current instructions and the relevant memory nodes. Distil a working rule as a condition, the action it calls for, and any check or stopping point. Preserve project exceptions. Ask the user if sources conflict or authority is unclear. One request can authorize a task-specific choice; confirm a repeated practice before proposing a durable principle.
3. Use plain language to explain what changed, why the steps fit, and what evidence will establish success. Send an ordered proposal to `work_workflow`. Use `uses` to link each step to relevant source IDs. The proposal does not alter the task.

```json
{
  "action": "propose",
  "id": "release-site",
  "expected_revision": 2,
  "rationale": "A change to the access rule requires a fresh owner confirmation.",
  "working_rules": "If access policy changes, contact the duty owner. Require a successful live check before release.",
  "keep": 0,
  "sources": [{ "id": "access-policy", "revision": 3 }],
  "steps": [
    {
      "id": "confirm",
      "action": "Ask the duty owner to confirm the new access rule.",
      "acceptance": "Record the owner's confirmation.",
      "uses": ["access-policy"]
    },
    {
      "id": "verify",
      "action": "Run the live access check.",
      "acceptance": "Record a successful live access check.",
      "check": "live-access"
    }
  ]
}
```

Use [Reusable block composition](COMPOSITION.md) when more than one workflow needs the same independently checked job.
## Review, bind, and continue

Show the user the proposed changes, the basis for them, and the accepted evidence the plan will keep. Pass the complete plan to `memory_prepare` with `operation: "workflow"`. Follow [Operator review over MCP](MCP-REVIEW.md) to bind the exact reviewed change. The binding receipt reports the new task revision.

Read workflow context after binding. The next step is available only when the task is open and the pinned guidance is current. Existing permissions still govern the action. Any declared check requires a current receipt before advancing the stage.

Use [Resume work from verified evidence](TASK-EVIDENCE.md) when a task has required source links or a composed workflow. Review stale sources and inspect live artifacts before using a retained receipt.

When evidence changes, revise the remaining steps and propose a new plan. Set `keep` to the number of consecutive accepted steps whose definitions and cited revisions still apply. A working-rule change requires `keep: 0`. Existing check IDs and acceptance conditions stay in order. Binding creates a new task revision, so obtain any pending check receipt for that revision. If a pinned node changes, recover the task, inspect the new source, and review a replacement plan before advancing.

Use `work_note` to checkpoint live effects and the next action. The task ledger retains accepted evidence and prior state. The workflow does not issue permissions or replay operations.

## Adapt the reasoning to the evidence

When sources conflict, a mechanism is unclear, or a result differs from the prediction, ask for a reasoning method inside the current workflow. For example:

```json
{
  "action": "reason",
  "id": "release-site",
  "gap": "evidence-conflict",
  "question": "Which access instruction applies to this release?"
}
```

1. Read the suggested method, why it fits, its expected contribution, and its record template. The agent identifies the gap and decides if the method applies. The suggestion neither changes the plan nor sets model effort.
2. Add the returned `candidate` as the proposed step's `reasoning` field. Pin graph references in `sources` and link them through `uses`. Set `reasoning.depends_on` to the IDs of earlier steps whose results the method needs. Assessment, inference, and review require at least one source or earlier step. Review and bind the plan through the usual operator flow.
3. Call `work_workflow` with `action: "reason"` and no gap to read the bound step's template and inputs. Fill the template from inspected evidence and assess the result. Advance through `work_task` with the usual evidence plus `analysis: { record, contribution, citations }`. Cite exact bound source revisions. A step that relies only on earlier steps can submit an empty citations array. The server checks structure and citations, not the warrant for a conclusion. Required operator checks still apply.
4. If a pinned source changes, the route returns `review_plan`. Use a reviewed replacement and keep only the unchanged accepted prefix. The affected step and the remaining steps reopen. The host can still inspect earlier records, but must check reopened conclusions before relying on them.

Workflow reasoning uses the standard method schemas. A connection's custom reasoning profile does not change the acceptance rules of a reviewed workflow.
