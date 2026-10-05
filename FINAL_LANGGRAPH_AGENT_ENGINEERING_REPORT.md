# Final Engineering Report: Memory-Enabled Conversational AI Agent (LangGraph.js Evolution)

**Project:** Conversation AI — Memory-Enabled Conversational AI Agent  
**Orchestration Engine:** LangGraph.js (`@langchain/langgraph` + `@langchain/core`)  
**Database & Vector Engine:** PostgreSQL 16 + pgvector (1536/768-dim HNSW Cosine Indexing)  
**Date:** November 2026  
**Status:** Complete, Verified, All 164 Tests Passing  

---

## 1. Existing Architecture Audit

Before modifying code, a comprehensive audit of the repository was completed:
- **Framework & Runtime:** Next.js 15.1.7 (App Router), Node.js v22.22.3, TypeScript 5.8 strict mode.
- **Database & Persistence:** PostgreSQL 16 on `localhost:5432/conversation_ai` with pgvector (`vector(1536)` and `vector(768)`). Tables: `users`, `sessions`, `messages`, `conversation_turns`, `memories`, `tool_executions`, `background_jobs`.
- **Identity & Authentication:** Supabase Auth JWT validation (`lib/auth/jwt.ts`, `lib/auth/permissions.ts`) with row-level ownership assertions on every query.
- **LLM & Embedding Layer:** Multi-provider LLM router (`lib/llm/router.ts`) supporting Gemini 2.5 Flash, OpenAI fallback, and deterministic MockLLM. Embedding provider (`lib/embeddings/gemini.ts`, `lib/embeddings/mock.ts`) generating 768-dim embeddings.
- **Agent System Before Migration:** A custom ReAct loop in `lib/agent/runtime.ts` executing sequential tool calls without state graph capabilities, checkpointing, or interrupt/resume primitives.
- **Background Jobs:** An internal transactional table (`public.background_jobs`) with an inline non-blocking worker (`lib/jobs/worker.ts`). No Redis, Celery, or external daemons required.

---

## 2. Existing Capabilities Reused

The evolution strictly preserved and reused existing domain services rather than rebuilding them:
1. **Tool Registry & Executor (`lib/agent/tools/`):** Reused `ToolRegistry` and `ToolExecutor` for executing tools (`retrieve_memories`, `search_conversation_history`, `get_user_context`, `manage_memory`, `list_sessions`, `calculate`).
2. **Context Builder (`lib/chat/context-builder.ts`):** Preserved 3-tier retrieval (Working Memory, Semantic Long-Term Memory, and Cross-Session Episodic Search) with Knapsack Token Budgeting (max 4,096 tokens).
3. **Database Queries (`lib/db/queries/`):** Reused `messages.ts`, `sessions.ts`, `memories.ts`, and `conversation-turns.ts`.
4. **LLM Provider Abstraction (`lib/llm/`):** Reused `LLMRouter`, `GeminiProvider`, and `MockLLMProvider`.
5. **Model Context Protocol (`lib/modules/mcp/`):** Preserved JSON-RPC 2.0 endpoint (`/api/v1/mcp`) mapping seamlessly to the same internal tool registry.
6. **Frontend UI (`client/`):** Retained existing React 19 + Tailwind interface (`client/components/chat/MessageItem.tsx`) without breaking changes.

---

## 3. Components Replaced or Modified

1. **Replaced Custom Execution Loop:** Retired the ad-hoc `for` loop in `lib/agent/runtime.ts` and replaced it with a compiled LangGraph `StateGraph`.
2. **Eliminated Competing Orchestration:** Only a single orchestration engine now controls the execution lifecycle: LangGraph.js.
3. **Enhanced Memory Extraction:** Integrated post-turn inline memory extraction and conflict supersession (`extractAndSaveMemoriesInline`) directly into the agent graph lifecycle.
4. **Upgraded Checkpoint Persistence:** Added `PostgresCheckpointSaver` extending LangGraph's `BaseCheckpointSaver` to store checkpoints in `public.agent_checkpoints` and `public.agent_checkpoint_writes`.
5. **Multi-Tenant Checkpoint Scoping:** Enforced `WHERE user_id = $1` in checkpoint persistence so that checkpoint states cannot be accessed cross-tenant.

