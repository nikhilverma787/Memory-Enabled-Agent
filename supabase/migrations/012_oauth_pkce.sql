-- ==============================================================================
-- Migration 012: OAuth 2.0 PKCE (RFC 7636) code_verifier storage on oauth_states
-- ==============================================================================

ALTER TABLE public.oauth_states
  ADD COLUMN IF NOT EXISTS code_verifier TEXT;
