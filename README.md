# Conversation AI — Memory-Enabled Agentic Platform

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

A full-stack Next.js 15 + TypeScript conversational AI platform featuring a LangGraph.js tool-calling agent, cross-session vector + full-text retrieval, persistent long-term user memories, a Postgres-backed job worker, a Streamable HTTP MCP endpoint, and a human-in-the-loop approval flow for sensitive Gmail actions.

---

## Live Demo Walkthrough

![Conversation AI Walkthrough](docs/demo.gif)

> Full high-resolution recording: [docs/demo.mp4](docs/demo.mp4) (signup, SSE streaming, LangGraph tool execution, cross-session memory recall, and memory settings UI).

---

## Key Capabilities

- **LangGraph.js Agent Runtime (`lib/agent/runtime.ts`)**: Typed `StateGraph` (`understand_objective → agent_decision ⇄ invoke_tools → complete_task`) with native `tool_calls` + `role: "tool"` formatting, JSON/ReAct fallback parsing, non-adjacent loop detection, step/tool/timeout limits, and real-time SSE agent progress streaming (`/api/v1/chat/stream`, delivering resolved answers in chunked events).
- **Model-Aware Token Budgeting (`lib/chat/token-budget.ts`)**: Accounts for system prompt, session summary, agent instructions, tool JSON schemas, recent messages, memories, and cross-session excerpts upfront, and compacts older tool observations between multi-step iterations while protecting the current user turn by role.
- **Hybrid Memory & Cross-Session Retrieval**:
  - **Long-term memories**: Structured Zod-validated LLM fact extraction (`confidence >= 0.70`, evidence-quote grounding, semantic near-duplicate dedup, plus whole-word heuristic fallback in `mock` mode), key-based atomic superseding (`idx_memories_one_active_per_key`), and tenant-first vector + Unicode FTS hybrid retrieval (`retrieveRelevantMemoriesForContext`).
  - **Cross-session search**: Native `pgvector` per-tenant vector retrieval scoped by `embedding_model`, falling back to PL/pgSQL `cosine_distance(float8[], float8[])` and GIN `websearch_to_tsquery` / `to_tsquery` FTS.
- **Human-in-the-Loop Approvals (`lib/agent/approval/approval-service.ts`)**:
  - `gmail_create_draft` prepares drafts cleanly without sending; sensitive mutations (**dispatching emails** via `POST /api/v1/actions/:id/approve`, `gmail_trash_email`, `gmail_archive_email`, `gmail_delete_draft`, and taint-gated memory writes after reading untrusted emails) require explicit interactive approval stored in `public.pending_actions` with canonical SHA-256 `content_hash` verification.
  - Enforced inside `ToolExecutor.executeTool` across **both** the chat graph and `/api/v1/mcp` (`gmail_send_email` is not registered as a callable tool; `/approve` rejects MCP Bearer tokens and requires an interactive cookie session + same-origin `Origin`).
- **Streamable HTTP MCP Server (`app/api/v1/mcp/route.ts`)**: Stateless Streamable HTTP built on `@modelcontextprotocol/sdk`, supporting `initialize`, `notifications/*` (HTTP 202), `ping`, `tools/list` (with `readOnlyHint`/`destructiveHint` annotations), `tools/call` (returning `isError: true` on tool failures), and JSON-RPC batches.
- **Background Worker (`scripts/worker.ts`)**: Standalone polling worker (`npm run worker`) using `FOR UPDATE SKIP LOCKED` leasing, stale-lease recovery, and exponential backoff (`2s, 8s`; `max_retries=3` before dead-lettering) for `memory_extraction`, `turn_indexing`, `memory_indexing`, and `session_summarization`.
- **Tool Catalog**: **6 built-in tools** (`search_conversation_history`, `get_user_context`, `manage_memory`, `list_sessions`, `calculate`, `retrieve_memories`) and **12 Gmail tools** (`gmail_search_emails`, `gmail_get_email`, `gmail_get_thread`, `gmail_list_drafts`, `gmail_create_draft`, `gmail_update_draft`, `gmail_delete_draft`, `gmail_get_labels`, `gmail_archive_email`, `gmail_trash_email`, `gmail_mark_read`, `gmail_mark_unread`) when `GMAIL_MCP_ENABLED=true` (**18 total**), all validated with Zod schemas (`validationSchema`).

---

## Quick Start

### Option A: Single-Command Docker Stack (Recommended)

Start PostgreSQL (`pgvector`), run all 13 migrations, and boot the backend (`:3000`), frontend (`:3001`), and background worker in one command:

```bash
npm run docker:init   # generates random AUTH_SECRET / ENCRYPTION_SECRET in gitignored .env
docker compose up --build
```

