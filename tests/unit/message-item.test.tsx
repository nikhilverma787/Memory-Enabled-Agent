// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { MessageItem } from "@/client/components/chat/MessageItem";
import type { Message } from "@/lib/db/queries/messages";

const mockGetAction = vi.fn();
const mockApproveAction = vi.fn();
const mockRejectAction = vi.fn();

vi.mock("@/client/services/api-client", () => ({
  apiClient: {
    getAction: (...args: unknown[]) => mockGetAction(...args),
    approveAction: (...args: unknown[]) => mockApproveAction(...args),
    rejectAction: (...args: unknown[]) => mockRejectAction(...args),
  },
}));

describe("MessageItem & ActionApprovalCard Component Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAction.mockResolvedValue({ action: { status: "waiting_for_approval" } });
    mockApproveAction.mockResolvedValue({ status: "sent", result: { messageId: "msg-sent-1" } });
  });

  it("renders assistant markdown content and failed retry trigger", () => {
    const onRetry = vi.fn();
    const failedMsg: Message = {
      id: "m-1",
      session_id: "s-1",
      role: "assistant",
      content: "Previous attempt failed.",
      provider: "openai",
      model: "gpt-4o-mini",
      request_id: null,
      status: "failed",
      api_metadata: {},
      client_turn_id: null,
      parent_message_id: "u-1",
      embedding_model: null,
      created_at: new Date().toISOString(),
    };

    render(React.createElement(MessageItem, { message: failedMsg, onRetry }));
    expect(screen.getByText("Previous attempt failed.")).toBeInTheDocument();
    const retryBtn = screen.getByRole("button", { name: /retry/i });
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledWith("Previous attempt failed.");
  });

  it("renders ActionApprovalCard and passes contentHash when approving", async () => {
    const msgWithApproval: Message = {
      id: "m-2",
      session_id: "s-1",
      role: "assistant",
      content: "Draft prepared.",
      provider: "mock",
      model: "mock-model",
      request_id: null,
      status: "completed",
      api_metadata: {
        agentSteps: [
          {
            step: 1,
            toolCall: { name: "gmail_create_draft", arguments: { to: "alex@example.com" } },
            toolResult: {
              toolName: "gmail_create_draft",
              status: "success",
              args: {},
              durationMs: 10,
              result: {
                actionId: "act-123",
                contentHash: "hash-abc-999",
                status: "waiting_for_approval",
                preview: {
                  to: "alex@example.com",
                  subject: "Status Sync",
                  body: "Everything is on track.",
                },
              },
            },
          },
        ],
      },
      client_turn_id: null,
      parent_message_id: "u-2",
      embedding_model: null,
      created_at: new Date().toISOString(),
    };

    render(React.createElement(MessageItem, { message: msgWithApproval }));
    expect(screen.getByText("alex@example.com")).toBeInTheDocument();
    expect(screen.getByText("Status Sync")).toBeInTheDocument();

    const approveBtn = screen.getByRole("button", { name: /approve & send/i });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(mockApproveAction).toHaveBeenCalledWith("act-123", "hash-abc-999");
    });
  });

  it("renders markdown safely with react-markdown + rehype-sanitize (blocks XSS and javascript links)", () => {
    const xssMsg: Message = {
      id: "m-xss",
      session_id: "s-1",
      role: "assistant",
      content: [
        "### Summary Table",
        "",
        "| Name | Role |",
        "| --- | --- |",
        "| Alice | Engineer |",
        "",
        "[Safe Docs](https://example.com) and [Bad Link](javascript:alert(1))",
        "",
        '<script>window.__xss=1</script><img src="x" onerror="alert(1)" />',
        "",
        "```ts",
        "const x = 42;",
        "```",
      ].join("\n"),
      provider: "mock",
      model: "mock-model",
      request_id: null,
      status: "completed",
      api_metadata: {},
      client_turn_id: null,
      parent_message_id: null,
      embedding_model: null,
      created_at: new Date().toISOString(),
    };

    const { container } = render(React.createElement(MessageItem, { message: xssMsg }));
    expect(screen.getByText("Summary Table")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("const x = 42;")).toBeInTheDocument();

    const safeLink = screen.getByRole("link", { name: "Safe Docs" });
    expect(safeLink).toHaveAttribute("href", "https://example.com");

    expect(screen.queryByRole("link", { name: "Bad Link" })).not.toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });
});
