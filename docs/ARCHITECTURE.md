# System Architecture

## High-Level Topology

```
Browser (localhost:3001)
  │
  ▼
Frontend Next.js App (client/)
  └─ client/app/api/v1/[...path]/route.ts  (Catch-all BFF proxy; streams text/event-stream)
       │
       ▼
Backend Next.js App (localhost:3000)
  ├─ middleware.ts                  (Allow-listed CORS via CORS_ALLOWED_ORIGINS)
  ├─ app/api/v1/**/route.ts         (withApiHandler + requireUser + Postgres rate limiter)
  ├─ lib/modules/*                  (Service facade layer)
  ├─ lib/chat/orchestrator.ts       (Atomic turn lifecycle + idempotency + SSE streaming)
  │    ├─ lib/chat/context-builder.ts + token-budget.ts
  │    ├─ lib/agent/runtime.ts      (LangGraph StateGraph + ToolExecutor)
  │    └─ lib/db/queries/*          (Parameterized raw SQL via pg Pool)
  └─ scripts/worker.ts              (FOR UPDATE SKIP LOCKED polling worker)
```

---

## 1. Chat Turn Execution Lifecycle (`lib/chat/orchestrator.ts`)

1. **Ownership & Rate Limit**: Routes authenticate with `requireUser` (Supabase Auth JWT or local HS256 JWT checked against `public.revoked_tokens`) and enforce `enforceRateLimit` via `public.rate_limit_buckets`.
2. **Atomic Turn Initialization (`initializeChatTurnMessages`)**: Inside a transaction, inserts or resolves the `user` message by `(session_id, client_turn_id)` and creates/locks the paired `assistant` message with `status = 'pending'`.
   - If the turn already completed, returns the cached assistant reply immediately (idempotency).
   - If a previous attempt failed (`status = 'failed'`), resets the row to `pending` so retries do not create duplicate assistant messages.
3. **Context Assembly (`buildConversationContext`)**:
   - Hybrid long-term memory retrieval (`retrieveRelevantMemoriesForContext`: vector cosine distance `<= 0.55` + FTS).
   - Cross-session turn retrieval (`searchUserHistory`: HNSW-compatible CTE `<=>`, PL/pgSQL `cosine_distance`, or `websearch_to_tsquery` FTS).
   - Last 12 completed messages in the active session.
   - Model-aware `enforceTokenBudget`, accounting for `DEFAULT_SYSTEM_PROMPT`, agent instructions, and registered tool schemas. Throws HTTP `400 MESSAGE_TOO_LARGE` if the prompt exceeds budget.
4. **LangGraph Agent Execution (`AgentRuntime.run`)**:
   - Uses a fresh `attemptId` per run so failed retries never load corrupted partial checkpoint state.
   - `understand_objective` replaces the system prompt cleanly without duplicating message history.
   - `agent_decision` compacts older tool observations if multi-step tool outputs approach the model context limit, then invokes `LLMRouter` (with exponential retry + fallback chain).
   - `invoke_tools` enforces `maxToolExecutions` across all calls, detects repeated `(name, canonicalArgs)` pairs across the entire run, emits native `assistant.tool_calls` + `role: "tool"` messages (or ReAct text when in text fallback mode), and runs `ToolExecutor.executeTool`.
   - On `ProviderError` or `finishReason === "error"`, marks the assistant message `status = 'failed'`, skips turn indexing and memory extraction, and surfaces HTTP `502` so the client can safely retry.
5. **Post-Turn Indexing & Background Extraction**:
   - Completed turns are indexed inline into `public.conversation_turns`; on embedding failure, a `turn_indexing` job is enqueued for retry.
   - A `memory_extraction` job is enqueued for the background worker (`scripts/worker.ts`).

---

## 2. Security & Approval Architecture

- **Tool-Level Approval Boundary (`ToolExecutor.executeTool`)**: Tools marked `requiresApproval: true` (`gmail_trash_email`, `gmail_archive_email`, `gmail_delete_draft`) cannot execute directly from either LangGraph or `/api/v1/mcp`. Instead, `ToolExecutor` records a `waiting_for_approval` entry in `public.pending_actions` with a canonical SHA-256 `content_hash` and returns `APPROVAL_REQUIRED:<actionId>`.
- **Email Sending**: `gmail_send_email` is intentionally absent from `ToolRegistry`. Drafts (`gmail_create_draft`) create a `pending_actions` row, and actual sending occurs exclusively through `POST /api/v1/actions/:id/approve` (requiring a valid `contentHash` and row-level `FOR UPDATE` lock).
- **OAuth 2.0 CSRF & PKCE (`lib/integrations/gmail/gmail-oauth.ts`)**: `connect` persists a single-use cryptographic `nonce` + RFC 7636 `code_verifier` in `public.oauth_states`, sets an `httpOnly` `gmail_oauth_nonce` cookie, and sends `code_challenge` (`S256`). The `callback` route requires an authenticated user (`requireUser`), verifies the HMAC state, checks user ID + cookie nonce equality, and atomically deletes the row while forwarding `code_verifier`.
- **Execution Telemetry (`lib/observability/tracer.ts`)**: `TraceCollector` records per-node LangGraph spans (`traceId`, `spanId`, `durationMs`, `status`) and computes `estimatedCostUsd` saved in `messages.api_metadata`.
- **Untrusted Content Delimiters**: Email headers and bodies are stripped of control characters / embedded delimiter tokens and wrapped in randomized per-call boundary markers (`[Untrusted Email Content (<hex>)]`) to mitigate indirect prompt injection.