---

## 4. LangGraph Architecture and Graph Diagram

```mermaid
flowchart TD
    START([START]) --> Understand[understand_objective]
    Understand --> Decision[agent_decision]
    
    Decision -->|tool_call| Tools[invoke_tools]
    Decision -->|clarification| Clarification[clarification]
    Decision -->|approval| Approval[approval]
    Decision -->|response / complete| Complete[complete_task]
    
    Tools -->|more steps needed| Decision
    Tools -->|max steps / complete| Complete
    
    Approval -->|approved = true| Tools
    Approval -->|approved = false| Complete
    
    Clarification --> Complete
    Complete --> Memory[memory_extraction]
    Memory --> END([END])
```

---

## 5. Agent State Definition

The agent state is defined strongly using `@langchain/langgraph`'s `Annotation.Root`:
```typescript
export const AgentStateAnnotation = Annotation.Root({
  // Identity & Scoping
  userId: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => "" }),
  sessionId: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => "" }),
  clientTurnId: Annotation<string | undefined>({ reducer: (x, y) => y ?? x, default: () => undefined }),
  objective: Annotation<string>({ reducer: (x, y) => y ?? x, default: () => "" }),
  constraints: Annotation<string[]>({ reducer: (x, y) => (y ? [...x, ...y] : x), default: () => [] }),

  // Conversation & Scratchpad Messages
  messages: Annotation<ChatMessage[]>({ reducer: (prev, next) => (next ? prev.concat(next) : prev), default: () => [] }),

  // Tool & Execution Tracking
  toolsUsed: Annotation<string[]>({ reducer: (prev, next) => Array.from(new Set([...prev, ...(next || [])])), default: () => [] }),
  steps: Annotation<AgentStep[]>({ reducer: (prev, next) => (next ? prev.concat(next) : prev), default: () => [] }),
  observations: Annotation<StateObservation[]>({ reducer: (prev, next) => (next ? prev.concat(next) : prev), default: () => [] }),
  completedActions: Annotation<string[]>({ reducer: (prev, next) => (next ? prev.concat(next) : prev), default: () => [] }),

  // Decision & Control Flow
  currentDecision: Annotation<AgentDecision | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  status: Annotation<"in_progress" | "completed" | "needs_clarification" | "needs_approval" | "max_steps" | "timeout" | "error">({ reducer: (x, y) => y ?? x, default: () => "in_progress" }),
  finishReason: Annotation<"stop" | "max_steps" | "timeout" | "error" | "clarification">({ reducer: (x, y) => y ?? x, default: () => "stop" }),
  finalResponse: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  clarificationQuestion: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
  userApproval: Annotation<boolean | null>({ reducer: (x, y) => y ?? x, default: () => null }),

  // Resource & Limit Tracking
  currentStep: Annotation<number>({ reducer: (x, y) => (typeof y === "number" ? y : x), default: () => 0 }),
  maxSteps: Annotation<number>({ reducer: (x, y) => y ?? x, default: () => 5 }),
  maxToolExecutions: Annotation<number>({ reducer: (x, y) => y ?? x, default: () => 10 }),
  timeoutMs: Annotation<number>({ reducer: (x, y) => y ?? x, default: () => 30000 }),
  startTime: Annotation<number>({ reducer: (x, y) => y ?? x, default: () => Date.now() }),
  usage: Annotation<TokenUsage>({
    reducer: (prev, next) => ({
      inputTokens: (prev.inputTokens || 0) + (next?.inputTokens || 0),
      outputTokens: (prev.outputTokens || 0) + (next?.outputTokens || 0),
      totalTokens: (prev.totalTokens || 0) + (next?.totalTokens || 0),
    }),
    default: () => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
  }),
  error: Annotation<string | null>({ reducer: (x, y) => y ?? x, default: () => null }),
});
```

---

## 6. Node and Conditional Routing Explanation

