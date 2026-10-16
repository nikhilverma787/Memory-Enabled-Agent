import type { NextRequest } from "next/server";
import { headers, cookies } from "next/headers";
import crypto from "crypto";
import { getEnv } from "@/lib/env";
import { AuthUser, AuthenticationError } from "./types";
import { ApiError } from "@/lib/api/api-error";
import { query } from "@/lib/db/client";

function getSessionSecret(): string {
  const secret = process.env.AUTH_SECRET || process.env.DEV_AUTH_SECRET || "";
  if (secret.length < 32) {
    throw new AuthenticationError(
      "Authentication secret not configured: set AUTH_SECRET (or DEV_AUTH_SECRET) to at least 32 characters."
    );
  }
  return secret;
}

export type SessionTokenScope = "interactive" | "mcp";

export interface SessionTokenClaims {
  id: string;
  email: string;
  jti?: string;
  scope?: SessionTokenScope;
  iat?: number;
  exp?: number;
}

/**
 * Signs an HS256 session JWT with a unique jti and scope for revocation & privilege isolation.
 */
export function signSessionToken(
  payload: { id: string; email: string },
  scope: SessionTokenScope = "interactive"
): string {
  const secret = getSessionSecret();
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: SessionTokenClaims = {
    ...payload,
    jti: crypto.randomUUID(),
    scope,
    iat: nowSec,
    exp: nowSec + 7 * 86400,
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${signature}`;
}

export function verifySessionToken(token: string): SessionTokenClaims | null {
  try {
    const secret = getSessionSecret();
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(`${header}.${body}`)
      .digest("base64url");

    const sigBuf = Buffer.from(signature, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionTokenClaims;
    if (data.exp && data.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      id: data.id,
      email: data.email,
      jti: data.jti,
      scope: data.scope,
      iat: data.iat,
      exp: data.exp,
    };
  } catch {
    return null;
  }
}

/** Backward-compatible aliases */
export const signDevToken = signSessionToken;
export const verifyDevToken = verifySessionToken;

export async function revokeSessionToken(token: string): Promise<void> {
  const claims = verifySessionToken(token);
  if (!claims || !claims.jti) return;
  const expiresAt = claims.exp
    ? new Date(claims.exp * 1000).toISOString()
    : new Date(Date.now() + 7 * 86400 * 1000).toISOString();

  await query(
    `INSERT INTO public.revoked_tokens (jti, user_id, expires_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (jti) DO NOTHING`,
    [claims.jti, claims.id, expiresAt]
  );
}

export interface RequireUserOptions {
  allowBearer?: boolean;
  requiredScope?: SessionTokenScope;
}

function getAllowedAppOrigins(): Set<string> {
  const env = getEnv();
  const raw = [
    ...(env.CORS_ALLOWED_ORIGINS || "").split(","),
    env.NEXT_PUBLIC_APP_URL,
    env.NEXT_PUBLIC_API_URL,
    "http://localhost:3001",
    "http://localhost:3000",
  ];
  const allowed = new Set<string>();
  for (const item of raw) {
    const trimmed = (item || "").trim();
    if (!trimmed) continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed env entries
    }
  }
  return allowed;
}

function assertSameOriginRequest(req: Request): void {
  const allowedOrigins = getAllowedAppOrigins();
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");

  let requestOrigin: string | null = null;
  if (origin) {
    requestOrigin = origin.trim();
  } else if (referer) {
    try {
      requestOrigin = new URL(referer).origin;
    } catch {
      requestOrigin = null;
    }
  }

  if (!requestOrigin || !allowedOrigins.has(requestOrigin)) {
    throw ApiError.forbidden(
      "Cross-origin or missing Origin header is not permitted for approval actions.",
      "SAME_ORIGIN_REQUIRED"
    );
  }
}

export async function requireUser(
  req?: Request | NextRequest,
  options: RequireUserOptions = {}
): Promise<AuthUser> {
  const { allowBearer = true } = options;
  const env = getEnv();
  let token: string | null = null;

  // Extract from Authorization header if allowed & present
  if (req) {
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      if (!allowBearer) {
        throw ApiError.forbidden(
          "Interactive cookie session required; Bearer tokens are not accepted here.",
          "INTERACTIVE_SESSION_REQUIRED"
        );
      }
      token = authHeader.substring(7).trim();
    }
  }

  // Extract from Request Cookie header directly when next/headers cookies() isn't bound
  if (!token && req) {
    const cookieHeader = req.headers.get("cookie");
    if (cookieHeader) {
      for (const pair of cookieHeader.split(";")) {
        const idx = pair.indexOf("=");
        if (idx > 0) {
          const name = pair.slice(0, idx).trim();
          const val = pair.slice(idx + 1).trim();
          if ((name === "sb-access-token" || name === "session_token") && val) {
            token = decodeURIComponent(val);
            break;
          }
        }
      }
    }
  }

  // If no auth header/cookie header, extract from Next.js cookies()
  if (!token) {
    try {
      const cookieStore = await cookies();
      const sessionCookie = cookieStore.get("sb-access-token") || cookieStore.get("session_token");
      if (sessionCookie) {
        token = sessionCookie.value;
      }
    } catch {
      // Cookies not available in some route environments
    }
  }

  // If request headers can be accessed via next/headers
  if (!token) {
    try {
      const headerList = await headers();
      const authHeader = headerList.get("authorization");
      if (allowBearer && authHeader?.startsWith("Bearer ")) {
        token = authHeader.substring(7).trim();
      }
      // Or check custom test header (STRICTLY allowed in test environment only)
      const testUserId = headerList.get("x-test-user-id");
      const testUserEmail = headerList.get("x-test-user-email");
      if (allowBearer && testUserId && process.env.NODE_ENV === "test") {
        return {
          id: testUserId,
          email: testUserEmail || `${testUserId}@example.com`,
          displayName: "Test User",
        };
      }
    } catch {
      // Headers not available
    }
  }

  if (!token) {
    throw new AuthenticationError("No authentication credentials provided");
  }

  // If Supabase is configured, verify token with Supabase Auth
  if (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    try {
      const { createClient } = await import("@supabase/supabase-js");
      const supabase = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL,
        env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      );
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser(token);
      if (error || !user) {
        throw new AuthenticationError("Invalid authentication token");
      }
      return {
        id: user.id,
        email: user.email || "",
        displayName: user.user_metadata?.display_name,
        avatarUrl: user.user_metadata?.avatar_url,
      };
    } catch (err) {
      if (err instanceof AuthenticationError) throw err;
      throw new AuthenticationError("Authentication verification failed");
    }
  }

  // In production deployments, require Supabase Auth or an explicit AUTH_SECRET / DEV_AUTH_SECRET
  const configuredSecret = process.env.AUTH_SECRET || process.env.DEV_AUTH_SECRET || "";
  if (
    process.env.NODE_ENV === "production" &&
    process.env.PLAYWRIGHT_TEST !== "true" &&
    configuredSecret.length < 32
  ) {
    throw new AuthenticationError(
      "Production authentication misconfigured: Supabase credentials or AUTH_SECRET (>= 32 chars) required"
    );
  }

  // Verify local session token
  const sessionClaims = verifySessionToken(token);
  if (!sessionClaims) {
    throw new AuthenticationError("Invalid or expired session token");
  }

  // Enforce interactive scope when required (rejects MCP-scoped credentials even if passed in Cookie)
  if (
    options.requiredScope &&
    sessionClaims.scope &&
    sessionClaims.scope !== options.requiredScope
  ) {
    throw ApiError.forbidden(
      "Insufficient credential scope for this operation.",
      "INTERACTIVE_SESSION_REQUIRED"
    );
  }

  // Enforce server-side token revocation on logout & password reset invalidation
  if (sessionClaims.jti) {
    const revoked = await query(
      `SELECT 1 FROM public.revoked_tokens WHERE jti = $1 AND expires_at > now() LIMIT 1`,
      [sessionClaims.jti]
    );
    if ((revoked.rowCount ?? 0) > 0) {
      throw new AuthenticationError("Session token has been revoked");
    }
  }

  try {
    const pwdCheck = await query<{ password_changed_at: string | null }>(
      `SELECT password_changed_at FROM public.users WHERE id = $1 LIMIT 1`,
      [sessionClaims.id]
    );
    const changedAt = pwdCheck.rows[0]?.password_changed_at;
    if (changedAt && sessionClaims.iat !== undefined) {
      if (sessionClaims.iat * 1000 < new Date(changedAt).getTime()) {
        throw new AuthenticationError("Session expired due to password reset");
      }
    }
  } catch (err) {
    if (err instanceof AuthenticationError) throw err;
    // Allow isolated unit tests without users table
  }

  return {
    id: sessionClaims.id,
    email: sessionClaims.email,
    displayName: sessionClaims.email.split("@")[0],
  };
}

/**
 * Interactive session guard for sensitive human-in-the-loop operations (inspect/approve/reject).
 * Rejects Bearer tokens and programmatic test headers, validates session scope, and enforces
 * same-origin checks for state-changing requests.
 */
export async function requireInteractiveUser(
  req: Request | NextRequest,
  options: { requireSameOrigin?: boolean } = {}
): Promise<AuthUser> {
  const { requireSameOrigin = true } = options;
  if (req.headers.get("authorization")) {
    throw ApiError.forbidden(
      "Human-in-the-loop approvals require an interactive browser session; Bearer tokens are not permitted.",
      "INTERACTIVE_SESSION_REQUIRED"
    );
  }
  if (requireSameOrigin) {
    assertSameOriginRequest(req);
  }
  return requireUser(req, { allowBearer: false, requiredScope: "interactive" });
}

export async function ensureUserRecord(user: AuthUser): Promise<void> {
  await query(
    `INSERT INTO public.users (id, email, display_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE
     SET email = EXCLUDED.email,
         display_name = COALESCE(EXCLUDED.display_name, public.users.display_name),
         updated_at = now()`,
    [user.id, user.email, user.displayName || null]
  );
}
