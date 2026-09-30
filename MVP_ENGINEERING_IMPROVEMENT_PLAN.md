# Memory-Enabled Conversational Agent — MVP Engineering Improvement Plan

> **Purpose:** Give an AI coding assistant a practical, prioritized brief for improving the existing repository.
>
> **Important:** This plan is based on the code and source export reviewed so far. Confirm every finding against the current checkout, schema, migrations, and tests before changing anything. Do not assume a recommendation is still applicable if the code has changed.

## 1. Project context

The application is a conversational AI web app using:

- Next.js App Router, React, TypeScript, Tailwind CSS
- Supabase Auth and PostgreSQL
- PostgreSQL / pgvector for long-term memory
- Chat API and chat-turn orchestration
- LLM provider abstraction, registry, retry policy, and fallback routing
- Persistent sessions, messages, and memories
- Vitest and Playwright

## 2. Instructions for the AI coding assistant

Before editing:

1. Inspect the repository structure, package scripts, environment validation, database schema, migrations, and existing tests.
2. Map each recommendation to the actual implementation.
3. Mark each item **confirmed**, **partially implemented**, **not applicable**, or **already fixed**.
4. Cite the relevant file paths and explain the evidence.
5. Preserve the existing modular-monolith architecture unless a concrete requirement justifies a change.
6. Avoid broad rewrites, speculative abstractions, and unnecessary dependencies.
7. Make small, reviewable changes. Add or update tests with each behavior change.
8. Run relevant tests, lint, typecheck, and build. Report exactly what ran and its result.
9. Never claim a test or build passed unless it was actually executed successfully.
10. If a schema change is required, create a migration and explain deployment/rollback considerations.

First provide a concise audit summary and proposed implementation order. Then implement the highest-priority confirmed issues unless blocked or asked to review only.

## 3. Priority 0 — Correctness and production safety

### 3.1 Chat-turn idempotency

**Problem to verify:** An application-level check followed by an insert can create duplicate user messages or trigger duplicate LLM calls when requests arrive concurrently.

Requirements:

- Use a stable client-generated turn/request ID.
- Enforce uniqueness in the database for the appropriate scope, typically `(session_id, client_turn_id)`.
- Treat the database constraint as the concurrency guard; an existence check alone is insufficient.
- Make duplicate requests return or resume the existing turn rather than generate another answer.
- Associate the assistant response with the exact turn ID. Do not infer the relationship using timestamps.
- Define explicit turn states, such as `pending`, `generating`, `completed`, and `failed`, adapted to the current schema.
- Make state transitions safe under concurrent requests.
- Ensure a turn ID cannot be used to access another user's data.

Tests:

- Submit the same turn ID twice sequentially.
- Submit the same turn ID concurrently.
- Submit two different turn IDs concurrently in one session.
- Verify one user message and at most one assistant response per turn.
- Verify duplicate requests do not trigger duplicate provider generation.

### 3.2 Exact assistant-response association and recovery

**Problem to verify:** Looking for an assistant response by session and a timestamp after the user message can associate the wrong response with a turn.

Requirements:

- Link assistant messages to their originating turn using a turn ID or explicit parent-message relationship.
- Persist generation status and safe error information.
- Handle the case where the provider generates a response but saving it to the database fails.
- Make retries and recovery idempotent.
- Do not claim a message was saved unless persistence succeeded.
- Do not call the LLM again if a completed response already exists.

Tests:

- Assistant persistence fails after successful generation.
- Retry resumes or safely regenerates according to the chosen persistence design.
- Concurrent turns complete out of order but remain correctly associated.
- Duplicate request returns the correct turn's assistant response.

### 3.3 Prevent duplicate current-message context

**Problem to verify:** The orchestrator inserts the current user message before context construction. If the context builder also fetches recent messages and appends the current message separately, the prompt may contain it twice.

Requirements:

- Ensure the current user message appears exactly once in the final model input.
- Either exclude it from historical retrieval by ID or make the context builder own inclusion consistently.
- Keep message ordering deterministic.
- Avoid duplicate messages when rebuilding context for retries.

Tests:

- Inspect final prompt input and assert the current message occurs exactly once.
- Verify historical messages retain the correct order.
- Verify retrying a turn does not duplicate the current message.

### 3.4 Authentication and authorization

Requirements:

- Use one authoritative production authentication system. If Supabase Auth is selected, avoid a parallel custom password/session system unless there is a documented requirement.
- Remove hardcoded development secrets and insecure token fallbacks from production paths.
- Fail closed when required production auth configuration is missing.
- Treat middleware cookie-presence checks as navigation convenience only; verify the actual session/token server-side in protected APIs.
- Enforce ownership on every session, message, and memory read/write/delete operation.
- Do not assume Supabase Row Level Security automatically applies to arbitrary direct PostgreSQL connections. Confirm the connection mode and enforce authorization accordingly.
- Use appropriate CSRF protection for cookie-authenticated mutations.
- Add per-user rate limits and request/message size limits.
- Redact credentials, tokens, and sensitive prompt content from logs.

