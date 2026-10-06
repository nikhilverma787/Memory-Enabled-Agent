"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { MessageComposer } from "@/client/components/chat/MessageComposer";
import { apiClient } from "@/client/services/api-client";
import { Sparkles, Code, Database, Brain, ArrowRight } from "lucide-react";

export function ChatLandingPageView() {
  const router = useRouter();
  const [isStarting, setIsStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleStartMessage = async (messageText: string) => {
    try {
      setIsStarting(true);
      setErrorMessage(null);
      const clientTurnId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `turn-${Date.now()}`;

      // Atomic creation: session and initial turn processed together
      const { session } = await apiClient.createSessionWithInitialTurn("New chat", {
        message: messageText,
        clientTurnId,
      });

      if (session?.id) {
        router.push(`/chat/${session.id}`);
      }
    } catch (err: unknown) {
      console.error("Failed to start chat session:", err);
      const msg = err instanceof Error ? err.message : "Failed to start chat session";
      setErrorMessage(msg);
    } finally {
      setIsStarting(false);
    }
  };

  const samplePrompts = [
    {
      icon: <Code className="w-4 h-4 text-emerald-400" />,
      label: "Code a Python function",
      prompt: "Explain how to read a CSV file in Python.",
    },
    {
      icon: <Database className="w-4 h-4 text-blue-400" />,
      label: "Explain vector search",
      prompt: "How does semantic search work with pgvector and cosine distance?",
    },
    {
      icon: <Brain className="w-4 h-4 text-purple-400" />,
      label: "Explore memories",
      prompt: "What memories and preferences do you know about me?",
    },
    {
      icon: <Sparkles className="w-4 h-4 text-amber-400" />,
      label: "Agentic architecture",
      prompt: "Explain the architecture of memory-enabled conversational agents.",
    },
  ];

  return (
    <div className="flex-1 flex flex-col justify-between h-full bg-[#212121] px-4 py-8 select-none">
      {/* Center hero */}
      <div className="flex-1 flex flex-col items-center justify-center max-w-2xl mx-auto w-full text-center space-y-8">
        <div className="space-y-3">
          <div className="w-12 h-12 rounded-full bg-emerald-600/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto shadow-sm">
            <Sparkles className="w-6 h-6" />
          </div>
          <h1 className="text-3xl font-semibold text-white tracking-tight">
            Memory-Enabled Conversational AI
          </h1>
          <p className="text-sm text-zinc-400 max-w-md mx-auto leading-relaxed">
            What can I help you with today? Chat history, persistent memories, and cross-session
            knowledge are seamlessly indexed.
          </p>
        </div>

        {/* Suggestion Chips */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full text-left">
          {samplePrompts.map((item, idx) => (
            <button
              key={idx}
              onClick={() => handleStartMessage(item.prompt)}
              disabled={isStarting}
              className="p-3.5 rounded-2xl bg-[#2f2f2f]/60 hover:bg-[#2f2f2f] border border-white/5 hover:border-white/10 transition-all text-left flex items-start justify-between gap-3 group"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  {item.icon}
                  <span className="text-xs font-medium text-zinc-200">{item.label}</span>
                </div>
                <p className="text-[12px] text-zinc-400 truncate">{item.prompt}</p>
              </div>
              <ArrowRight className="w-4 h-4 text-zinc-500 group-hover:text-white transition-colors shrink-0 mt-0.5" />
            </button>
          ))}
        </div>
      </div>

      {/* Center-bottom composer */}
      <div className="max-w-3xl w-full mx-auto">
        {errorMessage && (
          <div className="mb-3 px-4 py-2.5 rounded-xl bg-red-950/40 border border-red-800/40 text-red-300 text-xs flex items-center justify-between">
            <span>{errorMessage}</span>
            <button
              onClick={() => setErrorMessage(null)}
              className="text-red-400 hover:text-red-200 ml-2"
            >
              Dismiss
            </button>
          </div>
        )}
        <MessageComposer
          onSendMessage={handleStartMessage}
          disabled={isStarting}
          placeholder="Message Conversation AI..."
        />
        <p className="text-[11px] text-zinc-500 text-center mt-2.5">
          Conversation AI can make mistakes. Verify important information.
        </p>
      </div>
    </div>
  );
}
