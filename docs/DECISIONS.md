# Architecture Decision Records (ADRs)

## ADR-001: Parameterized Raw SQL (`pg`) Over an ORM
- **Context**: The platform relies on `pgvector` HNSW expressions (`<=>`), PL/pgSQL fallback functions, partial unique indexes (`WHERE status = 'active' AND key IS NOT NULL`), and `FOR UPDATE SKIP LOCKED` job leasing.
- **Decision**: Use a thin `pg` Pool wrapper (`lib/db/client.ts`) with parameterized queries and explicit `withTransaction` helpers.
- **Consequence**: Full control over lock semantics, CTE index hints, and atomic idempotency without ORM query-builder workarounds.

## ADR-002: Dual Vector Storage (`vector(1536)` + `float8[]`) with FTS Fallback
- **Context**: Managed Postgres environments vary in `pgvector` availability.
- **Decision**: Store embeddings in both native `vector(1536)` (for tenant-first filtered vector search) and `float8[]` (for PL/pgSQL `cosine_distance`), falling back to `websearch_to_tsquery` / `to_tsquery` FTS when embeddings are disabled or unavailable.
- **Consequence**: Retrieval degrades gracefully without failing chat turns; `EMBEDDING_DIMENSIONS` must match the `vector(N)` schema column (checked with startup warning at worker startup).

## ADR-003: Single Unified Approval Boundary (`pending_actions` + Executor Enforcement)
- **Context**: Having both a LangGraph `interrupt()` node and `pending_actions` caused dead-end turns and allowed MCP callers to bypass graph-level approval routing or self-approve actions.
- **Decision**: Remove the dead `interrupt()` node and `gmail_send_email` tool. Enforce `requiresApproval` inside `ToolExecutor.executeTool`, recording `pending_actions` with SHA-256 `content_hash` verified on `POST /api/v1/actions/:id/approve`. Require interactive cookie auth + same-origin check on `/approve` and `/reject`, and strip `contentHash` from agent tool responses.
- **Consequence**: Every entry point (agent graph and MCP) shares one non-bypassable approval policy, and external MCP bearer clients cannot self-approve sensitive actions.

## ADR-004: Fresh Thread IDs Per Attempt & Background-Only Memory Extraction
- **Context**: Reusing LangGraph `thread_id` across failed-turn retries replayed partial state through append reducers, and inline memory extraction duplicated work in the request path.
- **Decision**: Generate a fresh attempt UUID per `AgentRuntime.run` invocation, make checkpointer attachment explicit/opt-in, and run LLM-based memory extraction asynchronously in the polling worker (`scripts/worker.ts`).
- **Consequence**: Retries are deterministic, request latency is lower, and `markJobFailed` exponential backoff retries execute properly.
