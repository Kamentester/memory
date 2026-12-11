# Set up Memory

You need Node.js 24 or later on a POSIX system and an agent client that supports local MCP servers over stdio. Git downloads the source. npm is required only if you install optional semantic search.

## Try it without model downloads

Run these commands in a terminal:

```sh
git clone https://github.com/Kamentester/memory.git
cd memory
NODE="$(command -v node)"
ENTRY="$(pwd -P)/memory.mjs"
DB="$(pwd -P)/local/memory.sqlite"
"$NODE" "$ENTRY" init --db "$DB"
```

In the client's MCP server settings, use the absolute Node executable in `NODE` as the command. Give it the following arguments as separate values:

```text
<absolute path to memory.mjs>
mcp
--db
<absolute path to memory.sqlite>
--scope
example/main
```

Reconnect and ask your agent: “Call `memory_status` and tell me which collection and scope you opened.” Use the same database and scope in each session that should share the work. Add `--working-write` if you want that agent to update tasks, notes, and reminders. The [tool list](MEMORY-TOOLS.md) describes when to make each call. An agent needs no skill or hook to use it.

Keep the operator connection separate. Follow the [operator review guide](MCP-REVIEW.md) or use the [reference operator client](OPERATOR-CLIENT.md) to approve lasting changes. The [neutral starter pack](PORTABLE.md) gives you a workflow to try without importing any prior records.
### Connect from Pi

After initialization, register the same stdio server and check it:

```sh
pi mcp add memory -- "$NODE" "$ENTRY" mcp --db "$DB" --scope example/main
pi mcp list
```

This command updates your user-level Pi configuration. In an open Pi session, run `/reload`, then ask Pi to call the status tool from the `memory` server. The server name distinguishes it from any built-in memory tools. Keep the operator connection outside the agent's tool list.


## Add semantic search

From the checkout, run:

```sh
"$NODE" "$(pwd -P)/install.mjs" --db "$DB"
```

The optional installer provisions QMD and about 2.1 GiB of default models. Then use `memory_semantic_search` for related ideas or paraphrases. Literal search remains available through `memory_search`. Models, search indexes, and the default SQLite database stay under `local/`. You can swap individual models in the server environment. See [QMD setup and diagnostics](QMD.md).

## Use the terminal

The server starts with each MCP connection and needs no background daemon. Use `node memory.mjs tools --db "$DB"` to see the schemas and `node memory.mjs call TOOL --db "$DB"` to send one JSON object on stdin. Run `node --test memory.test.mjs` for the regression suite without model downloads. To upgrade a database from schema version 2 through 9, run `node memory.mjs init --db "$DB"` against it and reconnect. Memory keeps the records and collection ID.

## Back up and recover a collection

Create a private backup directory and choose a new absolute file path:

```sh
mkdir -m 700 "$HOME/memory-backups"
BACKUP="$HOME/memory-backups/before-upgrade.sqlite"
"$NODE" "$ENTRY" backup "$BACKUP" --db "$DB"
```

`backup` copies the whole collection, including every scope, and checks the SQLite snapshot before saving it. It does not overwrite files. Keep the backup private. Search indexes, model files, and client configuration are separate.

To test recovery, connect a read-only client to the backup path with the original scope. Confirm the collection ID with `memory_status`, reopen a known record, and recover a known task. To resume working, use `backup` again with the snapshot as `--db` and a new destination in a private directory. Point the client at that new copy. Keep the original and the backup until you verify recovery.

Before upgrading, stop Memory clients, take a backup, and preserve the previous release. Test the new release on a separate copy first. If an upgrade fails, reconnect the previous release to a new copy of the pre-upgrade backup. Do not open a migrated database with an older server.


## Technical guides

- [Evidence and resumable work](TASK-EVIDENCE.md): required sources, checked results, and selective reuse.
- [Optional recipes](CODEMODE.md): combine read-only calls over MCP or the CLI.
- [Local decision models](DECISION-MODELS.md): supply selected evidence to a local runner and check the returned citations.
- [Knowledge maintenance](KNOWLEDGE-MAINTENANCE.md): revise related records together and configure a shared read view.
- [Reasoning profiles](REASONING.md): configure the reasoning stages and checks.
- [Architecture](architecture.md): data ownership, revision checks, trust boundaries, and retrieval.

[Back to Memory](README.md).
