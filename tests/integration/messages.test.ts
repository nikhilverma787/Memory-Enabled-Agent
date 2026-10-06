import { describe, it, expect, beforeAll, afterAll } from "vitest";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { query, closeDbPool } from "@/lib/db/client";
import { createSessionForUser, deleteSessionForUser } from "@/lib/db/queries/sessions";
import {
  insertUserMessage,
  insertAssistantMessage,
  initializeChatTurnMessages,
  listMessagesForSession,
  getMessageByTurnId,
} from "@/lib/db/queries/messages";

describe("Message Persistence and History", () => {
  const userId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  let sessionId: string;

  beforeAll(async () => {
    await query("DELETE FROM public.sessions WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.users WHERE id = $1", [userId]);
    await query("INSERT INTO public.users (id, email) VALUES ($1, 'msgtest@example.com')", [
      userId,
    ]);

    const session = await createSessionForUser(userId, "Persistence Test Session");
    sessionId = session.id;
  });

  afterAll(async () => {
    await query("DELETE FROM public.sessions WHERE user_id = $1", [userId]);
    await query("DELETE FROM public.users WHERE id = $1", [userId]);
    await closeDbPool();
  });

  it("should persist user message first with status completed", async () => {
    const userMsg = await insertUserMessage(sessionId, "Hello AI!", "turn-001");
    expect(userMsg).toBeDefined();
    expect(userMsg.role).toBe("user");
    expect(userMsg.content).toBe("Hello AI!");
    expect(userMsg.status).toBe("completed");
    expect(userMsg.client_turn_id).toBe("turn-001");
  });

  it("should persist assistant message with metadata and status completed", async () => {
    const asstMsg = await insertAssistantMessage(
      sessionId,
      "Hello User, how can I help you?",
      "mock-provider",
      "mock-model",
      "req-123",
      { inputTokens: 10, outputTokens: 8, latencyMs: 120 }
    );
    expect(asstMsg).toBeDefined();
    expect(asstMsg.role).toBe("assistant");
    expect(asstMsg.content).toBe("Hello User, how can I help you?");
    expect(asstMsg.provider).toBe("mock-provider");
    expect(asstMsg.api_metadata).toHaveProperty("inputTokens", 10);
  });

  it("should return saved messages in chronological order", async () => {
    const msgs = await listMessagesForSession(userId, sessionId);
    expect(msgs.length).toBe(2);
    expect(msgs[0].role).toBe("user");
    expect(msgs[1].role).toBe("assistant");
    expect(new Date(msgs[0].created_at).getTime()).toBeLessThanOrEqual(
      new Date(msgs[1].created_at).getTime()
    );
  });

  it("should find message by client_turn_id for idempotency verification", async () => {
    const msg = await getMessageByTurnId(sessionId, "turn-001");
    expect(msg).not.toBeNull();
    expect(msg?.content).toBe("Hello AI!");

    const missing = await getMessageByTurnId(sessionId, "non-existent-turn");
    expect(missing).toBeNull();
  });

  it("should enforce unique constraint on client_turn_id per session", async () => {
    await expect(insertUserMessage(sessionId, "Duplicate turn", "turn-001")).rejects.toThrow();
  });

  it("should cascade delete messages when session is deleted", async () => {
    const tempSession = await createSessionForUser(userId, "Temp Session");
    await insertUserMessage(tempSession.id, "Will be deleted");
    await deleteSessionForUser(userId, tempSession.id);

    const msgs = await listMessagesForSession(userId, tempSession.id);
    expect(msgs.length).toBe(0);
  });

  it("should order initializeChatTurnMessages pairs user-then-assistant in both asc and desc+reverse", async () => {
    const orderSession = await createSessionForUser(userId, "Turn Ordering Session");
    for (let i = 0; i < 6; i++) {
      const { userMessage, assistantMessage } = await initializeChatTurnMessages(
        orderSession.id,
        `Question ${i}`,
        `order-turn-${i}`,
        "mock",
        "mock-model"
      );
      expect(new Date(assistantMessage.created_at).getTime()).toBeGreaterThan(
        new Date(userMessage.created_at).getTime()
      );
    }

    const ascMsgs = await listMessagesForSession(userId, orderSession.id, 50, 0, "asc");
    const descReversed = [
      ...(await listMessagesForSession(userId, orderSession.id, 50, 0, "desc")),
    ].reverse();

    for (let i = 0; i < 6; i++) {
      expect(ascMsgs[i * 2].role).toBe("user");
      expect(ascMsgs[i * 2 + 1].role).toBe("assistant");
      expect(descReversed[i * 2].role).toBe("user");
      expect(descReversed[i * 2 + 1].role).toBe("assistant");
    }
  });
});
