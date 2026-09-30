# API Quick Reference (v1)

Base URL: `/api/v1` (with backward compatibility aliases at `/api`)

All protected endpoints require an authenticated session token via cookie or `Authorization: Bearer <token>`.

For comprehensive schemas, status codes, and examples, see:
- [API Documentation](file:///home/rails/Nikhil/Grow/main/conversation%20AI/docs/API_DOCUMENTATION.md)
- [OpenAPI 3.1 Specification](file:///home/rails/Nikhil/Grow/main/conversation%20AI/docs/openapi.yaml)
- [Postman Collection](file:///home/rails/Nikhil/Grow/main/conversation%20AI/postman/Conversation_AI.postman_collection.json)

---

## Authentication Endpoints

### `POST /api/v1/auth/signup`
Creates a new account.
- Body: `{ email: string, password: string, displayName?: string }`
- Returns: `{ user: { id, email, displayName }, sessionToken: string, accessToken: string }`

### `POST /api/v1/auth/login`
Authenticates user with credentials.
- Body: `{ email: string, password: string }`
- Returns: `{ user: { id, email, displayName }, sessionToken: string, accessToken: string }`

### `POST /api/v1/auth/logout`
Clears session cookies and invalidates session.
- Returns: `{ success: true, message: string }`

### `GET /api/v1/auth/me`
Returns current authenticated user profile.
- Returns: `{ user: { id, email, display_name, avatar_url, created_at } }`

### `POST /api/v1/auth/reset-password`
Initiates password reset flow.
- Body: `{ email: string }`
- Returns: `{ success: true, message: string }`

---

## Chat & Session Endpoints

### `GET /api/v1/sessions`
Lists chat sessions belonging to the authenticated user, ordered by `updated_at DESC`.
- Query params: `limit` (default 50), `offset` (default 0)
- Returns: `{ sessions: Session[] }`

### `POST /api/v1/sessions`
Creates a new chat session.
- Body: `{ title?: string }`
- Returns: `{ session: Session }`

### `GET /api/v1/sessions/[sessionId]`
Fetches details for a specific session after checking ownership.
- Returns: `{ session: Session }`

### `PATCH /api/v1/sessions/[sessionId]`
Renames or archives a session.
- Body: `{ title?: string, status?: 'active' | 'archived' }`
- Returns: `{ session: Session }`

### `DELETE /api/v1/sessions/[sessionId]`
Deletes a session and cascades deletion of its messages.
- Returns: `{ success: true }`

### `GET /api/v1/sessions/[sessionId]/messages`
Retrieves saved messages for a session in chronological order (`created_at ASC, id ASC`).
- Returns: `{ messages: Message[] }`

### `POST /api/v1/chat`
Submits a user message and generates an assistant response.
- Body:
  ```json
  {
    "sessionId": "uuid",
    "clientTurnId": "unique-client-turn-id",
    "message": "Explain how to configure pgvector HNSW indexing in PostgreSQL."
  }
  ```
- Returns:
  ```json
  {
    "sessionId": "uuid",
    "userMessage": {
      "id": "uuid",
      "role": "user",
      "content": "...",
      "createdAt": "..."
    },
    "assistantMessage": {
      "id": "uuid",
      "role": "assistant",
      "content": "...",
      "status": "completed",
      "provider": "gemini",
      "model": "gemini-3.5-flash-lite",
      "createdAt": "..."
    },
    "usage": {
      "inputTokens": 120,
      "outputTokens": 85,
      "totalTokens": 205,
      "latencyMs": 450
    }
  }
  ```

### `POST /api/v1/chat/context`
Assembles and returns multi-tiered conversation prompt context without invoking LLM completion.
- Body: `{ sessionId?: string, message: string }`
- Returns: `{ messages: ContextMessage[], diagnostics: ContextDiagnostics }`

---

## Memory & History Endpoints

### `GET /api/v1/memories`
Lists long-term memories for the user.
- Query params: `status` (`active` | `superseded`), `category` (`global` | `contextual`), `key`
- Returns: `{ memories: Memory[] }`

### `POST /api/v1/memories`
Creates or supersedes a long-term memory.
- Body: `{ content: string, category?: 'global' | 'contextual', key?: string, supersede?: boolean }`
- Returns: `{ memory: Memory, superseded?: boolean }`
- Status Codes: `201 Created`, `200 OK` (superseded), `409 Conflict` (`MEMORY_KEY_CONFLICT`)

### `PATCH /api/v1/memories/[memoryId]`
Updates or supersedes a specific memory.
- Body: `{ content?: string, category?: string, key?: string, supersede?: boolean }`
- Returns: `{ memory: Memory, superseded?: boolean }`

### `DELETE /api/v1/memories/[memoryId]`
Soft-deletes a memory (`status = 'deleted'`).
- Returns: `{ success: true }`

### `GET /api/v1/history/search` & `POST /api/v1/history/search`
Searches cross-session historical conversation turns via pgvector cosine distance and FTS fallback.
- Query / Body: `{ query: string, limit?: number, sessionId?: string }`
- Returns: `{ excerpts: HistoricalMessageExcerpt[] }`

---

## Model Context Protocol (MCP)

### `POST /api/v1/mcp`
JSON-RPC 2.0 interface for external AI agent tools.
- Supported methods:
  - `initialize`: Protocol negotiation & capabilities handshake
  - `tools/list`: Tool registry discovery
  - `tools/call`: Executes `search_conversation_history`, `get_user_context`, `manage_memory`, or `list_sessions`.

---

## Health Check

### `GET /api/v1/health`
Verifies database connectivity, pgvector extension readiness, LLM provider, and embedding dimensions.
- Returns: `{ status: "healthy", ready: true, version: "v1", services: { ... } }`
