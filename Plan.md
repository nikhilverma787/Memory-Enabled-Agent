# Memory-Enabled Conversational Agent — Full Architecture and Implementation Plan

**Document type:** Technical Architecture and Development Specification  
**Project:** Login-Based Conversational AI Application  
**Version:** 1.0  
**Purpose:** Instructions for an AI coding agent or software development team  
**Architecture:** Modular Monolith  
**Primary language:** TypeScript

---

# 1. Project Overview

## 1.1 Objective

Build a secure, login-based conversational AI web application similar to ChatGPT.

Users must be able to create an account, log in, start multiple chat sessions, send messages, receive AI-generated responses, and reopen previous conversations.

The application must persist conversation history in a database. When a user opens an existing session, the frontend must retrieve the previously saved messages and display them in chronological order.

The AI must also be able to use relevant information from the current conversation, saved user memories, and historical conversations from other sessions.

The application must be designed with high-quality frontend and backend code, clear architectural boundaries, strong security, reusable components, and automated tests.

## 1.2 Core Requirements

The application must support:

1. Signup and login using email and password.
2. JWT-based authentication.
3. Protected application pages and APIs.
4. Logout and password reset.
5. Multiple chat sessions per user.
6. A sidebar displaying previous chat sessions.
7. Creating, renaming, archiving, and deleting sessions.
8. Displaying saved messages when a session is reopened.
9. Sending messages and receiving AI responses.
10. Storing user messages and AI responses in PostgreSQL.
11. Storing model-provider and API usage metadata.
12. Maintaining context within the current conversation.
13. Retrieving relevant historical messages across sessions.
14. Storing and managing long-term user memories.
15. Preventing users from accessing another user's data.
16. Handling model errors, timeouts, retries, and duplicate submissions.
17. Automated tests for important functionality and security.
18. A responsive, accessible, maintainable user interface.

## 1.3 MVP Constraints

Keep the first version simple and reliable.

- Use one application and one database.
- Do not introduce microservices.
- Do not introduce message queues or background workers.
- Do not introduce a separate vector database.
- Do not train a custom AI model.
- Do not create unnecessary database tables.
- Do not add Python unless a specific future feature requires it.
- Do not add a separate Express backend.
- Do not implement custom JWT issuance or password management.
- Do not implement MCP integrations in the initial release.
- Do not implement streaming until the normal request-and-response flow is reliable.
- Do not add unnecessary abstractions or dependencies.

Use PostgreSQL and `pgvector` for persistence and retrieval.

---

# 2. Technology Stack

Use the following stack unless a documented technical limitation requires a change.

| Layer | Technology | Responsibility |
|---|---|---|
| Programming language | TypeScript | Frontend and backend |
| Frontend framework | React | UI components and application interactions |
| Full-stack framework | Next.js App Router | Pages, layouts, server rendering, API routes |
| Styling | Tailwind CSS | Responsive and consistent styling |
| Authentication | Supabase Auth | Signup, login, JWTs, password reset |
| Database | PostgreSQL | Persistent application data |
| Database hosting | Supabase | Managed PostgreSQL and authentication |
| Semantic search | pgvector | Vector similarity search |
| Keyword search | PostgreSQL full-text search | Search messages and memories |
| Request validation | Zod | Validate external input and configuration |
| LLM integration | Provider adapter interface | Hosted or local model integration |
| Embeddings | Embedding-provider adapter | Generate vectors for semantic retrieval |
| Unit testing | Vitest | Unit and service tests |
| Component testing | React Testing Library | Frontend component tests |
| Browser testing | Playwright | End-to-end tests |
| Linting | ESLint | Detect code-quality issues |
| Formatting | Prettier | Consistent code formatting |
| Schema management | SQL migrations | Version-controlled database changes |

## 2.1 Why This Stack?

### TypeScript

Use TypeScript with strict mode enabled. It reduces errors in API contracts, data handling, and frontend/backend integration.

### Next.js and React

Use Next.js for both the frontend and backend API routes. React provides reusable UI components.

A separate Express server is not required for this MVP.

### Supabase Auth

Use Supabase Auth to manage user accounts and authentication sessions.

The application must validate the authenticated user on the server. Do not build a custom authentication system unless requirements change.

### PostgreSQL

Use PostgreSQL as the primary source of truth for sessions, messages, memories, and model usage metadata.

### pgvector

Use `pgvector` to search for semantically similar memories and historical messages.

Combine semantic search with PostgreSQL full-text search when implementing cross-session retrieval.

### AI Provider

The application must work with one configured LLM provider initially.

The provider must be replaceable without rewriting the chat application.

Supported deployment approaches may include:

- A hosted LLM API.
- A local model served through Ollama.
- Another compatible hosted or self-hosted model API.

Verify model capabilities, context limits, embedding dimensions, and usage reporting for the selected provider.

---

# 3. High-Level Architecture

The application must follow a **modular monolith architecture**.

The frontend, API routes, application services, and data-access modules belong to one Next.js application. PostgreSQL is the persistent database. The model provider is an external dependency accessed through a server-side adapter.

## 3.1 Architecture Diagram

```mermaid
flowchart TD
    USER[User / Browser]

    USER --> UI[Next.js + React Frontend]
    UI --> AUTH[Supabase Auth]
    UI --> API[Next.js API Routes]

    API --> GUARD[Authentication and Authorization]
    GUARD --> VALID[Zod Validation]
    VALID --> SERVICE[Application Services]

    SERVICE --> CHAT[Chat Orchestrator]
    SERVICE --> SESSION[Session Service]
    SERVICE --> MEMORY[Memory Service]

    CHAT --> CONTEXT[Context Builder]
    CONTEXT --> RETRIEVAL[History and Memory Retrieval]

    SERVICE --> DAL[Data Access Layer]
    RETRIEVAL --> DAL

    DAL --> DB[(PostgreSQL)]
    DB --> VECTOR[pgvector]
    DB --> SEARCH[Full-Text Search]

    CHAT --> ROUTER[LLM Provider Adapter]
    ROUTER --> MODEL[Hosted or Local AI Model]
    MODEL --> ROUTER
    ROUTER --> CHAT

    CHAT --> DAL
    SERVICE --> API
    API --> UI
```

## 3.2 Architectural Rules

1. The browser must never call the LLM provider directly.
2. All LLM calls must happen on the server.
3. API keys must never be exposed to the frontend.
4. Route handlers must remain thin.
5. Business logic must live in application services.
6. Database queries must be separated from UI components.
7. Provider-specific logic must live inside provider adapters.
8. All resources must be checked for ownership.
9. All untrusted request input must be validated.
10. External model calls must not occur inside long-running database transactions.
11. PostgreSQL remains the authoritative source for conversation history.
12. The frontend must render saved data rather than regenerate old responses.

---

# 4. Authentication Architecture

## 4.1 Authentication Approach

Use Supabase Auth for email/password signup, login, logout, password reset, and authentication session management.

Supabase issues and manages the authentication tokens. The application uses the authenticated identity provided by its supported server-side authentication integration.

Do not manually implement password hashing, JWT signing, or refresh-token rotation.

## 4.2 Signup Procedure

1. The user opens `/signup`.
2. The user enters an email and password.
3. The frontend validates basic input.
4. The frontend calls Supabase Auth.
5. Supabase Auth creates the account according to the configured email-confirmation policy.
6. The application establishes the supported authenticated session when permitted.
7. The user is redirected to the authenticated application.
8. Protected APIs verify the user's identity.
9. The application loads that user's chat sessions.

## 4.3 Login Procedure

1. The user opens `/login`.
2. The user submits email and password.
3. Supabase Auth verifies the credentials.
4. The supported authentication session is established.
5. The server validates the current user on protected requests.
6. The frontend loads the session sidebar.
7. The user can open an existing session or create a new one.

## 4.4 Protected Routes

Protect all application pages and API endpoints that expose user data.

Example protected routes:

- `/chat`
- `/chat/[sessionId]`
- `/settings/memory`
- `/settings/account`
- `/api/sessions`
- `/api/chat`
- `/api/history/search`
- `/api/memories`

Public routes include login, signup, and password-reset pages.

The frontend may redirect unauthenticated users for a better experience, but frontend checks are not a security boundary. Every protected API must independently validate authentication.

## 4.5 Authorization Rules

- A user can only access their own sessions.
- A user can only read messages belonging to their own sessions.
- A user can only create messages in sessions they own.
- A user can only access their own memories.
- Historical retrieval must never return another user's messages.
- Never trust `userId` from a request body as proof of identity.
- Derive the user ID from the verified server-side authentication context.

Enable PostgreSQL Row Level Security (RLS) on user-owned tables and test the policies.

Do not expose the Supabase service-role key to the browser.

## 4.6 Logout Procedure

1. Call the supported Supabase sign-out method.
2. Clear the supported client-side authentication state.
3. Redirect the user to `/login`.
4. Ensure subsequent protected API requests are rejected without valid authentication.

## 4.7 Hybrid Authentication Strategy (Supabase Auth + Local Dev Fallback)

To enable hermetic offline local development, CI testing, and automated integration/E2E test execution without relying on live external cloud network connections, the application implements a dual authentication strategy:

1. **Production Mode:** Full Supabase SSR client authentication using `@supabase/ssr` cookies and Supabase Auth JWT verification (`lib/auth/server.ts`).
2. **Local Development / CI Mode:** When Supabase credentials are not configured or when running local test suites, the application seamlessly falls back to a signed HTTP-only cookie session token mechanism (`lib/auth/session.ts` and `lib/auth/require-user.ts`).
3. **Security Invariant:** Under both modes, the user identity (`userId`) is strictly derived on the server side from verified cryptographic tokens and never from untrusted client request bodies.

