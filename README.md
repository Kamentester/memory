# Memory

**Give your agent a way to pick up where it left off.** Memory is a local MCP server for the decisions, evidence, and methods worth keeping between sessions. Start a new chat or connect a second MCP client. The agent can open the same task, see what passed, find the decision that shaped the work, and check what still needs attention.

- **Task management built in.** Track tasks by project and branch, set acceptance criteria, record checks and blockers, and save a checkpoint. A fresh session can recover what's done, what is blocked, and what to check next.
- **Dynamic workflows that adapt to evidence.** Build a reviewed plan for the task, assemble reusable blocks, and add a reasoning step when the work calls for it. When a source changes, reopen steps that relied on it and retain work whose evidence still applies.
- **Teach a method once.** Review a useful playbook or assemble independently checked blocks into a workflow for the task at hand.
- **Keep durable changes reviewable.** Agents can prepare proposals. The operator commits the reviewed change through a separate connection. The database stays on your machine.

## Try it without model downloads

Requires Node.js 24 or later on a POSIX system. Optional semantic search also requires npm.

```sh
git clone https://github.com/Kamentester/memory.git
cd memory
NODE="$(command -v node)"
ENTRY="$(pwd -P)/memory.mjs"
DB="$(pwd -P)/local/memory.sqlite"
"$NODE" "$ENTRY" init --db "$DB"
```

Register a local **stdio** MCP server in your client. Use the absolute Node executable in `NODE` as the command. Give it these arguments as separate values:

```text
<absolute path to memory.mjs>
mcp
--db
<absolute path to memory.sqlite>
--scope
example/main
```

Reconnect and ask your agent: “Call `memory_status` and tell me which collection and scope you opened.” The MCP tool list explains [when to use each tool](MEMORY-TOOLS.md); no skill is required. If the agent should update tasks, notes, or follow-ups, add `--working-write`. Open another session with the same database and scope, then ask the agent to recover the task and identify the next check.

Keep the operator connection separate. Use the [operator review guide](MCP-REVIEW.md) or the [reference operator client](OPERATOR-CLIENT.md) to approve changes. To try a reviewed workflow without importing any prior records, start with the [neutral starter pack](PORTABLE.md).

## Add semantic search

Run `"$NODE" "$(pwd -P)/install.mjs" --db "$DB"` from the checkout. The optional installer provisions QMD and about 2.1 GiB of default models. Then call `memory_semantic_search` to find related concepts or paraphrases. Literal search remains available through `memory_search`. Models, search indexes, and the default SQLite store stay under `local/`.

**You can choose the local model for each QMD role.** Set one or more environment variables in the MCP server configuration, then reconnect. See [QMD model setup and diagnostics](QMD.md).

## Explore the system

- [Architecture](architecture.md): data ownership, revision checks, trust boundaries, and retrieval.
- [Native tools](MEMORY-TOOLS.md): reviewed graph changes, task state, notes, and follow-ups without a skill.
- [Evidence and resumable work](TASK-EVIDENCE.md): required sources, checked results, and selective reuse.
- [Optional recipes](CODEMODE.md): combine bounded read-only calls over MCP or the CLI.
- [Dynamic workflows](WORKFLOWS.md): compose and review steps, choose a reasoning method for an observed gap, and revise the plan when evidence changes.
- [Standing principles and playbooks](PLAYBOOKS.md): turn repeatable work into reviewed guidance.
- [Local decision models](DECISION-MODELS.md): pass selected evidence to a local runner and check the returned citations.
- [Knowledge maintenance](KNOWLEDGE-MAINTENANCE.md): revise related records together and configure a shared read view.
- [Working with your agent](COACHING.md): opt-in coaching and voice preferences.
- [Reasoning profiles](REASONING.md): configure the stages and checks the reasoning tool offers.

The service starts with each MCP connection and needs no background daemon. For terminal use, `node memory.mjs tools --db "$DB"` lists tool schemas, and `node memory.mjs call TOOL --db "$DB"` accepts one JSON object on stdin. Run `node --test memory.test.mjs` for the regression suite without downloading models. To upgrade an existing Memory database at schema version 2 through 9, run `init` against it. It keeps its records and collection ID.

Memory is [MIT licensed](LICENSE). QMD and model weights have their own upstream terms.
