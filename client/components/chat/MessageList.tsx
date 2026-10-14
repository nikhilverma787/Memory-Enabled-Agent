import { useEffect, useRef, type FC } from "react";
import type { Message } from "@/lib/db/queries/messages";
import { MessageItem, type RetryTarget } from "./MessageItem";
import { TypingIndicator } from "./TypingIndicator";
import { Spinner } from "@/client/components/ui/Spinner";
import { Sparkles, ArrowUp } from "lucide-react";

export interface MessageListProps {
  messages: Message[];
  isLoading?: boolean;
  onRetry?: (target: RetryTarget) => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onLoadEarlier?: () => void;
  totalMessages?: number;
}

export const MessageList: FC<MessageListProps> = ({
  messages,
  isLoading = false,
  onRetry,
  hasMore = false,
  isLoadingMore = false,
  onLoadEarlier,
  totalMessages,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const isFirstLoad = useRef(true);

  // Auto-scroll on new message or initial load
  useEffect(() => {
    if (isFirstLoad.current && messages.length > 0) {
      bottomRef.current?.scrollIntoView({ behavior: "auto" });
      isFirstLoad.current = false;
    } else if (!isLoadingMore) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isLoading, isLoadingMore]);

  if (messages.length === 0 && !isLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="w-12 h-12 rounded-full bg-emerald-600/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mb-4 shadow-sm">
          <Sparkles className="w-6 h-6" />
        </div>
        <h2 className="text-xl font-semibold text-white">How can I help you today?</h2>
        <p className="text-xs text-zinc-400 max-w-sm mt-1.5 leading-relaxed">
          Ask questions, generate code, explore architecture patterns, or search your saved
          memories.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-2 md:px-4 py-4">
      <div className="max-w-3xl mx-auto space-y-2">
        {hasMore && (
          <div className="flex justify-center pb-3">
            <button
              onClick={onLoadEarlier}
              disabled={isLoadingMore}
              className="text-xs px-3.5 py-1.5 rounded-full bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 hover:text-white border border-zinc-700/60 transition flex items-center gap-1.5 disabled:opacity-50 shadow-sm"
            >
              {isLoadingMore ? (
                <>
                  <Spinner size="sm" />
                  <span>Loading earlier messages...</span>
                </>
              ) : (
                <>
                  <ArrowUp className="w-3 h-3 text-zinc-400" />
                  <span>
                    Load earlier messages{" "}
                    {totalMessages ? `(${messages.length} of ${totalMessages})` : ""}
                  </span>
                </>
              )}
            </button>
          </div>
        )}
        {(() => {
          const userMessagesById = new Map<string, Message>();
          for (const m of messages) {
            if (m.role === "user") {
              userMessagesById.set(m.id, m);
            }
          }
          let lastUserMsg: Message | undefined;
          return messages.map((message) => {
            if (message.role === "user") {
              lastUserMsg = message;
            }
            const parentUser =
              message.role === "assistant"
                ? (message.parent_message_id
                    ? userMessagesById.get(message.parent_message_id)
                    : undefined) || lastUserMsg
                : undefined;
            const retryTarget: RetryTarget | undefined = parentUser
              ? {
                  content: parentUser.content,
                  clientTurnId: parentUser.client_turn_id || undefined,
                }
              : undefined;
            return (
              <MessageItem
                key={message.id}
                message={message}
                retryTarget={retryTarget}
                onRetry={onRetry}
              />
            );
          });
        })()}
        {isLoading && <TypingIndicator />}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
