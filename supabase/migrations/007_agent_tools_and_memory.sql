-- ==============================================================================
-- Migration 007: Agent Tool Executions, Background Jobs, and Memory Vector Embeddings
-- ==============================================================================

-- 1. Upgrade Memories Table with Vector Embeddings, Confidence, and Expiry
DO $$
BEGIN
  -- Add confidence column if not exists
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'confidence'
  ) THEN
    ALTER TABLE public.memories ADD COLUMN confidence NUMERIC(3, 2) NOT NULL DEFAULT 1.00 CHECK (confidence >= 0 AND confidence <= 1);
  END IF;

  -- Add expires_at column if not exists
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'expires_at'
  ) THEN
    ALTER TABLE public.memories ADD COLUMN expires_at TIMESTAMPTZ NULL;
  END IF;

  -- Add native pgvector column if vector extension is present
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns 
      WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'embedding_vec'
    ) THEN
      ALTER TABLE public.memories ADD COLUMN embedding_vec vector(1536);
    END IF;
  END IF;
END $$;

-- Fast index for active memories with expiry filter
CREATE INDEX IF NOT EXISTS idx_memories_active_expiry
  ON public.memories (user_id, status, expires_at)
  WHERE status = 'active';

-- Native HNSW Cosine Distance Index on memory embeddings
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes 
      WHERE schemaname = 'public' AND indexname = 'idx_memories_hnsw_cosine'
    ) THEN
      CREATE INDEX idx_memories_hnsw_cosine
        ON public.memories
        USING hnsw (embedding_vec vector_cosine_ops)
        WITH (m = 16, ef_construction = 64);
    END IF;
  END IF;
END $$;

-- 2. Audit Trail for Agent Tool Executions
CREATE TABLE IF NOT EXISTS public.tool_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  session_id UUID REFERENCES public.sessions(id) ON DELETE CASCADE,
  client_turn_id TEXT NULL,
  message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  tool_name TEXT NOT NULL,
  arguments JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NULL,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'rejected', 'timed_out')),
  error_message TEXT NULL,
  duration_ms INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tool_executions_user_created
  ON public.tool_executions (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tool_executions_session
  ON public.tool_executions (session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_tool_executions_tool_status
  ON public.tool_executions (tool_name, status);

-- 3. Reliable Background Job Queue for Async Work (Memory Extraction, Indexing)
CREATE TABLE IF NOT EXISTS public.background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  job_type TEXT NOT NULL CHECK (job_type IN ('memory_extraction', 'turn_indexing', 'memory_indexing')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  retry_count INT NOT NULL DEFAULT 0,
  max_retries INT NOT NULL DEFAULT 3,
  last_error TEXT NULL,
  scheduled_for TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_background_jobs_pending
  ON public.background_jobs (status, scheduled_for ASC);

CREATE INDEX IF NOT EXISTS idx_background_jobs_user_type
  ON public.background_jobs (user_id, job_type, created_at DESC);