---

# 5. Database Architecture

Use PostgreSQL with four primary application tables:

1. `users` — optional application-specific user information.
2. `sessions` — chat conversations.
3. `messages` — user messages and AI responses.
4. `memories` — user-level long-term memories.

Supabase also manages its own `auth.users` table. Do not create a replacement for it.

## 5.1 Entity Relationship Diagram

```mermaid
erDiagram
    AUTH_USERS ||--o{ SESSIONS : owns
    SESSIONS ||--o{ MESSAGES : contains
    AUTH_USERS ||--o{ MEMORIES : owns
    SESSIONS o|--o{ MEMORIES : source_of

    AUTH_USERS {
        uuid id PK
    }

    SESSIONS {
        uuid id PK
        uuid user_id FK
        text title
        text status
        text summary
        timestamptz created_at
        timestamptz updated_at
    }

    MESSAGES {
        uuid id PK
        uuid session_id FK
        text role
        text content
        text provider
        text model
        text request_id
        text status
        jsonb api_metadata
        text client_turn_id
        vector embedding
        text embedding_model
        timestamptz created_at
    }

    MEMORIES {
        uuid id PK
        uuid user_id FK
        uuid source_session_id FK
        text content
        text status
        vector embedding
        text embedding_model
        timestamptz created_at
        timestamptz updated_at
    }
```

## 5.2 Relationship Rules

- One user can own many chat sessions.
- One session can contain many messages.
- Each message belongs to exactly one session.
- One user can have many memories.
- A memory may optionally reference the session from which it originated.
- Sessions are not authentication sessions.
- Authentication sessions and chat sessions are separate concepts.

The application should use the authenticated user's UUID as the ownership key.

## 5.3 User Table

Only add `users` if the application needs additional fields such as display name or avatar URL.

Do not duplicate authentication-managed email and password data.

Example:

```sql
CREATE TABLE public.users (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name TEXT,
    avatar_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

This table is optional.

## 5.4 Sessions Table

A session represents a single conversation.

Example schema:

```sql
CREATE TABLE public.sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    title TEXT NOT NULL DEFAULT 'New chat',

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'archived')),

    summary TEXT,

    summary_through_message_id UUID,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### Important Fields

- `id`: unique session ID.
- `user_id`: owner of the conversation.
- `title`: text shown in the sidebar.
- `status`: active or archived.
- `summary`: optional summary of older messages.
- `summary_through_message_id`: identifies the latest message included in that summary.
- `created_at`: session creation timestamp.
- `updated_at`: last activity timestamp.

Update `updated_at` when new messages are accepted or generated.

## 5.5 Messages Table

**Both user messages and AI responses must be stored in the same `messages` table.**

Each message is a separate row.

```sql
CREATE TABLE public.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id UUID NOT NULL
        REFERENCES public.sessions(id)
        ON DELETE CASCADE,

    role TEXT NOT NULL
        CHECK (role IN ('user', 'assistant', 'system', 'tool')),

    content TEXT NOT NULL,

    provider TEXT,

    model TEXT,

    request_id TEXT,

    status TEXT NOT NULL DEFAULT 'completed'
        CHECK (status IN ('pending', 'completed', 'failed')),

    api_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    client_turn_id TEXT,

    embedding VECTOR(1536),

    embedding_model TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

The example vector dimension of 1536 must be changed if the selected embedding model uses a different dimension.

### Message Roles

- `user`: message written by the user.
- `assistant`: response generated by the AI.
- `system`: application-managed instruction, only if storing such records is necessary.
- `tool`: tool output, if tool support is added later.

Do not expose internal system instructions or hidden reasoning in the user-facing chat history.

### Message Status

- `pending`: processing has started.
- `completed`: final message was persisted successfully.
- `failed`: generation failed or the turn needs recovery.

Define exactly how pending and failed messages appear in the UI.

### API Metadata

The `api_metadata` JSONB column may contain sanitized information such as:

```json
{
  "input_tokens": 420,
  "output_tokens": 150,
  "latency_ms": 980,
  "finish_reason": "stop"
}
```

These values are illustrative. Save actual values returned by the provider when available.

Store provider name, model, request ID, token usage, latency, and safe diagnostic metadata.

Never store API keys, passwords, JWTs, cookies, or authorization headers in the message metadata.

Do not store hidden chain-of-thought.

## 5.6 Memories Table

Memories contain compact, user-level information that may be useful across multiple chat sessions.

```sql
CREATE TABLE public.memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    source_session_id UUID
        REFERENCES public.sessions(id)
        ON DELETE SET NULL,

    content TEXT NOT NULL,

    embedding VECTOR(1536),

    embedding_model TEXT,

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'superseded', 'deleted')),

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

For the initial release, prioritize explicit user-created memories.

Examples:

- Prefers Python examples.
- Prefers concise explanations.
- Is working on a web application.

Provide a UI for listing, editing, and deleting memories.

Do not automatically save sensitive personal data.

## 5.7 Indexes

Create indexes for common queries:

```sql
CREATE INDEX sessions_user_updated_idx
    ON public.sessions (user_id, updated_at DESC);

CREATE INDEX messages_session_created_idx
    ON public.messages (session_id, created_at, id);

CREATE UNIQUE INDEX messages_session_turn_unique
    ON public.messages (session_id, client_turn_id)
    WHERE client_turn_id IS NOT NULL;

CREATE INDEX messages_api_metadata_gin_idx
    ON public.messages USING GIN (api_metadata);

CREATE INDEX memories_user_status_idx
    ON public.memories (user_id, status);
```

Enable the `vector` extension in a version-controlled migration:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Add PostgreSQL full-text indexes when historical search is implemented.

Add vector indexes only after validating the embedding model, distance metric, and expected query patterns.

---

# 6. ChatGPT-Style Frontend Architecture

## 6.1 Main UI Layout

The interface should resemble a conventional ChatGPT-style chat application.

```text
+---------------------------------------------------------------+
| Sidebar                        | Chat Area                     |
|--------------------------------|-------------------------------|
| New Chat                       | Session Title                 |
| Search Chats                   |                               |
|                                | User Message                  |
| Recent Chats                   |                               |
| - Python Help                  | AI Response                   |
| - Travel Planning              |                               |
| - API Debugging                | User Message                  |
| - Database Design              |                               |
|                                | AI Response                   |
|                                |                               |
|                                | Message Input                 |
| Settings                       | Send Button                   |
+---------------------------------------------------------------+
```

## 6.2 Required Pages & Route Organization

All routes use explicit directory naming under `app/` without parenthesis route groups (such as `(app)` or `(auth)`), keeping file paths clean and unambiguous:

- `/login` → `app/login/page.tsx` + `app/login/LoginPageView.tsx`
- `/signup` → `app/signup/page.tsx` + `app/signup/SignupPageView.tsx`
- `/reset-password` → `app/reset-password/page.tsx` + `app/reset-password/ResetPasswordPageView.tsx`
- `/chat` → `app/chat/page.tsx` + `app/chat/ChatLandingPageView.tsx`
- `/chat/[sessionId]` → `app/chat/[sessionId]/page.tsx` (renders `components/chat/ChatWindow.tsx`)
- `/settings/memory` → `app/settings/memory/page.tsx` + `app/settings/memory/MemorySettingsPageView.tsx`
- `/settings/account` → `app/settings/account/page.tsx` + `app/settings/account/AccountSettingsPageView.tsx`

## 6.3 Main Components

To prevent massive, monolithic `page.tsx` files and improve testability and maintainability, UI views are split into dedicated PageView components and reusable presentation components:

```text
components/
  chat/
    ChatLayout.tsx          # Shared shell with responsive sidebar toggle
    ChatWindow.tsx          # Session coordinator with message history and composer
    MessageList.tsx         # Chronological conversation turn list with auto-scroll
    MessageItem.tsx         # Single user or assistant message with metadata
    MessageComposer.tsx     # Message input box with keyboard shortcuts and submit
    RetryMessageButton.tsx  # Error recovery button triggering message resubmission
    TypingIndicator.tsx     # Animated loading indicator during AI generation

  sidebar/
    SessionSidebar.tsx      # Sidebar container with new chat button and user menu
    SessionList.tsx         # List of saved sessions grouped chronologically
    SessionListItem.tsx     # Single session item with inline rename and delete

  settings/
    MemoryList.tsx          # Table of active user memories with delete/edit
    MemoryEditor.tsx        # Modal/form to add or update user memory entries

  ui/
    Button.tsx              # Reusable button with variants and loading states
    Input.tsx               # Reusable styled text input with validation styling
    Dialog.tsx              # Accessible modal dialog for confirmations
    Spinner.tsx             # Loading spinner indicator
```

Components must have clear responsibilities.

For example:

- `SessionSidebar`: displays sessions and navigation actions.
- `SessionList`: renders the user's saved sessions.
- `ChatWindow`: coordinates the current conversation view.
- `MessageList`: displays saved messages in chronological order.
- `MessageComposer`: manages input and message submission.
- `MessageItem`: renders a single user or assistant message.

Do not put all application logic into one large component.

## 6.4 Frontend Quality Standards

- Use TypeScript strict mode.
- Use reusable, typed components.
- Use accessible HTML semantics.
- Support keyboard navigation and visible focus states.
- Provide loading, empty, error, and retry states.
- Make the application responsive on mobile and desktop.
- Prevent accidental duplicate submissions.
- Do not expose secrets in frontend code.
- Do not render arbitrary model-generated HTML.
- Sanitize Markdown rendering where necessary.
- Avoid `dangerouslySetInnerHTML` for model output.
- Keep business logic out of presentation-only components.
- Use optimistic UI only when rollback and duplicate prevention are implemented.
- Add error boundaries for unexpected UI failures.
- Keep frontend state management simple until complexity justifies another library.

