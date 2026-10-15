import crypto from "crypto";
import { query } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import {
  encryptData,
  decryptData,
  generateOAuthState,
  verifyOAuthState,
} from "@/lib/security/encryption";
import { GmailConnectionStatus } from "./gmail-types";
import { logger } from "@/lib/observability/logger";
import { ApiError } from "@/lib/api/api-error";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_V2_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/userinfo.email",
];

export interface OAuthTokenExchangeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
  scopes: string[];
  email: string;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export interface OAuthTokenExchanger {
  exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier?: string
  ): Promise<OAuthTokenExchangeResult>;
  refreshToken?(refreshToken: string): Promise<{ accessToken: string; expiresInSeconds: number }>;
}

const defaultGoogleTokenExchanger: OAuthTokenExchanger = {
  async exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier?: string
  ): Promise<OAuthTokenExchangeResult> {
    const env = getEnv();
    const clientId = env.GOOGLE_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      throw ApiError.serviceUnavailable(
        "Google OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) are not configured."
      );
    }

    const bodyParams: Record<string, string> = {
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    };
    if (codeVerifier) {
      bodyParams.code_verifier = codeVerifier;
    }

    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(bodyParams).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      logger.error("Failed to exchange Google OAuth code", { status: tokenRes.status, errText });
      throw new Error(`Google OAuth token exchange failed: ${errText}`);
    }

    const tokenData = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    };

    const userInfoRes = await fetch(GOOGLE_USERINFO_V2_ENDPOINT, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userInfoRes.ok) {
      throw new Error(`Failed to fetch Google userinfo (${userInfoRes.status})`);
    }
    const userInfo = (await userInfoRes.json()) as { email?: string };
    const email = userInfo.email?.trim();
    if (!email) {
      throw new Error("Google account email not returned by userinfo endpoint");
    }

    return {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || null,
      expiresInSeconds: tokenData.expires_in || 3600,
      scopes: tokenData.scope ? tokenData.scope.split(" ") : GMAIL_SCOPES,
      email,
    };
  },
};

export function createMockOAuthTokenExchanger(userEmailHint?: string): OAuthTokenExchanger {
  return {
    async exchangeCode(code: string): Promise<OAuthTokenExchangeResult> {
      return {
        accessToken: `mock-access-token-${code}-${Date.now()}`,
        refreshToken: `mock-refresh-token-${code}-${Date.now()}`,
        expiresInSeconds: 3600,
        scopes: GMAIL_SCOPES,
        email: userEmailHint || `mock-gmail-${code.slice(-6)}@gmail.com`,
      };
    },
    async refreshToken(refreshToken: string) {
      return {
        accessToken: `mock-access-token-refreshed-${refreshToken.slice(-4)}-${Date.now()}`,
        expiresInSeconds: 3600,
      };
    },
  };
}

export class GmailOAuthService {
  private tokenExchanger: OAuthTokenExchanger;

  constructor(tokenExchanger?: OAuthTokenExchanger) {
    this.tokenExchanger = tokenExchanger || defaultGoogleTokenExchanger;
  }

  public setTokenExchanger(exchanger: OAuthTokenExchanger): void {
    this.tokenExchanger = exchanger;
  }

  /**
   * Generates a Google OAuth 2.0 consent URL bound to a single-use server-side nonce.
   */
  async createAuthorizationUrl(
    userId: string
  ): Promise<{ url: string; nonce: string; state: string }> {
    const env = getEnv();
    const clientId = env.GOOGLE_CLIENT_ID;
    if (!clientId && process.env.NODE_ENV !== "test") {
      throw ApiError.serviceUnavailable("GOOGLE_CLIENT_ID is not configured.");
    }
    const effectiveClientId = clientId || "test-google-client-id";
    const redirectUri =
      env.GOOGLE_REDIRECT_URI || "http://localhost:3000/api/v1/integrations/gmail/callback";
    const nonce = crypto.randomBytes(16).toString("hex");
    const state = generateOAuthState(userId, 600000, nonce);
    const { codeVerifier, codeChallenge } = generatePkcePair();

    await query(
      `INSERT INTO public.oauth_states (nonce, user_id, code_verifier, expires_at)
       VALUES ($1, $2, $3, now() + interval '10 minutes')`,
      [nonce, userId, codeVerifier]
    );

    const params = new URLSearchParams({
      client_id: effectiveClientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GMAIL_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });

    return {
      url: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
      nonce,
      state,
    };
  }

