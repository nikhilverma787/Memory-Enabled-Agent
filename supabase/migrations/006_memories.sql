-- ==============================================================================
-- Migration 006: Long-Term Memories Model & Lifecycle Management
-- ==============================================================================
-- Memories table storing global and contextual user knowledge facts with
-- transactional superseding, logical key deduplication, and full-text search.

CREATE TABLE IF NOT EXISTS public.memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  source_session_id UUID REFERENCES public.sessions(id) ON DELETE SET NULL,
  key VARCHAR(128) NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'global' CHECK (category IN ('global', 'contextual')),
  content TEXT NOT NULL,
  embedding_model TEXT,
  embedding FLOAT8[],
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fast user memory lookup by status
CREATE INDEX IF NOT EXISTS memories_user_status_idx
  ON public.memories (user_id, status);

-- Composite index for user memory lookup by status and category
CREATE INDEX IF NOT EXISTS idx_memories_user_status_category
  ON public.memories (user_id, status, category, updated_at DESC);

-- Logical key lookup per user
CREATE INDEX IF NOT EXISTS idx_memories_user_key
  ON public.memories (user_id, key);

-- Full-text search index on memory content
CREATE INDEX IF NOT EXISTS idx_memories_content_fts
  ON public.memories USING GIN (to_tsvector('english', content));

-- Partial unique index to prevent duplicate active memories with identical content
CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_user_active_exact
  ON public.memories (user_id, md5(content))
  WHERE status = 'active';

-- Enforce exactly one active memory per (user_id, key)
CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_one_active_per_key
  ON public.memories (user_id, key)
  WHERE status = 'active' AND key IS NOT NULL;