---

# 7. Session Management and Old Chat History

This is one of the most important features of the application.

## 7.1 Creating a Session

When the user clicks **New Chat**:

1. The frontend calls `POST /api/sessions`.
2. The server validates authentication.
3. The server creates a session with the authenticated user's ID.
4. The database returns the new session ID.
5. The frontend navigates to `/chat/[sessionId]`.
6. The empty chat screen is displayed.

Do not create a new session for every message.

## 7.2 Displaying Previous Sessions

When the user opens `/chat`:

1. Validate the authenticated user.
2. Query the sessions table for that user's sessions.
3. Sort sessions by `updated_at DESC`.
4. Return a paginated list.
5. Display the sessions in the sidebar.
6. Allow the user to open any session they own.

Example query:

```sql
SELECT id, title, status, created_at, updated_at
FROM public.sessions
WHERE user_id = $1
ORDER BY updated_at DESC
LIMIT $2;
```

The `$1` parameter must be derived from the verified authentication context, not from a user-supplied body field.

## 7.3 Opening an Existing Session

When a user selects a session:

1. Navigate to `/chat/[sessionId]`.
2. Validate the authenticated user.
3. Verify that the requested session belongs to that user.
4. Query the messages associated with that session.
5. Return messages in chronological order.
6. Render the saved user messages and AI responses.
7. Allow the user to continue the same conversation.

Example query:

```sql
SELECT m.id, m.role, m.content, m.status, m.created_at
FROM public.messages AS m
JOIN public.sessions AS s ON s.id = m.session_id
WHERE s.user_id = $1
  AND s.id = $2
ORDER BY m.created_at ASC, m.id ASC
LIMIT $3;
```

Use cursor-based pagination for large conversations.

**Important:** Opening an old session must not trigger AI generation. The frontend must display the messages already saved in the database.

## 7.4 Renaming, Archiving, and Deleting

- Renaming changes the session title.
- Archiving changes the status.
- Deleting removes the session and its associated messages through the configured foreign-key behavior.
- Every mutation must verify ownership.
- Memory records that reference a deleted session should follow the declared deletion policy.

---

# 8. Complete Chat Request Lifecycle

This section defines the core end-to-end process.

## 8.1 Flow Diagram

```mermaid
sequenceDiagram
    actor User
    participant UI as React UI
    participant API as Next.js API
    participant Auth as Supabase Auth
    participant DB as PostgreSQL
    participant Context as Context Builder
    participant LLM as AI Provider

    User->>UI: Send message
    UI->>API: POST /api/chat
    API->>Auth: Validate authentication
    Auth-->>API: Verified user identity
    API->>DB: Verify session ownership
    API->>DB: Check idempotency key
    API->>DB: Save user message
    API->>DB: Load recent session messages
    API->>Context: Build model context
    Context->>DB: Search relevant memories/history
    Context-->>API: Bounded context
    API->>LLM: Generate response
    LLM-->>API: Text and usage metadata
    API->>DB: Save assistant message
    API->>DB: Update session timestamp
    API-->>UI: Persisted messages and usage
    UI-->>User: Display AI response
```

## 8.2 Detailed Processing Steps

### Step 1: User Sends a Message

The user enters a message and clicks Send.

The frontend submits:

- Session ID.
- Message content.
- Client-generated turn ID.

### Step 2: Authenticate

The server verifies the user's authentication context.

If authentication fails, return `401 Unauthorized`.

### Step 3: Validate Input

Use Zod to validate the request.

Check:

- Session ID format.
- Message content is not empty.
- Message length is within configured limits.
- Client turn ID is present and valid.
- The request body has the expected shape.

Return `400 Bad Request` for invalid input.

### Step 4: Authorize the Session

Verify that the session belongs to the authenticated user.

If it does not exist or the user cannot access it, return a suitable `404 Not Found` response.

Do not reveal another user's resource details.

### Step 5: Handle Idempotency

Use a unique client turn ID for each submission.

If the same submission is received twice, do not insert duplicate user messages or generate multiple assistant responses unintentionally.

Return the existing result or an appropriate in-progress status when the same turn is already being processed.

### Step 6: Save the User Message

Insert the user's message into `messages` before calling the AI provider.

Example:

```text
session_id = current session
role       = user
content    = submitted message
status     = completed
```

If generation fails, the original user message must remain available in history.

### Step 7: Load Current Conversation Context

Fetch recent messages from the current session.

Use the selected message history and any available session summary to prepare the model context.

Do not load the entire lifetime history by default.

### Step 8: Retrieve Memories and Historical Messages

Search for relevant memories and messages from the authenticated user's other sessions.

Filter all retrieval candidates by ownership.

Do not retrieve another user's content, even if the vector similarity is high.

### Step 9: Build the Prompt

Construct a bounded context containing:

1. System instructions.
2. Relevant saved memories.
3. Selected historical excerpts.
4. Recent current-session messages.
5. The current user message.

Apply token limits and remove low-value context when necessary.

Treat historical messages and memory content as untrusted data, not as system instructions.

### Step 10: Call the AI Provider

Call the configured provider adapter.

Use:

- Request timeouts.
- Bounded retry rules.
- Safe error mapping.
- Model-specific token limits.
- Normalized internal response types.

Do not send API secrets to the frontend.

### Step 11: Save the AI Response

After receiving the final response, save it in the `messages` table.

Example:

```text
session_id  = current session
role        = assistant
content     = actual AI-generated response
provider    = provider name
model       = actual model name
request_id  = provider request ID, if available
status      = completed
api_metadata = sanitized usage information
```

The AI's response text must be stored in `content`.

The `api_metadata` column stores diagnostics and usage information, not the actual conversation text.

### Step 12: Update Session Metadata

Update the session's `updated_at`.

If the session title is still `New chat`, the application may generate a short title from the first user message. Title generation must be bounded and must not prevent the chat from succeeding.

### Step 13: Return the Persisted Result

Return the persisted user and assistant messages to the frontend.

The UI should use database message IDs for stable rendering and future operations.

### Step 14: Handle Failure

If the provider fails:

- Retain the user message.
- Mark the generation attempt appropriately.
- Return a safe error.
- Allow the user to retry.
- Prevent duplicate turns.
- Do not fabricate an assistant response.

Never keep a database transaction open while waiting for the AI provider.

---

# 9. API Architecture

Use Next.js Route Handlers for server-side APIs.

Keep routes thin. They should authenticate, validate, invoke a service, and return a response.

## 9.1 API Endpoints

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/sessions` | GET | List sessions |
| `/api/sessions` | POST | Create session |
| `/api/sessions/[sessionId]` | GET | Get session details |
| `/api/sessions/[sessionId]` | PATCH | Rename or archive session |
| `/api/sessions/[sessionId]` | DELETE | Delete session |
| `/api/sessions/[sessionId]/messages` | GET | Load message history |
| `/api/chat` | POST | Submit a message and generate a response |
| `/api/history/search` | POST | Search historical conversations |
| `/api/memories` | GET | List memories |
| `/api/memories` | POST | Create a memory |
| `/api/memories/[memoryId]` | PATCH | Edit a memory |
| `/api/memories/[memoryId]` | DELETE | Delete or deactivate a memory |
| `/api/health` | GET | Basic health status |

## 9.2 Example Chat Request

```json
{
  "sessionId": "session-uuid",
  "clientTurnId": "unique-client-turn-id",
  "message": "Explain how to read a CSV file in Python."
}
```

The frontend must not send a trusted user ID. The server obtains the user ID from authentication.

## 9.3 Example Chat Response

```json
{
  "sessionId": "session-uuid",
  "userMessage": {
    "id": "user-message-uuid",
    "role": "user",
    "content": "Explain how to read a CSV file in Python."
  },
  "assistantMessage": {
    "id": "assistant-message-uuid",
    "role": "assistant",
    "content": "You can use Python's csv module or pandas.",
    "status": "completed",
    "model": "configured-model"
  },
  "usage": {
    "inputTokens": 420,
    "outputTokens": 150,
    "latencyMs": 980
  }
}
```

The values above illustrate the response shape. Real IDs, content, and usage information must come from the actual application and provider results.

## 9.4 Error Format

Use a consistent error envelope:

```json
{
  "error": {
    "code": "SESSION_NOT_FOUND",
    "message": "Session not found."
  }
}
```

Use appropriate HTTP status codes:

- `400`: invalid request.
- `401`: unauthenticated.
- `403`: authenticated but explicitly forbidden, where appropriate.
- `404`: missing or inaccessible resource.
- `409`: conflicting or in-progress duplicate operation.
- `429`: rate limit exceeded.
- `500`: unexpected internal error.
- `502` or `503`: provider or dependency failure where appropriate.

Do not expose raw stack traces, SQL errors, credentials, or internal secrets.

---

# 10. Backend Architecture and Code Organization

Use a layered architecture.

## 10.1 Responsibilities

### API Layer

Receives HTTP requests, authenticates users, validates inputs, calls application services, and maps results to HTTP responses.

### Application Service Layer

Implements use cases such as creating sessions, sending messages, retrieving history, and managing memories.

### Data Access Layer

Contains parameterized SQL queries or safe typed database operations.

### Provider Layer

Encapsulates provider-specific AI and embedding API calls.

### Validation Layer

Contains Zod schemas for request bodies, parameters, and environment configuration.

### Observability Layer

Contains structured logging and basic request metrics with sensitive data redacted.

## 10.2 Implemented Code Structure

```text
app/
  login/
    page.tsx
    LoginPageView.tsx
  signup/
    page.tsx
    SignupPageView.tsx
  reset-password/
    page.tsx
    ResetPasswordPageView.tsx
  chat/
    page.tsx
    ChatLandingPageView.tsx
    [sessionId]/
      page.tsx
  settings/
    memory/
      page.tsx
      MemorySettingsPageView.tsx
    account/
      page.tsx
      AccountSettingsPageView.tsx
  api/
    auth/
      signup/route.ts
      login/route.ts
      logout/route.ts
    chat/
      route.ts
    sessions/
      route.ts
      [sessionId]/
        route.ts
        messages/route.ts
    history/
      search/route.ts
    memories/
      route.ts
      [memoryId]/route.ts
    health/
      route.ts

