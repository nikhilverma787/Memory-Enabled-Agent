import { getEncoding, type Tiktoken } from "js-tiktoken";
import { ChatMessage } from "@/lib/llm/types";
import { ApiError } from "@/lib/api/api-error";
import { logger } from "@/lib/observability/logger";

let cachedEncoding: Tiktoken | null = null;
let encodingLoadFailed = false;

function getCl100kEncoding(): Tiktoken | null {
  if (cachedEncoding) return cachedEncoding;
  if (encodingLoadFailed) return null;
  try {
    cachedEncoding = getEncoding("cl100k_base");
    return cachedEncoding;
  } catch {
    encodingLoadFailed = true;
    return null;
  }
}

export interface TokenBudgetConfig {
  maxContextTokens: number;
  reservedOutputTokens: number;
  safetyMarginTokens: number;
  maxMemoryTokens?: number;
  maxHistoricalTokens?: number;
}

const MODEL_CONTEXT_WINDOWS: Array<{ match: RegExp; contextTokens: number }> = [
  { match: /gemini-2\.|gemini-3\.|gemini-1\.5/i, contextTokens: 1048576 },
  { match: /claude-3|claude-sonnet-4|claude-opus-4|claude-haiku-4|claude-.*-4-/i, contextTokens: 200000 },
  { match: /gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4/i, contextTokens: 128000 },
  { match: /gpt-4-turbo/i, contextTokens: 128000 },
  { match: /gpt-3\.5/i, contextTokens: 16385 },
  { match: /llama3|llama-3|qwen|mistral/i, contextTokens: 32768 },
  { match: /mock/i, contextTokens: 16384 },
];

const warnedFallbackModels = new Set<string>();

export function getModelContextWindow(model?: string): number {
  const override = process.env.LLM_CONTEXT_WINDOW
    ? parseInt(process.env.LLM_CONTEXT_WINDOW, 10)
    : NaN;
  if (Number.isFinite(override) && override >= 1024) {
    return override;
  }
  const modelName = model || process.env.LLM_MODEL || "gpt-4o-mini";
  for (const entry of MODEL_CONTEXT_WINDOWS) {
    if (entry.match.test(modelName)) {
      return entry.contextTokens;
    }
  }
  if (!warnedFallbackModels.has(modelName)) {
    warnedFallbackModels.add(modelName);
    logger.warn("Unknown model context window; using conservative 16384-token default", {
      model: modelName,
    });
  }
  return 16384;
}

export function getTokenBudgetConfigForModel(model?: string): TokenBudgetConfig {
  const maxContextTokens = getModelContextWindow(model);
  return {
    maxContextTokens,
    reservedOutputTokens: Math.min(2048, Math.floor(maxContextTokens * 0.15)),
    safetyMarginTokens: Math.min(512, Math.floor(maxContextTokens * 0.05)),
    maxMemoryTokens: Math.min(1200, Math.floor(maxContextTokens * 0.1)),
    maxHistoricalTokens: Math.min(1800, Math.floor(maxContextTokens * 0.15)),
  };
}

export const defaultTokenBudgetConfig: TokenBudgetConfig = {
  maxContextTokens: 16384,
  reservedOutputTokens: 1024,
  safetyMarginTokens: 256,
  maxMemoryTokens: 1000,
  maxHistoricalTokens: 1500,
};

/**
 * Guard against js-tiktoken's O(L^2) BPE merge complexity on single unbroken
 * non-whitespace runs (e.g., long base64 payloads or repeated characters).
 * Normal prose/code passes directly through `encoding.encode(text)`.
 */
const UNBROKEN_RUN_THRESHOLD = 128;

export function estimateTokens(text: string): number {
  if (!text) return 0;

  const encoding = getCl100kEncoding();
  if (encoding) {
    if (text.length > UNBROKEN_RUN_THRESHOLD && /\S{128}/.test(text)) {
      const chunks = text.match(/[\s\S]{1,128}/g) || [text];
      let total = 0;
      for (const chunk of chunks) {
        total += encoding.encode(chunk).length;
      }
      return total;
    }
    return encoding.encode(text).length;
  }

  let nonAsciiCount = 0;
  let denseSymbolCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 127) {
      nonAsciiCount++;
    } else if (
      code === 123 ||
      code === 125 || // { }
      code === 91 ||
      code === 93 || // [ ]
      code === 34 ||
      code === 58 ||
      code === 44 // " : ,
    ) {
      denseSymbolCount++;
    }
  }

  const asciiLength = text.length - nonAsciiCount;
  const baseAsciiTokens = Math.ceil(asciiLength / 4);
  const denseAdjustment = Math.floor(denseSymbolCount / 3);
  const nonAsciiTokens = Math.ceil(nonAsciiCount * 0.75);

  return Math.max(1, baseAsciiTokens + denseAdjustment + nonAsciiTokens);
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  return messages.reduce((acc, m) => {
    const contentTokens = estimateTokens(m.content || "");
    const toolCallsTokens = m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0;
    return acc + contentTokens + toolCallsTokens + 4;
  }, 0);
}

export function estimateToolsTokens(
  tools: Array<{
    type: string;
    function: { name: string; description?: string; parameters?: unknown };
  }>
): number {
  if (!tools || tools.length === 0) return 0;
  return estimateTokens(JSON.stringify(tools));
}

