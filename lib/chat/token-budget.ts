import { ChatMessage } from "@/lib/llm/types";

export interface TokenBudgetConfig {
  maxContextTokens: number;
  reservedOutputTokens: number;
  safetyMarginTokens: number;
  maxMemoryTokens?: number;
  maxHistoricalTokens?: number;
}

export const defaultTokenBudgetConfig: TokenBudgetConfig = {
  maxContextTokens: 4096,
  reservedOutputTokens: 1024,
  safetyMarginTokens: 256,
  maxMemoryTokens: 400,
  maxHistoricalTokens: 600,
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Standard heuristic: ~4 characters per token in English + whitespace handling
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((acc, m) => acc + estimateTokens(m.content) + 4, 0); // 4 tokens per message overhead
}

export function enforceTokenBudget(
  systemPrompt: string,
  memories: string[],
  historicalExcerpts: string[],
  recentMessages: ChatMessage[],
  currentUserMessage: string,
  config: TokenBudgetConfig = defaultTokenBudgetConfig
): {
  systemPrompt: string;
  includedMemories: string[];
  includedHistoricalExcerpts: string[];
  includedRecentMessages: ChatMessage[];
  currentUserMessage: string;
} {
  const allowedInputTokens =
    config.maxContextTokens - config.reservedOutputTokens - config.safetyMarginTokens;

  const currentMsgTokens = estimateTokens(currentUserMessage) + 4;
  const systemTokens = estimateTokens(systemPrompt) + 4;

  let remainingTokens = allowedInputTokens - currentMsgTokens - systemTokens;

  if (remainingTokens < 0) {
    // Current message is too large for the model's budget
    throw new Error(
      `User message is too large (${currentMsgTokens} tokens) for the available context budget (${allowedInputTokens} tokens)`
    );
  }

  // Priority allocation:
  // 1. Current user message & system prompt (already deducted above)
  // 2. Recent same-session messages from newest to oldest
  const reversedRecent = [...recentMessages].reverse();
  const selectedRecentReversed: ChatMessage[] = [];

  for (const msg of reversedRecent) {
    const msgTokens = estimateTokens(msg.content) + 4;
    if (remainingTokens >= msgTokens) {
      selectedRecentReversed.push(msg);
      remainingTokens -= msgTokens;
    } else {
      break;
    }
  }

  const includedRecentMessages = selectedRecentReversed.reverse();

  // 3. Relevant long-term memories (capped by configurable maxMemoryTokens)
  const memoryTokenLimit = config.maxMemoryTokens ?? 400;
  let memoryTokensUsed = 0;
  const includedMemories: string[] = [];

  for (const mem of memories) {
    const memTokens = estimateTokens(mem) + 2;
    if (
      remainingTokens >= memTokens &&
      memoryTokensUsed + memTokens <= memoryTokenLimit
    ) {
      includedMemories.push(mem);
      remainingTokens -= memTokens;
      memoryTokensUsed += memTokens;
    }
  }

  // 4. Relevant cross-session historical excerpts (capped by configurable maxHistoricalTokens)
  const historicalTokenLimit = config.maxHistoricalTokens ?? 600;
  let historicalTokensUsed = 0;
  const includedHistoricalExcerpts: string[] = [];

  for (const excerpt of historicalExcerpts) {
    const excerptTokens = estimateTokens(excerpt) + 2;
    if (
      remainingTokens >= excerptTokens &&
      historicalTokensUsed + excerptTokens <= historicalTokenLimit
    ) {
      includedHistoricalExcerpts.push(excerpt);
      remainingTokens -= excerptTokens;
      historicalTokensUsed += excerptTokens;
    }
  }

  return {
    systemPrompt,
    includedMemories,
    includedHistoricalExcerpts,
    includedRecentMessages,
    currentUserMessage,
  };
}