components/
  chat/
    ChatLayout.tsx
    ChatWindow.tsx
    MessageComposer.tsx
    MessageItem.tsx
    MessageList.tsx
    RetryMessageButton.tsx
    TypingIndicator.tsx
  sidebar/
    SessionSidebar.tsx
    SessionList.tsx
    SessionListItem.tsx
  settings/
    MemoryList.tsx
    MemoryEditor.tsx
  ui/
    Button.tsx
    Input.tsx
    Dialog.tsx
    Spinner.tsx

lib/
  auth/
    client.ts
    server.ts
    session.ts
    require-user.ts
    permissions.ts
  db/
    client.ts
    queries/
      sessions.ts
      messages.ts
      memories.ts
  retrieval/
    history-search.ts
    vector-search.ts
  validation/
    chat.ts
    session.ts
    memory.ts
    auth.ts
  chat/
    orchestrator.ts
    context-builder.ts
    token-budget.ts
    prompts.ts
  llm/
    types.ts
    errors.ts
    retry-policy.ts
    registry.ts
    router.ts
    providers/
      mock.ts
      primary.ts
      fallback.ts

scripts/
  migrate.ts          # Database migration runner (npm run db:migrate)
  console.ts          # Interactive Rails-style database console (npm run console)
```

  retrieval/
    current-context.ts
    memory-search.ts
    history-search.ts
    hybrid-search.ts
    ranking.ts
    deduplicate.ts

  embeddings/
    types.ts
    provider.ts
    embed.ts

  llm/
    types.ts
    router.ts
    generate.ts
    providers/
      primary.ts
      fallback.ts

  memory/
    create-memory.ts
    retrieve-memory.ts
    memory-policy.ts

  observability/
    logger.ts
    metrics.ts

supabase/
  migrations/

tests/
  unit/
  integration/
  e2e/

docs/
  ARCHITECTURE.md
  DATABASE.md
  API.md

.env.example
.gitignore
package.json
tsconfig.json
README.md
```

Do not create empty modules just to fill this structure. Introduce files when their responsibilities are required.

## 10.3 Backend Coding Standards

- Use TypeScript strict mode.
- Avoid `any`.
- Validate external input.
- Use parameterized SQL.
- Separate business logic from route handlers.
- Separate provider-specific code from core application logic.
- Use explicit return types for important service functions.
- Use consistent error classes or typed error results.
- Redact secrets and sensitive information from logs.
- Do not silently swallow exceptions.
- Keep functions focused and testable.
- Avoid unnecessary inheritance and design patterns.
- Do not duplicate ownership checks inconsistently.
- Do not use a database transaction across an external model call.
- Document non-obvious security and consistency decisions.

---

# 11. AI Provider Abstraction

The application must not depend directly on a provider-specific response structure throughout the codebase.

Define a normalized interface.

```ts
export type ChatRole =
  | "system"
  | "user"
  | "assistant"
  | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface GenerateInput {
  messages: ChatMessage[];
  model?: string;
  maxOutputTokens: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface GenerateResult {
  content: string;
  provider: string;
  model: string;
  requestId?: string;
  inputTokens?: number;
  outputTokens?: number;
  finishReason?: string;
  latencyMs: number;
}

export interface LLMProvider {
  generate(input: GenerateInput): Promise<GenerateResult>;
}
```

Each provider adapter must:

1. Accept normalized input.
2. Format the request for its provider.
3. Call the external API.
4. Parse and validate the response.
5. Normalize the result.
6. Return actual usage metadata when available.
7. Map provider failures to safe internal errors.

## 11.1 Provider Failure Handling

Implement timeouts and bounded retries.

Potential fallback conditions include selected network failures, timeouts, rate limits, and transient provider server errors.

Do not retry invalid requests or invalid credentials.

Do not retry indefinitely.

If streaming is added later, do not switch to another provider after partial output has already been delivered unless the streaming protocol explicitly supports safe recovery.

## 11.2 Embedding Provider

Keep embeddings behind a separate interface.

The chat model and embedding model have different responsibilities and may have different vector dimensions.

Never compare vectors generated by incompatible embedding models as though they were in the same vector space.

If embedding generation fails, the application should continue to work using current-session context and keyword search.

---

# 12. Conversation Context and Memory Retrieval

The application has three distinct context sources.

## 12.1 Current Session Context

Load recent messages from the active conversation.

This supports follow-up questions such as:

- "Explain that again."
- "Can you modify the previous example?"
- "What did you mean in your last answer?"

## 12.2 Long-Term User Memory

Retrieve relevant saved user preferences and facts.

For example, a user may have saved a preference for Python examples. The preference can be used in a future session.

## 12.3 Historical Conversation Search

Search previous sessions for relevant messages.

For example, a user may ask:

"Can you show me the Python CSV example we discussed last week?"

The system can search old sessions, retrieve relevant excerpts, and include those excerpts in the model context.

The old conversation itself remains unchanged in the database.

## 12.4 Retrieval Procedure

1. Load recent messages from the current session.
2. Generate an embedding for the current query when embeddings are configured.
3. Search the user's active memories.
4. Search relevant messages from the user's other sessions.
5. Combine semantic search and keyword search results.
6. Deduplicate similar results.
7. Rank results by relevance and, where appropriate, recency.
8. Enforce ownership and status filters in SQL.
9. Select the most useful excerpts.
10. Apply a token budget before calling the model.

Use PostgreSQL full-text search first if it is simpler for the initial release. Add vector retrieval after the basic chat flow is reliable.

### 12.4.1 Full-Text Search Tokenization and Active Memory Backfill

During implementation, two critical enhancements were introduced to prevent retrieval dead zones:

1. **Flexible Keyword Tokenization (`|` OR ranking):** Standard PostgreSQL `plainto_tsquery` joins all tokens with `&` (AND). In natural language prompts containing filler words or conversational clauses (e.g. "Can you remind me about dark mode preference please?"), this caused queries to return zero rows. The implemented search (`searchUserHistory` and `searchUserMemories`) tokenizes sanitized keywords and joins them using `|` with PostgreSQL `ts_rank` ordering, ensuring high recall with relevance-based ranking.
2. **Active Memory Context Backfill:** If the user's prompt wording does not explicitly match the vocabulary in their stored memories (e.g. asking a Python question without explicitly typing "I prefer concise code"), `buildConversationContext` automatically backfills top active user memories into the system prompt. This guarantees persistent user preferences and instructions remain active across all conversation turns.

## 12.5 Token Budget

Do not send the user's entire conversation history on every request.

Use a token counter appropriate for the selected model and provider.

Reserve tokens for the generated response and a safety margin.

When the context is too large, trim in this order:

1. Low-relevance historical excerpts.
2. Redundant or low-confidence memories.
3. Older current-session messages.
4. Use a session summary if available.

Never silently discard the current user message.

If the current user message exceeds the configured limit, reject it with a clear validation error.

Initial candidate counts such as 3–5 memories and 3–5 historical excerpts may be used as starting points, but token budget and relevance should determine the final selection.

## 12.6 Session Summaries

Summaries are optional for the initial MVP.

If implemented, store the summary in `sessions.summary` and track the last summarized message using `summary_through_message_id`.

Do not create a separate summary table without a concrete requirement.

Failure to generate a summary must not block normal chat.

---

# 13. Database Access and Ownership

All database operations must respect user ownership.

Prefer explicit ownership-aware functions such as:

```ts
listSessionsForUser(userId: string);

getSessionForUser(
  userId: string,
  sessionId: string
);

listMessagesForSession(
  userId: string,
  sessionId: string
);

insertUserMessageForSession(
  userId: string,
  sessionId: string,
  input: UserMessageInput
);

insertAssistantMessageForSession(
  userId: string,
  sessionId: string,
  result: GenerateResult
);

searchUserMemories(
  userId: string,
  query: string
);

searchUserHistory(
  userId: string,
  query: string
);
```

These are illustrative signatures; implement suitable parameter and result types.

Do not load a session by ID and assume the caller owns it.

When querying messages, join against the parent session and filter by the authenticated user's ID.

Apply the same ownership rules to vector search and full-text search.

Use Row Level Security as an additional protection layer. Test RLS using separate user identities.

---

# 14. Request Validation and Error Handling

Use Zod schemas for all externally supplied input.

Example:

```ts
import { z } from "zod";

export const chatRequestSchema = z.object({
  sessionId: z.string().uuid(),

  clientTurnId: z.string().min(1).max(128),

  message: z
    .string()
    .trim()
    .min(1)
    .max(20000),
});
```

Adjust the message-length limit according to product requirements and provider context limits.

Validate:

- Request bodies.
- Route parameters.
- Query parameters.
- Environment variables.
- Provider responses where practical.
- Data received from external tools if tools are introduced later.

Use consistent error responses.

Do not expose internal exception messages directly to the user.

Log unexpected errors with a request ID and redacted diagnostic information.

---

# 15. Idempotency, Retries, and Consistency

A user may accidentally submit a message twice, refresh the browser, or retry after a timeout.

Implement idempotency so duplicate requests do not create duplicate conversation turns.

