import crypto from "crypto";
import { query, withTransaction } from "@/lib/db/client";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { revokeSessionToken, signDevToken, ensureUserRecord } from "@/lib/auth/require-user";
import { getEnv } from "@/lib/env";
import { ApiError } from "@/lib/api/api-error";
import { ApiErrorCode } from "@/lib/api/error-codes";
import { logger } from "@/lib/observability/logger";

export type PasswordResetDeliveryHook = (payload: {
  userId: string;
  email: string;
  resetToken: string;
  expiresAt: string;
}) => Promise<void> | void;

let passwordResetDeliveryHook: PasswordResetDeliveryHook | null = null;

export function setPasswordResetDeliveryHook(hook: PasswordResetDeliveryHook | null): void {
  passwordResetDeliveryHook = hook;
}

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

export interface ConfirmResetPasswordDTO {
  token: string;
  newPassword: string;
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
      const resolvedUser = {
        id: supaData.user.id,
        email: supaData.user.email || normalizedEmail,
        displayName: supaData.user.user_metadata?.display_name || normalizedEmail.split("@")[0],
      };
      await ensureUserRecord(resolvedUser);
      return {
        user: resolvedUser,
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
    const neutralResponse = {
      success: true,
      message: "If an account with this email exists, password reset instructions have been sent.",
    };

    if (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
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
      return neutralResponse;
    }

    // Local authentication mode: generate single-use expiring reset token (never leaked in API response)
    const userRes = await query<{ id: string; email: string }>(
      `SELECT id, email FROM public.users WHERE email = $1 LIMIT 1`,
      [normalizedEmail]
    );
    const user = userRes.rows[0];
    if (!user) {
      return neutralResponse;
    }

    const rawToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE public.password_reset_tokens
         SET used_at = now()
         WHERE user_id = $1 AND used_at IS NULL`,
        [user.id]
      );
      await client.query(
        `INSERT INTO public.password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3::timestamptz)`,
        [user.id, tokenHash, expiresAt]
      );
    });

    if (passwordResetDeliveryHook) {
      await passwordResetDeliveryHook({
        userId: user.id,
        email: user.email,
        resetToken: rawToken,
        expiresAt,
      });
    } else {
      logger.info("Password reset token generated for local account", {
        userId: user.id,
        expiresAt,
      });
    }

    return neutralResponse;
  }

  async confirmPasswordReset(
    data: ConfirmResetPasswordDTO
  ): Promise<{ success: boolean; message: string }> {
    const env = getEnv();
    if (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      throw ApiError.badRequest(
        "Password reset confirmation must use the Supabase recovery flow when Supabase Auth is enabled."
      );
    }

    const tokenHash = crypto.createHash("sha256").update(data.token.trim()).digest("hex");
    const newHash = await hashPassword(data.newPassword);

    const updatedUserId = await withTransaction(async (client) => {
      const tokenRes = await client.query<{ id: string; user_id: string }>(
        `SELECT id, user_id
         FROM public.password_reset_tokens
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
         FOR UPDATE`,
        [tokenHash]
      );
      const record = tokenRes.rows[0];
      if (!record) {
        return null;
      }

      await client.query(
        `UPDATE public.password_reset_tokens
         SET used_at = now()
         WHERE id = $1`,
        [record.id]
      );

      // Rotate password_changed_at slightly ahead in seconds-level precision so existing iat JWTs invalidate cleanly
      await client.query(
        `UPDATE public.users
         SET password_hash = $2,
             password_changed_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [record.user_id, newHash]
      );

      return record.user_id;
    });

    if (!updatedUserId) {
      throw ApiError.badRequest("Invalid or expired password reset token.");
    }

    return {
      success: true,
      message: "Password has been reset successfully. Please sign in with your new password.",
    };
  }

  async deleteAccount(
    userId: string,
    sessionToken?: string | null
  ): Promise<{ success: boolean; deleted: boolean; alreadyDeleted?: boolean }> {
    try {
      const { gmailOAuth } = await import("@/lib/integrations/gmail/gmail-oauth");
      await gmailOAuth.disconnectGmail(userId);
    } catch {
      // Best-effort external token revocation; continue account deletion even if offline
    }

    const delRes = await withTransaction(async (client) => {
      return client.query(`DELETE FROM public.users WHERE id = $1 RETURNING id`, [userId]);
    });

    if (sessionToken) {
      await revokeSessionToken(sessionToken).catch(() => {
        // Best-effort token revocation
      });
    }

    const env = getEnv();
    if (env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const { createClient } = await import("@supabase/supabase-js");
        const supabaseAdmin = createClient(
          env.NEXT_PUBLIC_SUPABASE_URL,
          env.SUPABASE_SERVICE_ROLE_KEY
        );
        await supabaseAdmin.auth.admin.deleteUser(userId);
      } catch (err) {
        logger.warn("Best-effort Supabase user deletion failed", {
          userId,
          error: String(err),
        });
      }
    }

    return {
      success: true,
      deleted: true,
      ...((delRes.rowCount ?? 0) === 0 ? { alreadyDeleted: true } : {}),
    };
  }
}

export const authService = new AuthService();
