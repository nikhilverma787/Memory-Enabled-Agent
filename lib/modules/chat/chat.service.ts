import { executeChatTurn, ExecuteChatTurnInput, ChatTurnOutput } from "@/lib/chat/orchestrator";
import {
  buildConversationContext,
  ContextDiagnostics,
  ContextMessages,
} from "@/lib/chat/context-builder";
import { assertSessionOwnership } from "@/lib/auth/permissions";

export interface ContextResult {
  messages: ContextMessages;
  diagnostics?: ContextDiagnostics;
}

export class ChatService {
  async processChatTurn(input: ExecuteChatTurnInput): Promise<ChatTurnOutput> {
    return executeChatTurn(input);
  }

  async getConversationContext(params: {
    userId: string;
    sessionId?: string;
    message: string;
  }): Promise<ContextResult> {
    const { userId, sessionId, message } = params;

    if (sessionId) {
      await assertSessionOwnership(userId, sessionId);
    }

    const resolvedSessionId = sessionId || "00000000-0000-0000-0000-000000000000";

    const contextMessages = await buildConversationContext({
      userId,
      sessionId: resolvedSessionId,
      currentMessage: message,
    });

    return {
      messages: contextMessages,
      diagnostics: contextMessages.diagnostics,
    };
  }
}

export const chatService = new ChatService();
