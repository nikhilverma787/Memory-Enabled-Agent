import { query } from "@/lib/db/client";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { signDevToken } from "@/lib/auth/require-user";
import { getEnv } from "@/lib/env";
import { ApiError } from "@/lib/api/api-error";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { logger } from "@/lib/observability/logger";

export interface SignupDTO {
  email: string;
  password: string;
  displayName?: string;
}

export interface LoginDTO {
  email: string;
  password: string;
}

export interface ResetPasswordDTO {
  email: string;
}

export interface AuthResponse {
  user: {
    id: string;
    email: string;
    displayName: string | null;
  };
  sessionToken: string;
  accessToken: string;
}

export class AuthService {
  async signup(data: SignupDTO): Promise<AuthResponse> {
    const { email, password, displayName } = data;
    const normalizedEmail = email.toLowerCase().trim();
    const env = getEnv();

    // 1. Check if user already exists locally
    const existing = await query("SELECT id FROM public.users WHERE email = $1 LIMIT 1", [
      normalizedEmail,
    ]);
    if (existing.rowCount && existing.rowCount > 0) {
      throw ApiError.conflict(
        "An account with this email already exists",
        ApiErrorCode.USER_EXISTS
      );
    }

    // 2. Determine auth mode: Supabase Auth vs Local PBKDF2
    const useSupabase = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    let supabaseUserId: string | null = null;
    let supabaseSessionToken: string | null = null;
    if (useSupabase) {
      const { createClient } = await import("@supabase/supabase-js");
      const supabase = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL!,
        env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      );
      const { data: supaData, error: supaError } = await supabase.auth.signUp({
        email: normalizedEmail,
        password,
        options: { data: { display_name: displayName || normalizedEmail.split("@")[0] } },
      });
      if (supaError) {
        throw new ApiError(400, "AUTH_PROVIDER_ERROR", supaError.message);
      }
      if (supaData.user) {
        supabaseUserId = supaData.user.id;
        supabaseSessionToken = supaData.session?.access_token || null;
      }
    }

    // 3. Insert user record into PostgreSQL (omit local password_hash in Supabase mode)
    const hashedPassword = useSupabase ? null : hashPassword(password);
    const resolvedName = displayName || normalizedEmail.split("@")[0];
    const insertResult = await query(
      `INSERT INTO public.users (id, email, password_hash, display_name)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4)
       RETURNING id, email, display_name, created_at`,
      [supabaseUserId, normalizedEmail, hashedPassword, resolvedName]
    );

    const user = insertResult.rows[0];
    if (useSupabase && !supabaseSessionToken) {
      throw new ApiError(
        202,
        "EMAIL_CONFIRMATION_REQUIRED",
        "Account created. Please confirm your email address before signing in."
      );
    }
    const sessionToken = useSupabase
      ? supabaseSessionToken!
      : signDevToken({ id: user.id, email: user.email });

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
      sessionToken,
      accessToken: sessionToken,
    };
  }

  async login(data: LoginDTO): Promise<AuthResponse> {
    const { email, password } = data;
    const normalizedEmail = email.toLowerCase().trim();
    const env = getEnv();

    // 1. In Supabase Auth mode, validate exclusively via Supabase without falling back to local hashes
    if (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      const { createClient } = await import("@supabase/supabase-js");
      const supabase = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL,
        env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      );
      const { data: supaData, error: supaError } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (supaError || !supaData.session || !supaData.user) {
        throw ApiError.unauthorized("Invalid email or password", ApiErrorCode.INVALID_CREDENTIALS);
      }

      const sessionToken = supaData.session.access_token;
      return {
        user: {
          id: supaData.user.id,
          email: supaData.user.email || normalizedEmail,
          displayName: supaData.user.user_metadata?.display_name || normalizedEmail.split("@")[0],
        },
        sessionToken,
        accessToken: sessionToken,
      };
    }

    // 2. In production, local dev authentication cannot silently become a fallback
    if (
      process.env.NODE_ENV === "production" &&
      process.env.PLAYWRIGHT_TEST !== "true" &&
      process.env.ALLOW_DEV_AUTH !== "true"
    ) {
      throw ApiError.unauthorized("Invalid email or password", ApiErrorCode.INVALID_CREDENTIALS);
    }

    // 3. Fall back to local users table credentials check (dev/test environments only)
    const result = await query(
      `SELECT id, email, password_hash, display_name FROM public.users WHERE email = $1 LIMIT 1`,
      [normalizedEmail]
    );

    if (result.rowCount === 0) {
      throw ApiError.unauthorized("Invalid email or password", ApiErrorCode.INVALID_CREDENTIALS);
    }

    const user = result.rows[0];
    if (!user.password_hash || !verifyPassword(password, user.password_hash)) {
      throw ApiError.unauthorized("Invalid email or password", ApiErrorCode.INVALID_CREDENTIALS);
    }

    const sessionToken = signDevToken({ id: user.id, email: user.email });
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
      sessionToken,
      accessToken: sessionToken,
    };
  }

  async getMe(userId: string): Promise<{
    user: {
      id: string;
      email: string;
      display_name: string | null;
      avatar_url: string | null;
      created_at?: string;
    };
  }> {
    const userRecord = await query<{
      id: string;
      email: string;
      display_name: string | null;
      avatar_url: string | null;
      created_at?: string;
    }>(
      "SELECT id, email, display_name, avatar_url, created_at FROM public.users WHERE id = $1 LIMIT 1",
      [userId]
    );

    if (userRecord.rowCount === 0) {
      throw ApiError.notFound("User not found", ApiErrorCode.USER_NOT_FOUND);
    }

    return { user: userRecord.rows[0] };
  }

  async resetPassword(data: ResetPasswordDTO): Promise<{ success: boolean; message: string }> {
    const normalizedEmail = data.email.toLowerCase().trim();
    const env = getEnv();

    if (!(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY)) {
      throw ApiError.badRequest(
        "Email password reset is only available when Supabase Auth is configured."
      );
    }

    try {
      const { createClient } = await import("@supabase/supabase-js");
      const supabase = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL,
        env.NEXT_PUBLIC_SUPABASE_ANON_KEY
      );
      await supabase.auth.resetPasswordForEmail(normalizedEmail);
    } catch (err) {
      logger.warn("Supabase resetPasswordForEmail warning", { error: String(err) });
    }

    return {
      success: true,
      message: "If an account with this email exists, password reset instructions have been sent.",
    };
  }
}

export const authService = new AuthService();
