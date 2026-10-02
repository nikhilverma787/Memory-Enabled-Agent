# Conversation AI — Memory-Enabled Agentic AI Platform

> **A production-grade, API-first conversational AI platform with genuine Agentic AI capabilities, pgvector episodic memory, long-term semantic user facts, governed token budgeting, and Model Context Protocol (MCP) integration.**

---

## Architecture Overview

The system strictly enforces separation of concerns between backend infrastructure and frontend user interfaces:

- **Backend API Service (`app/api/v1/`)**: Pure Next.js backend running on **`http://localhost:3000`**. Manages authentication, multi-tenant session scoping, multi-tier retrieval, token knapsack packing, ReAct agent execution, tool sandboxing, database persistence, and background jobs.
- **Autonomous Frontend UI (`client/`)**: Modern React 19 + Tailwind CSS application running on **`http://localhost:3001`**. Completely decoupled from backend routes; communicates with the backend exclusively over HTTP REST APIs via Next.js reverse-proxy rewrites (`/api/v1/:path*` &rarr; `http://localhost:3000/api/v1/:path*`).
- **PostgreSQL 16 + pgvector Engine**: Stores relational dialogue entities, 768-dimensional vector embeddings with HNSW cosine graph indexing, atomic memory keys, tool audit logs, and an ACID-backed asynchronous job queue.

```mermaid
flowchart TD
    subgraph Frontend ["Autonomous Client App (Port 3001)"]
        UI["React 19 + Tailwind Chat Canvas\n(client/views & components)"]
        Proxy["Reverse Proxy Rewrites\n(client/next.config.ts)"]
        UI -->|HTTP /api/v1/*| Proxy
    end

    subgraph Backend ["Backend API Service (Port 3000)"]
        Gateway["Next.js Route Handlers\n(app/api/v1/*)"]
        Limiter["Sliding-Window Rate Limiter\n(60 requests / minute)"]
        Auth["Supabase JWT Auth Guard\n(requireUser)"]
        AgentRuntime["Agentic ReAct Runtime\n(lib/agent/runtime.ts)"]
        Tools["Tool Registry & Sandbox\n(5 Registered Tools)"]
        ContextBuilder["Context Knapsack Packager\n(Max 4,096 Tokens)"]
        LLMRouter["Failover LLM Router\n(Gemini 2.5 Flash / Fallback)"]

        Gateway --> Limiter
        Limiter --> Auth
        Auth --> AgentRuntime
        AgentRuntime --> Tools
        AgentRuntime --> ContextBuilder
        ContextBuilder --> LLMRouter
    end

    subgraph Database ["PostgreSQL 16 + pgvector"]
        DB_Users[("public.users")]
        DB_Sessions[("public.sessions")]
        DB_Messages[("public.messages")]
        DB_Turns[("public.conversation_turns\n(HNSW Cosine Vector Index)")]
        DB_Memories[("public.memories\n(Key Deduplication Index)")]
        DB_Tools[("public.tool_executions\n(Audit Trail)")]
        DB_Jobs[("public.background_jobs\n(Transactional Job Queue)")]
    end

    subgraph Background_Workers ["Asynchronous Processing"]
        Worker["Background Worker (lib/jobs/worker.ts)\nFOR UPDATE SKIP LOCKED"]
        Worker -->|Extract Facts| DB_Memories
        Worker -->|Generate Embeddings| DB_Turns
    end

    Proxy -->|REST / JSON-RPC| Gateway
    Gateway --> DB_Sessions
    Gateway --> DB_Messages
    Gateway --> DB_Turns
    Gateway --> DB_Memories
    Tools --> DB_Tools
    Gateway -->|Enqueue Jobs| DB_Jobs
    Worker -->|Poll & Execute| DB_Jobs
```

---

## Core Capabilities

1. **Genuine Agentic AI (ReAct Pattern)**:
   - Implements a true `Thought -> Action -> Observation -> Final Answer` decision lifecycle.
   - 5 Built-in tools: `search_conversation_history`, `get_user_context`, `manage_memory`, `list_sessions`, and `calculate`.
   - Argument validation with Zod schemas, tenant permission boundaries, and 10s execution timeouts (`AbortSignal`).
   - Loop prevention guardrail and complete audit trail in `public.tool_executions`.

2. **Hierarchical 3-Tier Context Retrieval**:
   - **Tier 1 (Working Memory)**: Recent 12 messages from current session in chronological dialogue order.
   - **Tier 2 (Semantic Long-Term Memory)**: Active user preferences and project constraints with confidence scoring ($\ge 0.70$) and atomic key supersession (`idx_memories_one_active_per_key`).
   - **Tier 3 (Episodic Cross-Session Vector Search)**: Google `text-embedding-004` (768-dim) dense vector embeddings queried using native pgvector HNSW cosine distance (`<=>`), excluding the current session and gated by distance $\le 0.50$, with automatic PostgreSQL Full-Text Search fallback.

