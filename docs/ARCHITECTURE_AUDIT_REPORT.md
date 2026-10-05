# Comprehensive Architecture Audit & Baseline Report

> **Project:** Conversation AI — Memory-Enabled Agentic AI Platform  
> **Date:** November 2026  
> **Role:** Principal Software Architect, Senior Backend/Frontend Engineer, AI Agent Engineer, Application Security Engineer

---

## 1. Executive Summary & Repository Topology

The repository is a production-oriented, memory-enabled AI conversational platform consisting of:
- **Backend API & Agent Core:** Next.js 15 App Router running at root (`app/api/v1/`), LangGraph.js cyclical agent runtime (`lib/agent/`), PostgreSQL 16 with `pgvector` (`lib/db/`), Model Context Protocol (MCP) server & client (`lib/modules/mcp/`), Gmail integration with OAuth 2.0 and Human-in-the-Loop (HITL) cryptographic approval gate (`lib/integrations/gmail/`, `lib/agent/approval/`).
- **Frontend Application:** Separate Next.js 15 client at `client/` running on port 3001, providing chat interfaces, action cards, memory management, and account settings.

### Initial Quality Baseline
- **Automated Tests:** 23 test suites, 188 tests passing (`npm test`).
- **TypeScript:** Strict typecheck passing (`npm run typecheck`).
- **ESLint:** 0 errors (`npm run lint`).
- **Database:** PostgreSQL 16 + pgvector with 9 applied migrations (`supabase/migrations/`).

---

## 2. Baseline Architecture Audit Findings

### 1. Implemented Modules
- **PostgreSQL 16 & pgvector Persistence:** Connection pooling (`lib/db/client.ts`), parameterized queries, transactions, HNSW cosine index (`<=>`) on 1536-dimensional embeddings for episodic conversation turns and durable memories.
- **LangGraph.js Agent State Machine:** Multi-node cyclical graph (`understand_objective`, `agent_decision`, `invoke_tools`, `approval_interruption`, `complete_task`) with ReAct iterative execution and circuit breakers.
- **Context Governance (Knapsack Token Allocator):** Greedy LIFO packing algorithm enforcing strict $W = 2,816$ tokens context ceiling (`lib/chat/token-budget.ts`).
- **Cryptographic Human-in-the-Loop Guard:** SHA-256 payload verification before email dispatch (`lib/agent/approval/approval-service.ts`).
- **Authentication & Authorization:** Scoped session and message ownership checks, bcrypt password hashing, JWT stateless tokens, and rate limiting.
- **Gmail Integration:** OAuth 2.0 flow with AES-256-GCM encrypted refresh tokens at rest, thread retrieval, search, drafting, sending, and label management.

### 2. Partially Implemented Modules
- **Frontend API Communication:** `client/services/api.ts` only exports a base URL helper. Components throughout `client/components/` and `client/views/` use hardcoded `fetch('/api/v1/...')` calls with duplicate headers, missing correlation IDs, and unstandardized error handling.
- **Chat Initialization Workflow:** `ChatLandingPageView.tsx` performs two sequential requests: creates a session, then sends the first message. If the message fails, the user is left with a zombie empty session.
- **Draft Lifecycle in MCP Tools:** `gmail-service.ts` supports `updateDraft` and `deleteDraft`, but `GMAIL_TOOLS` in `lib/modules/mcp/gmail-tools.ts` lacks corresponding tool definitions.
- **Outbound MCP Client Context Isolation:** `lib/modules/mcp/mcp-client.ts` discards `ToolExecutionContext`, making outbound calls blind to the authenticated user ID and session context.
- **Background Worker Concurrency & Stale Job Recovery:** `fetchPendingJobs` lacks atomic `FOR UPDATE SKIP LOCKED` row locking, and there is no lease timeout recovery for jobs stuck in `status = 'processing'` if a worker crashes.

### 3. Duplicated Modules
- **Memory Extraction:** Performed in three distinct places:
  1. Synchronously in `lib/chat/orchestrator.ts` via `extractAndSaveMemoriesInline`.
  2. In the LangGraph graph via `memoryExtractionNode` (`lib/agent/graph/nodes/memory.ts`).
  3. In `lib/jobs/worker.ts` via `enqueueBackgroundJob("memory_extraction", ...)`.
- **Agent State Modeling:** Both `AgentStateTracker` (`lib/agent/state.ts`) and `AgentStateAnnotation` (`lib/agent/graph/state.ts`) exist.

### 4. Unused Modules
- `lib/auth/supabase-client.ts`: Unused browser client stub (the backend connects directly via `pg.Pool`).
- `lib/modules/mcp/mcp-tools.ts`: Redundant 5-line wrapper around `getToolRegistry().listTools()`.

### 5. Modules with Unclear Responsibilities
- `lib/agent/runtime.ts` vs `lib/agent/graph/builder.ts`: `runtime.ts` dynamically compiles `buildAgentGraph` on every request rather than caching the compiled graph by configuration.
- `lib/modules/mcp/` vs `lib/integrations/gmail/`: Tools and integration services split across arbitrary folders.
- `client/views/` vs `client/components/`: State and API requests mixed across views and presentational components.

### 6. Circular Dependencies & Coupled Imports
- Import chain between `ToolRegistry`, `gmail-tools`, `approvalService`, and `gmailService`.
- Import chain between `chatService`, `orchestrator`, and `memory-extractor`.

### 7. Separation of Concerns Violations
- `orchestrator.ts` performs database writes, context building, agent execution, title generation, turn indexing, and job queueing in a single procedural block.
- Frontend components format raw HTTP requests and headers inline.

### 8. Unnecessarily Synchronous Operations
- `extractAndSaveMemoriesInline` runs inside the critical user-facing chat path in `orchestrator.ts`, blocking the response while performing pattern matching and database upserts.
- Graph compilation runs on every turn instead of being cached.

### 9. Security Deficiencies
- Outbound MCP tools lack verified user scoping.
- Production startup does not validate whether embeddings are set to `mock` or `none`.
- Canonical approval payload hash does not explicitly bind account identity and email attachment metadata.

### 10. Missing Tests
- Frontend centralized API client tests (correlation ID, abort signal, error envelopes).
- Approval payload tampering and replay attacks.
- Concurrent approval race condition (`FOR UPDATE` locking).
- Stale job recovery and retry backoff.
- Atomic session creation with initial turn.
- Production embedding startup validation.

---

## 3. Targeted Refactoring & Hardening Roadmap

1. **Phase 2:** Establish Frontend/Backend Boundary, Central Typed API Client, Atomic Session Creation, and remove dead modules.
2. **Phase 3:** Backend Architecture & Layered Service Abstractions.
3. **Phase 4:** Agent Runtime Optimization (Graph Caching) & Authoritative Async Memory Processing.
4. **Phase 5:** Complete MCP Tools (`updateDraft`, `deleteDraft`) & Hardened Approval State Machine.
5. **Phase 6:** Security Hardening (Payload Hashing, Production Embedding Guard).
6. **Phase 7:** Automated Test Expansion & Verification.
