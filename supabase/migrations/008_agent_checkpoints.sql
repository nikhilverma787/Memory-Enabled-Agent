-- ==============================================================================
-- Migration 008: LangGraph Agent Checkpoints and Execution State Persistence
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.agent_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  session_id UUID NULL,
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  parent_checkpoint_id TEXT NULL,
  checkpoint JSONB NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_checkpoints UNIQUE (user_id, thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_checkpoints_lookup
  ON public.agent_checkpoints (user_id, thread_id, checkpoint_ns, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_checkpoints_session
  ON public.agent_checkpoints (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.agent_checkpoint_writes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  idx INT NOT NULL,
  channel TEXT NOT NULL,
  type TEXT NULL,
  value JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_agent_checkpoint_writes UNIQUE (user_id, thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

CREATE INDEX IF NOT EXISTS idx_agent_checkpoint_writes_lookup
  ON public.agent_checkpoint_writes (user_id, thread_id, checkpoint_ns, checkpoint_id);
