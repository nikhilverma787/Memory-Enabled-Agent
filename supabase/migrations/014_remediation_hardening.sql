-- ==============================================================================
-- Migration 014: Taint Provenance, Password Reset Tokens, and Checkpoint User FKs
-- ==============================================================================

-- 1. Provenance & taint metadata on memories (M-10)
ALTER TABLE public.memories
  ADD COLUMN IF NOT EXISTS provenance TEXT NOT NULL DEFAULT 'user_ui'
    CHECK (provenance IN ('user_ui', 'extraction', 'agent_tool')),
  ADD COLUMN IF NOT EXISTS source_evidence TEXT NULL,
  ADD COLUMN IF NOT EXISTS tainted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS confirmed BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. Persistent short-lived untrusted-content taint windows for stateless MCP / cross-request enforcement (M-10)
CREATE TABLE IF NOT EXISTS public.user_taint_windows (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  source_tool TEXT NOT NULL,
  tainted_until TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Local password reset tokens + password change invalidation timestamp (M-11)
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ NULL;

CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
  ON public.password_reset_tokens (user_id, expires_at DESC);

-- 4. Cascade FKs on agent checkpoints for complete account deletion (L-11)
DO $$
BEGIN
  DELETE FROM public.agent_checkpoints ac WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = ac.user_id);
  DELETE FROM public.agent_checkpoint_writes acw WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = acw.user_id);

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_agent_checkpoints_user_id') THEN
    ALTER TABLE public.agent_checkpoints
      ADD CONSTRAINT fk_agent_checkpoints_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_agent_checkpoint_writes_user_id') THEN
    ALTER TABLE public.agent_checkpoint_writes
      ADD CONSTRAINT fk_agent_checkpoint_writes_user_id FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
  END IF;
END $$;
