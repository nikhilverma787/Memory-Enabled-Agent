-- ==============================================================================
-- Migration 002: Users Model
-- ==============================================================================
-- Application users table for credentials, authentication state, and user profile data.

CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE,
  password_hash TEXT,
  display_name TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for fast email lookups during authentication
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key
  ON public.users (email);