export function enforceTokenBudget(
  systemPrompt: string,
  memories: string[],
  historicalExcerpts: string[],
  recentMessages: ChatMessage[],
  currentUserMessage: string,
  config: TokenBudgetConfig = defaultTokenBudgetConfig,
  extraMandatoryTokens = 0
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

  let remainingTokens = allowedInputTokens - currentMsgTokens - systemTokens - extraMandatoryTokens;

  if (remainingTokens < 0) {
    throw ApiError.badRequest(
      `User message is too large (${currentMsgTokens} tokens) for the available context budget (${Math.max(0, allowedInputTokens - systemTokens - extraMandatoryTokens)} tokens)`,
      { code: "MESSAGE_TOO_LARGE", currentMsgTokens, allowedInputTokens }
    );
  }

  // Priority allocation:
  // 1. Current user message, system prompt, and mandatory agent/tool overhead (deducted above)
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
  const memoryTokenLimit = config.maxMemoryTokens ?? 1000;
  let memoryTokensUsed = 0;
  const includedMemories: string[] = [];

  for (const mem of memories) {
    const memTokens = estimateTokens(mem) + 2;
    if (remainingTokens >= memTokens && memoryTokensUsed + memTokens <= memoryTokenLimit) {
      includedMemories.push(mem);
      remainingTokens -= memTokens;
      memoryTokensUsed += memTokens;
    }
  }

  // 4. Relevant cross-session historical excerpts (capped by configurable maxHistoricalTokens)
  const historicalTokenLimit = config.maxHistoricalTokens ?? 1500;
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

/**
 * Re-checks total message + tool schema budget during multi-step agent loops.
 * Summarizes/truncates older tool observations while preserving system prompt, latest user turn,
 * and most recent step observations by role so multi-step runs cannot drop the user's question.
 */
export function compactMessagesForModelBudget(
  messages: ChatMessage[],
  toolsTokens: number,
  config: TokenBudgetConfig = getTokenBudgetConfigForModel()
): ChatMessage[] {
  const allowedTokens =
    config.maxContextTokens - config.reservedOutputTokens - config.safetyMarginTokens - toolsTokens;

  if (allowedTokens <= 256 || estimateMessagesTokens(messages) <= allowedTokens) {
    return messages;
  }

  const compacted = messages.map((m) => ({ ...m }));

  // Identify role-protected messages: all system prompts and the latest non-observation user turn
  let latestUserIdx = -1;
  for (let i = compacted.length - 1; i >= 0; i--) {
    if (compacted[i].role === "user" && !compacted[i].content.startsWith("Observation:")) {
      latestUserIdx = i;
      break;
    }
  }

  // Pass 1: Truncate older tool observations (preserve the latest tail observation first)
  const latestToolIdx = (() => {
    for (let i = compacted.length - 1; i >= 0; i--) {
      if (
        compacted[i].role === "tool" ||
        (compacted[i].role === "user" && compacted[i].content.startsWith("Observation:"))
      ) {
        return i;
      }
    }
    return -1;
  })();

  for (let i = 0; i < compacted.length; i++) {
    if (estimateMessagesTokens(compacted) <= allowedTokens) break;
    if (i === latestToolIdx || i === latestUserIdx) continue;
    const msg = compacted[i];
    const isToolObservation =
      msg.role === "tool" || (msg.role === "user" && msg.content.startsWith("Observation:"));
    if (isToolObservation && msg.content.length > 300) {
      msg.content = `${msg.content.slice(0, 260)}\n[... Earlier tool observation compacted to fit model token budget ...]`;
    }
  }

  // Pass 2: Drop oldest non-system history turns BEFORE the protected latest user message
  let idx = 0;
  while (estimateMessagesTokens(compacted) > allowedTokens && idx < compacted.length) {
    const msg = compacted[idx];
    const isProtectedUser =
      msg.role === "user" &&
      !msg.content.startsWith("Observation:") &&
      idx === latestUserIdx;
    if (msg.role === "system" || isProtectedUser || idx >= latestUserIdx) {
      idx++;
      continue;
    }
    // Never remove an assistant tool_call without removing its matching tool messages
    const removed = compacted.splice(idx, 1)[0];
    if (idx < latestUserIdx) latestUserIdx--;
    if (removed.tool_calls && removed.tool_calls.length > 0) {
      while (idx < compacted.length && compacted[idx].role === "tool") {
        compacted.splice(idx, 1);
        if (idx < latestUserIdx) latestUserIdx--;
      }
    }
  }

  // Pass 3: If STILL over budget (e.g. an oversized latest tool observation), shrink tail observations safely
  if (estimateMessagesTokens(compacted) > allowedTokens) {
    for (let i = compacted.length - 1; i >= 0; i--) {
      if (estimateMessagesTokens(compacted) <= allowedTokens) break;
      const msg = compacted[i];
      const isToolObservation =
        msg.role === "tool" || (msg.role === "user" && msg.content.startsWith("Observation:"));
      if (isToolObservation && msg.content.length > 260) {
        msg.content = `${msg.content.slice(0, 240)}\n[... Observation truncated to fit model token budget ...]`;
      }
    }
  }

  return compacted;
}
