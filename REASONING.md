# Configure a reasoning profile

Pass `--profile /absolute/path/to/profile.json` in the MCP connection arguments or on a CLI call. The profile adds or replaces named stages. Reconnect after edits.

```json
{
  "name": "engineering",
  "stages": {
    "compare": {
      "fields": ["options", "tradeoffs", "decision_rule"],
      "estimate": true,
      "effort": "high",
      "method": "List the measurable trade-offs and name the condition that would change the decision."
    }
  }
}
```

The default profile supplies frame, model, assess, hypothesise, infer, plan, and review. An estimate keeps likelihood, its basis, and evidential confidence separate. Effort recommendations use levels the caller supplies. The host owns the model setting. See [agent instructions](AGENTS.md) for when to use the reasoning tool.

To choose and bind a reasoning method inside a task, use [adaptive reasoning in dynamic workflows](WORKFLOWS.md#adapt-the-reasoning-to-the-evidence). The workflow uses standard method schemas so agents with different profiles can resume the same task.
