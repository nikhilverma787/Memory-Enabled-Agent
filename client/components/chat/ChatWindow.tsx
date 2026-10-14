"use client";

import { useState, useEffect, useCallback, type FC } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle } from "lucide-react";
import type { Message } from "@/lib/db/queries/messages";
import { MessageList } from "./MessageList";
import { MessageComposer } from "./MessageComposer";
import { Spinner } from "@/client/components/ui/Spinner";
import { Button } from "@/client/components/ui/Button";
import { apiClient, ApiClientError } from "@/client/services/api-client";

interface ChatResponseData {
  error?: { message?: string };
  userMessage: { id: string; content: string; createdAt: string };
  assistantMessage: {
    id: string;
    content: string;
    provider: string | null;
    model: string | null;
    createdAt: string;
  };
  usage?: Record<string, unknown>;
  agent?: {
    steps?: unknown[];
    toolsUsed?: string[];
  };
}

export interface ChatWindowProps {
  sessionId: string;
  initialTitle?: string;
  onSessionTitleUpdated?: (newTitle: string) => void;
}

export const ChatWindow: FC<ChatWindowProps> = ({
  sessionId,
  initialTitle = "New chat",
  onSessionTitleUpdated,
}) => {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [title, setTitle] = useState(initialTitle);
  const [isLoadingMessages, setIsLoadingMessages] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [totalMessages, setTotalMessages] = useState(0);
  const [isSending, setIsSending] = useState(false);
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [isNotFound, setIsNotFound] = useState(false);

  // Load message history and session details for this session
  const fetchMessages = useCallback(async () => {
    try {
      setIsLoadingMessages(true);
      setErrorBanner(null);
      setIsNotFound(false);

      const [msgsData, sessionData] = await Promise.all([
        apiClient.getSessionMessages(sessionId, 50, 0, "desc"),
        apiClient.getSession(sessionId).catch(() => null),
      ]);

      const rawMessages = (msgsData.messages as unknown as Message[]) || [];
      // Reverse order=desc to display in chronological order (top to bottom)
      setMessages([...rawMessages].reverse());
      setHasMore(rawMessages.length >= 50);
      setTotalMessages(rawMessages.length);

      if (sessionData?.session?.title) {
        setTitle(sessionData.session.title);
      }
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          if (typeof window !== "undefined") {
            window.location.href = `/login?from=${encodeURIComponent(window.location.pathname)}`;
          }
          return;
        }
        if (err.status === 404) {
          setIsNotFound(true);
          return;
        }
      }
      console.warn("Could not load message history:", err);
      setErrorBanner("Failed to load conversation history. Please refresh.");
    } finally {
      setIsLoadingMessages(false);
    }
  }, [sessionId]);

  const handleLoadEarlier = async () => {
    if (isLoadingMore || !hasMore) return;
    try {
      setIsLoadingMore(true);
      const data = await apiClient.getSessionMessages(sessionId, 50, messages.length, "desc");
      const earlier = (data.messages as unknown as Message[]) || [];
      setMessages((prev) => [...[...earlier].reverse(), ...prev]);
      setHasMore(earlier.length >= 50);
      setTotalMessages((prev) => prev + earlier.length);
    } catch (err) {
      console.error("Failed to load earlier messages:", err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  const handleSendMessage = async (text: string, overrideClientTurnId?: string) => {
    if (isSending || !text.trim()) return;

    setErrorBanner(null);
    setIsSending(true);

    const clientTurnId =
      overrideClientTurnId ||
      (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `turn-${Date.now()}`);

    // Optimistically add user message
    const optimisticUserMessage: Message = {
      id: `temp-${Date.now()}`,
      session_id: sessionId,
      role: "user",
      content: text,
      provider: null,
      model: null,
      request_id: null,
      status: "completed",
      api_metadata: {},
      client_turn_id: clientTurnId,
      parent_message_id: null,
      embedding_model: null,
      created_at: new Date().toISOString(),
    };

    const streamingAssistantId = `stream-${Date.now()}`;
    const streamingAssistantMessage: Message = {
      id: streamingAssistantId,
      session_id: sessionId,
      role: "assistant",
      content: "",
      provider: null,
      model: null,
      request_id: null,
      status: "pending",
      api_metadata: {},
      client_turn_id: null,
      parent_message_id: optimisticUserMessage.id,
      embedding_model: null,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => {
      const hasExistingUserTurn =
        overrideClientTurnId && prev.some((m) => m.client_turn_id === overrideClientTurnId);
      return hasExistingUserTurn ? prev : [...prev, optimisticUserMessage];
    });
    setStreamingStatus("Analyzing request...");

    try {
      const data = (await apiClient.sendChatMessageStream({
        sessionId,
        clientTurnId,
        message: text,
        onStatus: (_stage, detail) => {
          if (detail) setStreamingStatus(detail);
        },
        onDelta: (chunk) => {
          setMessages((prev) => {
            const exists = prev.some((m) => m.id === streamingAssistantId);
            if (!exists) {
              return [...prev, { ...streamingAssistantMessage, content: chunk }];
            }
            return prev.map((m) =>
              m.id === streamingAssistantId ? { ...m, content: m.content + chunk } : m
            );
          });
        },
      })) as unknown as ChatResponseData;

      if (!data || !data.userMessage || !data.assistantMessage) {
        throw new Error("Invalid response format received from chat service");
      }

      // Format persisted messages from API response
      const savedUserMsg: Message = {
        id: data.userMessage.id,
        session_id: sessionId,
        role: "user",
        content: data.userMessage.content,
        provider: null,
        model: null,
        request_id: null,
        status: "completed",
        api_metadata: {},
        client_turn_id: clientTurnId,
        parent_message_id: null,
        embedding_model: null,
        created_at: data.userMessage.createdAt,
      };

      const savedAssistantMsg: Message = {
        id: data.assistantMessage.id,
        session_id: sessionId,
        role: "assistant",
        content: data.assistantMessage.content,
        provider: data.assistantMessage.provider,
        model: data.assistantMessage.model,
        request_id: null,
        status: "completed",
        api_metadata: {
          ...(data.usage || {}),
          agentSteps: data.agent?.steps,
          toolsUsed: data.agent?.toolsUsed,
        },
        client_turn_id: null,
        parent_message_id: data.userMessage.id,
        embedding_model: null,
        created_at: data.assistantMessage.createdAt,
      };

      setMessages((prev) => [
        ...prev.filter(
          (m) =>
            m.id !== optimisticUserMessage.id &&
            m.id !== streamingAssistantId &&
            m.id !== savedUserMsg.id &&
            m.id !== savedAssistantMsg.id &&
            (!overrideClientTurnId || m.client_turn_id !== overrideClientTurnId)
        ),
        savedUserMsg,
        savedAssistantMsg,
      ]);

      if (title === "New chat" && onSessionTitleUpdated) {
        const generatedTitle = text.slice(0, 30);
        setTitle(generatedTitle);
        onSessionTitleUpdated(generatedTitle);
      }
    } catch (err: unknown) {
      console.error("Chat turn error:", err);
      const msg =
        err instanceof Error ? err.message : "Failed to get AI response. Your message was saved.";
      setErrorBanner(msg);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMessage.id && m.id !== streamingAssistantId),
        {
          ...optimisticUserMessage,
          id: `saved-${Date.now()}`,
        },
        {
          id: `failed-${Date.now()}`,
          session_id: sessionId,
          role: "assistant",
          content: "Sorry, I encountered an issue generating a response. Please try again.",
          provider: null,
          model: null,
          request_id: null,
          status: "failed",
          api_metadata: {},
          client_turn_id: null,
          parent_message_id: optimisticUserMessage.id,
          embedding_model: null,
          created_at: new Date().toISOString(),
        },
      ]);
    } finally {
      setStreamingStatus(null);
      setIsSending(false);
    }
  };

  const handleRetry = (target: { content: string; clientTurnId?: string }) => {
    if (!target.content.trim()) return;
    // Drop the client-side failed placeholder before retrying the original turn ID
    setMessages((prev) => prev.filter((m) => m.status !== "failed"));
    handleSendMessage(target.content, target.clientTurnId);
  };

  if (isNotFound) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[#212121] p-6 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-zinc-800 flex items-center justify-center text-zinc-400 mx-auto">
          <AlertCircle className="w-6 h-6 text-amber-400" />
        </div>
        <h2 className="text-base font-medium text-white">Conversation Not Found</h2>
        <p className="text-xs text-zinc-400 max-w-sm mx-auto">
          This chat session does not exist, has been deleted, or belongs to a different account.
        </p>
        <Button onClick={() => router.push("/chat")} variant="primary" size="sm">
          Start a new chat
        </Button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-[#212121] overflow-hidden relative">
      {/* Session Title Header */}
      <header className="px-6 py-3 border-b border-white/5 bg-[#212121]/80 backdrop-blur-md flex items-center justify-between z-10">
        <h1 className="text-sm font-medium text-zinc-200 truncate">{title}</h1>
        {isSending && (
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Spinner size="sm" />
            <span>{streamingStatus || "Thinking..."}</span>
          </div>
        )}
      </header>

      {/* Error banner */}
      {errorBanner && (
        <div className="bg-red-950/60 border-b border-red-800/80 px-4 py-2 text-xs text-red-200 text-center">
          {errorBanner}
        </div>
      )}

      {/* Message List */}
      {isLoadingMessages ? (
        <div className="flex-1 flex items-center justify-center">
          <Spinner size="lg" />
        </div>
      ) : (
        <MessageList
          messages={messages}
          isLoading={isSending}
          onRetry={handleRetry}
          hasMore={hasMore}
          isLoadingMore={isLoadingMore}
          onLoadEarlier={handleLoadEarlier}
          totalMessages={totalMessages}
        />
      )}

      {/* Bottom Composer */}
      <div className="p-4 md:p-6 bg-gradient-to-t from-[#212121] via-[#212121] to-transparent">
        <div className="max-w-3xl mx-auto">
          <MessageComposer onSendMessage={handleSendMessage} disabled={isSending} />
          <p className="text-[11px] text-zinc-500 text-center mt-2.5">
            Conversation AI can make mistakes. Verify important information.
          </p>
        </div>
      </div>
    </div>
  );
};
