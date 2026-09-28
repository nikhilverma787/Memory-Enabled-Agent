import type { NextRequest } from "next/server";
import { headers, cookies } from "next/headers";
import crypto from "crypto";
import { getEnv } from "@/lib/env";
import { AuthUser, AuthenticationError } from "./types";
import { query } from "@/lib/db/client";

const DEV_AUTH_SECRET = process.env.DEV_AUTH_SECRET || "conversation-ai-dev-secret-key-32b-min";

export function signDevToken(payload: { id: string; email: string }): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 7 * 86400 })).toString("base64url");
  const signature = crypto
    .createHmac("sha256", DEV_AUTH_SECRET)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${signature}`;
}

export function verifyDevToken(token: string): { id: string; email: string } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    const expectedSig = crypto
      .createHmac("sha256", DEV_AUTH_SECRET)
      .update(`${header}.${body}`)
      .digest("base64url");
    if (signature !== expectedSig) return null;

    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (data.exp && data.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { id: data.id, email: data.email };
  } catch {
    return null;
  }
}

export async function requireUser(req?: Request | NextRequest): Promise<AuthUser> {
  const env = getEnv();
  let token: string | null = null;

  // Extract from Authorization header if present
  if (req) {
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      token = authHeader.substring(7).trim();
    }
  }

  // If no auth header, extract from cookies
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
      if (authHeader?.startsWith("Bearer ")) {
        token = authHeader.substring(7).trim();
      }
      // Or check custom test header (STRICTLY allowed in test environment only)
      const testUserId = headerList.get("x-test-user-id");
      const testUserEmail = headerList.get("x-test-user-email");
      if (testUserId && process.env.NODE_ENV === "test") {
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
      const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
      const { data: { user }, error } = await supabase.auth.getUser(token);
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

  // In production deployments, require proper Supabase Auth configuration or explicit non-default DEV_AUTH_SECRET
  if (
    process.env.NODE_ENV === "production" &&
    process.env.PLAYWRIGHT_TEST !== "true" &&
    (!process.env.DEV_AUTH_SECRET || process.env.DEV_AUTH_SECRET === "conversation-ai-dev-secret-key-32b-min")
  ) {
    throw new AuthenticationError("Production authentication misconfigured: Supabase credentials or production DEV_AUTH_SECRET required");
  }

  // Otherwise fallback to local dev token verification in development/test
  const devUser = verifyDevToken(token);
  if (!devUser) {
    throw new AuthenticationError("Invalid or expired session token");
  }

  return {
    id: devUser.id,
    email: devUser.email,
    displayName: devUser.email.split("@")[0],
  };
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
