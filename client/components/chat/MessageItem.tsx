import { useState, useEffect, type FC, type ReactNode } from "react";
import {
  Sparkles,
  AlertCircle,
  Check,
  Copy,
  Brain,
  ChevronDown,
  ChevronRight,
  Mail,
  Send,
  X,
  CheckCircle2,
  Clock,
  AlertTriangle,
} from "lucide-react";
import type { Message } from "@/lib/db/queries/messages";
import { Button } from "@/client/components/ui/Button";
import { apiClient } from "@/client/services/api-client";

interface ActionApprovalCardProps {
  actionId: string;
  contentHash: string;
  preview?: { to?: string; subject?: string; body?: string };
  initialStatus?: string;
}

const ActionApprovalCard: FC<ActionApprovalCardProps> = ({
  actionId,
  contentHash,
  preview,
  initialStatus = "waiting_for_approval",
}) => {
  const [status, setStatus] = useState<string>(initialStatus);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ messageId?: string } | null>(null);

  useEffect(() => {
    apiClient
      .getAction(actionId)
      .then((data) => {
        if (data?.action) {
          setStatus(data.action.status);
          if (data.action.executionResult) {
            setSentResult(data.action.executionResult as { messageId?: string });
          }
        }
      })
      .catch(() => {});
  }, [actionId]);

  const handleApprove = async () => {
    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      const data = await apiClient.approveAction(actionId, contentHash);
      setStatus("sent");
      setSentResult((data?.result as { messageId?: string }) || null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to send email");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReject = async () => {
    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      await apiClient.rejectAction(actionId, "User cancelled from UI");
      setStatus("cancelled");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to cancel email");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="mt-3 p-4 rounded-2xl bg-[#1e1e1e] border border-white/10 space-y-3 shadow-lg">
      <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Mail className="w-4 h-4 text-emerald-400" />
          <span>Email Draft & Send Approval</span>
        </div>
        <div>
          {status === "sent" ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-950/60 text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="w-3 h-3" />
              Sent
            </span>
          ) : status === "cancelled" ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-white/10">
              <X className="w-3 h-3" />
              Cancelled
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/60 text-amber-400 border border-amber-500/30">
              <Clock className="w-3 h-3" />
              Waiting for Approval
            </span>
          )}
        </div>
      </div>

      {preview && (
        <div className="space-y-1.5 text-xs text-zinc-300 bg-black/40 p-3 rounded-xl border border-white/5 font-mono">
          {preview.to && (
            <div>
              <span className="text-zinc-500">To: </span>
              <span className="text-emerald-300">{preview.to}</span>
            </div>
          )}
          {preview.subject && (
            <div>
              <span className="text-zinc-500">Subject: </span>
              <span className="text-white font-sans font-medium">{preview.subject}</span>
            </div>
          )}
          {preview.body && (
            <div className="pt-2 border-t border-white/5 font-sans whitespace-pre-wrap text-zinc-300 leading-relaxed">
              {preview.body}
            </div>
          )}
        </div>
      )}

      {errorMessage && (
        <div className="p-2 rounded-lg bg-red-950/60 border border-red-500/30 text-red-300 text-xs flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}

      {status === "sent" ? (
        <div className="flex items-center gap-2 text-xs text-emerald-400 bg-emerald-950/40 p-2.5 rounded-xl border border-emerald-500/25">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            Email successfully dispatched via Gmail API!{" "}
            {sentResult?.messageId ? `(ID: ${sentResult.messageId})` : ""}
          </span>
        </div>
      ) : status === "cancelled" ? (
        <div className="text-xs text-zinc-400 italic">This email send action was cancelled.</div>
      ) : (
        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleReject}
            disabled={isSubmitting}
            className="text-xs text-zinc-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5 mr-1" />
            Discard
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={handleApprove}
            isLoading={isSubmitting}
            className="text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-medium shadow-md shadow-emerald-900/30"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Approve & Send Email</span>
          </Button>
        </div>
      )}
    </div>
  );
};

export interface MessageItemProps {
  message: Message;
  onRetry?: (messageContent: string) => void;
}

