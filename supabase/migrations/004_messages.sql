-- ==============================================================================
-- Migration 004: Chat Messages Model
-- ==============================================================================
-- Chat messages table storing individual turns, provider metadata, and hierarchy.

CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  request_id TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  api_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  client_turn_id TEXT,
  parent_message_id UUID REFERENCES public.messages(id) ON DELETE CASCADE,
  embedding_model TEXT,
  embedding FLOAT8[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for chronological retrieval of messages in a session
CREATE INDEX IF NOT EXISTS messages_session_created_idx
  ON public.messages (session_id, created_at, id);

-- Unique index for client-side turn idempotency per session
CREATE UNIQUE INDEX IF NOT EXISTS messages_session_turn_unique
  ON public.messages (session_id, client_turn_id)
  WHERE client_turn_id IS NOT NULL;

-- GIN index for structured API metadata querying
CREATE INDEX IF NOT EXISTS messages_api_metadata_gin_idx
  ON public.messages USING GIN (api_metadata);

-- Full-text search index on message content
CREATE INDEX IF NOT EXISTS messages_content_fts_idx
  ON public.messages USING GIN (to_tsvector('english', content));

-- Index on parent_message_id for instant turn resolution
CREATE INDEX IF NOT EXISTS idx_messages_parent_message_id
  ON public.messages (parent_message_id)
  WHERE parent_message_id IS NOT NULL;
