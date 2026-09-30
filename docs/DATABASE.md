# Database Schema & Model-by-Model Architecture

## Database: PostgreSQL (`conversation_ai`) with `pgvector`

The application uses PostgreSQL 16 with native `pgvector` acceleration for HNSW cosine similarity vector search, accompanied by fallback float array calculations, full-text search (GIN tsvector), and strict user data isolation.

---

### Migration Structure

Migrations are organized into clean, single-model sequential files located in `supabase/migrations/`:

| File | Purpose | Key Objects |
|---|---|---|
| `001_extensions.sql` | PostgreSQL extensions & math functions | `vector`, `uuid-ossp`, `pgcrypto`, `cosine_distance(a, b)` |
| `002_users.sql` | Users model & credentials | `public.users` table, unique email index |
| `003_sessions.sql` | Chat sessions | `public.sessions` table, status and activity indexes |
| `004_messages.sql` | Messages model & conversation hierarchy | `public.messages` table, parent link, turn uniqueness, GIN metadata & FTS |
| `005_conversation_turns.sql` | Searchable turns & vector indexing | `public.conversation_turns` table, HNSW cosine index, fallback FTS |
| `006_memories.sql` | Long-term memories & supersession lifecycle | `public.memories` table, key deduplication, status/category indexes |

---

### Table Specifications

#### 1. `public.users` (`002_users.sql`)
Application users table for credentials, authentication state, and user profile data.
- `id` (UUID, Primary Key, `gen_random_uuid()`)
- `email` (TEXT, Unique)
- `password_hash` (TEXT, Nullable — Argon2/bcrypt or Supabase auth placeholder)
- `display_name` (TEXT, Nullable)
- `avatar_url` (TEXT, Nullable)
- `created_at` (TIMESTAMPTZ, Not Null, default `now()`)
- `updated_at` (TIMESTAMPTZ, Not Null, default `now()`)

**Indexes:**
- `users_pkey` PRIMARY KEY (`id`)
- `users_email_key` UNIQUE (`email`)

---

#### 2. `public.sessions` (`003_sessions.sql`)
Chat sessions grouping user conversations and rolling summaries.
- `id` (UUID, Primary Key, `gen_random_uuid()`)
- `user_id` (UUID, Not Null)
- `title` (TEXT, Not Null, default `'New chat'`)
- `status` (TEXT, Not Null, default `'active'`, check `status IN ('active', 'archived')`)
- `summary` (TEXT, Nullable)
- `summary_through_message_id` (UUID, Nullable)
- `created_at` (TIMESTAMPTZ, Not Null, default `now()`)
- `updated_at` (TIMESTAMPTZ, Not Null, default `now()`)

**Indexes:**
- `sessions_pkey` PRIMARY KEY (`id`)
- `sessions_user_updated_idx` ON `public.sessions (user_id, updated_at DESC)`
- `idx_sessions_user_status_updated` ON `public.sessions (user_id, status, updated_at DESC)`

---

#### 3. `public.messages` (`004_messages.sql`)
Chat messages storing individual user turns, assistant responses, model metadata, and exact hierarchy links.
- `id` (UUID, Primary Key, `gen_random_uuid()`)
- `session_id` (UUID, Not Null, Foreign Key referencing `public.sessions(id)` ON DELETE CASCADE)
- `role` (TEXT, Not Null, check `role IN ('user', 'assistant', 'system', 'tool')`)
- `content` (TEXT, Not Null)
- `provider` (TEXT, Nullable)
- `model` (TEXT, Nullable)
- `request_id` (TEXT, Nullable)
- `status` (TEXT, Not Null, default `'completed'`, check `status IN ('pending', 'completed', 'failed')`)
- `api_metadata` (JSONB, Not Null, default `'{}'::jsonb`)
- `client_turn_id` (TEXT, Nullable)
- `parent_message_id` (UUID, Nullable, Foreign Key referencing `public.messages(id)` ON DELETE CASCADE)
- `embedding_model` (TEXT, Nullable)
- `embedding` (`FLOAT8[]`, Nullable)
- `created_at` (TIMESTAMPTZ, Not Null, default `now()`)

**Indexes:**
- `messages_pkey` PRIMARY KEY (`id`)
- `messages_session_created_idx` ON `public.messages (session_id, created_at, id)`
- `messages_session_turn_unique` UNIQUE ON `public.messages (session_id, client_turn_id) WHERE client_turn_id IS NOT NULL`
- `messages_api_metadata_gin_idx` USING GIN (`api_metadata`)
- `messages_content_fts_idx` USING GIN (`to_tsvector('english', content)`)
- `idx_messages_parent_message_id` ON `public.messages (parent_message_id) WHERE parent_message_id IS NOT NULL`