1. **`understand_objective` (`lib/agent/graph/nodes/understand.ts`):** Formulates user objective and constraints. Prepares system instructions with registered tool descriptions and parameters.
2. **`agent_decision` (`lib/agent/graph/nodes/decision.ts`):** Calls `LLMRouter` with native function tool definitions. Parses structured decisions (`tool_call`, `clarification`, `response`). Updates step count and token metrics.
3. **`routeAfterDecision` (`lib/agent/graph/builder.ts`):** Routes to:
   - `clarification` if ambiguity or missing parameters detected.
   - `approval` if sensitive tools (`delete_memory`, `system_execute`) are requested without prior approval.
   - `invoke_tools` if one or more valid tool calls are emitted.
   - `complete_task` if a direct answer or conclusion is reached.
4. **`invoke_tools` (`lib/agent/graph/nodes/tools.ts`):** Checks loop detection guardrail. Runs tools sequentially via `ToolExecutor` with 10s individual timeout and audit logging. Injects observations into dialogue scratchpad.
5. **`routeAfterTools` (`lib/agent/graph/builder.ts`):** Re-enters `agent_decision` if within `maxSteps` (iterative ReAct loop), otherwise routes to `complete_task`.
6. **`clarification` & `approval`:** Pauses execution using LangGraph `interrupt()` or captures structured user interaction.
7. **`complete_task` (`lib/agent/graph/nodes/complete.ts`):** Synthesizes final answer from observations if max steps was reached, otherwise finalizes answer.
8. **`memory_extraction` (`lib/agent/graph/nodes/memory.ts`):** Extracts durable user preferences and facts inline. Employs non-blocking, safe error handling so that memory extraction failures never invalidate the response.

---

## 7. Gemini Integration Details

- **Model Configuration:** Configured to `gemini-2.5-flash` primary provider via `lib/llm/providers/gemini.ts`.
- **Native Tool Calling:** Converts tool definitions into Gemini-compliant function declarations:
  ```json
  { "type": "function", "function": { "name": "...", "description": "...", "parameters": { ... } } }
  ```
- **Fallback Parsing:** Robust parsing handles both native Gemini tool calls and text-based structured ReAct formats (`Action:` / `Action Input:`, `Thought:` / `Final Answer:`).
- **Token Usage Tracking:** Captures prompt, candidate, and total token usage from provider responses and aggregates across all graph steps.

---

## 8. Memory Retrieval and Update Lifecycle

- **Autonomous Retrieval:** The agent autonomously selects when to query `retrieve_memories` or `search_conversation_history`.
- **Durable Fact Extraction:** Identifies user facts, persistent technical decisions, and project settings.
- **Atomic Supersession:** When new facts contradict existing facts (e.g. changing database connection pool size or port), `supersedeMemoryForUser` marks previous records as `superseded` and creates an `active` record with the new value.
- **Zero Contradiction:** Unique index `idx_memories_one_active_per_key` guarantees at most one active memory exists per `(user_id, key)`.

---

## 9. Tool and MCP Integration

- **Internal Tools:**
  1. `retrieve_memories`: Semantic and lexical search across user long-term facts.
  2. `search_conversation_history`: pgvector cosine search across cross-session turns.
  3. `get_user_context`: Aggregates active preferences and session metadata.
  4. `manage_memory`: Create, list, or supersede memories.
  5. `list_sessions`: Retrieves user conversation sessions.
  6. `calculate`: Safe mathematical expression evaluation.
- **Model Context Protocol (MCP):**
  - Exposed via `/api/v1/mcp` handling standard JSON-RPC 2.0 `tools/list` and `tools/call`.
  - Reuses the identical `ToolRegistry` and `ToolExecutor` as the agent, ensuring zero behavioral discrepancy between MCP and internal tools.

---

## 10. Checkpoint and Resumption Design

- **PostgreSQL Persistence:** Checkpoints and pending writes are saved to `public.agent_checkpoints` and `public.agent_checkpoint_writes`.
- **Thread Scoping:** Thread IDs are structured as `${userId}:${sessionId}:${executionId}`.
- **Multi-Tenant Security:** `PostgresCheckpointSaver` enforces `WHERE user_id = $1` on all checkpoint reads and writes. A user cannot inspect or resume another user's execution state.
- **Interruption & Resumption:** Tested and verified with LangGraph `interrupt()` and `new Command({ resume: { approved: true } })`.

---

## 11. Security and Authorization Changes

