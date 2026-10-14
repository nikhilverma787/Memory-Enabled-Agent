import { useState, useEffect, isValidElement, type FC, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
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

export interface RetryTarget {
  content: string;
  clientTurnId?: string;
}

interface ActionApprovalCardProps {
  actionId: string;
  actionType?: string;
  contentHash?: string;
  preview?: { to?: string; subject?: string; body?: string };
  initialStatus?: string;
}

const ACTION_LABELS: Record<
  string,
  { title: string; button: string; successMsg: string; cancelledMsg: string }
> = {
  gmail_send_email: {
    title: "Email Draft & Send Approval",
    button: "Approve & Send Email",
    successMsg: "Email successfully dispatched via Gmail API!",
    cancelledMsg: "This email send action was cancelled.",
  },
  gmail_delete_draft: {
    title: "Delete Gmail Draft Approval",
    button: "Approve & Delete Draft",
    successMsg: "Gmail draft deleted.",
    cancelledMsg: "Draft deletion was cancelled.",
  },
  gmail_trash_email: {
    title: "Trash Email Approval",
    button: "Approve & Move to Trash",
    successMsg: "Email moved to Trash.",
    cancelledMsg: "Trash email action was cancelled.",
  },
  gmail_archive_email: {
    title: "Archive Email Approval",
    button: "Approve & Archive",
    successMsg: "Email archived from INBOX.",
    cancelledMsg: "Archive email action was cancelled.",
  },
  manage_memory_mutation: {
    title: "Memory Modification Approval",
    button: "Approve Memory Update",
    successMsg: "Long-term memory change applied.",
    cancelledMsg: "Memory modification was cancelled.",
  },
};

function renderStatusBadge(status: string) {
  switch (status) {
    case "sent":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-950/60 text-emerald-400 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Executed
        </span>
      );
    case "cancelled":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-white/10">
          <X className="w-3 h-3" />
          Cancelled
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-red-950/60 text-red-400 border border-red-500/30">
          <AlertCircle className="w-3 h-3" />
          Failed
        </span>
      );
    case "unknown":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-orange-950/60 text-orange-400 border border-orange-500/30">
          <AlertTriangle className="w-3 h-3" />
          Outcome Uncertain
        </span>
      );
    case "expired":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-white/10">
          <Clock className="w-3 h-3" />
          Expired
        </span>
      );
    case "sending":
    case "approved":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-blue-950/60 text-blue-400 border border-blue-500/30">
          <Clock className="w-3 h-3" />
          In Progress
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-amber-950/60 text-amber-400 border border-amber-500/30">
          <Clock className="w-3 h-3" />
          Waiting for Approval
        </span>
      );
  }
}

