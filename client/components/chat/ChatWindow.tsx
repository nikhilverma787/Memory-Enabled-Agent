"use client";

import { useState, useEffect, useCallback, type FC } from "react";
import type { Message } from "@/lib/db/queries/messages";
import { MessageList } from "./MessageList";
import { MessageComposer } from "./MessageComposer";
import { Spinner } from "@/client/components/ui/Spinner";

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
  const [messages, setMessages] = useState<Message[]>([]);
  const [title, setTitle] = useState(initialTitle);
  const [isLoadingMessages, setIsLoadingMessages] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [totalMessages, setTotalMessages] = useState(0);
  const [isSending, setIsSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Load message history and session details for this session
  const fetchMessages = useCallback(async () => {
    try {
      setIsLoadingMessages(true);
      setErrorBanner(null);
      const [msgsRes, sessionRes] = await Promise.all([
        fetch(`/api/v1/sessions/${sessionId}/messages?limit=50&offset=0&order=desc`),
        fetch(`/api/v1/sessions/${sessionId}`),
      ]);

      if (!msgsRes.ok) {
        throw new Error("Failed to load message history");
      }
      const data = await msgsRes.json();
      const rawMessages: Message[] = data.messages || [];
      // Reverse order=desc to display in chronological order (top to bottom)
      setMessages([...rawMessages].reverse());
      setHasMore(data.pagination?.hasMore || false);
      setTotalMessages(data.pagination?.total || rawMessages.length);

      if (sessionRes.ok) {
        const sessionData = await sessionRes.json();
        if (sessionData.session?.title) {
          setTitle(sessionData.session.title);
        }
      }
    } catch (err: unknown) {
      console.error(err);
      setErrorBanner("Failed to load conversation history. Please refresh.");
    } finally {
      setIsLoadingMessages(false);
    }
  }, [sessionId]);

  const handleLoadEarlier = async () => {
    if (isLoadingMore || !hasMore) return;
    try {
      setIsLoadingMore(true);
      const res = await fetch(
        `/api/v1/sessions/${sessionId}/messages?limit=50&offset=${messages.length}&order=desc`
      );
      if (!res.ok) throw new Error("Failed to load earlier messages");
      const data = await res.json();
      const earlier: Message[] = data.messages || [];
      setMessages((prev) => [...[...earlier].reverse(), ...prev]);
      setHasMore(data.pagination?.hasMore || false);
      setTotalMessages(data.pagination?.total || 0);
    } catch (err) {
      console.error("Failed to load earlier messages:", err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  const handleSendMessage = async (text: string) => {
    if (isSending || !text.trim()) return;

    setErrorBanner(null);
    setIsSending(true);

    const clientTurnId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `turn-${Date.now()}`;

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

    setMessages((prev) => [...prev, optimisticUserMessage]);

    try {
      const res = await fetch("/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          clientTurnId,
          message: text,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error?.message || "Failed to generate AI response");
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
        api_metadata: data.usage || {},
        client_turn_id: null,
        parent_message_id: data.userMessage.id,
        embedding_model: null,
        created_at: data.assistantMessage.createdAt,
      };

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMessage.id),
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
      const msg = err instanceof Error ? err.message : "Failed to get AI response. Your message was saved.";
      setErrorBanner(msg);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMessage.id),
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
      setIsSending(false);
    }
  };

  const handleRetry = (content: string) => {
    handleSendMessage(content);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[#212121] overflow-hidden relative">
      {/* Session Title Header */}
      <header className="px-6 py-3 border-b border-white/5 bg-[#212121]/80 backdrop-blur-md flex items-center justify-between z-10">
        <h1 className="text-sm font-medium text-zinc-200 truncate">{title}</h1>
        {isSending && (
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Spinner size="sm" />
            <span>Thinking...</span>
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
