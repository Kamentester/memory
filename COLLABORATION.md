# Working rules and task briefings

Memory can recommend an intervention during work. The user confirms the rules that guide it. A rule describes when help is useful and what the agent should do in that situation. Store observations about specific work. Leave broad judgements about the person outside the model.

## Confirm a working rule

Prepare the payload below with `memory_prepare` and `operation: "working-rule"`, then follow [Operator review over MCP](MCP-REVIEW.md). Start with revision 0 for a new rule. Read the current revision with `working_rule` before editing it. Supply only rules the user has confirmed.

```json
{
  "action": "confirm",
  "id": "product-first-pass",
  "expected_revision": 0,
  "confirmation": "User confirmed this rule in the project working agreement.",
  "strength": "The user makes independent product judgements.",
  "support": "Give the user room to form an initial view.",
  "events": ["start", "change"],
  "signals": ["product-choice"],
  "mode": "preserve-first-pass",
  "intervention": "Ask the user for their independent view.",
  "stop_when": "The user has shared an initial view.",
  "exceptions": "Use the agreed escalation route for urgent safety decisions.",
  "priority": 5
}
```

Use `preserve-first-pass` to protect the user's independent judgement. Use `challenge` for an independent objection or `offer-support` for help with an agreed working difficulty. Use the rule's stopping condition and review its exceptions before acting. Set priority from 0 to 10. If two rules within the eligible set share the highest priority, the briefing asks which applies. To retire a rule, submit `action: "retire"`, its ID, its current revision, and the user's confirmation. Read earlier versions by explicit revision.

## Ask for a briefing

1. At task start, after interruption, or when a material condition changes, read the task. Call `working_rule` with `action: "list"` to find the available signals in the connected scope.
2. Call `work_briefing` with the task `id`, its `expected_revision`, the `event` (`start`, `recover`, or `change`), and the signals whose conditions you observed. Use `first_pass: "shared"` only after the user shares their own initial view. Send the last `brief_id` as `seen_brief` to suppress an unchanged recommendation.
3. Inspect the recommendation and its basis. Waiting tasks, changed workflow guidance, and failed checks take precedence. Recovery checks a missing or stale checkpoint before recommending personalized help. A first-pass rule takes precedence over personalized recommendations until the initial view is shared. A pending check can also warrant a recommendation.
4. If the briefing is quiet, continue with the assigned work. If it recommends an intervention, check its timing, exceptions, and current authority. Give your judgement and the reason when they could help. If the intervention changes the task steps, follow [Dynamic workflows](WORKFLOWS.md) and cite the rule ID and revision in the plan's rationale. A briefing cannot change the plan or grant execution authority.

Keep useful feedback with the task as a working note. Record the rule revision, the observed response, and the situation in which it helped or failed. Ask the user to review a proposed rule change. Feedback stays separate from the confirmed model.

The briefing runs on demand through MCP or the CLI. It sends no alerts, runs no checks, and starts no background process.