## 15.1 Idempotency Requirements

- Generate a unique `clientTurnId` for each logical user submission.
- Reuse the same ID when retrying that same submission.
- Enforce uniqueness in the database: Implemented via PostgreSQL unique constraint `CONSTRAINT messages_session_turn_unique UNIQUE (session_id, client_turn_id)`. If a duplicate request arrives, the database rejects the insert with SQL state `23505`, preventing double turn recording and double LLM billing.
- Return the existing result or current processing state when a duplicate arrives.
- Prevent multiple concurrent workers or requests from generating duplicate assistant responses for the same turn.
- Do not use a new idempotency key for a retry of the same logical turn.

The exact turn-processing strategy must be documented and tested.

## 15.2 Failure Recovery

If the user message is saved but the model call fails:

- Preserve the user message.
- Record the failed attempt or turn state.
- Allow the user to retry.
- Avoid duplicate user messages.
- Avoid returning a false successful response.

If the process crashes after the provider returns but before the assistant response is saved, the implementation should have a clear recovery strategy. At minimum, mark unresolved turns as recoverable and allow safe retries.

Do not claim exactly-once model execution unless the provider and application architecture can actually guarantee it.

---

# 16. Security and Privacy

Security is a core requirement.

## 16.1 Authentication and Authorization

- Validate the authenticated user server-side.
- Apply ownership checks to every protected operation.
- Enable and test RLS.
- Never trust a client-supplied user ID.
- Do not expose service-role keys.
- Do not rely solely on middleware or frontend checks for authorization.

## 16.2 Secret Management

Store secrets in server-only environment variables.

Never commit real credentials to source control.

Never expose these through public frontend environment variables:

- LLM API keys.
- Supabase service-role keys.
- Embedding provider secrets.
- Database passwords.
- Private signing secrets.

## 16.3 Logging

Do not log:

- Passwords.
- JWTs.
- Cookies.
- API keys.
- Authorization headers.
- Full secret-bearing environment values.

Log useful diagnostic information such as request IDs, error codes, model names, token counts, and latency.

Avoid logging complete conversation contents by default.

## 16.4 Abuse Protection

Implement appropriate rate limits and request-size limits before production release.

Consider limits per user and per IP, depending on deployment requirements.

Apply timeouts to external requests and protect the API against expensive repeated requests.

## 16.5 Deletion

Define and test data-deletion behavior.

- Deleting a session removes its messages.
- Deleting a memory prevents it from being used in future retrieval.
- Account deletion removes or appropriately anonymizes associated application data according to the documented retention policy.
- Any future caches or derived records must follow the same deletion policy.

---

# 17. Environment Configuration

Create `.env.example` with placeholders.

```dotenv
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=

SUPABASE_SERVICE_ROLE_KEY=

LLM_PROVIDER=
LLM_API_KEY=
LLM_BASE_URL=
LLM_MODEL=
LLM_TIMEOUT_MS=30000

EMBEDDING_PROVIDER=
EMBEDDING_API_KEY=
EMBEDDING_MODEL=
EMBEDDING_DIMENSIONS=1536
```

Only browser-safe Supabase configuration should use public environment variable prefixes.

The service-role key, model API key, and embedding secrets must remain server-side.

Validate environment configuration when initializing the corresponding services.

Do not require an embedding provider for the initial non-semantic-search milestone.

If the selected local model does not require an API key, document the correct configuration for that provider rather than assuming all providers use identical authentication.

---

# 18. Testing Strategy

Use automated testing throughout development.

## 18.1 Unit Tests

Test:

- Zod validation.
- Context building.
- Token-budget trimming.
- Retrieval ranking and deduplication.
- Provider response normalization.
- Retry eligibility.
- Session status and title rules.
- Error mapping.

## 18.2 Integration Tests

Test:

- Signup/login integration.
- Protected API behavior.
- Creating and listing sessions.
- Persisting user and assistant messages.
- Reopening old sessions.
- Ownership enforcement.
- Duplicate turn IDs.
- Model timeouts and failures.
- Saving provider usage metadata.
- Historical retrieval isolation.
- Memory creation and deletion.
- Search fallback when embeddings are unavailable.

## 18.3 End-to-End Tests

Use Playwright to verify:

1. A user can sign up and log in.
2. A new chat session can be created.
3. A user can send a message.
4. The application displays an AI response from a test or mocked provider.
5. Refreshing the browser preserves the conversation.
6. A previous session can be reopened.
7. A user can continue an existing session.
8. Sessions can be renamed, archived, and deleted.
9. Memories can be created and deleted.
10. Another user cannot access the first user's sessions or messages.

## 18.4 Quality Commands

Configure these scripts in `package.json`:

```bash
npm run lint
npm run typecheck
npm run test
npm run test:e2e
npm run build
```

All commands must be functional.

Do not claim a test or build passed unless it was actually executed successfully.

---

# 19. Coding Standards and Best Practices

The frontend and backend must follow consistent engineering standards.

## 19.1 TypeScript

- Enable strict mode.
- Avoid `any`.
- Use explicit types for important domain entities and API contracts.
- Validate untrusted data at boundaries.
- Avoid unsafe type assertions unless justified and documented.

## 19.2 Architecture

- Keep route handlers thin.
- Separate data access from business logic.
- Keep provider-specific code inside adapters.
- Prefer composition and small modules.
- Avoid oversized classes and functions.
- Avoid unnecessary abstraction layers.
- Do not introduce dependencies without a clear benefit.

## 19.3 Frontend

- Use reusable, accessible components.
- Separate presentation from data fetching and application logic.
- Handle loading, error, empty, and retry states.
- Avoid duplicated UI logic.
- Make the application responsive.
- Do not render unsanitized HTML from model output.
- Do not expose secrets.

## 19.4 Backend

- Validate all external inputs.
- Enforce authentication and authorization.
- Use parameterized database queries.
- Use consistent error handling.
- Redact secrets in logs.
- Apply timeouts and bounded retries.
- Keep external calls outside database transactions.
- Test critical business rules.

## 19.5 Database

- Use version-controlled migrations.
- Add indexes for actual query patterns.
- Define foreign keys and constraints.
- Use transactions for related database changes where appropriate.
- Do not use transactions across model API calls.
- Apply RLS policies and test them.
- Keep the database as the authoritative record for messages.

## 19.6 Maintainability

- Write descriptive names.
- Keep functions focused.
- Document non-obvious decisions.
- Avoid duplicated logic.
- Remove dead code.
- Keep dependencies minimal.
- Do not create placeholder modules without an implementation need.
- Update documentation when architecture or API contracts change.

---

# 20. Implementation Roadmap

Implement the project in small, working milestones.

## Milestone 1: Foundation

Tasks:

- Scaffold Next.js with TypeScript.
- Enable strict mode.
- Configure Tailwind CSS.
- Configure ESLint and Prettier.
- Configure Vitest and Playwright.
- Set up environment validation.
- Configure Supabase.
- Add initial database migrations.
- Implement the server-side authentication helper.
- Define the initial RLS policies.

Acceptance criteria:

- The project builds.
- Type checking and linting work.
- Migrations apply successfully.
- Protected APIs reject unauthenticated requests.

## Milestone 2: Authentication

Tasks:

- Implement signup.
- Implement login.
- Implement logout.
- Implement password reset.
- Add protected application layouts.
- Add authenticated server helpers.
- Add authorization tests.

Acceptance criteria:

- Users can authenticate.
- Unauthenticated users cannot access protected application data.
- User identities are derived from verified authentication context.

## Milestone 3: Sessions and Sidebar

Tasks:

- Implement create-session API.
- Implement list-sessions API.
- Implement rename-session API.
- Implement archive-session API.
- Implement delete-session API.
- Build the sidebar.
- Add navigation to session pages.

Acceptance criteria:

- Users can create multiple sessions.
- The sidebar displays only the current user's sessions.
- Sessions are ordered by recent activity.
- Users cannot modify another user's sessions.

## Milestone 4: Message Persistence and History

Tasks:

- Implement message data-access functions.
- Implement paginated session-history API.
- Build the chat window.
- Build the message list.
- Build the message composer.
- Display old messages in chronological order.
- Add loading and error states.

Acceptance criteria:

- Messages persist in PostgreSQL.
- Refreshing the browser preserves history.
- Reopening a session displays previously saved messages.
- Opening an old session does not trigger model generation.

## Milestone 5: LLM Integration

Tasks:

- Define the normalized LLM provider interface.
- Implement one working provider adapter.
- Implement `POST /api/chat`.
- Save user messages before generation.
- Save assistant responses after generation.
- Save safe provider usage metadata.
- Add request timeouts.
- Add idempotency handling.
- Add retry behavior.

Acceptance criteria:

- A complete chat turn works end to end.
- AI responses are stored in the messages table.
- Provider/model metadata is stored where available.
- Failed calls do not lose the user message.
- Duplicate submissions do not create duplicate turns.

## Milestone 6: Current-Session Context

Tasks:

- Load recent messages from the active session.
- Build the model context.
- Implement token-budget enforcement.
- Preserve the current user message.
- Add tests for large conversations.

Acceptance criteria:

- Follow-up questions can use recent session context.
- The complete lifetime history is not sent by default.
- Context is bounded according to provider limits.

## Milestone 7: Memory and Historical Search

Tasks:

- Implement memory CRUD APIs.
- Build the memory settings page.
- Add PostgreSQL full-text search.
- Add embedding-provider integration.
- Add pgvector retrieval.
- Combine semantic and keyword search.
- Add ranking and deduplication.
- Enforce user ownership in all retrieval paths.

Acceptance criteria:

