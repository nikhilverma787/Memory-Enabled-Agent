import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { query } from "@/lib/db/client";
import { getToolRegistry } from "@/lib/agent/tools/registry";
import { ToolExecutionContext } from "@/lib/agent/types";
import { gmailOAuth, createMockOAuthTokenExchanger } from "@/lib/integrations/gmail/gmail-oauth";
import { gmailService } from "@/lib/integrations/gmail/gmail-service";
import { createMockGmailTransport } from "@/tests/helpers/mock-gmail-transport";

describe("Gmail MCP Complete Draft Lifecycle & Tools Suite", () => {
  let testUserId: string;
  let testSessionId: string;
  let ctx: ToolExecutionContext;

  beforeEach(async () => {
    const userRes = await query<{ id: string }>(
      `INSERT INTO public.users (email, password_hash)
       VALUES ($1, 'hashed_pwd')
       RETURNING id`,
      [`gmail-tools-test-${Date.now()}@example.com`]
    );
    testUserId = userRes.rows[0].id;

    const sessionRes = await query<{ id: string }>(
      `INSERT INTO public.sessions (user_id, title)
       VALUES ($1, 'Gmail Tools Test Session')
       RETURNING id`,
      [testUserId]
    );
    testSessionId = sessionRes.rows[0].id;

    // Connect mock Gmail for testUserId
    gmailOAuth.setTokenExchanger(createMockOAuthTokenExchanger("draft-test@gmail.com"));
    gmailService.setTransport(createMockGmailTransport());
    const { state, nonce } = await gmailOAuth.createAuthorizationUrl(testUserId);
    await gmailOAuth.exchangeCodeForTokens("mock-auth-code-123", state, {
      expectedUserId: testUserId,
      expectedNonce: nonce,
    });

    ctx = {
      userId: testUserId,
      sessionId: testSessionId,
    };
  });

  afterEach(async () => {
    gmailService.resetTransport();
    if (testUserId) {
      await query(`DELETE FROM public.users WHERE id = $1`, [testUserId]);
    }
  });

  it("should create, update, and delete drafts using MCP tools", async () => {
    const registry = getToolRegistry();
    registry.registerGmailTools();

    // 1. Create Draft
    const createTool = registry.get("gmail_create_draft");
    expect(createTool).toBeDefined();

    const createRes = (await createTool!.handler(ctx, {
      to: "client@example.com",
      subject: "Original Draft",
      body: "Original draft body text",
    })) as { draftId: string; actionId: string; status: string };

    expect(createRes.status).toBe("waiting_for_approval");
    expect(createRes.actionId).toBeDefined();
    expect(createRes.draftId).toBeDefined();

    // 1b. List Drafts
    const listTool = registry.get("gmail_list_drafts");
    expect(listTool).toBeDefined();
    const listRes = (await listTool!.handler(ctx, {})) as {
      count: number;
      drafts: Array<{ draftId: string; messageId: string }>;
    };
    expect(listRes.count).toBeGreaterThanOrEqual(1);
    expect(listRes.drafts[0].draftId).toBeDefined();

    // 2. Update Draft
    const updateTool = registry.get("gmail_update_draft");
    expect(updateTool).toBeDefined();

    const updateRes = (await updateTool!.handler(ctx, {
      draftId: createRes.draftId,
      to: "client@example.com",
      subject: "Updated Draft Subject",
      body: "Updated draft body text with amendments",
    })) as { success: boolean; draft: { id: string; subject: string } };

    expect(updateRes.success).toBe(true);
    expect(updateRes.draft).toBeDefined();

    // 3. Delete Draft
    const deleteTool = registry.get("gmail_delete_draft");
    expect(deleteTool).toBeDefined();

    const deleteRes = (await deleteTool!.handler(ctx, {
      draftId: createRes.draftId,
    })) as { success: boolean; draftId: string; status: string };

    expect(deleteRes.success).toBe(true);
    expect(deleteRes.status).toBe("deleted");
  });

  it("should reject draft update when required fields are missing", async () => {
    const registry = getToolRegistry();
    registry.registerGmailTools();
    const updateTool = registry.get("gmail_update_draft");

    await expect(
      updateTool!.handler(ctx, {
        draftId: "some-draft",
        to: "",
        subject: "Subject",
        body: "",
      })
    ).rejects.toThrow("Missing required parameters");
  });
});