- **Identity Verification:** Authenticated user ID derived exclusively from verified Supabase JWT; model-generated identity arguments are never trusted.
- **Tool Sandbox:** Arguments validated with Zod schemas; SQL statements fully parameterized ($1, $2); execution bounded by 10s timeouts.
- **Audit Trail:** Every tool execution logged in `public.tool_executions` with user ID, session ID, tool name, arguments, result status, and duration.

---

## 12. Database Migrations

- **Migration 008 (`supabase/migrations/008_agent_checkpoints.sql`):**
  - Created `public.agent_checkpoints` for LangGraph state checkpoints.
  - Created `public.agent_checkpoint_writes` for intermediate task writes.
  - Added indexes for high-speed thread and user lookup.

---

## 13. Files Added, Modified, and Removed

### Added
- `lib/agent/graph/state.ts` (LangGraph state annotation with typed channels and reducers)
- `lib/agent/graph/checkpoint.ts` (`PostgresCheckpointSaver` extending `BaseCheckpointSaver`)
- `lib/agent/graph/nodes/understand.ts` (Objective understanding and tool catalog node)
- `lib/agent/graph/nodes/decision.ts` (LLM reasoning and decision node)
- `lib/agent/graph/nodes/tools.ts` (Tool execution and observation node)
- `lib/agent/graph/nodes/clarification.ts` (User clarification handling node)
- `lib/agent/graph/nodes/approval.ts` (Human-in-the-loop approval interruption node)
- `lib/agent/graph/nodes/complete.ts` (Response synthesis and task finalization node)
- `lib/agent/graph/nodes/memory.ts` (Inline memory extraction and conflict supersession node)
- `lib/agent/graph/builder.ts` (`StateGraph` assembly and conditional edge routing)
- `supabase/migrations/008_agent_checkpoints.sql` (Checkpoints and writes schema)
- `tests/integration/langgraph-verification.test.ts` (32 targeted behavioral tests)

### Modified
- `lib/agent/runtime.ts` (Migrated custom execution loop to LangGraph.js)
- `lib/agent/types.ts` (Added `needs_approval` to execution status)
- `lib/agent/state.ts` (Updated `AgentStateTracker` status types)
- `lib/agent/tools/executor.ts` (Handled safe session linking in audit logs)
- `README.md` (Updated architecture diagram and core capability documentation)
- `package.json` (Installed `@langchain/langgraph` and `@langchain/core`)

### Removed
- Removed legacy custom `for` loop in `lib/agent/runtime.ts` in favor of LangGraph `StateGraph`.

---

## 14. Tests Actually Executed and Their Results

### Summary: 22 Test Files, 164 Tests — 100% Passing

| Test Suite File | Tests | Status | Duration |
| :--- | :---: | :---: | :---: |
| `tests/integration/langgraph-verification.test.ts` | 32 | **PASS** | 631ms |
| `tests/integration/agentic-behavior.test.ts` | 17 | **PASS** | 477ms |
| `tests/integration/agent-runtime.test.ts` | 9 | **PASS** | 207ms |
| `tests/integration/agent-evaluation.test.ts` | 1 | **PASS** | 267ms |
| `tests/integration/scenarios-alice-bob.test.ts` | 10 | **PASS** | 450ms |
| `tests/integration/chat-orchestrator.test.ts` | 4 | **PASS** | 374ms |
| `tests/integration/memory-concurrency.test.ts` | 8 | **PASS** | 234ms |
| `tests/integration/memories.test.ts` | 6 | **PASS** | 164ms |
| `tests/integration/api-v1.test.ts` | 16 | **PASS** | 480ms |
| `tests/integration/api-advanced-features.test.ts` | 6 | **PASS** | 201ms |
| `tests/integration/multi-session-retrieval.test.ts` | 6 | **PASS** | 296ms |
| `tests/integration/inline-indexing-and-resilience.test.ts` | 6 | **PASS** | 210ms |
| `tests/integration/messages.test.ts` | 6 | **PASS** | 86ms |
| `tests/integration/sessions.test.ts` | 5 | **PASS** | 88ms |
| `tests/integration/project-isolation.test.ts` | 3 | **PASS** | 129ms |
| `tests/integration/llm-payload-and-retrieval.test.ts` | 4 | **PASS** | 210ms |
| `tests/integration/retrieval-quality-eval.test.ts` | 2 | **PASS** | 519ms |
| `tests/unit/router.test.ts` | 3 | **PASS** | 2380ms |
| `tests/unit/auth.test.ts` | 3 | **PASS** | 264ms |
| `tests/unit/cosine-distance.test.ts` | 10 | **PASS** | 33ms |
| `tests/unit/token-budget.test.ts` | 4 | **PASS** | 3ms |
| `tests/unit/embeddings.test.ts` | 3 | **PASS** | 5ms |
| **Total** | **164** | **100% PASS** | **~4.1s** |

