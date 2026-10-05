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

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/userinfo.email",
];

export class GmailOAuthService {
  /**
   * Generates the Google OAuth 2.0 consent URL with CSRF protection.
   */
  getAuthorizationUrl(userId: string): string {
    const env = getEnv();
    const clientId = env.GOOGLE_CLIENT_ID || "mock-google-client-id";
    const redirectUri = env.GOOGLE_REDIRECT_URI || "http://localhost:3000/api/v1/integrations/gmail/callback";
    const state = generateOAuthState(userId);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GMAIL_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state,
    });

    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  /**
   * Exchanges authorization code for tokens and persists encrypted credentials.
   */
  async exchangeCodeForTokens(
    code: string,
    state: string
  ): Promise<{ userId: string; email: string }> {
    const stateResult = verifyOAuthState(state);
    if (!stateResult) {
      throw new Error("Invalid or expired OAuth state token (CSRF protection failed)");
    }
    const { userId } = stateResult;

    const env = getEnv();
    const clientId = env.GOOGLE_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLIENT_SECRET;
    const redirectUri = env.GOOGLE_REDIRECT_URI;

    // Handle mock authorization in test environments
    if (code.startsWith("mock-auth-code-") || !clientId || !clientSecret) {
      const mockEmail = `user-${userId.slice(-6)}@gmail.com`;
      await this.saveUserTokens(
        userId,
        mockEmail,
        `mock-access-token-${Date.now()}`,
        `mock-refresh-token-${Date.now()}`,
        3600,
        GMAIL_SCOPES
      );
      return { userId, email: mockEmail };
    }

    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString(),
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

    // Fetch user profile email
    const userInfoRes = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const userInfo = userInfoRes.ok ? await userInfoRes.json() : { email: "user@gmail.com" };
    const email = userInfo.email || "user@gmail.com";

    const scopes = tokenData.scope ? tokenData.scope.split(" ") : GMAIL_SCOPES;
    const refreshToken = tokenData.refresh_token || "";

    await this.saveUserTokens(
      userId,
      email,
      tokenData.access_token,
      refreshToken,
      tokenData.expires_in || 3600,
      scopes
    );

    return { userId, email };
  }

  /**
   * Encrypts and persists tokens in public.user_integrations
   */
  async saveUserTokens(
    userId: string,
    email: string,
    accessToken: string,
    refreshToken: string,
    expiresInSeconds: number,
    scopes: string[]
  ): Promise<void> {
    const encAccess = encryptData(accessToken);
    const encRefresh = encryptData(refreshToken || accessToken);
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    const storedAccess = `${encAccess.iv}:${encAccess.authTag}:${encAccess.encrypted}`;
    const storedRefresh = `${encRefresh.iv}:${encRefresh.authTag}:${encRefresh.encrypted}`;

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
           encrypted_refresh_token = CASE
             WHEN EXCLUDED.encrypted_refresh_token IS NOT NULL AND EXCLUDED.encrypted_refresh_token != ''
             THEN EXCLUDED.encrypted_refresh_token
             ELSE public.user_integrations.encrypted_refresh_token
           END,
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

  /**
   * Retrieves a valid, decrypted access token. Automatically refreshes token if close to expiry.
   */
  async getValidAccessToken(userId: string): Promise<string> {
    const res = await query<{
      encrypted_access_token: string;
      encrypted_refresh_token: string;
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

    const decryptTokenField = (tokenField: string, fallbackIv: string, fallbackTag: string) => {
      if (tokenField.includes(":")) {
        const [iv, authTag, encrypted] = tokenField.split(":");
        return decryptData({ encrypted, iv, authTag });
      }
      return decryptData({
        encrypted: tokenField,
        iv: fallbackIv,
        authTag: fallbackTag,
      });
    };

    const expiresAt = new Date(record.token_expires_at).getTime();
    const now = Date.now();

    // If token is still valid (with 60-second buffer), decrypt and return it
    if (expiresAt - now > 60000) {
      return decryptTokenField(record.encrypted_access_token, record.token_iv, record.token_auth_tag);
    }

    // Otherwise, refresh token
    const refreshToken = decryptTokenField(
      record.encrypted_refresh_token,
      record.token_iv,
      record.token_auth_tag
    );

    // In test or mock mode
    if (refreshToken.startsWith("mock-refresh-token-")) {
      const newMockToken = `mock-access-token-refreshed-${Date.now()}`;
      await this.saveUserTokens(
        userId,
        record.account_email,
        newMockToken,
        refreshToken,
        3600,
        GMAIL_SCOPES
      );
      return newMockToken;
    }

    const env = getEnv();
    const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID || "",
        client_secret: env.GOOGLE_CLIENT_SECRET || "",
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      logger.error("Failed to refresh Google OAuth token", { status: tokenRes.status, errText });
      if (tokenRes.status === 400 || tokenRes.status === 401) {
        // Mark as revoked/disconnected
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
          const accessToken = decryptData({
            encrypted: res.rows[0].encrypted_access_token,
            iv: res.rows[0].token_iv,
            authTag: res.rows[0].token_auth_tag,
          });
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
