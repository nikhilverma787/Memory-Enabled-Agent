-- ==============================================================================
-- Migration 005: Conversation Turns Model & Vector Similarity Search
-- ==============================================================================
-- Conversation turns table capturing completed user/assistant dialogue pairs,
-- supporting native pgvector HNSW indexing, float8[] fallback, and keyword search.

CREATE TABLE IF NOT EXISTS public.conversation_turns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  user_message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  assistant_message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  client_turn_id TEXT NOT NULL,
  searchable_content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  embedding_model TEXT,
  embedding FLOAT8[],
  retry_count INT NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT conversation_turns_session_turn_unique UNIQUE (session_id, client_turn_id)
);

-- Add native pgvector column if vector extension is present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns 
      WHERE table_schema = 'public' AND table_name = 'conversation_turns' AND column_name = 'embedding_vec'
    ) THEN
      ALTER TABLE public.conversation_turns ADD COLUMN embedding_vec vector(1536);
    END IF;
  END IF;
END $$;

-- Fast index for user session turns
CREATE INDEX IF NOT EXISTS idx_conversation_turns_user_session
  ON public.conversation_turns (user_id, session_id, status);

-- Full-text search index on combined user+assistant searchable content
CREATE INDEX IF NOT EXISTS idx_conversation_turns_fts
  ON public.conversation_turns USING GIN (to_tsvector('english', searchable_content));

-- Chronological index
CREATE INDEX IF NOT EXISTS idx_conversation_turns_created
  ON public.conversation_turns (created_at DESC);

-- Index for retry queue querying on failed turns
CREATE INDEX IF NOT EXISTS idx_conversation_turns_retry
  ON public.conversation_turns (status, retry_count, created_at)
  WHERE status = 'failed';

-- Native HNSW Cosine Distance Index on 1536-dimensional embeddings
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes 
      WHERE schemaname = 'public' AND indexname = 'idx_conversation_turns_hnsw_cosine'
    ) THEN
      CREATE INDEX idx_conversation_turns_hnsw_cosine
        ON public.conversation_turns
        USING hnsw (embedding_vec vector_cosine_ops)
        WITH (m = 16, ef_construction = 64);
    END IF;
  END IF;
END $$;
