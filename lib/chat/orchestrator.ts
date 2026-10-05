import { assertSessionOwnership } from "@/lib/auth/permissions";
import {
  insertUserMessage,
  insertAssistantMessage,
  getMessageByTurnId,
  getAssistantMessageForTurn,
} from "@/lib/db/queries/messages";
import { indexConversationTurn } from "@/lib/db/queries/conversation-turns";
import { getSessionForUser, updateSessionForUser, touchSession } from "@/lib/db/queries/sessions";
import { buildConversationContext, ContextDiagnostics } from "./context-builder";
import { getAgentRuntime } from "@/lib/agent/runtime";
import { AgentStep } from "@/lib/agent/types";
import { TokenUsage } from "@/lib/llm/types";
import { enqueueBackgroundJob } from "@/lib/jobs/queue";
import { triggerAsyncWorker } from "@/lib/jobs/worker";
import { getEnv } from "@/lib/env";

export interface ExecuteChatTurnInput {
  userId: string;
  sessionId: string;
  clientTurnId: string;
  message: string;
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
  usage: TokenUsage & { latencyMs: number };
  diagnostics?: ContextDiagnostics;
  agent?: {
    steps: AgentStep[];
    toolsUsed: string[];
  };
}

export async function executeChatTurn(input: ExecuteChatTurnInput): Promise<ChatTurnOutput> {
  const { userId, sessionId, clientTurnId, message } = input;

  // 1. Verify session ownership
  await assertSessionOwnership(userId, sessionId);

  // 2. Check turn idempotency with concurrency race handling
  let userMessageRecord = await getMessageByTurnId(sessionId, clientTurnId);
  if (!userMessageRecord) {
    try {
      userMessageRecord = await insertUserMessage(sessionId, message, clientTurnId);
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        "code" in err &&
        (err as { code: string }).code === "23505"
      ) {
        userMessageRecord = await getMessageByTurnId(sessionId, clientTurnId);
      } else {
        throw err;
      }
    }
  }

  if (!userMessageRecord) {
    throw new Error("Failed to initialize or resolve conversation turn");
  }

  // 3. Exact assistant-response association: check if this turn already has a completed assistant response
  const existingAssistantMsg = await getAssistantMessageForTurn(sessionId, userMessageRecord.id);
  if (existingAssistantMsg && existingAssistantMsg.status === "completed") {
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

  // 4. Build conversation context
  const currentSession = await getSessionForUser(userId, sessionId);

  const contextMessages = await buildConversationContext({
    userId,
    sessionId,
    currentMessage: message,
    excludeMessageId: userMessageRecord.id,
  });

  // 5. Run Controlled Agentic Execution Lifecycle
  const agentRuntime = getAgentRuntime();
  const agentResult = await agentRuntime.run({
    userId,
    sessionId,
    clientTurnId,
    message,
    contextMessages,
  });

  const env = getEnv();
  const provider = env.LLM_PROVIDER || "openai";
  const model = env.LLM_MODEL || "gemini-3.5-flash-lite";

  // 6. Persist assistant response linked explicitly to the parent user turn
  const apiMetadata = {
    inputTokens: agentResult.usage.inputTokens,
    outputTokens: agentResult.usage.outputTokens,
    totalTokens: agentResult.usage.totalTokens,
    latencyMs: agentResult.latencyMs,
    finishReason: agentResult.finishReason,
    agentSteps: agentResult.steps,
    toolsUsed: agentResult.toolsUsed,
    iterations: agentResult.steps.length,
  };

  const assistantMessageRecord = await insertAssistantMessage(
    sessionId,
    agentResult.content,
    provider,
    model,
    `req-${Date.now()}`,
    apiMetadata,
    "completed",
    userMessageRecord.id
  );

  // 7. Index completed conversation turn for cross-session semantic search (pgvector)
  await indexConversationTurn({
    userId,
    sessionId,
    clientTurnId,
    userMessageId: userMessageRecord.id,
    assistantMessageId: assistantMessageRecord.id,
    userContent: userMessageRecord.content,
    assistantContent: assistantMessageRecord.content,
  });

  // 8. Authoritative memory extraction: enqueue idempotent background job & trigger worker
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

  // In test environments or when explicitly requested, execute inline for synchronous test assertions
  if (process.env.SYNC_MEMORY_EXTRACTION === "true" || process.env.NODE_ENV === "test") {
    const { extractAndSaveMemoriesInline } = await import("@/lib/agent/memory-extractor");
    await extractAndSaveMemoriesInline({
      userId,
      sessionId,
      userMessage: userMessageRecord.content,
      assistantMessage: assistantMessageRecord.content,
    });
  }

  // 10. Auto-generate title if session is still "New chat"
  if (currentSession && currentSession.title === "New chat") {
    const rawTitle = message.slice(0, 40).replace(/[\r\n]+/g, " ").trim();
    const cleanTitle =
      rawTitle.length > 0
        ? rawTitle.length >= 40
          ? `${rawTitle}...`
          : rawTitle
        : "Conversation";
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
    },
    diagnostics: contextMessages.diagnostics,
    agent: {
      steps: agentResult.steps,
      toolsUsed: agentResult.toolsUsed,
    },
  };
}