Tests:

- Expired, tampered, and missing token.
- Cross-user session, message, and memory access.
- Missing or invalid production configuration.
- CSRF behavior where applicable.

## 4. Priority 1 — Memory quality and LLM reliability

### 4.1 Make memory retrieval match the product promise

**Problem to verify:** The reviewed source appeared to configure a pgvector column while the retrieval implementation used keyword/full-text search. Confirm the current code.

Choose and document one honest MVP behavior:

**Option A — Semantic memory**
- Generate embeddings for memory content.
- Store embeddings in the configured vector column.
- Retrieve candidates using vector similarity.
- Combine semantic similarity with keyword relevance, importance, and recency where useful.
- Handle missing embedding configuration and embedding-provider failures gracefully.
- Add indexes appropriate to the actual vector operator and query pattern.

**Option B — Keyword memory**
- Keep PostgreSQL full-text/keyword retrieval.
- Update product and technical documentation so it does not promise semantic/vector retrieval.
- Keep the schema simple until vector retrieval is implemented.

Do not claim semantic search merely because a vector column exists.

### 4.2 Improve memory relevance and lifecycle

Requirements:

- Exclude deleted, expired, or superseded memories.
- Rank candidates using meaningful relevance signals.
- Apply a minimum relevance threshold.
- Do not fill unused context slots with arbitrary active memories.
- Prefer explicit user preferences and stable facts when relevant.
- Define how memories are created, updated, superseded, and deleted.
- Avoid storing unnecessary sensitive information.
- Treat retrieved memories and conversation text as untrusted data, not system instructions.
- Keep memory retrieval bounded by a token budget.

Tests:

- Irrelevant memory is excluded.
- Superseded/deleted memory is excluded.
- Relevant memory is selected.
- No memory is returned when nothing meets the relevance threshold.
- Embedding failure uses documented fallback behavior.
- A saved memory can influence a later conversation when relevant.
- Retrieved content cannot override system instructions.

### 4.3 Improve provider retry and fallback policy

Requirements:

- Retry transient errors: timeouts, rate limits, temporary unavailability, and network failures.
- Respect `Retry-After` when provided.
- Do not retry permanent errors such as invalid credentials or invalid requests.
- Fall back only for eligible provider failures.
- Set per-provider timeouts and an overall deadline for the provider chain.
- Support cancellation where safe.
- Bound retry counts and add jitter.
- Normalize optional token usage fields.
- Record provider, latency, retry count, outcome, and token usage without logging secrets or private prompts.
- Allow mock providers only in development/test; require explicit real-provider configuration in production.

Tests:

- Retryable timeout and rate limit.
- Rate limit with `Retry-After`.
- Permanent authentication failure does not waste retries.
- Fallback succeeds after eligible primary failure.
- All providers exhausted.
- Overall deadline is respected.
- Mock provider cannot be selected accidentally in production.

## 5. Priority 1 — Database integrity and performance

Inspect the existing schema and query plans before adding migrations or indexes.

Requirements:

- Add database constraints for idempotency and valid relationships.
- Link assistant responses to exact turns.
- Ensure foreign keys reference the canonical user identity model.
- Use transactions for related state changes where appropriate.
- Use cursor-based pagination for long message histories.
- Select only required columns.
- Add indexes based on actual query predicates and ordering.
- Track and validate migration versions.
- Make migrations safe for both clean and existing databases.
- Retain the current SQL layer if it is clear and safe; do not add an ORM solely for style.
- Use `EXPLAIN ANALYZE` with representative queries before claiming an index improves performance.

Example candidate indexes only. Adapt names/columns and check for duplicates before applying:

```sql
CREATE INDEX IF NOT EXISTS idx_messages_session_created
ON messages (session_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_user_updated
ON sessions (user_id, updated_at DESC);
```

Do not apply these blindly.

## 6. Priority 2 — Frontend and client data management

### 6.1 Keep state management simple

Do not introduce Redux Toolkit or Zustand unless the repository demonstrates a real need for complex shared client-side state.

Recommended division:

- React `useState`: local UI state, such as sidebar visibility and input text.
- React `useReducer`: chat interaction lifecycle if related state transitions become difficult to manage.
- Next.js routing: selected conversation/session identity.
- TanStack Query: server state such as sessions, user profile, and message history.
- Zod: request and form validation.
- React Hook Form: only if forms become sufficiently complex.

### 6.2 Consider TanStack Query

Consider `@tanstack/react-query` for:

- Session list fetching and caching.
- User profile fetching.
- Message history fetching.
- Loading and error states.
- Mutation handling and cache invalidation after session create/rename/delete.
- Controlled refetching and stale data management.

Adopt incrementally. Do not mirror all server data into a separate global store. If the existing fetching layer is simple and reliable, defer this dependency.

### 6.3 Chat UI improvements