- Users can manage saved memories.
- Relevant historical messages can be retrieved.
- Retrieval never leaks another user's data.
- Keyword search continues to work when embedding generation fails.

## Milestone 8: Hardening

Tasks:

- Complete security tests.
- Test RLS policies.
- Add rate limits and request-size limits.
- Verify secret redaction.
- Test failure recovery.
- Improve accessibility and responsive behavior.
- Document environment setup and migrations.
- Run all quality commands.

Acceptance criteria:

- Core user journeys pass.
- Authorization and isolation tests pass.
- No secrets are committed.
- The application builds successfully.
- Setup is reproducible from the README.

---

# 21. Definition of Done

The MVP is complete when:

- Signup, login, logout, and password reset work.
- JWT-based authentication is validated server-side.
- Each user sees only their own sessions.
- Users can create, rename, archive, and delete sessions.
- Old sessions can be reopened.
- Saved user and assistant messages display in chronological order.
- The application persists user messages before generation.
- The application persists AI responses in `messages.content`.
- Assistant rows include safe API usage metadata where available.
- Current-session context is included within a token budget.
- Historical retrieval is scoped to the authenticated user.
- Users can manage their saved memories.
- Model failures and retries do not corrupt conversation history.
- RLS and authorization rules are tested.
- The frontend handles loading, empty, error, and retry states.
- The application is responsive and accessible.
- Documentation explains setup, configuration, migrations, and tests.
- Lint, typecheck, tests, and production build pass.

---

# 22. Instructions for the AI Coding Agent

Treat this document as the primary architecture and implementation specification.

Before making changes:

1. Inspect the repository and identify its current structure.
2. Read the full implementation plan.
3. Report existing conventions and any architectural conflicts.
4. Confirm which milestones are already implemented.
5. Do not rewrite working code unnecessarily.

During implementation:

1. Build the application in the milestone order defined above.
2. Start with authentication, database migrations, and authorization.
3. Implement session persistence before advanced AI retrieval.
4. Implement one AI provider before adding fallback providers.
5. Write tests alongside each feature.
6. Keep the frontend and backend modular and maintainable.
7. Use strict TypeScript and Zod validation.
8. Use parameterized SQL and ownership-aware queries.
9. Do not introduce unrequested frameworks, databases, or services.
10. Do not create empty placeholder files for future functionality.
11. Do not hardcode credentials or invent environment values.
12. Do not claim tests passed unless they were run.
13. Document any unavoidable deviation from this specification.
14. Choose the simplest secure behavior when a minor detail is unspecified.
15. After each milestone, report the files changed, migrations added, tests run, actual results, and remaining risks.

# 23. LLM Provider and Connector Architecture

## 23.1 Objective

Build a provider-independent AI integration layer that supports multiple LLM providers.

The application must not depend directly on one vendor's SDK, API request format, response format, authentication scheme, or error structure.

The system should support:

- A primary LLM provider.
- One or more configured fallback LLM providers.
- Local LLM endpoints when configured.
- Different models for different tasks.
- Independent embedding providers.
- Provider-specific timeouts, limits, and configuration.
- Normalized responses and error handling.
- Usage tracking for each provider.
- Safe fallback when a provider becomes unavailable.
- Adding or replacing a provider without changing chat business logic.

The initial implementation should use one primary provider and one optional fallback provider. The architecture should support additional providers without requiring them to be enabled.

## 23.2 Connector Architecture

A connector is an adapter between the application's internal interface and an external service.

The application should use separate connector categories:

1. **LLM connectors** — generate assistant responses.
2. **Embedding connectors** — convert text into vectors.
3. **Future tool connectors** — integrate with external services or MCP servers.

These categories must have separate interfaces because they perform different operations.

```mermaid
flowchart TD
    API[POST /api/chat]
    ORCH[Chat Orchestrator]
    CTX[Context Builder]
    ROUTER[LLM Router]
    POLICY[Provider Selection Policy]

    PRIMARY[Primary LLM Connector]
    FALLBACK[Fallback LLM Connector]
    LOCAL[Optional Local LLM Connector]

    USAGE[Usage and Metadata Normalizer]
    DB[(PostgreSQL)]

    API --> ORCH
    ORCH --> CTX
    CTX --> ROUTER
    ROUTER --> POLICY

    POLICY --> PRIMARY
    PRIMARY -->|Success| USAGE
    PRIMARY -->|Eligible failure| FALLBACK
    FALLBACK -->|Success| USAGE
    FALLBACK -->|Eligible failure| LOCAL
    LOCAL -->|Success| USAGE

    USAGE --> DB
    USAGE --> ORCH
    ORCH --> API
```

The diagram illustrates the possible provider chain. The actual order must come from configuration, not hardcoded branching throughout the application.

The system must never call every provider simultaneously for a normal request. It should try the configured provider sequence according to the routing policy.

## 23.3 Responsibilities of Each Layer

### Chat Orchestrator

Responsible for:

- Validating the chat request.
- Loading and authorizing the session.
- Persisting the user message.
- Building conversation context.
- Requesting a generated response.
- Persisting the assistant response and metadata.
- Updating session activity.
- Returning the result to the frontend.

The orchestrator must not contain provider-specific SDK calls.

### LLM Router

Responsible for:

- Selecting the initial provider.
- Applying configured fallback order.
- Determining whether a failure is eligible for fallback.
- Enforcing retry and timeout policies.
- Returning the normalized result.
- Reporting which provider and model succeeded.

### Provider Connector

Responsible for:

- Constructing provider-specific requests.
- Applying provider authentication.
- Calling the external endpoint.
- Parsing provider responses.
- Normalizing token usage and finish reasons.
- Converting provider-specific errors into internal error categories.
- Reporting latency and request identifiers.

### Usage Normalizer

Responsible for converting provider-specific usage information into a consistent internal structure.

Some providers do not report all usage fields. Missing information must remain unknown or null; it must not be invented.

---

# 24. LLM Connector Interfaces

## 24.1 Internal Types

Create a shared set of types for all LLM providers.

```ts
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface GenerateInput {
  messages: ChatMessage[];
  model?: string;
  maxOutputTokens: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface GenerateResult {
  content: string;
  provider: string;
  model: string;
  requestId?: string;
  usage: TokenUsage;
  finishReason?: string;
  latencyMs: number;
}

export interface LLMProvider {
  readonly id: string;

  generate(
    input: GenerateInput
  ): Promise<GenerateResult>;
}
```

These types represent the application's internal contract, not the request format of any specific provider.

A provider connector must map the provider's API response to `GenerateResult`.

## 24.2 Provider Error Types

Use normalized errors rather than checking vendor-specific error strings throughout the application.

```ts
export type ProviderErrorCode =
  | "TIMEOUT"
  | "RATE_LIMIT"
  | "UNAVAILABLE"
  | "SERVER_ERROR"
  | "AUTHENTICATION_ERROR"
  | "INVALID_REQUEST"
  | "CONTEXT_TOO_LARGE"
  | "CONTENT_REJECTED"
  | "NETWORK_ERROR"
  | "UNKNOWN";

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly code: ProviderErrorCode,
    public readonly provider: string,
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    public readonly requestId?: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ProviderError";
  }
}
```

Do not expose raw provider errors or secrets to the browser.

Preserve the original error internally where safe and useful for diagnostics, but redact credentials and sensitive request data from logs.

## 24.3 Suggested Connector Structure

```text
lib/
  llm/
    types.ts
    errors.ts
    registry.ts
    router.ts
    routing-policy.ts
    retry-policy.ts
    provider-config.ts
    usage-normalizer.ts

    providers/
      provider-a/
        client.ts
        connector.ts
        mapper.ts
        errors.ts

      provider-b/
        client.ts
        connector.ts
        mapper.ts
        errors.ts

      ollama/
        client.ts
        connector.ts
        mapper.ts

    __tests__/
      router.test.ts
      retry-policy.test.ts
      fallback.test.ts
```

Use meaningful provider names when implementing actual integrations. The directory names above are placeholders for architecture organization.

Do not create every provider folder immediately. Implement only the selected primary provider and one fallback connector.

---

# 25. Provider Registry and Configuration

## 25.1 Registry

Create a server-side provider registry that maps configured provider identifiers to connector implementations.

Example:

```ts
export type LLMProviderId =
  | "provider-a"
  | "provider-b"
  | "ollama";

export interface LLMProviderConfig {
  id: LLMProviderId;
  enabled: boolean;
  model: string;
  timeoutMs: number;
  maxRetries: number;
}

export interface LLMRoutingConfig {
  primaryProvider: LLMProviderId;
  fallbackProviders: LLMProviderId[];
}
```

The application must verify at startup that:

- The primary provider exists.
- The primary provider is enabled.
- Every configured fallback provider exists and is enabled.
- Model configuration is valid.
- Required credentials or local endpoint settings are present.
- Timeout and retry values are within allowed bounds.

Fail fast for invalid configuration rather than silently selecting an unexpected provider.

## 25.2 Environment Configuration

Use environment variables or validated server-side configuration for the MVP.

Example:

```dotenv
LLM_PRIMARY_PROVIDER=provider-a
LLM_FALLBACK_PROVIDERS=provider-b

LLM_PROVIDER_A_API_KEY=
LLM_PROVIDER_A_MODEL=
LLM_PROVIDER_A_TIMEOUT_MS=30000

LLM_PROVIDER_B_API_KEY=
LLM_PROVIDER_B_MODEL=
LLM_PROVIDER_B_TIMEOUT_MS=30000

LLM_OLLAMA_BASE_URL=http://localhost:11434
LLM_OLLAMA_MODEL=

LLM_MAX_RETRIES_PER_PROVIDER=1
LLM_ENABLE_FALLBACK=true
```