export const MessageItem: FC<MessageItemProps> = ({ message, onRetry }) => {
  const isUser = message.role === "user";
  const isFailed = message.status === "failed";
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [showSteps, setShowSteps] = useState(false);

  const metadata = (message.api_metadata || {}) as Record<string, unknown>;
  const toolsUsed = (metadata.toolsUsed || []) as string[];
  const agentSteps = (metadata.agentSteps || []) as Array<{
    step: number;
    thought?: string;
    toolCall?: { name: string; arguments: Record<string, unknown> };
    toolResult?: { status: string; result?: unknown; error?: string };
    toolCalls?: Array<{
      name: string;
      arguments: Record<string, unknown>;
      result?: { status: string; result?: unknown; error?: string };
    }>;
  }>;

  const handleCopy = (code: string, index: number) => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(code);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    }
  };

  // Parse inline styles: bold (**text**), italic (*text*), inline code (`code`), links ([text](url))
  const renderInline = (text: string): ReactNode => {
    if (!text) return "";
    const parts = text.split(/(\*\*[\s\S]*?\*\*|`[\s\S]*?`|\[.*?\]\(.*?\)|\*[\s\S]*?\*)/g);

    return parts.map((part, i) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
        return (
          <strong key={i} className="font-semibold text-white">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return (
          <code
            key={i}
            className="px-1.5 py-0.5 mx-0.5 rounded bg-white/10 font-mono text-[12px] text-emerald-300 border border-white/5"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      if (part.startsWith("[") && part.includes("](") && part.endsWith(")")) {
        const match = part.match(/^\[(.*?)\]\((.*?)\)$/);
        if (match) {
          return (
            <a
              key={i}
              href={match[2]}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
            >
              {match[1]}
            </a>
          );
        }
      }
      if (part.startsWith("*") && part.endsWith("*") && part.length >= 2) {
        return (
          <em key={i} className="italic text-zinc-300">
            {part.slice(1, -1)}
          </em>
        );
      }
      return part;
    });
  };

  // Safe markdown block formatter (Code blocks, Tables, Headings, Lists, Quotes)
  const renderFormattedContent = (content: string): ReactNode => {
    // 1. Separate code blocks from regular markdown
    const segments = content.split(/(```[\s\S]*?```)/g);

    return segments.map((segment, segIdx) => {
      if (segment.startsWith("```") && segment.endsWith("```")) {
        const lines = segment.slice(3, -3).trim().split("\n");
        const language = lines[0].match(/^[a-zA-Z0-9_-]+$/) ? lines[0] : "";
        const code = language ? lines.slice(1).join("\n") : lines.join("\n");

        return (
          <div
            key={segIdx}
            className="my-3 rounded-xl bg-black border border-white/10 overflow-hidden shadow-sm"
          >
            <div className="bg-[#2f2f2f] px-4 py-1.5 flex items-center justify-between text-xs text-zinc-300 font-mono border-b border-white/5">
              <span>{language || "code"}</span>
              <button
                onClick={() => handleCopy(code, segIdx)}
                className="flex items-center gap-1.5 text-zinc-400 hover:text-white transition-colors"
              >
                {copiedIndex === segIdx ? (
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

      // 2. Parse block elements (tables, headings, lists, quotes, paragraphs)
      const lines = segment.split(/\r?\n/);
      const blocks: ReactNode[] = [];
      let i = 0;

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
          i++;
          continue;
        }

        // Table detection (| col1 | col2 | ... and separator | --- |)
        if (
          trimmed.startsWith("|") &&
          trimmed.endsWith("|") &&
          i + 1 < lines.length &&
          lines[i + 1].trim().startsWith("|") &&
          lines[i + 1].includes("---")
        ) {
          const tableLines: string[] = [];
          while (
            i < lines.length &&
            lines[i].trim().startsWith("|") &&
            lines[i].trim().endsWith("|")
          ) {
            tableLines.push(lines[i].trim());
            i++;
          }
          const parseRow = (r: string) =>
            r
              .split("|")
              .slice(1, -1)
              .map((c) => c.trim());
          const header = parseRow(tableLines[0]);
          const rows = tableLines.slice(2).map(parseRow);

          blocks.push(
            <div
              key={`table-${i}`}
              className="my-3.5 overflow-x-auto rounded-xl border border-white/10 bg-[#171717]/60 shadow-sm"
            >
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-white/[0.04] border-b border-white/10">
                    {header.map((col, idx) => (
                      <th
                        key={idx}
                        className="px-3.5 py-2.5 font-semibold text-white tracking-wide border-r border-white/5 last:border-r-0"
                      >
                        {renderInline(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-white/[0.02] transition-colors">
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-3.5 py-2.5 text-zinc-300 align-top leading-relaxed border-r border-white/5 last:border-r-0"
                        >
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
          continue;
        }

        // Headings (#, ##, ###)
        if (trimmed.startsWith("### ")) {
          blocks.push(
            <h3
              key={`h3-${i}`}
              className="text-base font-semibold text-emerald-300 mt-4 mb-1.5 tracking-tight"
            >
              {renderInline(trimmed.slice(4))}
            </h3>
          );
          i++;
          continue;
        }
        if (trimmed.startsWith("## ")) {
          blocks.push(
            <h2 key={`h2-${i}`} className="text-lg font-bold text-white mt-5 mb-2 tracking-tight">
              {renderInline(trimmed.slice(3))}
            </h2>
          );
          i++;
          continue;
        }
        if (trimmed.startsWith("# ")) {
          blocks.push(
            <h1 key={`h1-${i}`} className="text-xl font-bold text-white mt-6 mb-2.5 tracking-tight">
              {renderInline(trimmed.slice(2))}
            </h1>
          );
          i++;
          continue;
        }

        // Horizontal Rule
        if (trimmed === "---" || trimmed === "***") {
          blocks.push(<hr key={`hr-${i}`} className="my-4 border-white/10" />);
          i++;
          continue;
        }

        // Blockquote (> )
        if (trimmed.startsWith("> ")) {
          const quoteLines: string[] = [];
          while (i < lines.length && lines[i].trim().startsWith(">")) {
            quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
            i++;
          }
          blocks.push(
            <blockquote
              key={`quote-${i}`}
              className="border-l-2 border-emerald-500/70 pl-3.5 my-2.5 italic text-zinc-300 bg-white/[0.02] py-1 rounded-r-lg text-sm"
            >
              {renderInline(quoteLines.join(" "))}
            </blockquote>
          );
          continue;
        }

        // Unordered List (* or -)
        if (trimmed.match(/^(\*|-)\s+/)) {
          const items: string[] = [];
          while (
            i < lines.length &&
            (lines[i].trim().match(/^(\*|-)\s+/) || (lines[i].startsWith("  ") && items.length > 0))
          ) {
            if (lines[i].trim().match(/^(\*|-)\s+/)) {
              items.push(lines[i].trim().replace(/^(\*|-)\s+/, ""));
            } else if (items.length > 0) {
              items[items.length - 1] += " " + lines[i].trim();
            }
            i++;
          }
          blocks.push(
            <ul key={`ul-${i}`} className="space-y-1.5 my-2.5 pl-1 text-sm">
              {items.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-zinc-200">
                  <span className="text-emerald-400 mt-1.5 text-[8px] select-none shrink-0">●</span>
                  <span className="flex-1 leading-relaxed">{renderInline(item)}</span>
                </li>
              ))}
            </ul>
          );
          continue;
        }

        // Ordered List (1. 2. )
        if (trimmed.match(/^\d+\.\s+/)) {
          const items: { num: string; text: string }[] = [];
          while (
            i < lines.length &&
            (lines[i].trim().match(/^\d+\.\s+/) || (lines[i].startsWith("  ") && items.length > 0))
          ) {
            if (lines[i].trim().match(/^\d+\.\s+/)) {
              const m = lines[i].trim().match(/^(\d+)\.\s+(.*)/);
              if (m) items.push({ num: m[1], text: m[2] });
            } else if (items.length > 0) {
              items[items.length - 1].text += " " + lines[i].trim();
            }
            i++;
          }
          blocks.push(
            <ol key={`ol-${i}`} className="space-y-1.5 my-2.5 pl-1 text-sm">
              {items.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-zinc-200">
                  <span className="text-emerald-400 font-mono text-xs mt-0.5 select-none shrink-0">
                    {item.num}.
                  </span>
                  <span className="flex-1 leading-relaxed">{renderInline(item.text)}</span>
                </li>
              ))}
            </ol>
          );
          continue;
        }

        // Regular Paragraph
        const pLines: string[] = [line];
        i++;
        while (
          i < lines.length &&
          lines[i].trim() &&
          !lines[i].trim().startsWith("|") &&
          !lines[i].trim().startsWith("#") &&
          !lines[i].trim().match(/^(\*|-|\d+\.)\s+/) &&
          !lines[i].trim().startsWith("> ") &&
          lines[i].trim() !== "---"
        ) {
          pLines.push(lines[i]);
          i++;
        }
        blocks.push(
          <p key={`p-${i}`} className="my-2 leading-7 text-zinc-200 text-sm">
            {renderInline(pLines.join(" "))}
          </p>
        );
      }

      return <div key={segIdx}>{blocks}</div>;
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

        {toolsUsed.length > 0 && (
          <div className="pt-0.5 pb-1">
            <button
              type="button"
              onClick={() => setShowSteps(!showSteps)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-950/40 border border-emerald-500/25 text-emerald-400 text-xs font-mono hover:bg-emerald-950/70 transition-colors"
            >
              <Brain className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Agent Actions: {toolsUsed.join(", ")}</span>
              {showSteps ? (
                <ChevronDown className="w-3 h-3 ml-0.5" />
              ) : (
                <ChevronRight className="w-3 h-3 ml-0.5" />
              )}
            </button>

            {showSteps && (
              <div className="mt-2 p-3 rounded-xl bg-black/60 border border-white/10 text-xs space-y-2 font-mono text-zinc-300">
                <div className="text-[11px] text-zinc-400 font-semibold border-b border-white/5 pb-1">
                  LangGraph Steps ({agentSteps.length} step{agentSteps.length === 1 ? "" : "s"}):
                </div>
                {agentSteps.map((step, idx) => (
                  <div
                    key={idx}
                    className="space-y-1 bg-white/[0.02] p-2 rounded-lg border border-white/5"
                  >
                    <div className="flex items-center justify-between text-[11px] text-emerald-400">
                      <span className="font-bold">
                        Step {step.step || idx + 1}:{" "}
                        {step.toolCall?.name || step.toolCalls?.[0]?.name || "Reasoning"}
                      </span>
                      {step.toolResult?.status && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] ${step.toolResult.status === "success" ? "bg-emerald-900/60 text-emerald-300" : "bg-red-900/60 text-red-300"}`}
                        >
                          {step.toolResult.status}
                        </span>
                      )}
                    </div>
                    {step.thought && (
                      <p className="text-zinc-400 text-[11px] italic">Thought: {step.thought}</p>
                    )}
                    {step.toolCall?.arguments && (
                      <div className="text-[11px] text-zinc-300 bg-black/40 p-1.5 rounded border border-white/5 overflow-x-auto">
                        <span className="text-zinc-500">Params: </span>
                        {JSON.stringify(step.toolCall.arguments)}
                      </div>
                    )}
                    {step.toolResult?.result !== undefined && (
                      <div className="text-[11px] text-zinc-300 bg-black/40 p-1.5 rounded border border-white/5 overflow-x-auto">
                        <span className="text-emerald-500">Observation: </span>
                        {typeof step.toolResult.result === "string"
                          ? step.toolResult.result
                          : JSON.stringify(step.toolResult.result)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="text-[#ececec] leading-7 break-words">
          {renderFormattedContent(message.content)}
        </div>

        {/* Interactive Human-in-the-Loop Action Approval Cards */}
        {agentSteps
          .map((s) => s.toolResult?.result)
          .filter(
            (
              r
            ): r is {
              actionId: string;
              contentHash: string;
              preview?: { to?: string; subject?: string; body?: string };
              status?: string;
            } => Boolean(r && typeof r === "object" && "actionId" in r && "contentHash" in r)
          )
          .map((pa) => (
            <ActionApprovalCard
              key={pa.actionId}
              actionId={pa.actionId}
              contentHash={pa.contentHash}
              preview={pa.preview}
              initialStatus={pa.status}
            />
          ))}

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
