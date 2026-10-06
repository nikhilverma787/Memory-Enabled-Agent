-- ==============================================================================
-- Migration 011: OAuth State Nonces, Token Revocation, Shared Rate Limits,
--                and Nullable Gmail Refresh Token
-- ==============================================================================

-- 1. Single-use OAuth state nonces bound to authenticated user session (RFC 6749 §10.12)
CREATE TABLE IF NOT EXISTS public.oauth_states (
  nonce TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_user_expires
  ON public.oauth_states (user_id, expires_at);

-- 2. Revoked JWT IDs (jti) for real server-side logout invalidation
CREATE TABLE IF NOT EXISTS public.revoked_tokens (
  jti TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires
  ON public.revoked_tokens (expires_at);

-- 3. Postgres-backed fixed-window rate limiter buckets (shared across instances)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 1,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset
  ON public.rate_limit_buckets (reset_at);

-- 4. Allow NULL refresh token so re-consent without refresh_token preserves existing token via COALESCE
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_integrations'
      AND column_name = 'encrypted_refresh_token'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.user_integrations ALTER COLUMN encrypted_refresh_token DROP NOT NULL;
  END IF;
END $$;