---

#### 4. `public.conversation_turns` (`005_conversation_turns.sql`)
Stores paired user prompt + assistant response units for semantic vector search across sessions, with inline indexing and full-text search fallback.
- `id` (UUID, Primary Key, `gen_random_uuid()`)
- `user_id` (UUID, Not Null)
- `session_id` (UUID, Not Null, Foreign Key referencing `public.sessions(id)` ON DELETE CASCADE)
- `user_message_id` (UUID, Not Null, Foreign Key referencing `public.messages(id)` ON DELETE CASCADE)
- `assistant_message_id` (UUID, Not Null, Foreign Key referencing `public.messages(id)` ON DELETE CASCADE)
- `client_turn_id` (TEXT, Not Null)
- `searchable_content` (TEXT, Not Null — unified `"User:\n...\n\nAssistant:\n..."` string)
- `status` (TEXT, Not Null, default `'completed'`, check `status IN ('pending', 'completed', 'failed')`)
- `embedding_model` (TEXT, Nullable)
- `embedding` (`FLOAT8[]`, Nullable)
- `embedding_vec` (`vector(1536)`, Nullable — native pgvector column)
- `retry_count` (INT, Not Null, default 0)
- `last_error` (TEXT, Nullable)
- `created_at` (TIMESTAMPTZ, Not Null, default `now()`)
- `updated_at` (TIMESTAMPTZ, Not Null, default `now()`)
- `CONSTRAINT conversation_turns_session_turn_unique UNIQUE (session_id, client_turn_id)`

**Indexes:**
- `conversation_turns_pkey` PRIMARY KEY (`id`)
- `conversation_turns_session_turn_unique` UNIQUE (`session_id`, `client_turn_id`)
- `idx_conversation_turns_hnsw_cosine` USING hnsw (`embedding_vec vector_cosine_ops`) WITH (`m = 16, ef_construction = 64`)
- `idx_conversation_turns_user_session` ON `public.conversation_turns (user_id, session_id, status)`
- `idx_conversation_turns_fts` USING GIN (`to_tsvector('english', searchable_content)`)
- `idx_conversation_turns_created` ON `public.conversation_turns (created_at DESC)`
- `idx_conversation_turns_retry` ON `public.conversation_turns (status, retry_count, created_at) WHERE status = 'failed'`

---

#### 5. `public.memories` (`006_memories.sql`)
Stores compact, durable facts and user preferences across conversations with transaction-safe superseding and logical key integrity.
- `id` (UUID, Primary Key, `gen_random_uuid()`)
- `user_id` (UUID, Not Null)
- `source_session_id` (UUID, Nullable, Foreign Key referencing `public.sessions(id)` ON DELETE SET NULL)
- `key` (VARCHAR(128), Nullable — logical semantic key, e.g. `'preferred_db'`)
- `category` (VARCHAR(32), Not Null, default `'global'`, check `category IN ('global', 'contextual')`)
- `content` (TEXT, Not Null)
- `embedding_model` (TEXT, Nullable)
- `embedding` (`FLOAT8[]`, Nullable)
- `status` (TEXT, Not Null, default `'active'`, check `status IN ('active', 'superseded', 'deleted')`)
- `created_at` (TIMESTAMPTZ, Not Null, default `now()`)
- `updated_at` (TIMESTAMPTZ, Not Null, default `now()`)

**Indexes:**
- `memories_pkey` PRIMARY KEY (`id`)
- `memories_user_status_idx` ON `public.memories (user_id, status)`
- `idx_memories_user_status_category` ON `public.memories (user_id, status, category, updated_at DESC)`
- `idx_memories_user_key` ON `public.memories (user_id, key)`
- `idx_memories_content_fts` USING GIN (`to_tsvector('english', content)`)
- `idx_memories_user_active_exact` UNIQUE ON `public.memories (user_id, md5(content)) WHERE status = 'active'`
- `idx_memories_one_active_per_key` UNIQUE ON `public.memories (user_id, key) NULLS NOT DISTINCT WHERE status = 'active' AND key IS NOT NULL`

---

### Running Migrations

```bash
npm run db:migrate
```

Applies all single-model migrations in sequence from `supabase/migrations/` using transactional connections.
