# Maintain source-backed knowledge

Use a knowledge account to review related assertions together without copying their bodies. A source is a graph node of kind `source`. An account pins that node's ID and revision, the original URI, the original's SHA-256 digest, and the member node revisions. The operator checks that the URI and digest describe the original. Memory records them without fetching it.

Use `memory_account` with `action: "read"`, an account ID, and an optional revision. On a private connection, specify `audience: "shared"` to read a shared account. Open pinned nodes by ID and revision. Check each current head before treating an old account as current.

## Review changes together

Call `memory_prepare` with `operation: "knowledge-batch"` and a payload with `nodes`, `edges`, and `accounts` arrays as needed. Use the change shapes from `memory_review_schema`. A batch supports up to 16 changes. Use `expected_revision: 0` for a new record.

To split or merge assertions, propose replacement nodes, update the relationships or account memberships, and explicitly retire any replaced records. Same-batch references pin the projected revisions. Inspect the before and after records and the retirement impact. If the result is acceptable, use [operator review](MCP-REVIEW.md) to commit the exact batch. A conflict applies none of the batch.

Before retirement, call `memory_account` with `action: "impact"`, the target `node`, `relationship`, or `account`, and its ID. The preview identifies relevant relationship and account references. Larger impacts report counts and an omission digest. Retirement does not silently remove relationships or erase evidence. To restore a retired record, open its historical revision and submit a reviewed put against its current retirement revision.

## Share selected records

Records default to private. At creation, choose `audience: "shared"` only for material intended for the entire shared audience. A shared relationship requires shared endpoints. A shared account requires a shared source and shared members. Audience is immutable. To publish a revised private assertion, review a new, independently shareable record with a different ID.

Launch a client with `--shared-read` to expose only shared graph reads and accounts. It offers no private graph reads, task tools, QMD, or commit tools. The operator must control startup and filesystem permissions. This is a tool-level view for a trusted local launcher, not a sandbox or per-person authorization scheme. Keep separate databases for groups that need separate administration or whose members must not share direct database access.
