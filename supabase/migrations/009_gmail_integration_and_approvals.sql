-- ==============================================================================
-- Migration 009: Gmail OAuth Credentials, Pending Actions, and Approval Audit Trail
-- ==============================================================================

-- 1. Encrypted User OAuth Integrations (Gmail, etc.)
CREATE TABLE IF NOT EXISTS public.user_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('gmail', 'github', 'slack')),
  account_email TEXT NOT NULL,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  token_auth_tag TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'disconnected', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_integrations_provider UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_user_integrations_lookup
  ON public.user_integrations (user_id, provider, status);

-- 2. Pending Actions Table (Human-in-the-Loop Approval Boundary)
CREATE TABLE IF NOT EXISTS public.pending_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  session_id UUID NULL REFERENCES public.sessions(id) ON DELETE SET NULL,
  action_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting_for_approval' 
    CHECK (status IN ('drafted', 'waiting_for_approval', 'approved', 'sending', 'sent', 'cancelled', 'expired', 'failed', 'unknown')),
  execution_result JSONB NULL,
  error_message TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
  approved_at TIMESTAMPTZ NULL,
  executed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pending_actions_user_status
  ON public.pending_actions (user_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_pending_actions_session
  ON public.pending_actions (session_id, created_at DESC);

-- 3. Action Audit Log (Immutable Record of Every Approval Event)
CREATE TABLE IF NOT EXISTS public.action_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action_id UUID NOT NULL REFERENCES public.pending_actions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('created', 'viewed', 'approved', 'rejected', 'send_started', 'send_succeeded', 'send_failed', 'expired')),
  actor TEXT NOT NULL DEFAULT 'user' CHECK (actor IN ('user', 'system', 'agent')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_action_audit_log_action
  ON public.action_audit_log (action_id, created_at ASC);