  /**
   * Exchanges authorization code for tokens after strict session + single-use nonce validation.
   */
  async exchangeCodeForTokens(
    code: string,
    state: string,
    options?: { expectedUserId?: string; expectedNonce?: string }
  ): Promise<{ userId: string; email: string }> {
    const stateResult = verifyOAuthState(state);
    if (!stateResult) {
      throw ApiError.forbidden("Invalid or expired OAuth state token (CSRF protection failed)");
    }
    const { userId, nonce } = stateResult;

    if (options?.expectedUserId && options.expectedUserId !== userId) {
      throw ApiError.forbidden("OAuth state user mismatch");
    }

    if (options?.expectedNonce !== undefined && options.expectedNonce !== nonce) {
      throw ApiError.forbidden("OAuth browser session nonce mismatch");
    }

    // Consume single-use nonce + PKCE verifier atomically
    const consumed = await query<{ code_verifier: string | null }>(
      `DELETE FROM public.oauth_states
       WHERE nonce = $1 AND user_id = $2 AND expires_at > now()
       RETURNING code_verifier`,
      [nonce, userId]
    );

    if ((consumed.rowCount ?? 0) === 0) {
      throw ApiError.forbidden("OAuth state nonce is invalid, expired, or has already been used");
    }

    const codeVerifier = consumed.rows[0]?.code_verifier || undefined;
    const env = getEnv();
    const exchanged = await this.tokenExchanger.exchangeCode(
      code,
      env.GOOGLE_REDIRECT_URI,
      codeVerifier
    );

    await this.saveUserTokens(
      userId,
      exchanged.email,
      exchanged.accessToken,
      exchanged.refreshToken,
      exchanged.expiresInSeconds,
      exchanged.scopes
    );

    return { userId, email: exchanged.email };
  }

  /**
   * Encrypts and persists tokens in public.user_integrations.
   * Passes NULL when refreshToken is absent so COALESCE preserves any existing refresh token.
   */
  async saveUserTokens(
    userId: string,
    email: string,
    accessToken: string,
    refreshToken: string | null,
    expiresInSeconds: number,
    scopes: string[]
  ): Promise<void> {
    const encAccess = encryptData(accessToken);
    const storedAccess = `${encAccess.iv}:${encAccess.authTag}:${encAccess.encrypted}`;

    let storedRefresh: string | null = null;
    if (refreshToken && refreshToken.trim().length > 0) {
      const encRefresh = encryptData(refreshToken);
      storedRefresh = `${encRefresh.iv}:${encRefresh.authTag}:${encRefresh.encrypted}`;
    }

    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    await query(
      `INSERT INTO public.user_integrations (
         user_id, provider, account_email,
         encrypted_access_token, encrypted_refresh_token,
         token_iv, token_auth_tag, token_expires_at,
         scopes, status, updated_at
       )
       VALUES ($1, 'gmail', $2, $3, $4, $5, $6, $7, $8, 'connected', now())
       ON CONFLICT (user_id, provider) DO UPDATE
       SET account_email = EXCLUDED.account_email,
           encrypted_access_token = EXCLUDED.encrypted_access_token,
           encrypted_refresh_token = COALESCE(
             EXCLUDED.encrypted_refresh_token,
             public.user_integrations.encrypted_refresh_token
           ),
           token_iv = EXCLUDED.token_iv,
           token_auth_tag = EXCLUDED.token_auth_tag,
           token_expires_at = EXCLUDED.token_expires_at,
           scopes = EXCLUDED.scopes,
           status = 'connected',
           updated_at = now()`,
      [
        userId,
        email,
        storedAccess,
        storedRefresh,
        encAccess.iv,
        encAccess.authTag,
        expiresAt,
        scopes,
      ]
    );

    logger.info("Successfully saved encrypted Gmail tokens", { userId, email });
  }

  private decryptTokenField(tokenField: string, fallbackIv: string, fallbackTag: string): string {
    if (tokenField.includes(":")) {
      const [iv, authTag, encrypted] = tokenField.split(":");
      return decryptData({ encrypted, iv, authTag });
    }
    return decryptData({
      encrypted: tokenField,
      iv: fallbackIv,
      authTag: fallbackTag,
    });
  }

