import { useState, type FC } from "react";
import { Sparkles, AlertCircle, Check, Copy } from "lucide-react";
import type { Message } from "@/lib/db/queries/messages";

export interface MessageItemProps {
  message: Message;
  onRetry?: (messageContent: string) => void;
}

export const MessageItem: FC<MessageItemProps> = ({ message, onRetry }) => {
  const isUser = message.role === "user";
  const isFailed = message.status === "failed";
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const handleCopy = (code: string, index: number) => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(code);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    }
  };

  // Safe code block formatter without dangerous innerHTML
  const renderFormattedContent = (content: string) => {
    const parts = content.split(/(```[\s\S]*?```)/g);

    return parts.map((part, index) => {
      if (part.startsWith("```") && part.endsWith("```")) {
        const lines = part.slice(3, -3).trim().split("\n");
        const language = lines[0].match(/^[a-zA-Z0-9_-]+$/) ? lines[0] : "";
        const code = language ? lines.slice(1).join("\n") : lines.join("\n");

        return (
          <div key={index} className="my-3 rounded-xl bg-black border border-white/10 overflow-hidden shadow-sm">
            <div className="bg-[#2f2f2f] px-4 py-1.5 flex items-center justify-between text-xs text-zinc-300 font-mono border-b border-white/5">
              <span>{language || "code"}</span>
              <button
                onClick={() => handleCopy(code, index)}
                className="flex items-center gap-1.5 text-zinc-400 hover:text-white transition-colors"
              >
                {copiedIndex === index ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-[11px] text-emerald-400">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span className="text-[11px]">Copy code</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-4 text-xs font-mono text-zinc-100 overflow-x-auto whitespace-pre leading-relaxed">
              <code>{code}</code>
            </pre>
          </div>
        );
      }

      // Format inline paragraphs and line breaks
      return (
        <span key={index} className="whitespace-pre-wrap">
          {part}
        </span>
      );
    });
  };

  if (isUser) {
    return (
      <div className="flex justify-end mb-4 px-4">
        <div className="bg-[#2f2f2f] text-white rounded-[24px] px-5 py-3 max-w-[85%] md:max-w-[70%] text-sm leading-relaxed shadow-sm">
          {renderFormattedContent(message.content)}
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-4 mb-6 px-4 max-w-3xl mx-auto">
      <div className="shrink-0 pt-0.5">
        <div className="w-7 h-7 rounded-full bg-emerald-600/90 text-white flex items-center justify-center shadow-sm">
          <Sparkles className="w-4 h-4" />
        </div>
      </div>

      <div className="flex-1 min-w-0 space-y-2 text-sm">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-xs text-zinc-300">Conversation AI</span>
          {message.model && (
            <span className="text-[10px] bg-white/5 text-zinc-400 px-1.5 py-0.5 rounded font-mono border border-white/5">
              {message.model}
            </span>
          )}
        </div>

        <div className="text-[#ececec] leading-7 break-words">
          {renderFormattedContent(message.content)}
        </div>

        {isFailed && (
          <div className="flex items-center gap-2 pt-2 text-xs text-red-400">
            <AlertCircle className="w-4 h-4" />
            <span>Response generation failed.</span>
            {onRetry && (
              <button
                onClick={() => onRetry(message.content)}
                className="underline hover:text-red-300 text-xs font-medium ml-1"
              >
                Retry
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