- Separate loading and error states for independent requests.
- Prevent stale requests from overwriting newer state.
- Cancel obsolete fetches where appropriate.
- Close the mobile sidebar after navigation.
- Use accessible dialog semantics, focus management, and keyboard handling.
- Provide clear pending, failed, retry, and completed message states.
- Prevent duplicate submission while a turn is in progress, while retaining server-side idempotency as the real safeguard.

## 7. Priority 2 — Observability and operations

- Use structured logs with request ID, internal user ID, session ID, turn ID, provider, latency, and outcome.
- Do not log passwords, tokens, API keys, or complete private prompts by default.
- Track LLM latency, provider failure rate, retry count, token usage, and estimated cost.
- Track memory retrieval count, latency, and whether relevant memories were selected.
- Keep public health checks minimal; restrict detailed DB/provider diagnostics.
- Validate environment variables at startup.
- Document local setup, migrations, test commands, provider setup, and deployment.
- Define a backup/restore procedure for persistent user data.

## 8. Performance and cost controls

- Use token budgets, not only fixed message counts.
- Limit recent history and retrieve only relevant memories.
- Avoid duplicate context content.
- Cache embeddings for unchanged memory text.
- Avoid regenerating embeddings when memory content has not changed.
- Set maximum output tokens.
- Track usage per user/session.
- Use cheaper models for simple tasks only if quality remains acceptable.
- Paginate message history.
- Avoid Redis, Kafka, background job infrastructure, or a separate vector database until measured requirements justify them.

## 9. Architecture guidance

Keep the application as a modular monolith. Do not introduce microservices or agent frameworks for this MVP.

Suggested logical boundaries, adapted to the existing structure:

```text
src/
├── app/
│   ├── api/
│   │   ├── auth/
│   │   ├── chat/
│   │   ├── sessions/
│   │   └── memories/
│   └── dashboard/
├── components/
│   ├── chat/
│   ├── sessions/
│   ├── memories/
│   └── ui/
├── hooks/
├── lib/
│   ├── auth/
│   ├── chat/
│   │   ├── chat-orchestrator.ts
│   │   ├── context-builder.ts
│   │   └── turn-service.ts
│   ├── memory/
│   │   ├── memory-service.ts
│   │   ├── retrieval-service.ts
│   │   └── embedding-service.ts
│   ├── llm/
│   │   ├── router.ts
│   │   ├── providers/
│   │   ├── retry-policy.ts
│   │   └── errors.ts
│   ├── db/
│   │   └── queries/
│   └── validation/
└── types/
```

This is guidance, not a mandate to move files that already have good boundaries.

## 10. Definition of done

Do not mark the MVP production-ready until:

- [ ] Duplicate concurrent turns are handled safely.
- [ ] Assistant responses are linked to exact turns.
- [ ] Failed turns can be inspected and safely retried/recovered.
- [ ] Current user message appears exactly once in LLM context.
- [ ] Production authentication and ownership checks are verified.
- [ ] Memory retrieval behavior matches product documentation.
- [ ] Irrelevant/deleted/superseded memories are excluded.
- [ ] Provider retry/fallback behavior is tested.
- [ ] Cross-user access tests pass.
- [ ] Relevant unit and integration tests pass.
- [ ] Playwright critical user journey passes.
- [ ] Lint and TypeScript checks pass.
- [ ] Production build succeeds.
- [ ] Migrations work on a clean database.
- [ ] Production environment configuration is validated.
- [ ] Deployment and recovery documentation exists.

## 11. Recommended implementation order

1. **Audit:** inspect repository and mark each recommendation confirmed, partial, not applicable, or already fixed.
2. **Correctness:** idempotency, turn association, context duplication, persistence recovery.
3. **Security:** auth configuration, ownership, request limits, CSRF, logging.
4. **Memory:** implement vector retrieval or accurately scope keyword retrieval; improve ranking and lifecycle.
5. **LLM reliability:** retry classification, timeouts, fallback, production provider config.
6. **Tests:** add concurrency, failure, authorization, and cross-session memory tests.
7. **Frontend:** adopt TanStack Query only where it simplifies server-state handling; improve chat UI lifecycle.
8. **Release verification:** migrations, lint, typecheck, tests, build, E2E, deployment checks.

## 12. Constraints and non-goals

Do not:

- Rewrite the application from scratch.
- Introduce Redux just because this is an AI chat product.
- Add Zustand without a demonstrated shared client-state problem.
- Add Redis, Kafka, microservices, or a separate vector database without measured need.
- Add LangChain/LangGraph unless a concrete workflow requires them.
- Replace working modules solely to match the suggested folder structure.
- Make broad schema changes without migration and rollback planning.
- Claim production readiness without actually running the relevant verification commands.

## 13. Final instruction to the coding assistant

Work like a senior engineer responsible for a safe MVP release.

For every change:

1. Explain the confirmed problem briefly.
2. State the intended behavior.
3. Make the smallest maintainable change.
4. Add regression tests.
5. Run relevant checks.
6. Report changed files, migrations, test results, remaining risks, and anything not verified.

Prioritize correctness, security, and user trust over adding features or dependencies.