  /**
   * Retrieves a valid, decrypted access token. Automatically refreshes token if close to expiry.
   */
  async getValidAccessToken(userId: string): Promise<string> {
    const res = await query<{
      encrypted_access_token: string;
      encrypted_refresh_token: string | null;
      token_iv: string;
      token_auth_tag: string;
      token_expires_at: string;
      account_email: string;
      status: string;
    }>(
      `SELECT encrypted_access_token, encrypted_refresh_token, token_iv, token_auth_tag, token_expires_at, account_email, status
       FROM public.user_integrations
       WHERE user_id = $1 AND provider = 'gmail' AND status = 'connected'`,
      [userId]
    );

    const record = res.rows[0];
    if (!record) {
      throw new Error("Gmail account is not connected for this user");
    }

    const expiresAt = new Date(record.token_expires_at).getTime();
    const now = Date.now();

    if (expiresAt - now > 60000) {
      return this.decryptTokenField(
        record.encrypted_access_token,
        record.token_iv,
        record.token_auth_tag
      );
    }

    if (!record.encrypted_refresh_token) {
      throw new Error("No Gmail refresh token stored; user must re-authenticate");
    }

    const refreshToken = this.decryptTokenField(
      record.encrypted_refresh_token,
      record.token_iv,
      record.token_auth_tag
    );

    if (this.tokenExchanger.refreshToken) {
      const refreshed = await this.tokenExchanger.refreshToken(refreshToken);
      await this.saveUserTokens(
        userId,
        record.account_email,
        refreshed.accessToken,
        refreshToken,
        refreshed.expiresInSeconds,
        GMAIL_SCOPES
      );
      return refreshed.accessToken;
    }

    const env = getEnv();
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      throw ApiError.serviceUnavailable(
        "Google OAuth credentials are not configured for token refresh."
      );
    }

    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      logger.error("Failed to refresh Google OAuth token", { status: tokenRes.status, errText });
      if (tokenRes.status === 400 || tokenRes.status === 401) {
        await query(
          `UPDATE public.user_integrations SET status = 'revoked', updated_at = now() WHERE user_id = $1 AND provider = 'gmail'`,
          [userId]
        );
      }
      throw new Error(`Gmail token refresh failed: ${errText}`);
    }

    const refreshed = (await tokenRes.json()) as { access_token: string; expires_in: number };
    await this.saveUserTokens(
      userId,
      record.account_email,
      refreshed.access_token,
      refreshToken,
      refreshed.expires_in || 3600,
      GMAIL_SCOPES
    );

    return refreshed.access_token;
  }

  /**
   * Retrieves connection status and account details without exposing tokens.
   */
  async getConnectionStatus(userId: string): Promise<GmailConnectionStatus> {
    const res = await query<{
      account_email: string;
      scopes: string[];
      status: "connected" | "disconnected" | "revoked";
      created_at: string;
    }>(
      `SELECT account_email, scopes, status, created_at
       FROM public.user_integrations
       WHERE user_id = $1 AND provider = 'gmail'`,
      [userId]
    );

    const record = res.rows[0];
    if (!record) {
      return { connected: false, status: "not_connected" };
    }

    return {
      connected: record.status === "connected",
      email: record.account_email,
      scopes: record.scopes,
      connectedAt: record.created_at,
      status: record.status,
    };
  }

  /**
   * Disconnects Gmail account and attempts to revoke credentials with Google.
   */
  async disconnectGmail(userId: string): Promise<boolean> {
    try {
      const res = await query<{
        encrypted_access_token: string;
        token_iv: string;
        token_auth_tag: string;
      }>(
        `SELECT encrypted_access_token, token_iv, token_auth_tag
         FROM public.user_integrations
         WHERE user_id = $1 AND provider = 'gmail'`,
        [userId]
      );

      if (res.rows[0]) {
        try {
          const accessToken = this.decryptTokenField(
            res.rows[0].encrypted_access_token,
            res.rows[0].token_iv,
            res.rows[0].token_auth_tag
          );
          if (!accessToken.startsWith("mock-")) {
            await fetch(`${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(accessToken)}`, {
              method: "POST",
            });
          }
        } catch {
          // Non-fatal if remote revocation fails
        }
      }

      await query(
        `UPDATE public.user_integrations
         SET status = 'disconnected', updated_at = now()
         WHERE user_id = $1 AND provider = 'gmail'`,
        [userId]
      );

      logger.info("Gmail account disconnected successfully", { userId });
      return true;
    } catch (err) {
      logger.error("Error disconnecting Gmail account", { userId, error: String(err) });
      return false;
    }
  }
}

export const gmailOAuth = new GmailOAuthService();