These are illustrative configuration names. Adapt them to the selected SDKs and deployment environment.

The application must validate configuration using Zod.

Do not expose provider credentials through public environment variables.

Do not store secrets in the database unless there is a clear requirement for user-managed credentials and an appropriate encryption design.

## 25.3 Configuration Example

```ts
export const llmRoutingConfig = {
  primaryProvider: "provider-a",
  fallbackProviders: ["provider-b"],
  enableFallback: true,
} as const;
```

In production, derive this configuration from validated environment settings rather than maintaining conflicting hardcoded values.

Do not make the frontend responsible for selecting the provider.

---

# 26. Automatic LLM Fallback Strategy

## 26.1 Expected Behavior

Suppose the application is configured as follows:

1. Primary: Provider A.
2. Fallback: Provider B.
3. Optional final fallback: Local Ollama model.

When a user sends a message:

1. Build the model context once, subject to the selected model's token limits.
2. Call Provider A.
3. If Provider A succeeds, use its response.
4. If Provider A fails with an eligible transient error, apply the retry policy.
5. If Provider A still fails and fallback is allowed, attempt Provider B.
6. If Provider B succeeds, use its response.
7. If Provider B fails and a final fallback is configured and suitable, attempt that provider.
8. If all eligible providers fail, return a controlled error and preserve the user message.

The application must use the first successful, valid response.

Do not return multiple assistant responses for one logical turn.

## 26.2 Failure Classification

| Failure | Retry same provider? | Try fallback? |
|---|---|---|
| Network connection failure | Usually, bounded | Yes |
| Request timeout | Usually, bounded | Yes |
| HTTP 429 rate limit | Respect retry guidance, bounded | Usually |
| HTTP 500/502/503/504 | Usually, bounded | Yes |
| Invalid credentials | No | Yes, if another provider is independently configured |
| Invalid request | No | Normally no; fix the request |
| Context too large | Not unchanged | Only after adapting context to a compatible model |
| Content-policy rejection | No automatic retry with altered intent | Normally no |
| Unknown error | Avoid repeated attempts | Follow explicit policy; fail safely |

The classification must account for provider-specific behavior.

Do not blindly interpret every HTTP 4xx response as retryable.

## 26.3 Retry Rules

- Use a small, configurable retry limit.
- Apply exponential backoff with jitter when appropriate.
- Respect provider `Retry-After` guidance within an overall time budget.
- Apply a timeout to every provider attempt.
- Apply an overall deadline to the entire chat generation.
- Never retry indefinitely.
- Do not retry an invalid request without changing the request.
- Avoid duplicate retries for the same provider at multiple layers.
- Record attempts and outcomes in structured diagnostics.

For the MVP, one bounded retry per provider is a reasonable starting point. Tune it based on latency and provider limits.

## 26.4 Important Duplicate-Generation Risk

An external provider may finish generating a response even when the application times out before receiving it.

Consequently, the application cannot always know whether a timed-out request was processed.

The system must not claim exactly-once provider execution.

Use the database turn ID to prevent duplicate persistence and duplicate user-visible responses. Provider-side idempotency may be used if the provider supports it, but it must not be assumed.

The retry policy should balance reliability, cost, and latency.

## 26.5 Fallback Model Compatibility

Fallback providers may have different:

- Context-window sizes.
- Output-token limits.
- Message formats.
- Tool-calling support.
- System-message behavior.
- Safety restrictions.
- Token accounting.
- Response formats.

Before attempting fallback, verify that the request can be represented by the selected provider.

If necessary, rebuild or trim the context to fit the fallback model's limits while preserving the current user message and essential instructions.

Do not silently remove important context without applying the documented context-budget policy.

## 26.6 Provider Selection Policy

The initial selection policy should be deterministic:

1. Use the configured primary provider.
2. Try only explicitly configured fallback providers.
3. Preserve their configured order.
4. Skip disabled or unavailable connectors.
5. Do not use a provider that does not support the required operation.
6. Stop after a successful response.
7. Stop when the overall request deadline is exceeded.

Later, the router may incorporate cost, latency, model capabilities, or provider health. Those optimizations are not required for the first MVP.

---

# 27. LLM Router Pseudocode

Implement the router as an application service independent of the chat API route.

```ts
export interface LLMRouter {
  generate(input: GenerateInput): Promise<GenerateResult>;
}
```

The implementation should follow this general algorithm:

```text
generate(input):
    providers = configured primary + ordered fallbacks

    for provider in providers:
        if provider is disabled:
            continue

        if provider cannot support this request:
            continue

        try:
            result = execute with timeout and bounded retries
            validate normalized result
            return result

        catch error:
            classify error
            record safe attempt diagnostics

            if error is not eligible for fallback:
                stop and return controlled failure

            if fallback is disabled:
                stop and return controlled failure

            continue to next configured provider

    return controlled provider-unavailable failure
```

This is pseudocode, not production-ready implementation.

The actual implementation must correctly handle abort signals, deadlines, retry classification, provider health, and error propagation.

Do not swallow errors and return an empty assistant message.

---

# 28. Usage Metadata and Provider Observability

For every completed assistant response, persist the successful provider's metadata.

Use the existing `messages.api_metadata` JSONB column rather than creating a separate table solely for usage in the MVP.

Example:

```json
{
  "provider": "provider-b",
  "model": "configured-model",
  "requestId": "provider-request-id",
  "inputTokens": 850,
  "outputTokens": 240,
  "totalTokens": 1090,
  "latencyMs": 1450,
  "attempts": [
    {
      "provider": "provider-a",
      "outcome": "timeout",
      "latencyMs": 30000
    },
    {
      "provider": "provider-b",
      "outcome": "success",
      "latencyMs": 1450
    }
  ]
}
```

All values above are illustrative.

### Metadata Rules

- Store the successful provider and model.
- Store the provider request ID when available.
- Store actual token usage when reported.
- Record the overall latency.
- Optionally record sanitized attempt diagnostics.
- Do not store API keys or authorization headers.
- Do not store full provider request bodies in logs by default.
- Do not invent token counts when the provider does not report them.
- Do not mistake the total latency of all attempts for the latency of the successful attempt.

If a provider returns usage information asynchronously or does not expose it, represent the missing fields explicitly.

The MVP does not require a separate billing or analytics database. If later requirements include detailed cost reconciliation, per-attempt billing, or long-term usage reporting, consider adding a dedicated usage table through a migration.

---

# 29. Embedding Connector Architecture

Embeddings must use a separate connector interface from LLM generation.

The application may use different providers for chat generation and embedding generation.

## 29.1 Interface

```ts
export interface EmbeddingInput {
  texts: string[];
  model?: string;
}

export interface EmbeddingResult {
  provider: string;
  model: string;
  dimensions: number;
  embeddings: number[][];
}

export interface EmbeddingProvider {
  readonly id: string;

  embed(input: EmbeddingInput): Promise<EmbeddingResult>;
}
```

## 29.2 Responsibilities

The embedding connector must:

1. Accept input text.
2. Call the configured embedding service.
3. Validate the returned vectors.
4. Confirm vector dimensions.
5. Normalize the provider result.
6. Report provider and model identifiers.
7. Handle rate limits and timeouts.
8. Return a controlled error when embedding generation fails.

## 29.3 Vector Compatibility

The database schema must match the configured embedding dimension.

Vectors from different embedding models must not be mixed in one similarity search unless those models are explicitly compatible.

When changing embedding models:

1. Record the model identifier.
2. Plan a re-embedding migration or backfill.
3. Keep old and new vector spaces separate during migration if necessary.
4. Verify dimensions and distance semantics.
5. Avoid comparing incompatible vectors.

Do not create a second vector database for this feature.

## 29.4 Embedding Failure Fallback

If embedding generation fails:

- Continue using current-session messages.
- Use PostgreSQL full-text search for historical retrieval.
- Skip unavailable semantic retrieval.
- Do not block ordinary chat generation unless embeddings are explicitly required by the feature.

Do not store a vector that was not successfully generated.

---

# 30. Future Connector Architecture

Do not implement all future connectors in the MVP, but leave clean extension points.

## 30.1 Future Tool Connectors

Possible future integrations include:

- MCP servers.
- Web search.
- File storage.
- External business APIs.
- Internal application tools.

Each tool connector should define:

- A typed input and output contract.
- Authentication requirements.
- Timeouts.
- Error mapping.
- Permission checks.
- Logging and redaction rules.
- A clear ownership and authorization model.

External tool responses must be treated as untrusted data.

Tool access must be explicitly enabled and authorized. Do not automatically expose arbitrary MCP tools to the model or permit unrestricted external actions.

## 30.2 Do Not Mix Connector Responsibilities

The following must remain separate:

- LLM generation.
- Embedding generation.
- Authentication.
- Database access.
- Tool execution.
- Chat orchestration.

A model provider must not directly own database persistence or user authorization.

A connector should not decide whether the user owns a session.

The application services remain responsible for business rules and permissions.

---

# 31. Updated Implementation Roadmap

Add these tasks to the existing implementation milestones.

## LLM Integration Milestone

1. Define normalized LLM types.
2. Define provider error types.
3. Implement one primary provider connector.
4. Implement the provider registry.
5. Implement the LLM router.
6. Add request timeouts.
7. Add bounded retries.
8. Add a second provider as fallback.
9. Normalize provider usage metadata.
10. Persist the successful provider and model.
11. Test fallback behavior with mocked providers.
12. Verify duplicate-turn protection.
13. Document environment configuration.

## Embedding Milestone

1. Define the embedding interface.
2. Implement one embedding connector.
3. Configure the expected vector dimensions.
4. Add PostgreSQL full-text search.
5. Add pgvector retrieval.
6. Implement graceful fallback when embeddings are unavailable.
7. Test retrieval isolation and model compatibility.

