# Architecture Documentation — API-First Architecture

## Overview

The application follows an **API-First Modular Architecture** built on TypeScript and Next.js App Router. The backend provides a fully versioned, secure REST API (`/api/v1/*`) decoupled from presentation, powered by domain services, centralized error handling, PostgreSQL with `pgvector`, and multi-tiered agentic context retrieval.

```
+----------------------------------------------------------------------------------------------------+
|                                    Client Layer (client/)                                          |
|   client/views/              client/components/chat/       client/components/memory/  client/ui/   |
+----------------------------------------------------------------------------------------------------+
                                      |  (REST API calls to /api/v1/*)
                                      v
+----------------------------------------------------------------------------------------------------+
|                                  API Routing Layer (app/api/v1/)                                   |
|   /auth/*      /chat/*      /sessions/*      /history/*      /memories/*      /mcp      /health    |
+----------------------------------------------------------------------------------------------------+
       |                                      |                                       |
       v                                      v                                       v
+------------------------+  +-----------------------------------+  +---------------------------------+
|  Auth & Security Guard |  | Centralized Error Handling & DTOs |  |     Zod Validation Layer        |
|  - JWT Bearer / Cookie |  | - ApiError / ApiResponse          |  |  - Auth, Chat, Session, Memory  |
|  - requireUser()       |  | - formatErrorResponse()           |  |    schemas                      |
+------------------------+  +-----------------------------------+  +---------------------------------+
                                              |
                                              v
+----------------------------------------------------------------------------------------------------+
|                                   Domain Services (lib/modules/)                                   |
|   auth.service.ts   chat.service.ts   session.service.ts   memory.service.ts   history.service.ts  |
|                                       mcp-tools.ts                                                 |
+----------------------------------------------------------------------------------------------------+
                                              |
                     +------------------------+------------------------+
                     |                                                 |
                     v                                                 v
+-----------------------------------------+   +------------------------------------------------------+
|       Chat & Retrieval Orchestration    |   |               Resilient LLM Router Engine            |
|  - Token Budget Allocation (lib/chat/)  |   |  - Primary / Fallback Providers (Gemini / Mock)      |
|  - Multi-Session pgvector Retrieval     |   |  - Bounded Retries & Exponential Backoff             |
|  - Exact Conversation Turn Hierarchy    |   |  - Strict Timeout Enforcement & Circuit Breaker      |
|  - Memory Supersession & Deduplication  |   |  - Inline Resilient Embedding Pipeline               |
+-----------------------------------------+   +------------------------------------------------------+
                     |                                                 |
                     +------------------------+------------------------+
                                              v
+----------------------------------------------------------------------------------------------------+
|                                Data Access Layer (lib/db/queries/)                                 |
|   users.sql / sessions.sql / messages.sql / conversation-turns.sql / memories.sql                  |
+----------------------------------------------------------------------------------------------------+
                                              |
                                              v
+----------------------------------------------------------------------------------------------------+
|                                PostgreSQL Database (conversation_ai)                               |
|   - public.users                (002_users.sql)              - Authentication & Profiles           |
|   - public.sessions             (003_sessions.sql)           - Sessions & Project Isolation        |
|   - public.messages             (004_messages.sql)           - Exact Turns & Full-Text Search      |
|   - public.conversation_turns   (005_conversation_turns.sql) - HNSW pgvector (1536d) & Multi-turn  |
|   - public.memories             (006_memories.sql)           - Key Integrity, Status & Deduplication|
+----------------------------------------------------------------------------------------------------+
```

---

## Key Architectural Principles

1. **API-First & Headless Separation**:
   - The application functions as an autonomous API engine under `/api/v1/`.
   - All presentation views and components reside in `client/` and interact exclusively through `/api/v1/` endpoints.

2. **Thin Route Handlers & Rich Domain Services**:
   - HTTP routes in `app/api/v1/` are strictly controllers: they authenticate, parse/validate request bodies via Zod, invoke the domain service (`lib/modules/`), and wrap the response via `lib/api/responses.ts`.
   - Business logic, transactional workflows, and cross-model orchestration live in `lib/modules/`.

3. **Standardized Response and Error Envelope**:
   - Every endpoint produces predictable JSON:
     - Success: `{ "success": true, "data": ..., "meta": { "timestamp": "...", "requestId": "..." } }`
     - Error: `{ "success": false, "error": { "code": "...", "message": "...", "details": ... } }`

4. **Multi-Tiered Context Engineering & Agentic Patterns**:
   - Dynamic token budgeting prevents token bloat and context exhaustion.
   - Long-term memory extraction and transactional superseding (`status = 'superseded'`).
   - Cross-session retrieval powered by 1536-dimensional native `pgvector` HNSW index (`<=>` cosine distance operator) with fallback to custom SQL math and full-text search.

5. **Model Context Protocol (MCP) Integration**:
   - Exposes standardized tool discovery (`list_tools`) and tool execution (`call_tool`) at `/api/v1/mcp` for agent interoperability.

6. **Model-by-Model Database Migrations**:
   - Single-model migrations in `supabase/migrations/001_...` to `006_...` keep schema evolution transparent, atomic, and maintainable.
