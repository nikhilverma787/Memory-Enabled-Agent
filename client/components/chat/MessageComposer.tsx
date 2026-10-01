import { useState, useRef, useEffect, type FC, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp } from "lucide-react";

export interface MessageComposerProps {
  onSendMessage: (message: string) => Promise<void>;
  disabled?: boolean;
  placeholder?: string;
}

export const MessageComposer: FC<MessageComposerProps> = ({
  onSendMessage,
  disabled = false,
  placeholder = "Message Conversation AI...",
}) => {
  const [content, setContent] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-resize textarea height
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
    }
  }, [content]);

  const handleSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || disabled) return;

    setContent("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    await onSendMessage(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const hasText = content.trim().length > 0;

  return (
    <form
      onSubmit={handleSubmit}
      className="relative flex items-end gap-2 bg-[#2f2f2f] border border-white/10 rounded-[26px] p-2 focus-within:border-white/20 shadow-lg transition-colors"
    >
      <textarea
        ref={textareaRef}
        rows={1}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full resize-none bg-transparent text-sm text-zinc-100 placeholder-zinc-400 focus:outline-none px-3 py-1.5 max-h-44 disabled:opacity-50"
      />
      <button
        type="submit"
        disabled={disabled || !hasText}
        className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-all focus:outline-none ${
          hasText && !disabled
            ? "bg-white text-black hover:bg-zinc-200 shadow-md cursor-pointer"
            : "bg-zinc-700 text-zinc-500 cursor-not-allowed opacity-60"
        }`}
        aria-label="Send message"
      >
        <ArrowUp className="w-4 h-4 stroke-[2.5]" />
      </button>
    </form>
  );
};
