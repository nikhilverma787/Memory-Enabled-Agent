import { describe, it, expect } from "vitest";
import {
  enforceTokenBudget,
  estimateTokens,
  compactMessagesForModelBudget,
  getModelContextWindow,
} from "@/lib/chat/token-budget";
import { ChatMessage } from "@/lib/llm/types";

describe("Token Budget Enforcement", () => {
  const systemPrompt = "You are a helpful assistant.";

  it("should count tokens accurately using cl100k_base BPE encoding", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("12345678")).toBe(3);
    expect(estimateTokens('{"a":1,"b":[true,false]}')).toBe(10);
    expect(estimateTokens("你好世界こんにちは")).toBe(6);
  });

  it("should include all messages when within context budget", () => {
    const recentMessages: ChatMessage[] = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello!" },
    ];
    const memories = ["User likes TypeScript"];
    const history = ['[Session "Previous"]: Old discussion'];

    const budgeted = enforceTokenBudget(
      systemPrompt,
      memories,
      history,
      recentMessages,
      "What is 2+2?",
      {
        maxContextTokens: 4096,
        reservedOutputTokens: 1024,
        safetyMarginTokens: 256,
      }
    );

    expect(budgeted.includedRecentMessages.length).toBe(2);
    expect(budgeted.includedMemories.length).toBe(1);
    expect(budgeted.includedHistoricalExcerpts.length).toBe(1);
    expect(budgeted.currentUserMessage).toBe("What is 2+2?");
  });

  it("should trim historical excerpts first when budget is tight", () => {
    const recentMessages: ChatMessage[] = [
      { role: "user", content: "Message 1" },
      { role: "assistant", content: "Message 2" },
    ];
    const memories = ["User likes TypeScript"];
    const history = ["Very long historical discussion ".repeat(50)];

    const budgeted = enforceTokenBudget(
      systemPrompt,
      memories,
      history,
      recentMessages,
      "New question",
      {
        maxContextTokens: 50,
        reservedOutputTokens: 10,
        safetyMarginTokens: 5,
      }
    );

    // Historical excerpt should have been dropped first
    expect(budgeted.includedHistoricalExcerpts.length).toBe(0);
    // User message must never be dropped
    expect(budgeted.currentUserMessage).toBe("New question");
  });

  it("should reject message if current user message exceeds total allowed budget", () => {
    const hugeMessage = "A".repeat(20000);

    expect(() =>
      enforceTokenBudget(systemPrompt, [], [], [], hugeMessage, {
        maxContextTokens: 1000,
        reservedOutputTokens: 200,
        safetyMarginTokens: 100,
      })
    ).toThrow(/too large/);
  });

  it("M-6: role-aware compaction preserves latest user question and maps Gemini 2.5/3 to 1M context", () => {
    expect(getModelContextWindow("gemini-3.5-flash-lite")).toBe(1048576);
    expect(getModelContextWindow("gemini-2.5-flash")).toBe(1048576);

    const msgs: ChatMessage[] = [
      { role: "system", content: "SYS" },
      { role: "user", content: "Old question " + "lorem ipsum dolor ".repeat(60) },
      { role: "assistant", content: "Old reply " + "lorem ipsum dolor ".repeat(60) },
      { role: "user", content: "LATEST_USER_QUESTION_MUST_STAY" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: "Tool observation payload ".repeat(120) },
    ];

    const compacted = compactMessagesForModelBudget(msgs, 50, {
      maxContextTokens: 600,
      reservedOutputTokens: 100,
      safetyMarginTokens: 50,
    });

    expect(compacted.some((m) => m.content === "LATEST_USER_QUESTION_MUST_STAY")).toBe(true);
    expect(compacted[0].role).toBe("system");
  });
});
