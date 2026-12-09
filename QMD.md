# Configure QMD retrieval models

Literal search needs no models. QMD adds local embedding, query expansion, and reranking for hybrid retrieval over current graph knowledge. The installer uses the defaults below, unless the operator provides a local alternative for a role.

| Server environment variable | Role | Default model |
| --- | --- | --- |
| `QMD_EMBED_MODEL` | Encodes documents and queries for vector matching | EmbeddingGemma 300M Q8_0 |
| `QMD_GENERATE_MODEL` | Generates related searches | QMD query expansion 1.7B Q4_K_M |
| `QMD_RERANK_MODEL` | Scores candidates against the query | Qwen3 reranker 0.6B Q8_0 |

## Swap a model

1. Obtain a GGUF file from a source you trust. Check its license and that it supports the intended role in the pinned QMD version. File readiness checks do not establish compatibility or search quality.
2. Set the role's variable to the **absolute path of a regular local `.gguf` file**. Set it in the MCP server's environment, not in a chat message. For a terminal launch, for example:

   ```sh
   QMD_EMBED_MODEL=/absolute/path/to/embedding-model.gguf \
     node memory.mjs mcp --db "$DB" --scope example/main
   ```

   Use the same settings when running `node install.mjs` if you want it to provision only the roles you have left at their defaults.
3. Reconnect and call `memory_qmd_status` with `{}`. Check that the role says `custom` and `file_ready: true`. Then run `memory_semantic_search` for a query with a known relevant node. Inspect the hits before relying on the new models.

Unsetting a variable and reconnecting selects the default for that role. A custom model set gets its own derived index. The first search with a new set may take longer. Prior index files still occupy local disk space; switching models does not change the SQLite knowledge store. Keep the QMD cache private because its corpus and indexes can contain knowledge text.

Agents can call `memory_qmd_status` to discover these settings without reading local model paths. Only the operator can change the connection environment. If model selection, availability, or search fails, use `memory_search` and tell the operator which check failed.