const ActionApprovalCard: FC<ActionApprovalCardProps> = ({
  actionId,
  actionType: initialActionType,
  contentHash: initialContentHash,
  preview: initialPreview,
  initialStatus = "waiting_for_approval",
}) => {
  const [status, setStatus] = useState<string>(initialStatus);
  const [actionType, setActionType] = useState<string>(initialActionType || "gmail_send_email");
  const [resolvedHash, setResolvedHash] = useState<string | undefined>(initialContentHash);
  const [resolvedPreview, setResolvedPreview] = useState(initialPreview);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ messageId?: string } | null>(null);

  useEffect(() => {
    apiClient
      .getAction(actionId)
      .then((data) => {
        const raw = data?.action as
          | (typeof data.action & {
              content_hash?: string;
              action_type?: string;
              execution_result?: { messageId?: string } | null;
              error_message?: string | null;
            })
          | undefined;
        if (raw) {
          setStatus(raw.status);
          const hash = raw.contentHash || raw.content_hash;
          if (hash) setResolvedHash(hash);
          const type = raw.actionType || raw.action_type;
          if (type) setActionType(type);
          const execRes = (raw.executionResult ?? raw.execution_result) as {
            messageId?: string;
          } | null;
          if (execRes) setSentResult(execRes);
          if (raw.payload && !resolvedPreview) {
            setResolvedPreview({
              to: raw.payload.to,
              subject: raw.payload.subject,
              body: raw.payload.body,
            });
          }
          const errMsg = raw.errorMessage ?? raw.error_message;
          if (errMsg && raw.status === "failed") {
            setErrorMessage(errMsg);
          }
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionId]);

  const labels = ACTION_LABELS[actionType] || {
    title: "Action Approval Required",
    button: "Approve & Execute",
    successMsg: "Action executed successfully.",
    cancelledMsg: "This action was cancelled.",
  };

  const handleApprove = async () => {
    try {
      setIsSubmitting(true);
      setErrorMessage(null);
      let hashToSend = resolvedHash;
      if (!hashToSend) {
        const fresh = await apiClient.getAction(actionId);
        const raw = fresh?.action as
          | (typeof fresh.action & { content_hash?: string })
          | undefined;
        hashToSend = raw?.contentHash || raw?.content_hash;
        if (hashToSend) setResolvedHash(hashToSend);
      }
      if (!hashToSend) {
        throw new Error("Could not load action confirmation hash. Please refresh and try again.");
      }
      const data = await apiClient.approveAction(actionId, hashToSend);
      setStatus(data.status || "sent");
      setSentResult((data?.result as { messageId?: string }) || null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to execute approved action");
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
      setErrorMessage(err instanceof Error ? err.message : "Failed to cancel action");
    } finally {
      setIsSubmitting(false);
    }
  };

  const canAct = status === "waiting_for_approval" || status === "drafted";

  return (
    <div className="mt-3 p-4 rounded-2xl bg-[#1e1e1e] border border-white/10 space-y-3 shadow-lg">
      <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-white">
          <Mail className="w-4 h-4 text-emerald-400" />
          <span>{labels.title}</span>
        </div>
        <div>{renderStatusBadge(status)}</div>
      </div>

      {resolvedPreview && (
        <div className="space-y-1.5 text-xs text-zinc-300 bg-black/40 p-3 rounded-xl border border-white/5 font-mono">
          {resolvedPreview.to && (
            <div>
              <span className="text-zinc-500">To: </span>
              <span className="text-emerald-300">{resolvedPreview.to}</span>
            </div>
          )}
          {resolvedPreview.subject && (
            <div>
              <span className="text-zinc-500">Subject: </span>
              <span className="text-white font-sans font-medium">{resolvedPreview.subject}</span>
            </div>
          )}
          {resolvedPreview.body && (
            <div className="pt-2 border-t border-white/5 font-sans whitespace-pre-wrap text-zinc-300 leading-relaxed">
              {resolvedPreview.body}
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
            {labels.successMsg} {sentResult?.messageId ? `(ID: ${sentResult.messageId})` : ""}
          </span>
        </div>
      ) : status === "cancelled" ? (
        <div className="text-xs text-zinc-400 italic">{labels.cancelledMsg}</div>
      ) : status === "unknown" ? (
        <div className="p-2.5 rounded-xl bg-orange-950/40 border border-orange-500/30 text-orange-300 text-xs">
          Outcome uncertain — verify in Gmail Sent/Drafts before retrying to avoid duplicate
          execution.
        </div>
      ) : status === "expired" || status === "failed" ? (
        <div className="text-xs text-zinc-400 italic">
          This action is {status} and can no longer be executed.
        </div>
      ) : canAct ? (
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
            <span>{labels.button}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export interface MessageItemProps {
  message: Message;
  retryTarget?: RetryTarget;
  onRetry?: (target: RetryTarget) => void;
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

const MarkdownCodeBlock: FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="my-3 rounded-xl bg-black border border-white/10 overflow-hidden shadow-sm">
      <div className="bg-[#2f2f2f] px-4 py-1.5 flex items-center justify-between text-xs text-zinc-300 font-mono border-b border-white/5">
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 text-zinc-400 hover:text-white transition-colors"
        >
          {copied ? (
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
};

const markdownComponents: Components = {
  pre: ({ children }) => {
    const codeChild = Array.isArray(children) ? children[0] : children;
    if (isValidElement<{ className?: string; children?: ReactNode }>(codeChild)) {
      const langMatch = codeChild.props.className?.match(/language-([a-zA-Z0-9_-]+)/);
      const language = langMatch ? langMatch[1] : "";
      const rawCode = extractNodeText(codeChild.props.children).replace(/\n$/, "");
      return <MarkdownCodeBlock language={language} code={rawCode} />;
    }
    return <MarkdownCodeBlock language="" code={extractNodeText(children).replace(/\n$/, "")} />;
  },
  code: ({ className, children, ...props }) => {
    if (className?.startsWith("language-")) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="px-1.5 py-0.5 mx-0.5 rounded bg-white/10 font-mono text-[12px] text-emerald-300 border border-white/5"
        {...props}
      >
        {children}
      </code>
    );
  },
  a: ({ href, children }) =>
    href ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
      >
        {children}
      </a>
    ) : (
      <span className="text-zinc-300">{children}</span>
    ),
  table: ({ children }) => (
    <div className="my-3.5 overflow-x-auto rounded-xl border border-white/10 bg-[#171717]/60 shadow-sm">
      <table className="w-full text-left text-xs border-collapse">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-white/[0.04] border-b border-white/10">{children}</thead>
  ),
  tbody: ({ children }) => <tbody className="divide-y divide-white/5">{children}</tbody>,
  tr: ({ children }) => <tr className="hover:bg-white/[0.02] transition-colors">{children}</tr>,
  th: ({ children }) => (
    <th className="px-3.5 py-2.5 font-semibold text-white tracking-wide border-r border-white/5 last:border-r-0">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3.5 py-2.5 text-zinc-300 align-top leading-relaxed border-r border-white/5 last:border-r-0">
      {children}
    </td>
  ),
  h1: ({ children }) => (
    <h1 className="text-xl font-bold text-white mt-6 mb-2.5 tracking-tight">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-lg font-bold text-white mt-5 mb-2 tracking-tight">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-base font-semibold text-emerald-300 mt-4 mb-1.5 tracking-tight">
      {children}
    </h3>
  ),
  hr: () => <hr className="my-4 border-white/10" />,
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-emerald-500/70 pl-3.5 my-2.5 italic text-zinc-300 bg-white/[0.02] py-1 rounded-r-lg text-sm">
      {children}
    </blockquote>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-5 space-y-1.5 my-2.5 text-sm text-zinc-200 marker:text-emerald-400">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-1.5 my-2.5 text-sm text-zinc-200 marker:text-emerald-400 marker:font-mono marker:text-xs">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-relaxed pl-1">{children}</li>,
  p: ({ children }) => <p className="my-2 leading-7 text-zinc-200 text-sm">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
  em: ({ children }) => <em className="italic text-zinc-300">{children}</em>,
};

const SafeMarkdown: FC<{ content: string }> = ({ content }) => (
  <ReactMarkdown
    remarkPlugins={[remarkGfm]}
    rehypePlugins={[rehypeSanitize]}
    components={markdownComponents}
  >
    {content}
  </ReactMarkdown>
);

export const MessageItem: FC<MessageItemProps> = ({ message, retryTarget, onRetry }) => {
  const isUser = message.role === "user";
  const isFailed = message.status === "failed";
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

  if (isUser) {
    return (
      <div className="flex justify-end mb-4 px-4">
        <div className="bg-[#2f2f2f] text-white rounded-[24px] px-5 py-3 max-w-[85%] md:max-w-[70%] text-sm leading-relaxed shadow-sm">
          <SafeMarkdown content={message.content} />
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
          <SafeMarkdown content={message.content} />
        </div>

        {/* Interactive Human-in-the-Loop Action Approval Cards (including parallel tool calls) */}
        {(() => {
          const seenActionIds = new Set<string>();
          const cards: Array<{
            actionId: string;
            actionType?: string;
            contentHash?: string;
            preview?: { to?: string; subject?: string; body?: string };
            status?: string;
          }> = [];

          for (const step of agentSteps) {
            const results: unknown[] = step.toolCalls?.length
              ? step.toolCalls.map((tc) => tc.result?.result)
              : [step.toolResult?.result];

            for (const r of results) {
              if (
                r &&
                typeof r === "object" &&
                "actionId" in r &&
                typeof (r as { actionId?: unknown }).actionId === "string"
              ) {
                const candidate = r as {
                  actionId: string;
                  actionType?: string;
                  contentHash?: string;
                  preview?: { to?: string; subject?: string; body?: string };
                  status?: string;
                };
                if (!seenActionIds.has(candidate.actionId)) {
                  seenActionIds.add(candidate.actionId);
                  cards.push(candidate);
                }
              }
            }
          }

          return cards.map((pa) => (
            <ActionApprovalCard
              key={pa.actionId}
              actionId={pa.actionId}
              actionType={pa.actionType}
              contentHash={pa.contentHash}
              preview={pa.preview}
              initialStatus={pa.status}
            />
          ));
        })()}

        {isFailed && (
          <div className="flex items-center gap-2 pt-2 text-xs text-red-400">
            <AlertCircle className="w-4 h-4" />
            <span>Response generation failed.</span>
            {onRetry && retryTarget && (
              <button
                type="button"
                onClick={() => onRetry(retryTarget)}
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
