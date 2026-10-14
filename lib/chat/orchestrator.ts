import { assertSessionOwnership } from "@/lib/auth/permissions";
import {
  initializeChatTurnMessages,
  updateAssistantMessage,
  claimTurnExecutionLease,
} from "@/lib/db/queries/messages";
import { indexConversationTurn } from "@/lib/db/queries/conversation-turns";
import { getSessionForUser, updateSessionForUser, touchSession } from "@/lib/db/queries/sessions";
import { buildConversationContext, ContextDiagnostics } from "./context-builder";
import { getAgentRuntime, AgentStreamEvent } from "@/lib/agent/runtime";
import { AgentStep } from "@/lib/agent/types";
import { TokenUsage } from "@/lib/llm/types";
import { ProviderError } from "@/lib/llm/errors";
import { ApiError } from "@/lib/api/api-error";
import { enqueueBackgroundJob } from "@/lib/jobs/queue";
import { triggerAsyncWorker } from "@/lib/jobs/worker";
import { getEnv } from "@/lib/env";

export interface ExecuteChatTurnInput {
  userId: string;
  sessionId: string;
  clientTurnId: string;
  message: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface ChatTurnOutput {
  sessionId: string;
  userMessage: {
    id: string;
    role: "user";
    content: string;
    createdAt: string;
  };
  assistantMessage: {
    id: string;
    role: "assistant";
    content: string;
    status: string;
    provider: string | null;
    model: string | null;
    createdAt: string;
  };
  usage: TokenUsage & { latencyMs: number; estimatedCostUsd?: number };
  diagnostics?: ContextDiagnostics;
  agent?: {
    steps: AgentStep[];
    toolsUsed: string[];
  };
}

export async function executeChatTurn(input: ExecuteChatTurnInput): Promise<ChatTurnOutput> {
  const { userId, sessionId, clientTurnId, message, signal, onEvent } = input;
  const env = getEnv();
  const defaultProvider = env.LLM_PROVIDER || "mock";
  const defaultModel = env.LLM_MODEL || "gpt-4o-mini";

  // 1. Verify session ownership
  await assertSessionOwnership(userId, sessionId);

  // 2. Atomically initialize or resolve user + assistant turn messages (idempotent on clientTurnId)
  const { userMessage: userMessageRecord, assistantMessage: existingAssistantMsg } =
    await initializeChatTurnMessages(
      sessionId,
      message,
      clientTurnId,
      defaultProvider,
      defaultModel
    );

  // 3. Return cached reply only if this turn already completed
  if (existingAssistantMsg.status === "completed") {
    const existingMetadata = existingAssistantMsg.api_metadata as Record<string, unknown> | null;
    return {
      sessionId,
      userMessage: {
        id: userMessageRecord.id,
        role: "user",
        content: userMessageRecord.content,
        createdAt: userMessageRecord.created_at,
      },
      assistantMessage: {
        id: existingAssistantMsg.id,
        role: "assistant",
        content: existingAssistantMsg.content,
        status: existingAssistantMsg.status,
        provider: existingAssistantMsg.provider,
        model: existingAssistantMsg.model,
        createdAt: existingAssistantMsg.created_at,
      },
      usage: {
        inputTokens: (existingMetadata?.inputTokens as number) || 0,
        outputTokens: (existingMetadata?.outputTokens as number) || 0,
        totalTokens: (existingMetadata?.totalTokens as number) || 0,
        latencyMs: (existingMetadata?.latencyMs as number) || 0,
      },
      agent: existingMetadata?.agentSteps
        ? {
            steps: existingMetadata.agentSteps as AgentStep[],
            toolsUsed: (existingMetadata.toolsUsed as string[]) || [],
          }
        : undefined,
    };
  }

  // Atomically acquire an exclusive lease for this in-flight turn so concurrent duplicates return 409
  const claimedLease = await claimTurnExecutionLease(existingAssistantMsg.id);
  if (!claimedLease) {
    throw ApiError.conflict(
      "This chat turn is already in progress. Please wait or retry shortly.",
      "TURN_IN_PROGRESS"
    );
  }

  // 4. Build conversation context and run agent inside failure-safe boundary
  const currentSession = await getSessionForUser(userId, sessionId);

  let contextMessages;
  let agentResult;
  try {
    contextMessages = await buildConversationContext({
      userId,
      sessionId,
      currentMessage: message,
      excludeMessageId: userMessageRecord.id,
    });

    const agentRuntime = getAgentRuntime();
    agentResult = await agentRuntime.run({
      userId,
      sessionId,
      clientTurnId,
      message,
      contextMessages,
      signal,
      onEvent,
    });

    if (agentResult.finishReason === "error") {
      throw new ProviderError(
        agentResult.content || "Agent execution failed",
        "UNAVAILABLE",
        agentResult.provider || defaultProvider,
        false
      );
    }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Failed to generate assistant response";
    const isCancelled = Boolean(signal?.aborted);
    const userSafeContent = isCancelled
      ? "Turn was cancelled before completion."
      : err instanceof ApiError
        ? err.message
        : err instanceof ProviderError
          ? "AI model service is currently unavailable. Your message has been saved."
          : "An unexpected error occurred while processing your request.";
    await updateAssistantMessage(existingAssistantMsg.id, {
      status: "failed",
      content: userSafeContent,
      provider: defaultProvider,
      model: defaultModel,
      apiMetadata: {
        error: errMsg,
        finishReason: isCancelled ? "cancelled" : "error",
        executionState: isCancelled ? "cancelled" : "failed",
      },
    });
    // Never index or extract memories for failed turns; rethrow so route returns 400/502
    throw err;
  }

  const provider = agentResult.provider || defaultProvider;
  const model = agentResult.model || defaultModel;

  // 5. Persist completed assistant response onto the pending turn row
  const apiMetadata = {
    inputTokens: agentResult.usage.inputTokens,
    outputTokens: agentResult.usage.outputTokens,
    totalTokens: agentResult.usage.totalTokens,
    estimatedCostUsd: agentResult.trace?.estimatedCostUsd ?? 0,
    traceId: agentResult.trace?.traceId,
    spanCount: agentResult.trace?.spans.length ?? 0,
    latencyMs: agentResult.latencyMs,
    finishReason: agentResult.finishReason,
    agentSteps: agentResult.steps,
    toolsUsed: agentResult.toolsUsed,
    iterations: agentResult.steps.length,
  };

  const assistantMessageRecord = await updateAssistantMessage(existingAssistantMsg.id, {
    content: agentResult.content,
    provider,
    model,
    requestId: `req-${Date.now()}`,
    apiMetadata,
    status: "completed",
  });

  // 6. Index completed conversation turn for cross-session search (and enqueue retry job on embedding failure)
  await indexConversationTurn({
    userId,
    sessionId,
    clientTurnId,
    userMessageId: userMessageRecord.id,
    assistantMessageId: assistantMessageRecord.id,
    userContent: userMessageRecord.content,
    assistantContent: assistantMessageRecord.content,
  });

  // 7. Authoritative memory extraction: enqueue idempotent background job & trigger async worker
  const memoryJobKey = `mem-extract-${userMessageRecord.id}`;
  enqueueBackgroundJob(
    userId,
    "memory_extraction",
    {
      sessionId,
      userMessage: userMessageRecord.content,
      assistantMessage: assistantMessageRecord.content,
    },
    0,
    memoryJobKey
  )
    .then(() => {
      triggerAsyncWorker();
    })
    .catch(() => {
      // Non-fatal if enqueueing background task encounters error
    });

  // 7b. Trigger rolling session summarization when unsummarized history grows beyond 14 completed messages
  enqueueBackgroundJob(
    userId,
    "session_summarization",
    { sessionId },
    0,
    `sess-sum-${sessionId}-${userMessageRecord.id}`
  ).catch(() => {});

  // 8. Auto-generate title if session is still "New chat"
  if (currentSession && currentSession.title === "New chat") {
    const rawTitle = message
      .slice(0, 40)
      .replace(/[\r\n]+/g, " ")
      .trim();
    const cleanTitle =
      rawTitle.length > 0 ? (rawTitle.length >= 40 ? `${rawTitle}...` : rawTitle) : "Conversation";
    await updateSessionForUser(userId, sessionId, { title: cleanTitle });
  } else {
    await touchSession(sessionId);
  }

  return {
    sessionId,
    userMessage: {
      id: userMessageRecord.id,
      role: "user",
      content: userMessageRecord.content,
      createdAt: userMessageRecord.created_at,
    },
    assistantMessage: {
      id: assistantMessageRecord.id,
      role: "assistant",
      content: assistantMessageRecord.content,
      status: assistantMessageRecord.status,
      provider: assistantMessageRecord.provider,
      model: assistantMessageRecord.model,
      createdAt: assistantMessageRecord.created_at,
    },
    usage: {
      ...agentResult.usage,
      latencyMs: agentResult.latencyMs,
      estimatedCostUsd: agentResult.trace?.estimatedCostUsd ?? 0,
    },
    diagnostics: contextMessages.diagnostics,
    agent: {
      steps: agentResult.steps,
      toolsUsed: agentResult.toolsUsed,
    },
  };
}
