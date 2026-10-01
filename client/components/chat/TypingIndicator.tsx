import type { FC } from "react";
import { Sparkles } from "lucide-react";

export const TypingIndicator: FC = () => {
  return (
    <div className="flex gap-4 mb-6 px-4 max-w-3xl mx-auto">
      <div className="shrink-0 pt-0.5">
        <div className="w-7 h-7 rounded-full bg-emerald-600/90 text-white flex items-center justify-center shadow-sm">
          <Sparkles className="w-4 h-4 animate-pulse" />
        </div>
      </div>
      <div className="flex items-center gap-1.5 py-2">
        <span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce [animation-delay:-0.3s]" />
        <span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce [animation-delay:-0.15s]" />
        <span className="w-2 h-2 rounded-full bg-zinc-400 animate-bounce" />
      </div>
    </div>
  );
};
