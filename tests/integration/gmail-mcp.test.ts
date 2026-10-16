import { randomUUID } from "crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { query } from "@/lib/db/client";
import {
  encryptData,
  decryptData,
  generateOAuthState,
  verifyOAuthState,
  hashCanonicalPayload,
} from "@/lib/security/encryption";
import { gmailOAuth, createMockOAuthTokenExchanger } from "@/lib/integrations/gmail/gmail-oauth";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { createMockGmailTransport } from "@/tests/helpers/mock-gmail-transport";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { getToolExecutor } from "@/lib/agent/tools/executor";
import { signDevToken } from "@/lib/auth/require-user";

describe("Gmail MCP Integration & Human-in-the-Loop Approval Suite", () => {
  const userA = randomUUID();
  const userB = randomUUID();
  const userAToken = signDevToken({ id: userA, email: "usera-gmail-test@example.com" });

  beforeAll(async () => {
    // Clean up any residual records
    await query(`DELETE FROM public.action_audit_log WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(`DELETE FROM public.pending_actions WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(`DELETE FROM public.user_integrations WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(
      `DELETE FROM public.users WHERE id IN ($1, $2) OR email IN ('usera-gmail-test@example.com', 'userb-gmail-test@example.com')`,
      [userA, userB]
    );

    // Seed users
    await query(
      `INSERT INTO public.users (id, email)
       VALUES ($1, 'usera-gmail-test@example.com'), ($2, 'userb-gmail-test@example.com')
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
      [userA, userB]
    );

    // Register Gmail tools and inject test OAuth token exchanger + mock Gmail transport
    const registry = getToolRegistry();
    registry.registerGmailTools();
    gmailOAuth.setTokenExchanger(createMockOAuthTokenExchanger("usera-gmail@gmail.com"));
    gmailService.setTransport(createMockGmailTransport());
  });

  afterAll(async () => {
    gmailService.resetTransport();
    await query(`DELETE FROM public.action_audit_log WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(`DELETE FROM public.pending_actions WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(`DELETE FROM public.user_integrations WHERE user_id IN ($1, $2)`, [userA, userB]);
    await query(`DELETE FROM public.users WHERE id IN ($1, $2)`, [userA, userB]);
  });

  describe("1. Security: AES-256-GCM Encryption & OAuth State", () => {
    it("should encrypt and decrypt tokens accurately with AES-256-GCM", () => {
      const secretToken = "ya29.a0AfH6SMD_very_secret_google_oauth_refresh_token_123456789";
      const encrypted = encryptData(secretToken);

      expect(encrypted.encrypted).toBeDefined();
      expect(encrypted.iv).toHaveLength(24); // 12 bytes in hex = 24 chars
      expect(encrypted.authTag).toHaveLength(32); // 16 bytes in hex = 32 chars
      expect(encrypted.encrypted).not.toBe(secretToken);

      const decrypted = decryptData(encrypted);
      expect(decrypted).toBe(secretToken);
    });

    it("should fail decryption if authTag or ciphertext is tampered with", () => {
      const encrypted = encryptData("my-secret-token");
      const lastChar = encrypted.encrypted.slice(-1) === "0" ? "1" : "0";
      const tampered = {
        ...encrypted,
        encrypted: `${encrypted.encrypted.slice(0, -1)}${lastChar}`,
      };

      expect(() => decryptData(tampered)).toThrow();
    });

    it("should generate and verify HMAC-signed OAuth state tokens", () => {
      const state = generateOAuthState(userA);
      expect(typeof state).toBe("string");

      const verified = verifyOAuthState(state);
      expect(verified).not.toBeNull();
      expect(verified?.userId).toBe(userA);
    });

    it("should reject tampered or expired OAuth state tokens", () => {
      const state = generateOAuthState(userA);
      const tampered = state.slice(0, -4) + "AAAA";
      expect(verifyOAuthState(tampered)).toBeNull();

      // Expired state
      const expiredState = generateOAuthState(userA, -1000);
      expect(verifyOAuthState(expiredState)).toBeNull();
    });

    it("should calculate deterministic canonical SHA-256 hashes regardless of key order", () => {
      const payload1 = { to: "alex@example.com", subject: "Sync", body: "Hello" };
      const payload2 = { body: "Hello", to: "alex@example.com", subject: "Sync" };

      const hash1 = hashCanonicalPayload(payload1);
      const hash2 = hashCanonicalPayload(payload2);

      expect(hash1).toHaveLength(64);
      expect(hash1).toBe(hash2);
    });
  });

  describe("2. Gmail OAuth Connection & Multi-Tenant Isolation", () => {
    it("should generate OAuth consent URL with CSRF state and required scopes", async () => {
      const { url: authUrl } = await gmailOAuth.createAuthorizationUrl(userA);
      expect(authUrl).toContain("accounts.google.com/o/oauth2/v2/auth");
      expect(authUrl).toContain("state=");
      expect(authUrl).toContain("gmail.modify");
      expect(authUrl).toContain("gmail.compose");
      expect(authUrl).toContain("userinfo.email");
      expect(authUrl).not.toContain("gmail.send");
      expect(authUrl).not.toContain("gmail.readonly");
    });

    it("should exchange code, encrypt credentials, and save user integration", async () => {
      const { state, nonce } = await gmailOAuth.createAuthorizationUrl(userA);
      const exchangeResult = await gmailOAuth.exchangeCodeForTokens("mock-auth-code-12345", state, {
        expectedUserId: userA,
        expectedNonce: nonce,
      });

      expect(exchangeResult.userId).toBe(userA);
      expect(exchangeResult.email).toContain("@gmail.com");

      // Verify connection status
      const status = await gmailOAuth.getConnectionStatus(userA);
      expect(status.connected).toBe(true);
      expect(status.status).toBe("connected");
      expect(status.email).toBe(exchangeResult.email);
      expect(status.scopes).toBeDefined();

      // Verify credentials are encrypted in DB (never plaintext)
      const rawRes = await query<{ encrypted_access_token: string }>(
        `SELECT encrypted_access_token FROM public.user_integrations WHERE user_id = $1`,
        [userA]
      );
      expect(rawRes.rows[0].encrypted_access_token).not.toContain("mock-access-token");
    });

    it("should enforce multi-tenant isolation between user accounts", async () => {
      // User B is not connected yet
      const statusB = await gmailOAuth.getConnectionStatus(userB);
      expect(statusB.connected).toBe(false);
      expect(statusB.status).toBe("not_connected");

      // Connecting User B with independent credentials
      gmailOAuth.setTokenExchanger(createMockOAuthTokenExchanger("userb-gmail@gmail.com"));
      const { state: stateB, nonce: nonceB } = await gmailOAuth.createAuthorizationUrl(userB);
      await gmailOAuth.exchangeCodeForTokens("mock-auth-code-67890", stateB, {
        expectedUserId: userB,
        expectedNonce: nonceB,
      });
      gmailOAuth.setTokenExchanger(createMockOAuthTokenExchanger("usera-gmail@gmail.com"));

      const statusBConnected = await gmailOAuth.getConnectionStatus(userB);
      expect(statusBConnected.connected).toBe(true);
      expect(statusBConnected.email).not.toBe((await gmailOAuth.getConnectionStatus(userA)).email);
    });

    it("should retrieve valid decrypted access token and support disconnect", async () => {
      const token = await gmailOAuth.getValidAccessToken(userA);
      expect(token).toContain("mock-access-token");

      // Disconnect
      const disconnected = await gmailOAuth.disconnectGmail(userA);
      expect(disconnected).toBe(true);

      const statusAfter = await gmailOAuth.getConnectionStatus(userA);
      expect(statusAfter.connected).toBe(false);
      expect(statusAfter.status).toBe("disconnected");

      // Reconnect User A for subsequent tests
      const { state, nonce } = await gmailOAuth.createAuthorizationUrl(userA);
      await gmailOAuth.exchangeCodeForTokens("mock-auth-code-reconnect", state, {
        expectedUserId: userA,
        expectedNonce: nonce,
      });
    });
  });

  describe("3. Gmail Tool Execution via ToolExecutor & MCP", () => {
    const executor = getToolExecutor();

    it("should execute gmail_search_emails and return sanitized untrusted email content", async () => {
      const result = await executor.executeTool(
        "gmail_search_emails",
        { query: "project update", maxResults: 5 },
        { userId: userA }
      );

      expect(result.status).toBe("success");
      const data = result.result as {
        count: number;
        messages: Array<{ snippet: string; sender: string }>;
      };
      expect(data.count).toBeGreaterThanOrEqual(1);
      expect(data.messages[0].snippet).toContain("[Untrusted Email Content");
      expect(data.messages[0].snippet).toMatch(/\[\/Untrusted Email Content \([a-f0-9]+\)\]/);
    });

    it("should execute gmail_get_email and gmail_get_labels successfully", async () => {
      const emailResult = await executor.executeTool(
        "gmail_get_email",
        { messageId: "mock-msg-001" },
        { userId: userA }
      );
      expect(emailResult.status).toBe("success");
      const emailData = emailResult.result as { subject: string; bodyText: string };
      expect(emailData.subject).toContain("Project Status Sync");
      expect(emailData.bodyText).toContain("[Untrusted Email Content");

      const labelsResult = await executor.executeTool("gmail_get_labels", {}, { userId: userA });
      expect(labelsResult.status).toBe("success");
      const labelsData = labelsResult.result as { count: number };
      expect(labelsData.count).toBeGreaterThan(0);
    });

    it("should execute gmail_create_draft, return preview, and record pending_action in DB", async () => {
      const draftResult = await executor.executeTool(
        "gmail_create_draft",
        {
          to: "alex@example.com",
          subject: "Project Completion Status",
          body: "Hi Alex, project is 80% complete and testing finishes Friday.",
        },
        { userId: userA, sessionId: "99990000-0000-0000-0000-000000000001" }
      );

      expect(draftResult.status).toBe("success");
      const data = draftResult.result as {
        status: string;
        actionId: string;
        contentHash?: string;
        preview: { to: string; subject: string; body: string };
      };

      expect(data.status).toBe("waiting_for_approval");
      expect(data.actionId).toBeDefined();
      expect(data.contentHash).toBeUndefined();
      expect(data.preview.to).toBe("alex@example.com");

      // Verify pending_actions record in database retains authoritative content_hash
      const action = await approvalService.getAction(userA, data.actionId);
      expect(action).not.toBeNull();
      expect(action?.content_hash).toBeDefined();
      expect(action?.status).toBe("waiting_for_approval");
      expect(action?.payload.to).toBe("alex@example.com");
    });
  });

  describe("4. Human-in-the-Loop Security & Approval State Machine", () => {
    let pendingActionId: string;
    let validContentHash: string;

    beforeAll(async () => {
      const action = await approvalService.createPendingAction({
        userId: userA,
        actionType: "gmail_send_email",
        payload: {
          to: "lead@example.com",
          subject: "Sprint Review Ready",
          body: "All deliverables are prepared for demonstration.",
        },
      });
      pendingActionId = action.id;
      validContentHash = action.content_hash;
    });

    it("should prevent direct execution of gmail_send_email without an approved actionId", async () => {
      const executor = getToolExecutor();
      const directResult = await executor.executeTool(
        "gmail_send_email",
        { actionId: "" },
        { userId: userA }
      );

      expect(directResult.status).toBe("rejected");
      expect(directResult.error).toMatch(/not registered|actionId|Security Policy Violation/i);
    });

    it("should list pending actions via approvalService", async () => {
      const pendingList = await approvalService.listPendingActions(userA);
      expect(pendingList.some((a) => a.id === pendingActionId)).toBe(true);
    });

    it("should reject approval attempts by unauthorized users (Multi-Tenant Protection)", async () => {
      await expect(approvalService.approveAndExecuteAction(userB, pendingActionId)).rejects.toThrow(
        "Action not found or unauthorized"
      );
    });

    it("should reject approval if content hash has been tampered with", async () => {
      // Intentionally pass an incorrect confirmation hash
      await expect(
        approvalService.approveAndExecuteAction(userA, pendingActionId, "tampered-hash-00000000000")
      ).rejects.toThrow("Approval rejected: Provided confirmation hash does not match");
    });

    it("should approve, dispatch email, and transition state to 'sent'", async () => {
      const result = await approvalService.approveAndExecuteAction(
        userA,
        pendingActionId,
        validContentHash
      );

      expect(result.status).toBe("sent");
      expect(result.result).toBeDefined();

      const action = await approvalService.getAction(userA, pendingActionId);
      expect(action?.status).toBe("sent");
      expect(action?.approved_at).not.toBeNull();
      expect(action?.executed_at).not.toBeNull();
    });

    it("should prevent duplicate sends / replay attacks on already sent actions", async () => {
      await expect(approvalService.approveAndExecuteAction(userA, pendingActionId)).rejects.toThrow(
        "Action cannot be approved because current status is 'sent'"
      );
    });

    it("should handle action rejection / cancellation cleanly", async () => {
      const actionToCancel = await approvalService.createPendingAction({
        userId: userA,
        actionType: "gmail_send_email",
        payload: { to: "cancel@example.com", subject: "Never mind", body: "Discard" },
      });

      const rejected = await approvalService.rejectAction(
        userA,
        actionToCancel.id,
        "User decided not to send"
      );
      expect(rejected).toBe(true);

      const action = await approvalService.getAction(userA, actionToCancel.id);
      expect(action?.status).toBe("cancelled");
    });

    it("should record immutable audit log entries for every lifecycle event", async () => {
      const auditRes = await query<{ event_type: string; actor: string }>(
        `SELECT event_type, actor FROM public.action_audit_log WHERE action_id = $1 ORDER BY created_at ASC`,
        [pendingActionId]
      );

      const eventTypes = auditRes.rows.map((r) => r.event_type);
      expect(eventTypes).toContain("created");
      expect(eventTypes).toContain("approved");
      expect(eventTypes).toContain("send_started");
      expect(eventTypes).toContain("send_succeeded");
    });
  });

  describe("5. REST API Endpoints Verification", () => {
    it("GET /api/v1/integrations/gmail/connect should return OAuth URL with auth token", async () => {
      const { GET } = await import("@/app/api/v1/integrations/gmail/connect/route");
      const req = new Request("http://localhost:3000/api/v1/integrations/gmail/connect", {
        headers: { Authorization: `Bearer ${userAToken}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.url).toContain("accounts.google.com");
    });

    it("GET /api/v1/integrations/gmail/status should return connection info", async () => {
      const { GET } = await import("@/app/api/v1/integrations/gmail/status/route");
      const req = new Request("http://localhost:3000/api/v1/integrations/gmail/status", {
        headers: { Authorization: `Bearer ${userAToken}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.connected).toBe(true);
    });

    it("POST /api/v1/gmail/drafts should create a draft and pending approval action", async () => {
      const { POST } = await import("@/app/api/v1/gmail/drafts/route");
      const req = new Request("http://localhost:3000/api/v1/gmail/drafts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: "partner@example.com",
          subject: "Contract Signed",
          body: "Please find the executed contract attached.",
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.actionId).toBeDefined();
      expect(data.contentHash).toBeUndefined();
      expect(data.status).toBe("waiting_for_approval");
      expect(data.preview.to).toBe("partner@example.com");

      // MCP / programmatic Bearer tokens MUST be rejected on interactive approval endpoints
      const { POST: approvePost } = await import("@/app/api/v1/actions/[id]/approve/route");
      const bearerApproveReq = new Request(
        `http://localhost:3000/api/v1/actions/${data.actionId}/approve`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${userAToken}`,
            Origin: "http://localhost:3001",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ confirmed: true }),
        }
      );
      const bearerApproveRes = await approvePost(bearerApproveReq, {
        params: Promise.resolve({ id: data.actionId }),
      });
      expect(bearerApproveRes.status).toBe(403);

      // Approve the action via interactive browser cookie session + same-origin header
      const approveReq = new Request(
        `http://localhost:3000/api/v1/actions/${data.actionId}/approve`,
        {
          method: "POST",
          headers: {
            Cookie: `session_token=${userAToken}`,
            Origin: "http://localhost:3001",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ confirmed: true, expectedPayload: data.preview }),
        }
      );

      const approveRes = await approvePost(approveReq, {
        params: Promise.resolve({ id: data.actionId }),
      });
      expect(approveRes.status).toBe(200);
      const approveData = await approveRes.json();
      expect(approveData.status).toBe("sent");
    });

    it("GET /api/v1/actions/pending should require interactive cookie and omit contentHash", async () => {
      const { GET } = await import("@/app/api/v1/actions/pending/route");
      const bearerReq = new Request("http://localhost:3000/api/v1/actions/pending", {
        headers: { Authorization: `Bearer ${userAToken}` },
      });
      const bearerRes = await GET(bearerReq);
      expect(bearerRes.status).toBe(403);

      const req = new Request("http://localhost:3000/api/v1/actions/pending", {
        headers: { Cookie: `session_token=${userAToken}` },
      });

      const res = await GET(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(Array.isArray(data.actions)).toBe(true);
      for (const a of data.actions as Array<Record<string, unknown>>) {
        expect(a.contentHash).toBeUndefined();
        expect(a.content_hash).toBeUndefined();
      }
    });
  });
});