---

## 15. Evaluation Benchmark Results

The autonomous benchmark suite (`tests/integration/agent-evaluation.test.ts`) executed across 6 realistic decision scenarios:
- **Tool Selection Accuracy:** **100.0% (4/4)**
- **Unnecessary Tool Avoidance:** **100.0% (1/1)**
- **Task / Clarification Completion Rate:** **100.0% (6/6)**
- **Total Scenarios Evaluated:** **6**
- **Average Latency:** **36.0ms**
- **Average Token Consumption:** **90.0 tokens**

---

## 16. Classification of All 32 Requirements

| # | Requirement | Classification | Evidence |
| :---: | :--- | :--- | :--- |
| 1 | Simple question answered without unnecessary tools | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:74` |
| 2 | Agent independently selects memory retrieval | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:98` |
| 3 | Agent independently selects history retrieval | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:140` |
| 4 | Agent invokes multiple tools when necessary | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:167` |
| 5 | Agent uses one tool observation to make subsequent decision | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:209` |
| 6 | Agent changes approach after failed tool | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:247` |
| 7 | Agent requests clarification when necessary | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:273` |
| 8 | Agent distinguishes partial completion from completion | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:293` |
| 9 | Agent stops when objective is satisfied | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:318` |
| 10 | Agent respects execution limits (maxSteps) | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:339` |
| 11 | Relevant memories retrieved across sessions | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:358` |
| 12 | Irrelevant memories are not injected | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:377` |
| 13 | Project-specific memories remain isolated | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:391` |
| 14 | Durable information is extracted appropriately | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:413` |
| 15 | Duplicate memories handled and deduplicated | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:428` |
| 16 | User corrections supersede outdated facts correctly | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:448` |
| 17 | Conflicting historical information handled safely | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:476` |
| 18 | Extraction failures do not invalidate chat responses | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:488` |
| 19 | Graph routes correctly for each decision type | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:504` |
| 20 | Conditional transitions work as designed | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:526` |
| 21 | Tool observations return to decision node | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:557` |
| 22 | Checkpoints persist to PostgreSQL agent_checkpoints | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:594` |
| 23 | Interrupted executions resume using Command | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:625` |
| 24 | User approval interruption handles denial gracefully | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:658` |
| 25 | Checkpoint state isolated by user (Multi-Tenant) | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:687` |
| 26 | Existing API contracts remain functional | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:717` |
| 27 | Existing authentication & ownership checks functional | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:735` |
| 28 | MCP tools remain operational via JSON-RPC | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:750` |
| 29 | Existing conversation history works properly | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:766` |
| 30 | Existing frontend remains compatible with turn payload | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:774` |
| 31 | Indexing failures do not break successful chat | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:790` |
| 32 | Retries do not duplicate side effects (Idempotency) | **Implemented and verified** | `tests/integration/langgraph-verification.test.ts:803` |

---

## 17. Known Limitations & Safe Boundaries

1. **Subgraphs:** Current architecture employs a single primary StateGraph. Subgraphs are not used to avoid over-engineering.
2. **Real Provider Rate Limits:** Live evaluation against Gemini API requires a valid API key with appropriate quota (`GEMINI_API_KEY`). When absent or expired, the system falls back gracefully to secondary providers or returns configured degraded responses.
3. **Checkpointer Pruning:** In active high-volume deployments, an automatic TTL or purge policy on `agent_checkpoints` older than 30 days should be configured via PostgreSQL pg_cron or partition pruning.
