import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProviderError } from "@/lib/llm/errors";

const mockInitializeChatTurnMessages = vi.fn();
const mockUpdateAssistantMessage = vi.fn();
const mockClaimTurnExecutionLease = vi.fn();
const mockIndexConversationTurn = vi.fn();
const mockEnqueueBackgroundJob = vi.fn();
const mockGetSessionForUser = vi.fn();
const mockTouchSession = vi.fn();
const mockBuildConversationContext = vi.fn();
const mockAgentRun = vi.fn();

vi.mock("@/lib/auth/permissions", () => ({
  assertSessionOwnership: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db/queries/messages", () => ({
  initializeChatTurnMessages: (...args: unknown[]) => mockInitializeChatTurnMessages(...args),
  updateAssistantMessage: (...args: unknown[]) => mockUpdateAssistantMessage(...args),
  claimTurnExecutionLease: (...args: unknown[]) => mockClaimTurnExecutionLease(...args),
}));

vi.mock("@/lib/db/queries/conversation-turns", () => ({
  indexConversationTurn: (...args: unknown[]) => mockIndexConversationTurn(...args),
}));

vi.mock("@/lib/jobs/queue", () => ({
  enqueueBackgroundJob: (...args: unknown[]) => mockEnqueueBackgroundJob(...args),
}));

vi.mock("@/lib/jobs/worker", () => ({
  triggerAsyncWorker: vi.fn(),
}));

vi.mock("@/lib/db/queries/sessions", () => ({
  getSessionForUser: (...args: unknown[]) => mockGetSessionForUser(...args),
  updateSessionForUser: vi.fn(),
  touchSession: (...args: unknown[]) => mockTouchSession(...args),
}));

vi.mock("@/lib/chat/context-builder", () => ({
  buildConversationContext: (...args: unknown[]) => mockBuildConversationContext(...args),
}));

vi.mock("@/lib/agent/runtime", () => ({
  getAgentRuntime: () => ({
    run: (...args: unknown[]) => mockAgentRun(...args),
  }),
}));

import { executeChatTurn } from "@/lib/chat/orchestrator";

describe("H-10 & M-3: Chat Turn Atomicity & Provider Failure Handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSessionForUser.mockResolvedValue({ id: "sess-1", title: "Existing chat" });
    mockClaimTurnExecutionLease.mockResolvedValue(true);
    mockBuildConversationContext.mockResolvedValue([{ role: "user", content: "hi" }]);
    mockUpdateAssistantMessage.mockImplementation(
      async (id: string, updates: Record<string, unknown>) => ({
        id,
        session_id: "sess-1",
        role: "assistant",
        content: updates.content || "",
        provider: updates.provider || "mock",
        model: updates.model || "mock-model",
        status: updates.status || "completed",
        created_at: new Date().toISOString(),
      })
    );
  });

  it("persists failed assistant status, skips indexing/memory extraction, and rethrows ProviderError on outage", async () => {
    mockInitializeChatTurnMessages.mockResolvedValue({
      userMessage: { id: "u-1", content: "hi", created_at: "2026-01-01T00:00:00Z" },
      assistantMessage: { id: "a-1", status: "pending", content: "", api_metadata: {} },
    });
    mockAgentRun.mockRejectedValue(
      new ProviderError("Upstream 503", "SERVER_ERROR", "openai", true, 503)
    );

    await expect(
      executeChatTurn({
        userId: "user-1",
        sessionId: "sess-1",
        clientTurnId: "turn-fail-1",
        message: "hi",
      })
    ).rejects.toThrow(ProviderError);

    expect(mockUpdateAssistantMessage).toHaveBeenCalledWith(
      "a-1",
      expect.objectContaining({ status: "failed" })
    );
    expect(mockIndexConversationTurn).not.toHaveBeenCalled();
    expect(mockEnqueueBackgroundJob).not.toHaveBeenCalled();
  });

  it("retries a failed turn cleanly on the same assistant message row and completes it", async () => {
    mockInitializeChatTurnMessages.mockResolvedValue({
      userMessage: { id: "u-1", content: "hi", created_at: "2026-01-01T00:00:00Z" },
      assistantMessage: { id: "a-1", status: "failed", content: "prev error", api_metadata: {} },
    });
    mockAgentRun.mockResolvedValue({
      content: "Recovered answer",
      steps: [],
      toolsUsed: [],
      finishReason: "stop",
      usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
      latencyMs: 12,
      provider: "openai",
      model: "gpt-4o-mini",
    });
    mockIndexConversationTurn.mockResolvedValue("turn-1");
    mockEnqueueBackgroundJob.mockResolvedValue(null);

    const result = await executeChatTurn({
      userId: "user-1",
      sessionId: "sess-1",
      clientTurnId: "turn-fail-1",
      message: "hi",
    });

    expect(mockUpdateAssistantMessage).toHaveBeenCalledTimes(1);
    expect(mockUpdateAssistantMessage).toHaveBeenCalledWith(
      "a-1",
      expect.objectContaining({ status: "completed", content: "Recovered answer" })
    );
    expect(result.assistantMessage.id).toBe("a-1");
    expect(result.assistantMessage.status).toBe("completed");
    expect(mockIndexConversationTurn).toHaveBeenCalledTimes(1);
    expect(mockEnqueueBackgroundJob).toHaveBeenCalledWith(
      "user-1",
      "memory_extraction",
      expect.objectContaining({ sessionId: "sess-1" }),
      0,
      expect.any(String)
    );
  });

  it("rejects duplicate concurrent in-flight turn when execution lease is already held", async () => {
    mockInitializeChatTurnMessages.mockResolvedValue({
      userMessage: { id: "u-2", content: "hi", created_at: "2026-01-01T00:00:00Z" },
      assistantMessage: { id: "a-2", status: "pending", content: "", api_metadata: {} },
    });
    mockClaimTurnExecutionLease.mockResolvedValue(false);

    await expect(
      executeChatTurn({
        userId: "user-1",
        sessionId: "sess-1",
        clientTurnId: "turn-inflight-1",
        message: "hi",
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "TURN_IN_PROGRESS",
    });

    expect(mockAgentRun).not.toHaveBeenCalled();
  });
});
