# Memory recipes

Use a recipe when the agent needs several read-only Memory calls and a compact result. Call `memory_recipe` with `{"action":"list"}` to get the allowed tools, input schemas, and limits. Then send a version 1 recipe through MCP or the standalone `codemode` CLI. Neither route requires Pi. For individual actions, use the [native tools](MEMORY-TOOLS.md) directly.

## Recover a task in one call

Save this request as `recipe.json`. Replace `visitor-inquiry` with a task ID in the connection's scope.

```json
{
  "action": "run",
  "version": 1,
  "inputs": { "task": "visitor-inquiry" },
  "script": {
    "steps": [
      {
        "as": "recovery",
        "call": "work_recover",
        "args": { "id": { "$ref": ["input", "task"] } }
      },
      {
        "as": "route",
        "if": { "$eq": [{ "$ref": ["recovery", "action"] }, "inspect_live_state"] },
        "then": {
          "steps": [
            {
              "as": "packet",
              "call": "work_evidence",
              "args": { "id": { "$ref": ["input", "task"] } }
            }
          ],
          "return": {
            "action": "inspect_live_state",
            "stage": { "$ref": ["packet", "current_stage"] },
            "sources": {
              "$map": {
                "over": { "$ref": ["packet", "required"] },
                "as": "source",
                "value": {
                  "id": { "$ref": ["source", "id"] },
                  "state": { "$ref": ["source", "state"] }
                }
              }
            }
          }
        },
        "else": { "steps": [], "return": { "action": { "$ref": ["recovery", "action"] } } }
      }
    ],
    "return": { "$ref": ["route"] }
  }
}
```

From the checkout, pass the request on standard input:

```sh
node memory.mjs codemode --db "$DB" --scope example/main < recipe.json
```

The result is a JSON object containing `version`, `calls`, and `value`. Intermediate tool results stay in the recipe. The app still needs to inspect live effects and meet all workflow requirements before it acts. The recipe neither advances the task nor replays work.

## Compose a recipe

- A block has `steps` and a `return` expression. A call step uses `as`, `call`, and optional `args`. An `if` step uses `as`, a boolean `if` expression, and `then` and `else` blocks. Only the selected branch runs. Both branches must use allowed tools.
- Use `$ref` with a path beginning at `input` or an earlier binding. Use numeric indices for arrays. Test optional fields with `$exists`, compare scalar values with `$eq`, and select fields from array items with `$map`. Mapping does not call tools.
- A run uses one SQLite read snapshot. Its limit is 24 steps across branches, 16 tool calls, 20 items per map, and 16 KiB for the returned value. Run errors return no partial recipe result.

## Authority and compatibility

Recipes are available on normal MCP connections, including trusted working-write connections. Shared-read and operator connections do not expose the runner. The read-only allowlist does not include writes, proposals, approvals, or QMD. Recipes cannot start processes.

The design adapts [Pi Codemode](https://docs.pi.dev/latest/codemode)'s tool discovery, data-dependent calls, and selected results with a [CLI](https://docs.pi.dev/latest/cli)-friendly JSON entry point. It does not run Pi JavaScript scripts verbatim. Memory interprets only the recipe operators above; there is no JavaScript evaluator, shell, or host-tool bridge.
