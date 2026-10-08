# Database Schema & Migrations

The platform uses PostgreSQL 16 with `pgvector`, managed via **12 sequential, idempotent SQL migrations** in `supabase/migrations/`.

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

## Running Migrations

```bash
npm run db:migrate
```
