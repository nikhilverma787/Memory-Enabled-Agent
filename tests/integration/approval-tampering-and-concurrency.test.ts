import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { query } from "@/lib/db/client";
import { approvalService } from "@/lib/agent/approval/approval-service";
import { gmailOAuth, createMockOAuthTokenExchanger } from "@/lib/integrations/gmail/gmail-oauth";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { createMockGmailTransport } from "@/tests/helpers/mock-gmail-transport";

describe("Approval Security: Payload Tampering, Replay & Concurrency Suite", () => {
  let testUserId: string;
  let testSessionId: string;

  beforeEach(async () => {
    const userRes = await query<{ id: string }>(
      `INSERT INTO public.users (email, password_hash)
       VALUES ($1, 'hashed_pwd')
       RETURNING id`,
      [`approval-sec-${Date.now()}@example.com`]
    );
    testUserId = userRes.rows[0].id;

    const sessionRes = await query<{ id: string }>(
      `INSERT INTO public.sessions (user_id, title)
       VALUES ($1, 'Approval Test Session')
       RETURNING id`,
      [testUserId]
    );
    testSessionId = sessionRes.rows[0].id;

    // Connect mock Gmail so execution dispatch succeeds
    gmailOAuth.setTokenExchanger(createMockOAuthTokenExchanger("approval-sec@gmail.com"));
    gmailService.setTransport(createMockGmailTransport());
    const { state, nonce } = await gmailOAuth.createAuthorizationUrl(testUserId);
    await gmailOAuth.exchangeCodeForTokens("mock-auth-code-123", state, {
      expectedUserId: testUserId,
      expectedNonce: nonce,
    });
  });

  afterEach(async () => {
    gmailService.resetTransport();
    if (testUserId) {
      await query(`DELETE FROM public.users WHERE id = $1`, [testUserId]);
    }
  });

  it("should reject approval if database payload was modified (tampering detection)", async () => {
    const action = await approvalService.createPendingAction({
      userId: testUserId,
      sessionId: testSessionId,
      actionType: "gmail_send_email",
      payload: {
        to: "intended-recipient@example.com",
        subject: "Q4 Financials",
        body: "Confidential numbers inside",
      },
    });

    // Adversary modifies payload in database behind the scenes
    await query(
      `UPDATE public.pending_actions
       SET payload = jsonb_set(payload, '{to}', '"attacker@evil.com"')
       WHERE id = $1`,
      [action.id]
    );

    // When legitimate user approves, the hash verification MUST catch the modification
    await expect(approvalService.approveAndExecuteAction(testUserId, action.id)).rejects.toThrow(
      "Content hash mismatch detected"
    );

    // Action status must be marked failed
    const checkRes = await query<{ status: string; error_message: string }>(
      `SELECT status, error_message FROM public.pending_actions WHERE id = $1`,
      [action.id]
    );
    expect(checkRes.rows[0].status).toBe("failed");
    expect(checkRes.rows[0].error_message).toContain("Content hash mismatch");
  });

  it("should reject approval if provided client hash does not match", async () => {
    const action = await approvalService.createPendingAction({
      userId: testUserId,
      sessionId: testSessionId,
      actionType: "gmail_send_email",
      payload: {
        to: "recipient@example.com",
        subject: "Hello",
        body: "World",
      },
    });

    await expect(
      approvalService.approveAndExecuteAction(testUserId, action.id, "bogus-sha256-hash-signature")
    ).rejects.toThrow("Provided confirmation hash does not match action payload");
  });

  it("should prevent double-send race condition under concurrent approvals", async () => {
    const action = await approvalService.createPendingAction({
      userId: testUserId,
      sessionId: testSessionId,
      actionType: "gmail_send_email",
      payload: {
        to: "concurrency@example.com",
        subject: "Race Condition Test",
        body: "Testing atomic row locking",
      },
    });

    // Trigger two concurrent approve calls simultaneously
    const [result1, result2] = await Promise.allSettled([
      approvalService.approveAndExecuteAction(testUserId, action.id, action.content_hash),
      approvalService.approveAndExecuteAction(testUserId, action.id, action.content_hash),
    ]);

    // Exactly one must succeed and one must be rejected by FOR UPDATE state verification
    const succeeded = [result1, result2].filter((r) => r.status === "fulfilled");
    const rejected = [result1, result2].filter((r) => r.status === "rejected");

    expect(succeeded.length).toBe(1);
    expect(rejected.length).toBe(1);

    const checkRes = await query<{ status: string }>(
      `SELECT status FROM public.pending_actions WHERE id = $1`,
      [action.id]
    );
    expect(checkRes.rows[0].status).toBe("sent");
  });

  it("should reject approval of expired actions", async () => {
    const action = await approvalService.createPendingAction({
      userId: testUserId,
      sessionId: testSessionId,
      actionType: "gmail_send_email",
      payload: {
        to: "expired@example.com",
        subject: "Expired Action",
        body: "Too late",
      },
      expiresInHours: -1, // Expired immediately in the past
    });

    await expect(approvalService.approveAndExecuteAction(testUserId, action.id)).rejects.toThrow(
      "Action has expired"
    );
  });
});