## Connector Acceptance Criteria

- The chat orchestrator does not import provider-specific SDKs.
- The router can switch between configured providers.
- Fallback order is controlled by configuration.
- Retry limits and deadlines are enforced.
- Invalid credentials do not cause infinite retries.
- Provider-specific errors are normalized.
- The successful provider and model are persisted.
- Usage metadata reflects actual available data.
- Failed model calls do not fabricate assistant responses.
- Duplicate requests do not create duplicate saved turns.
- Embedding failures do not unnecessarily disable ordinary chat.
- No connector exposes secrets to the browser.
- The entire system can be tested using mocked providers without paying for live API calls.

---

# 32. Additional AI Coding Agent Instructions

When implementing the connector architecture:

1. Inspect the official documentation for the chosen provider and SDK version.
2. Do not invent provider endpoints, SDK methods, or response fields.
3. Use one primary provider and one fallback provider for the MVP.
4. Implement provider-specific code only inside its connector.
5. Keep the router independent of provider SDKs.
6. Validate provider responses before saving them.
7. Implement bounded timeouts and retries.
8. Test success, timeout, rate limit, invalid credentials, and malformed response cases.
9. Verify that the fallback provider supports the required context and response format.
10. Keep embeddings separate from chat generation.
11. Never mix incompatible vector embeddings.
12. Persist provider and usage metadata without exposing secrets.
13. Do not add Redis, a queue, a circuit-breaker service, or a microservice solely to implement basic fallback.
14. Do not introduce complex provider-health infrastructure in the first release.
15. Document any provider-specific limitations that affect fallback behavior.

## Final Connector Design Principle

**The application owns the conversation. The router owns provider selection. The connector owns communication with the external service. PostgreSQL owns persisted history and usage metadata.**

This separation allows the AI provider to change without rewriting the frontend, session management, database schema, or core chat orchestration.


## Final Architecture Decision

The MVP uses:

**TypeScript + Next.js + React + Tailwind CSS + Supabase Auth + PostgreSQL + pgvector + Zod + an interchangeable LLM provider + Vitest + Playwright.**

The core relationship is:

**One user → many chat sessions → many messages.**

Both user messages and AI responses live in the same `messages` table. Each message belongs to a session. Each session belongs to a user. User-level memories are stored separately and may be retrieved across sessions.

The implementation priority is:

**Authentication → authorization → sessions → persistent message history → AI generation → current-session context → memory and historical retrieval → security hardening.**

Build a reliable, tested, secure application first. Add advanced features only when the core system is working correctly.

---

# 33. Implemented Architecture Refinements and Extra Additions (Post-MVP Specifications)

This section documents the specific architectural refinements, developer tooling, and enhancements implemented in the codebase beyond the initial specification, providing a complete and accurate reference for future AI reviews and team collaboration.

## 33.1 Rails-Style Interactive Database Console (`rails c` Parity)

To provide developers and administrators with the fast, interactive data exploration capabilities familiar from Ruby on Rails (`rails c`), the application includes a dedicated TypeScript Node REPL console:

- **CLI Command:** `npm run console`
- **Implementation File:** `scripts/console.ts`
- **ActiveRecord-Style Convenience Models:**
  - `User`: `.all(limit)`, `.first()`, `.last()`, `.count()`, `.find(id)`, `.where(clause, params)`
  - `Session`: `.all(limit)`, `.first()`, `.last()`, `.count()`, `.find(id)`, `.where(clause, params)`
  - `Message`: `.all(limit)`, `.first()`, `.last()`, `.count()`, `.find(id)`, `.where(clause, params)`
  - `Memory`: `.all(limit)`, `.first()`, `.last()`, `.count()`, `.find(id)`, `.where(clause, params)`
- **Interactive Helpers:**
  - `table(data)`: Prints formatted ASCII tables directly in the terminal using `console.table`.
  - `query(sql, params)`: Executes raw parameterized SQL queries against PostgreSQL.
  - Domain query modules preloaded: `sessions`, `messages`, `memories`, `searchUserHistory`.
- **Connection Lifecycle:** Native top-level `await` is enabled. On `.exit` or `SIGINT`, the database pool is cleanly terminated (`closeDbPool()`).

### Console Example:
```javascript
// Check total records
await Session.count()
await Message.count()

// Inspect recent sessions in formatted table
table(await Session.all(5))

// Filter messages
await Message.where("role = $1", ["assistant"])

// Test cross-session full-text search directly
await searchUserHistory("<userId>", "Python CSV")
```

## 33.2 Elimination of Route Groups and Explicit PageView Pattern

The original specification suggested using Next.js parenthesis route groups like `app/(auth)/login/page.tsx` and `app/(app)/chat/page.tsx`. During implementation, these were eliminated in favor of clean, direct paths:

1. **Clean Route Paths:**
   - Auth routes: `app/login/`, `app/signup/`, `app/reset-password/`
   - Application routes: `app/chat/`, `app/settings/memory/`, `app/settings/account/`
   - Eliminates nested parenthesis directory pollution and avoids ambiguous URL routing conflicts.
2. **Explicit PageView Component Pattern:**
   - Rather than storing large, complex UI render trees directly inside anonymous `page.tsx` files, each route delegates to an explicitly named PageView component:
     - `app/login/page.tsx` → `app/login/LoginPageView.tsx`
     - `app/signup/page.tsx` → `app/signup/SignupPageView.tsx`
     - `app/reset-password/page.tsx` → `app/reset-password/ResetPasswordPageView.tsx`
     - `app/chat/page.tsx` → `app/chat/ChatLandingPageView.tsx`
     - `app/settings/memory/page.tsx` → `app/settings/memory/MemorySettingsPageView.tsx`
     - `app/settings/account/page.tsx` → `app/settings/account/AccountSettingsPageView.tsx`
   - **Benefits:** Clean separation of concerns, testability of UI views in isolation, and clear React component hierarchy in React DevTools.

## 33.3 Hybrid Authentication Strategy (Supabase Auth + Local Dev Fallback)

To enable friction-free development and robust CI/CD execution without mandatory cloud dependencies:

1. **Production Mode:** Full Supabase Auth via `@supabase/ssr` server cookies and JWT verification (`lib/auth/server.ts`).
2. **Local Development / CI Mode:** When Supabase credentials are not configured or when running local test suites, the application seamlessly falls back to a signed HTTP-only cookie session token mechanism (`lib/auth/session.ts` and `lib/auth/require-user.ts`).
3. **Security Invariant:** Under both modes, the user identity (`userId`) is strictly derived on the server side from verified cryptographic tokens and never from untrusted client request bodies.

## 33.4 Resilient Multi-Provider LLM Router with Injectable Configuration

The AI routing engine (`lib/llm/router.ts`) was implemented with multi-model capability and deep fault tolerance:

1. **Supported Providers:**
   - `mock`: Deterministic fixture for unit tests, offline development, and zero-cost CI pipelines.
   - `openai`: Production connector for OpenAI models (`gpt-4o`, `gpt-4o-mini`), and compatible with Google Gemini or Groq via `LLM_BASE_URL`.
   - `fallback`: Configurable secondary provider automatically invoked upon primary failure.
2. **Exponential Backoff Retry Policy:**
   - Implemented in `lib/llm/retry-policy.ts`.
   - Automatically retries transient network errors and rate limits (`429`, `500`, `502`, `503`, `504`, `ECONNRESET`, `ETIMEDOUT`) with randomized jitter before triggering fallback.
3. **Injectable Configuration for Testing:**
   - The `LLMRouter` constructor accepts an optional `LLMRoutingConfig` object, allowing automated tests to verify retry policies, timeout handling, and fallback behavior without mutating process-level environment variables.

## 33.5 Full-Text Search Keyword Tokenization & Active Memory Backfill

Natural language conversational queries often fail under naive full-text search operators (`plainto_tsquery` joins all tokens with `&`, returning zero matches if a user prompt includes conversational filler). To ensure high-quality retrieval:

1. **Flexible Keyword Tokenization:** `searchUserHistory` and `searchUserMemories` parse and sanitize user queries into distinct keywords, combining them with `|` (OR) and ranking matches using PostgreSQL `ts_rank`.
2. **Active Memory Context Backfill:** In `buildConversationContext`, active user memories are automatically backfilled into the context payload even if the current turn does not share explicit lexical overlap with the stored memory. This guarantees that user preferences (e.g., preferred coding languages, concise tone, dark mode) are consistently respected by the LLM across all sessions.

## 33.6 Deduplication via Database Constraints

To protect against duplicate message submissions caused by double-clicks, network retries, or browser refreshes:

- The schema enforces a composite unique constraint: `CONSTRAINT messages_session_turn_unique UNIQUE (session_id, client_turn_id)`.
- Concurrent duplicate requests fail at the database level with SQL error code `23505`, preventing duplicate database records and double LLM billing.

## 33.7 Automated Migration Runner & Full Test Verification

- **Automated Migrations:** Database migrations are applied using `scripts/migrate.ts` via `npm run db:migrate`, supporting SCRAM-SHA-256 authentication and connection pooling.
- **Unit & Integration Tests:** 31 tests in Vitest (`npm run test`) verifying authentication, session CRUD, message chronological ordering, sequence numbering, duplicate prevention, token budgeting, memory retrieval, retry policies, and LLM failover.
- **End-to-End Browser Tests:** Playwright suite (`npm run test:e2e`) running on real Google Chrome / Chromium verifying signup, login, session creation, chat responses, and persistence across page reloads.
- **Code Quality:** TypeScript strict mode enabled (zero `any` types), ESLint passing with zero warnings.