3. **Governed Token Budget Allocation (Knapsack Greedy Packing)**:
   - Hard context ceiling: **4,096 tokens**.
   - Output reserve: **1,024 tokens**; Safety margin: **256 tokens**; Memory cap: **400 tokens**; History cap: **600 tokens**.
   - Mathematically prevents prompt overflow, token waste, and "lost in the middle" hallucinations.

4. **Transactional Background Job Queue**:
   - PostgreSQL table `public.background_jobs` with non-blocking execution.
   - Polling worker using `FOR UPDATE SKIP LOCKED` for concurrency safety.
   - Automatically extracts enduring user preferences from completed turns and retries transient failures with exponential backoff ($2\text{s}, 8\text{s}, 32\text{s}$).

5. **Model Context Protocol (MCP JSON-RPC 2.0)**:
   - Exposes tools to external IDEs (Claude Desktop, Cursor) at `POST /api/v1/mcp`.
   - Adheres to Anthropic MCP Specification `2024-11-05`.

---

## Quick Start Guide

### 1. Prerequisites
- **Node.js**: v18+ (Node 20+ recommended)
- **PostgreSQL**: v16+ with `vector` extension (`pgvector` v0.8.0)
- **Google Gemini API Key**: Set in `.env.local`

### 2. Environment Configuration
Copy `.env.example` to `.env.local`:
```bash
cp .env.example .env.local
```

Ensure the following variables are configured in `.env.local`:
```env
# Database Configuration
DATABASE_URL=postgresql://rails:rails@localhost:5432/conversation_ai

# LLM & Embedding Providers
LLM_PROVIDER=gemini
LLM_MODEL=gemini-2.5-flash
GEMINI_API_KEY=your_gemini_api_key_here
EMBEDDING_PROVIDER=gemini
EMBEDDING_MODEL=text-embedding-004
EMBEDDING_DIMENSIONS=768

# Supabase Auth
SUPABASE_URL=http://localhost:54321
SUPABASE_ANON_KEY=your_anon_key_here
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key_here

# Frontend Configuration (client/.env.local)
NEXT_PUBLIC_API_URL=http://localhost:3000
```

### 3. Run Database Migrations
Apply all 7 modular migrations (extensions, users, sessions, messages, conversation turns, memories, agent tools):
```bash
npm run db:migrate
```

### 4. Start Development Servers
Start both backend (port 3000) and frontend (port 3001) concurrently:
```bash
npm run dev
```

Alternatively, run each service independently:
```bash
# Start Backend API only (port 3000)
npm run dev:backend

# Start Frontend UI only (port 3001)
npm run dev:frontend
```

Open [http://localhost:3001](http://localhost:3001) to access the chat web interface, or test the API directly at [http://localhost:3000/api/v1/health](http://localhost:3000/api/v1/health).

---

## Quality Verification & Testing

Every layer of the platform is backed by automated tests:

```bash
# 1. Strict TypeScript verification across backend and frontend
npm run typecheck

# 2. Run full Vitest suite (19 test files, 114 tests)
npm test

# 3. Execute all 24 cURL API endpoint scenarios
./scripts/verify_all_endpoints.sh

# 4. Run Playwright end-to-end browser tests
npm run test:e2e

# 5. Production build of backend and frontend
npm run build
```

---

## Postman API Collection

A complete, pre-configured Postman collection is included with automated token chaining and assertions:
- **Collection**: [`postman/Conversation_AI.postman_collection.json`](postman/Conversation_AI.postman_collection.json)
- **Environment**: [`postman/Conversation_AI.postman_environment.json`](postman/Conversation_AI.postman_environment.json)

To regenerate the collection at any time:
```bash
npm run generate:postman
```

---

## Detailed Documentation Guides

- 📘 **[System Architecture, Technology Stack, and Retrieval Guide](SYSTEM_ARCHITECTURE_AND_RETRIEVAL_GUIDE.md)**: Comprehensive deep dive into the 3-tier retrieval pipeline, Knapsack token packing, ReAct agent cycle, Turn 1 vs. Turn 2 prompt re-entry, and visual Mermaid diagrams.
- 📙 **[REST API Reference & Usage Guide](docs/API_DOCUMENTATION.md)**: Complete endpoint documentation, request/response examples, rate limiting headers, and cURL walkthroughs.
- 📗 **[OpenAPI 3.1.0 Specification](docs/openapi.yaml)**: Machine-readable OpenAPI contract.
- 📕 **[Database Schema & Migrations](docs/DATABASE.md)**: PostgreSQL schemas, tables, indexes, and constraints.
