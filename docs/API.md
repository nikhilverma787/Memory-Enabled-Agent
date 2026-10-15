# API Reference (v1)

Base URL: `/api/v1`

Protected endpoints authenticate via the `httpOnly` `session_token` cookie or `Authorization: Bearer <token>`.

See also [OpenAPI 3.1 Specification](openapi.yaml) and [Postman Collection](../postman/Conversation_AI.postman_collection.json).

---

## Health & Diagnostics

- `GET /api/v1/health` (unauthenticated): Liveness probe returning `{ status: "healthy", ready: true, version: "v1", timestamp }` without exposing provider or tool details.
- `GET /api/v1/admin/diagnostics` (authenticated): Full DB latency, `pgvector` version, configured LLM/embedding metadata, and registered tool inventory.

---

## Authentication (`/api/v1/auth/*`)

All auth mutation routes are rate-limited (`5 requests/min`).

- `POST /api/v1/auth/signup`: Body `{ email, password, displayName? }`. Sets `httpOnly` `session_token` cookie and returns `{ user }`. Pass `?mode=token` (or `x-auth-mode: token`) for CLI/API clients that also need `{ sessionToken, accessToken }` in JSON.
- `POST /api/v1/auth/login`: Body `{ email, password }`. Sets `httpOnly` `session_token` cookie and returns `{ user }` (or includes tokens with `?mode=token`).
- `POST /api/v1/auth/logout`: Revokes the JWT `jti` in `public.revoked_tokens` and clears session cookies.
- `GET /api/v1/auth/me`: Returns `{ user }`.
- `POST /api/v1/auth/reset-password`: Body `{ email }`. Constant response to avoid account enumeration.

### Token & Secret Rotation

- **Session JWT secret (`AUTH_SECRET`)**: Signed with HS256 (7-day TTL + unique `jti`). Rotating `AUTH_SECRET` immediately invalidates all outstanding session cookies/tokens; for individual session revocation, call `POST /api/v1/auth/logout` (records `jti` in `public.revoked_tokens`).
- **Gmail encryption key (`ENCRYPTION_SECRET`)**: Re-encrypt active rows in `public.user_integrations` when rotating the AES-256-GCM key, or have users re-authorize via `GET /api/v1/integrations/gmail/connect`.

---

## Sessions & Chat

- `GET /api/v1/sessions`, `POST /api/v1/sessions`, `GET|PATCH|DELETE /api/v1/sessions/:sessionId`
- `GET /api/v1/sessions/:sessionId/messages`
- `POST /api/v1/chat`: Rate-limited (`15 req/min`). Body `{ sessionId, clientTurnId?, message }`. Returns `400 MESSAGE_TOO_LARGE` if over budget, `502` on provider failure (preserving the failed turn for retry), or `200` with `{ sessionId, userMessage, assistantMessage, usage, diagnostics, agent }`.
- `POST /api/v1/chat/stream`: Same request schema; streams `text/event-stream` SSE events (`status`, `tool`, `delta`, `done`, `error`).
- `POST /api/v1/chat/context`: Assembles and returns prompt context + `ContextDiagnostics` without calling the LLM.

---

## Memories & History

- `GET|POST /api/v1/memories`, `PATCH|DELETE /api/v1/memories/:memoryId`
- `GET|POST /api/v1/history/search`: Rate-limited (`30 req/min`). Cross-session turn search (`vector` / `keyword`).

---

## Approvals & Gmail Integration

- `GET /api/v1/actions/pending`, `GET /api/v1/actions/:id`
- `POST /api/v1/actions/:id/approve`: Body `{ contentHash }` (**required**). Atomically locks and executes `gmail_send_email`, `gmail_trash_email`, `gmail_archive_email`, or `gmail_delete_draft`.
- `POST /api/v1/actions/:id/reject`: Body `{ reason? }`.
- `GET /api/v1/integrations/gmail/connect`: Requires user session; creates single-use `oauth_states` nonce + sets `gmail_oauth_nonce` cookie.
- `GET /api/v1/integrations/gmail/callback`: Requires user session (`requireUser`) + `gmail_oauth_nonce` cookie + HMAC state verification.
- `GET /api/v1/integrations/gmail/status`, `DELETE /api/v1/integrations/gmail`

---

## Model Context Protocol (`POST|DELETE /api/v1/mcp`)

Rate-limited (`30 req/min`). Streamable HTTP / JSON-RPC 2.0 endpoint:
- Stateless Streamable HTTP (`application/json`) supporting `initialize`, `notifications/*` (`202 Accepted`), `ping`, `tools/list` (with `readOnlyHint`/`destructiveHint` annotations), `tools/call` (returning `result.isError: true` on execution/approval errors), and JSON-RPC batch arrays. (`GET`/`DELETE /api/v1/mcp` return `405` in stateless mode.)
- Approval confirmation (`POST /api/v1/actions/:id/approve` and `/reject`) requires an interactive browser cookie session plus same-origin header validation (Bearer tokens from MCP clients are rejected).
