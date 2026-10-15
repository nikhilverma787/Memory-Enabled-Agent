# Database Schema & Migrations

The platform uses PostgreSQL 16 with `pgvector`, managed via **13 sequential, idempotent SQL migrations** in `supabase/migrations/`.

## Migrations Overview

| Migration | Purpose | Key Tables / Objects |
|---|---|---|
| `001_extensions.sql` | Extensions & cosine fallback | `vector`, `uuid-ossp`, `pgcrypto`, `public.cosine_distance(float8[], float8[])` |
| `002_users.sql` | User accounts | `public.users` |
| `003_sessions.sql` | Chat sessions | `public.sessions` |
| `004_messages.sql` | Session messages & turn idempotency | `public.messages`, `messages_session_turn_unique` |
| `005_conversation_turns.sql` | Cross-session RAG turns | `public.conversation_turns`, `vector(1536)` HNSW cosine index, FTS GIN index |
| `006_memories.sql` | Long-term memories | `public.memories`, `idx_memories_one_active_per_key` partial unique index |
| `007_agent_tools_and_memory.sql` | Tool audit, queue, memory vectors | `public.tool_executions`, `public.background_jobs`, `memories.embedding_vec` + `confidence` |
| `008_agent_checkpoints.sql` | Optional LangGraph checkpoints | `public.agent_checkpoints`, `public.agent_checkpoint_writes` |
| `009_gmail_integration_and_approvals.sql` | OAuth tokens & HITL approvals | `public.user_integrations`, `public.pending_actions`, `public.action_audit_log` |
| `010_background_jobs_hardening.sql` | Worker leases & idempotency | `idempotency_key`, `locked_at`, `locked_by`, stale recovery index |
| `011_security_and_oauth_states.sql` | OAuth CSRF, JWT revocation, rate limits | `public.oauth_states`, `public.revoked_tokens`, `public.rate_limit_buckets`, nullable `encrypted_refresh_token` |
| `012_oauth_pkce.sql` | RFC 7636 PKCE (`S256`) | Nullable `code_verifier` column on `public.oauth_states` |
| `013_hardening_cascades_and_summarization.sql` | Session summarization & FK cascades | Allows `session_summarization` job type and adds `ON DELETE CASCADE` FKs to `public.users(id)` |

## Running Migrations

```bash
npm run db:migrate
```

## Retrieval Query Plan & Benchmarks (`M-4`)

Verified via `npx tsx scripts/explain-and-benchmark.ts` against `pgvector/pgvector:pg16` (`vector(1536)` with HNSW cosine ops):

- **HNSW kNN Scan (`conversation_turns` — 1,000 rows):**
  ```text
  Limit  (cost=66.05..87.43 rows=5 width=24) (actual time=0.242..0.266 rows=5 loops=1)
    Buffers: shared hit=198
    ->  Index Scan using idx_conversation_turns_hnsw_cosine on conversation_turns
          Order By: (embedding_vec <=> $1::vector)
          Filter: (user_id = $2::uuid)
  Planning Time: 0.114 ms
  Execution Time: 0.280 ms
  ```
- **Latency Comparison (Native `pgvector <=>` vs. PL/pgSQL `cosine_distance(float8[], float8[])`):**

| Turns | Method | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Speedup |
|---:|---|---:|---:|---:|---:|---:|
| 100 | Native `pgvector` | 2.00 | 1.92 | 2.75 | 3.10 | 114.20x |
| 100 | Custom `float8[]` | 228.93 | 183.10 | 622.03 | 638.72 | 1.0x |
| 500 | Native `pgvector` | 6.86 | 6.67 | 8.38 | 8.53 | 132.63x |
| 500 | Custom `float8[]` | 909.91 | 893.10 | 1026.29 | 1096.56 | 1.0x |
| 1000 | Native `pgvector` | 11.80 | 11.65 | 12.96 | 15.57 | 153.76x |
| 1000 | Custom `float8[]` | 1814.99 | 1787.14 | 1959.51 | 2183.27 | 1.0x |

> Note: Production vector queries in `lib/db/queries/memories.ts` and `lib/db/queries/conversation-turns.ts` pre-filter strictly by `user_id = $1` (plus `status`, expiry, and `embedding_model`) before distance sorting so multi-tenant volume never crowds out a user's relevant rows from the candidate set. The HNSW benchmark above reflects single-tenant vector scan performance on `pgvector/pgvector:pg16`.
