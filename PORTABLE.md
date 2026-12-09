# Use the neutral starter pack and export workflows

Call `memory_portable` with `action: "pack"` and `id: "neutral-starter"` to inspect the built-in pack. It contains one principle on separating context from decisions, two independently checked blocks, and a recipe that uses them. It contains no saved conversation, working preference, or imported private Pi record.

Pass the returned `pack` reference as the payload to `memory_prepare` with `operation: "starter-pack"`. Inspect the proposed definitions. Use [operator review](MCP-REVIEW.md) to install them. Memory does not overwrite a custom record with the same ID. Installing the pack adds the principle as graph knowledge; use [principle adoption](PLAYBOOKS.md) if you want it to govern work in the connected scope.

To try the recipe, open a task and supply the observed `context-review` signal. Compose recipe `starter-context-review` with one external input, `review-input` of type `review-brief`, and cite the brief you inspected. Follow [block composition](COMPOSITION.md) to review, bind, and check the task.

To carry a bound workflow to another client, call `memory_portable` with `action: "export"`, the task ID, and `format: "json"` or `"prompt"`. The current instructions, checks, and revision references form a portable review document. The export omits task identity, goal, receipts, and actual artifact references. Review any text before sharing: a block action or source ID can itself contain private information. The output grants no execution authority and does not install the referenced records in another collection.