Run the entire verification suite (typecheck, lint, formatting, unit tests, and DB-backed integration tests) with one command:

```bash
docker compose --profile test run --rm test
```

### Option B: Local Development (Postgres via Docker)

#### 1. Start PostgreSQL with `pgvector`

```bash
docker compose up -d postgres
```

> Note: Compose binds host port `127.0.0.1:5434` by default (override via `POSTGRES_HOST_PORT=5432`) so it never collides with local PostgreSQL instances (`5432` / `5433`). All Compose containers talk over `postgres:5432` internally.

### 2. Configure environment variables

```bash
cp .env.example .env.local
# If using Docker Postgres with Option B, set DATABASE_URL port to 5434:
# DATABASE_URL=postgresql://postgres:postgres@localhost:5434/conversation_ai
```

Generate 32-byte secrets for `AUTH_SECRET` (required unless Supabase Auth is configured) and `ENCRYPTION_SECRET` (required when `GMAIL_MCP_ENABLED=true`):

```bash
openssl rand -hex 32
```

For real LLM calls (e.g., OpenAI or Gemini via its OpenAI-compatible endpoint):

```env
# OpenAI
LLM_PROVIDER=openai
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o-mini

# Or Google Gemini via OpenAI-compatible endpoint
# LLM_PROVIDER=openai
# LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
# LLM_API_KEY=...
# LLM_MODEL=gemini-2.5-flash

# Local Ollama
# LLM_PROVIDER=ollama
# LLM_BASE_URL=http://localhost:11434/v1
# LLM_MODEL=llama3.1
```

### 3. Install dependencies and apply all 13 migrations

```bash
npm install
npm run db:migrate
```

### 4. Start backend, frontend, and worker

```bash
npm run dev
```

- **Frontend**: `http://localhost:3001` (proxies `/api/v1/*` via `client/app/api/v1/[...path]/route.ts`)
- **Backend API**: `http://localhost:3000`
- **Health Check**: `GET http://localhost:3000/api/v1/health`

---

## Verification & Scripts

| Command | Description |
|---|---|
| `npm run typecheck` | TypeScript checks for backend (`tsconfig.json`) and frontend (`client/tsconfig.json`) |
| `npm run lint` | ESLint across all source files |
| `npm run format` | Prettier formatting check |
| `npm run test:unit` | Fast DB-free unit tests (`tests/unit/`) |
| `npm run test:integration` | Postgres + pgvector integration & concurrency tests (`tests/integration/`) |
| `npm run eval` | Live retrieval (Recall@K, MRR) and tool-choice evaluation (requires `LLM_API_KEY` / `EMBEDDING_API_KEY`) |
| `npm run worker` | Run the background job worker loop |
| `npm run build` | Production build for backend and frontend |

---

## Live Evaluation Results (`npm run eval`)

Measured at `2026-12-10T07:29:30.732Z` against live `gemini-embedding-001` and `gemini-3.5-flash-lite` on the production SQL retrieval paths (`+40` cross-tenant distractors, `n = 8`), production agent system prompt (`n = 14`), and structured LLM memory extractor (`n = 10`). See [Evaluation Report](docs/EVAL.md) for the full breakdown.

| Suite | Metric | Measured Result | Notes |
|---|---|---|---|
| Production SQL Retrieval | `Recall@1` / `Recall@3` | `75.0%` (`6 / 8`) | Tested via `retrieveRelevantMemoriesForContext` & `searchCrossSessionTurns` (`n = 8`, `+40` distractor tenants); global memories rank before contextual ones (`MRR 0.800`, `nDCG@3 0.750`) |
| Production SQL Retrieval | `Tenant/Supersede Clean` | `100.0%` (`8 / 8`) | Zero cross-tenant or superseded memory leakage |
| Agent Tool-Choice | Accuracy (`TP/FP/TN/FN`) | `100.0%` (`14 / 14`) | `buildAgentSystemInstruction(registry)` (`9/0/5/0`, `Precision 100.0%`, `Recall 100.0%`) |
| Memory Extraction | Precision / Recall / F1 | `100.0% / 100.0% / 100.0%` | `extractFactsWithLLM` across `n = 10` turns (`4 / 4` canonical key matches) |

---

## Documentation

- [Architecture Overview](docs/ARCHITECTURE.md)
- [API Reference](docs/API.md) & [OpenAPI Spec](docs/openapi.yaml)
- [Database Schema & Migrations](docs/DATABASE.md)
- [Architecture Decisions (ADRs)](docs/DECISIONS.md)
- [Evaluation Report](docs/EVAL.md)
- [Original PRD](docs/PRD.md)
