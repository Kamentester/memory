# Standing principles and reusable playbooks

Use `work_context` at task start, after an interruption, or when a material condition changes. Send the task ID, current revision, event, and signals you observed. Use `work_playbook` with `action: "list"` if you need to find the available signals. Match the task to the rule’s applicability before supplying the signals.

The packet has three defaults for context and authority, up to three adopted principle references, and at most one playbook reference. It reports omitted matches. Open exact revisions only as needed. The 4,096-byte cap applies to the compact JSON packet, not to the host’s conversation. A returned principle does not override a governing instruction or grant permission.

Use [Reusable block composition](COMPOSITION.md) when more than one workflow needs the same independently checked job.
## Teach a method

When `work_task` marks a verified task done, it can return `playbook_candidate` with two task references. Memory compares the exact ordered actions and checks of completed tasks in the same scope. It offers a method once, after the second matching completion, and keeps quiet if a playbook already covers it. Use optional `method_signals` at completion for observed conditions that distinguish the method. The detector compares completions recorded after this feature was installed. To compare two earlier tasks, use `work_playbook` with `action: "candidate"`, their IDs, and confirmed signals.

When a candidate appears, open the named tasks only if needed to decide whether the method transfers. Ask the user when it should recur. Confirm at least one trigger signal, exceptions, the checks, and when to stop. The offer saves no playbook. If the user declines, continue without proposing adoption again for that method.

When the user asks to repeat a method, confirm when it applies, its exceptions, which checks must pass, and when to stop. If you notice two completed tasks with the same method, call `work_playbook` with `action: "candidate"`, their `task_ids`, and the observed recurring `signals`. Memory checks for matching recorded steps and successful check receipts. It can suggest adoption for review. It does not scan history or infer rules from behavior.

Draft one `procedure` node with `memory_plan`. Include the purpose, applicability, exceptions, and evidence. After the operator commits the node, present the scope, exact source revision, trigger signals, steps, checks, and stopping condition. Prepare the payload below with `memory_prepare` and `operation: "guidance"`. Adopt that exact revision through [Operator review over MCP](MCP-REVIEW.md).

```json
{
  "action": "adopt",
  "kind": "playbook",
  "id": "live-release",
  "expected_revision": 0,
  "source_revision": 1,
  "confirmation": "The operator adopted this release method.",
  "when": "A release is going live. Exclude local previews.",
  "signals": ["live-release"],
  "stop_when": "The live check has passed.",
  "steps": [
    {
      "id": "verify",
      "action": "Run the agreed check against the confirmed live target.",
      "check": "release-smoke-test",
      "acceptance": "Record a passing receipt for the target."
    }
  ]
}
```

For a standing principle, adopt a `principle` or `doctrine` node with `kind: "principle"`. Omit `steps`. An empty signal list applies the principle throughout this scope. For an update, send the current adoption revision. To retire an adoption, send `action: "retire"`, its ID, the current adoption revision, and confirmation. Adoption is scoped; graph sources belong to the collection.

## Reuse a method

On a matching task, open the playbook and graph source revisions that `work_context` selects. Review their applicability and exceptions. If matching guidance is stale, ambiguous, or exceeds the packet’s principle limit, review it before proposing a plan. The operator can set a priority from 0 to 10 to distinguish overlapping playbooks.

Use `work_playbook` with `action: "propose"`, the playbook `id`, `task_id`, the current task `expected_revision`, and observed `signals`. Review and bind the resulting plan through [Dynamic workflows](WORKFLOWS.md). Required checks carry forward. If a bound source or adoption changes, review a new plan before advancing. Binding does not authorize execution.
