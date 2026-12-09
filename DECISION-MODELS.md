# Connect a local decision model

Use this handoff when your harness runs a local model to recommend an option, flag a case for review, or abstain. Memory supplies selected evidence and checks the returned citations. The harness owns the model runtime and decides what to do with its recommendation. QMD is optional; it can help find evidence, but it does not run the decision model.

The harness owner configures any automatic hook. Memory does not install or run one. Without a hook, the agent can call the handoff directly before a consequential decision when a second opinion could change the choice and an approved local runner is available. If a hook already returned current advice for that decision, use it instead of calling the runner again.

## Prepare the input

Use `memory_search` or `memory_semantic_search` to find relevant records. Open the records and check whether they apply. Call `memory_decision` with the question and one to six selected current graph node revisions:

```json
{
  "action": "prepare",
  "request": {
    "question": "Which entrance should we recommend for a visitor?",
    "evidence": [{ "id": "visit-note", "revision": 2 }]
  }
}
```

Retain the original request and returned `packet_id` in the harness. Send the returned `packet` only to a trusted local runner. It contains the decision question, the selected node text, and source references. Keep personal or restricted records out unless the operator has authorized this use. Preparation rejects stale or retired sources. The packet limit is 12 KiB; select fewer or shorter sources if it does not fit. The shared-read connection does not expose this tool.

## Return an advisory result

Have the harness translate the local model's output into the advisory format below. This works for a model that returns scores or classes as well as one that returns text. For a classifier, define the label-to-recommendation mapping in the harness and use `abstain` when no class meets your acceptance rule. Use an empty citations array if an abstention relied on no source.

```json
{
  "action": "check",
  "request": {
    "question": "Which entrance should we recommend for a visitor?",
    "evidence": [{ "id": "visit-note", "revision": 2 }]
  },
  "packet_id": "<ID returned by prepare>",
  "advisory": {
    "model": "local-visitor-classifier",
    "outcome": "recommend",
    "recommendation": "Recommend the west entrance.",
    "reason": "The visitor instructions name the west entrance.",
    "citations": [{ "id": "visit-note", "revision": 2 }]
  }
}
```

A recommendation needs at least one citation. For an abstention, omit `recommendation`. If a source changed or was retired, review the current evidence, prepare a fresh packet, and rerun the model. If the runner is unavailable, continue without a model recommendation.

A successful check confirms the structure and cited revisions. It does not prove that the model ran, that the cited text supports its reasoning, or that the recommendation is safe to act on. This call neither records a durable decision nor approves an action. Use [operator review](MCP-REVIEW.md) for a durable record.
