# Try the Memory operator client

Use this local terminal client if your agent host has no operator review screen. It calls the same MCP tools as other clients. It does not run a language model or replace the agent. Run it yourself in a trusted terminal. Do not expose it to the agent as a tool.

Initialize the database with the [quick start](GETTING-STARTED.md#try-it-without-model-downloads). Then run these commands from the checkout:

```sh
ENTRY="$(pwd -P)/operator-client.mjs"
DB="$(pwd -P)/local/memory.sqlite"
SCOPE="example/main"
node "$ENTRY" --db "$DB" --scope "$SCOPE" setup
```

Setup shows an example request and two chat styles, then offers coaching and voice choices. Press Enter at the first prompt to defer. Choose `skip` and confirm it to remember that decision. The client shows the complete review before making a change. Check the scope and the proposed fields, then type the displayed approval ID. Press Enter without the ID to leave the profile unchanged.

Use the same command prefix with:

| Action | Arguments |
|---|---|
| Read the profile for one kind of writing | `voice chat` or `voice draft` |
| Set or clear a style | `edit-voice chat` or `edit-voice draft` |
| Change the coaching mode | `edit-coaching` |
| Try a coaching lookup | `coach TASK_ID start missing-acceptance`, when the task actually lacks an acceptance condition |
| Dismiss or restore a coaching tip | `dismiss-tip TIP_ID` or `restore-tip TIP_ID` |
| Review a pending change from an agent | `review /absolute/private/path/to/review.json` |

For a pending change, save the complete `memory_prepare` result in the review file. Do not copy the result into shared logs. The client opens the operator connection only after you enter the matching ID. Retrying a committed review returns the original result. If Memory reports a conflict, ask the agent for a fresh review.

See [coaching and voice](COACHING.md) for how a host applies these settings and [operator review](MCP-REVIEW.md) for the separate connection's authority.
