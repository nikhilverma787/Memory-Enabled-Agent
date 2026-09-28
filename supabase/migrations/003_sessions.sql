-- ==============================================================================
-- Migration 003: Chat Sessions Model
-- ==============================================================================
-- Chat sessions grouping user conversations with project isolation and rolling summaries.

CREATE TABLE IF NOT EXISTS public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  title TEXT NOT NULL DEFAULT 'New chat',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  summary TEXT,
  summary_through_message_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for ordering user sessions by latest activity
CREATE INDEX IF NOT EXISTS sessions_user_updated_idx
  ON public.sessions (user_id, updated_at DESC);

-- Composite index for filtering active/archived user sessions
CREATE INDEX IF NOT EXISTS idx_sessions_user_status_updated
  ON public.sessions (user_id, status, updated_at DESC);
