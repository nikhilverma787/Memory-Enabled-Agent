import { gmailOAuth } from "./gmail-oauth";
import {
  GmailMessage,
  GmailThread,
  GmailDraft,
  GmailLabel,
  GmailSearchOptions,
  GmailCreateDraftOptions,
  GmailSendOptions,
  GmailAttachmentMetadata,
} from "./gmail-types";
import { logger } from "@/lib/observability/logger";

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GmailApiError extends Error {
  public readonly statusCode: number;
  public readonly endpoint: string;

  constructor(statusCode: number, endpoint: string, body: string) {
    super(`Gmail API request failed (${statusCode}): ${body}`);
    this.name = "GmailApiError";
    this.statusCode = statusCode;
    this.endpoint = endpoint;
    Object.setPrototypeOf(this, GmailApiError.prototype);
  }
}

/**
 * Builds an RFC 2822 formatted raw email string encoded as base64url
 */
function createRawEmail(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
}): string {
  const lines: string[] = [
    `To: ${params.to}`,
    `Subject: ${params.subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
  ];

  if (params.cc) lines.push(`Cc: ${params.cc}`);
  if (params.bcc) lines.push(`Bcc: ${params.bcc}`);
  lines.push("", params.body);

  const raw = lines.join("\r\n");
  return Buffer.from(raw, "utf8").toString("base64url");
}

export class GmailService {
  private async fetchGmail<T>(
    userId: string,
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const token = await gmailOAuth.getValidAccessToken(userId);

    // If mock token (in tests or local mock mode)
    if (token.startsWith("mock-")) {
      return this.handleMockRequest<T>(endpoint, options);
    }

    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);
    headers.set("Accept", "application/json");
    if (!headers.has("Content-Type") && options.body) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetch(`${GMAIL_API_BASE}${endpoint}`, {
      ...options,
      headers,
    });

    if (!res.ok) {
      const errText = await res.text();
      logger.error("Gmail API error", { status: res.status, endpoint, error: errText });
      throw new GmailApiError(res.status, endpoint, errText);
    }

    if (res.status === 204) {
      return {} as T;
    }

    return (await res.json()) as T;
  }

  /**
   * Search emails matching a query string (e.g. "from:alex has:attachment")
   */
  async searchEmails(
    userId: string,
    options: GmailSearchOptions = {}
  ): Promise<{ messages: GmailMessage[]; nextPageToken?: string; resultSizeEstimate: number }> {
    const params = new URLSearchParams();
    if (options.query) params.set("q", options.query);
    if (options.maxResults) params.set("maxResults", String(Math.min(options.maxResults, 50)));
    if (options.pageToken) params.set("pageToken", options.pageToken);
    if (options.includeSpamTrash) params.set("includeSpamTrash", "true");

    const endpoint = `/messages?${params.toString()}`;
    const listRes = await this.fetchGmail<{
      messages?: Array<{ id: string; threadId: string }>;
      nextPageToken?: string;
      resultSizeEstimate?: number;
    }>(userId, endpoint);

    const messageList = listRes.messages || [];
    const messages: GmailMessage[] = [];

    // Fetch message summaries concurrently in parallel for high performance
    const targetSlice = messageList.slice(0, Math.min(options.maxResults || 5, 10));
    const settlements = await Promise.allSettled(
      targetSlice.map((item) => this.getEmail(userId, item.id))
    );

    for (const res of settlements) {
      if (res.status === "fulfilled") {
        messages.push(res.value);
      } else {
        logger.warn("Failed to fetch full message details in parallel search", {
          error: res.reason,
        });
      }
    }

    return {
      messages,
      nextPageToken: listRes.nextPageToken,
      resultSizeEstimate: listRes.resultSizeEstimate || messages.length,
    };
  }

  /**
   * Retrieves full email details by ID
   */
  async getEmail(userId: string, messageId: string): Promise<GmailMessage> {
    const rawMsg = await this.fetchGmail<{
      id: string;
      threadId: string;
      labelIds?: string[];
      snippet?: string;
      historyId?: string;
      internalDate?: string;
      payload?: {
        headers?: Array<{ name: string; value: string }>;
        body?: { data?: string; size?: number };
        parts?: Array<{
          mimeType: string;
          filename?: string;
          body?: { data?: string; attachmentId?: string; size?: number };
        }>;
      };
    }>(userId, `/messages/${encodeURIComponent(messageId)}?format=full`);

    const headers = rawMsg.payload?.headers || [];
    const getHeader = (name: string) =>
      headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";

    let bodyText = "";
    const attachments: GmailAttachmentMetadata[] = [];

    if (rawMsg.payload?.parts && rawMsg.payload.parts.length > 0) {
      for (const part of rawMsg.payload.parts) {
        if (part.mimeType === "text/plain" && part.body?.data) {
          bodyText = Buffer.from(part.body.data, "base64url").toString("utf8");
        } else if (part.filename && part.body?.attachmentId) {
          attachments.push({
            attachmentId: part.body.attachmentId,
            filename: part.filename,
            mimeType: part.mimeType,
            size: part.body.size || 0,
          });
        }
      }
    } else if (rawMsg.payload?.body?.data) {
      bodyText = Buffer.from(rawMsg.payload.body.data, "base64url").toString("utf8");
    }

    return {
      id: rawMsg.id,
      threadId: rawMsg.threadId,
      labelIds: rawMsg.labelIds || [],
      snippet: rawMsg.snippet || "",
      historyId: rawMsg.historyId,
      internalDate: rawMsg.internalDate || "",
      sender: getHeader("from"),
      recipient: getHeader("to"),
      cc: getHeader("cc") || undefined,
      bcc: getHeader("bcc") || undefined,
      subject: getHeader("subject"),
      date: getHeader("date"),
      bodyText: bodyText || rawMsg.snippet || "",
      attachments: attachments.length > 0 ? attachments : undefined,
    };
  }

  /**
   * Retrieves an entire email conversation thread
   */
  async getThread(userId: string, threadId: string): Promise<GmailThread> {
    const rawThread = await this.fetchGmail<{
      id: string;
      historyId?: string;
      messages?: Array<{ id: string }>;
    }>(userId, `/threads/${encodeURIComponent(threadId)}`);

    const messages: GmailMessage[] = [];
    for (const m of rawThread.messages || []) {
      try {
        const msg = await this.getEmail(userId, m.id);
        messages.push(msg);
      } catch (err) {
        logger.warn("Failed to fetch message in thread", { threadId, messageId: m.id, err });
      }
    }

    return {
      id: rawThread.id,
      historyId: rawThread.historyId,
      messages,
      snippet: messages[0]?.snippet,
    };
  }

  /**
   * Creates an email draft (does NOT send email)
   */
  async createDraft(userId: string, options: GmailCreateDraftOptions): Promise<GmailDraft> {
    const raw = createRawEmail(options);
    const bodyPayload: Record<string, unknown> = {
      message: {
        raw,
        threadId: options.threadId,
      },
    };

    const res = await this.fetchGmail<{ id: string; message: { id: string; threadId: string } }>(
      userId,
      "/drafts",
      {
        method: "POST",
        body: JSON.stringify(bodyPayload),
      }
    );

    const fullMsg = await this.getEmail(userId, res.message.id);
    return {
      id: res.id,
      message: fullMsg,
    };
  }

  /**
   * Lists drafts in the user's Gmail account, returning true Gmail Draft IDs (`draft.id`)
   * distinct from message IDs (`draft.message.id`).
   */
  async listDrafts(
    userId: string,
    options: { query?: string; maxResults?: number; includeSpamTrash?: boolean } = {}
  ): Promise<{ drafts: GmailDraft[]; nextPageToken?: string; resultSizeEstimate: number }> {
    const params = new URLSearchParams();
    if (options.query) params.set("q", options.query);
    if (options.maxResults) params.set("maxResults", String(Math.min(options.maxResults, 50)));
    if (options.includeSpamTrash) params.set("includeSpamTrash", "true");

    const qs = params.toString();
    const endpoint = qs ? `/drafts?${qs}` : "/drafts";
    const listRes = await this.fetchGmail<{
      drafts?: Array<{ id: string; message?: { id: string; threadId?: string } }>;
      nextPageToken?: string;
      resultSizeEstimate?: number;
    }>(userId, endpoint);

    const rawDrafts = listRes.drafts || [];
    const hydrated: GmailDraft[] = [];

    for (const d of rawDrafts) {
      try {
        const draft = await this.getDraftDirect(userId, d.id);
        hydrated.push(draft);
      } catch (err) {
        logger.warn("Failed fetching individual Gmail draft details", { draftId: d.id, err });
      }
    }

    return {
      drafts: hydrated,
      nextPageToken: listRes.nextPageToken,
      resultSizeEstimate: listRes.resultSizeEstimate ?? hydrated.length,
    };
  }

  private async getDraftDirect(userId: string, draftId: string): Promise<GmailDraft> {
    const res = await this.fetchGmail<{ id: string; message: { id: string } }>(
      userId,
      `/drafts/${encodeURIComponent(draftId)}`
    );
    const fullMsg = await this.getEmail(userId, res.message.id);
    return { id: res.id, message: fullMsg };
  }

  private isNotFoundError(err: unknown): boolean {
    if (err instanceof GmailApiError) return err.statusCode === 404;
    return err instanceof Error && err.message.includes("Gmail API request failed (404)");
  }

  /**
   * Resolves a caller-supplied draft identifier that may be either a true Gmail `draft.id`
   * (typically prefixed with `r...`) or the draft's underlying `message.id` (from `searchEmails`).
   */
  async resolveDraftId(
    userId: string,
    candidateId: string
  ): Promise<{ draftId: string; draft: GmailDraft } | null> {
    const trimmed = candidateId.trim();
    if (!trimmed) return null;

    try {
      const direct = await this.getDraftDirect(userId, trimmed);
      return { draftId: direct.id, draft: direct };
    } catch (err) {
      if (!this.isNotFoundError(err)) {
        throw err;
      }
    }

    const listRes = await this.fetchGmail<{
      drafts?: Array<{ id: string; message?: { id: string; threadId?: string } }>;
    }>(userId, "/drafts?maxResults=100&includeSpamTrash=true");

    const match = (listRes.drafts || []).find((d) => d.id === trimmed || d.message?.id === trimmed);
    if (!match) {
      return null;
    }

    const draft = await this.getDraftDirect(userId, match.id);
    return { draftId: match.id, draft };
  }

  /**
   * Retrieves a draft by draftId (with fallback resolution if a draft messageId is provided)
   */
  async getDraft(userId: string, draftId: string): Promise<GmailDraft> {
    const resolved = await this.resolveDraftId(userId, draftId);
    if (!resolved) {
      throw new Error(`Gmail API request failed (404): Draft "${draftId}" was not found.`);
    }
    return resolved.draft;
  }

  /**
   * Updates an existing email draft
   */
  async updateDraft(
    userId: string,
    draftId: string,
    options: GmailCreateDraftOptions
  ): Promise<GmailDraft> {
    const raw = createRawEmail(options);
    const sendPut = (targetDraftId: string) =>
      this.fetchGmail<{ id: string; message: { id: string } }>(
        userId,
        `/drafts/${encodeURIComponent(targetDraftId)}`,
        {
          method: "PUT",
          body: JSON.stringify({ message: { raw, threadId: options.threadId } }),
        }
      );

    let res: { id: string; message: { id: string } };
    try {
      res = await sendPut(draftId);
    } catch (err) {
      if (!this.isNotFoundError(err)) throw err;
      const resolved = await this.resolveDraftId(userId, draftId);
      if (!resolved) throw err;
      res = await sendPut(resolved.draftId);
    }

    const fullMsg = await this.getEmail(userId, res.message.id);
    return { id: res.id, message: fullMsg };
  }

  /**
   * Deletes a draft (automatically resolves draft messageId -> draftId on 404)
   */
  async deleteDraft(userId: string, draftId: string): Promise<boolean> {
    try {
      await this.fetchGmail(userId, `/drafts/${encodeURIComponent(draftId)}`, {
        method: "DELETE",
      });
      return true;
    } catch (err) {
      if (!this.isNotFoundError(err)) {
        throw err;
      }
      const resolved = await this.resolveDraftId(userId, draftId);
      if (!resolved) {
        throw new Error(
          `Gmail draft "${draftId}" was not found (checked both draft IDs and draft message IDs). Use gmail_list_drafts to inspect existing drafts.`
        );
      }
      await this.fetchGmail(userId, `/drafts/${encodeURIComponent(resolved.draftId)}`, {
        method: "DELETE",
      });
      return true;
    }
  }

  /**
   * Sends an existing Gmail draft via `POST /drafts/send` so Gmail dispatches the message
   * and consumes the draft cleanly without leaving an orphan draft behind.
   */
  async sendDraft(
    userId: string,
    draftId: string
  ): Promise<{ messageId: string; threadId: string; labelIds: string[] }> {
    const resolved = await this.resolveDraftId(userId, draftId);
    const targetDraftId = resolved?.draftId || draftId;
    const res = await this.fetchGmail<{
      id: string;
      threadId: string;
      labelIds?: string[];
    }>(userId, "/drafts/send", {
      method: "POST",
      body: JSON.stringify({ id: targetDraftId }),
    });

    logger.info("Draft successfully sent via Gmail API", {
      userId,
      draftId: targetDraftId,
      messageId: res.id,
    });

    return {
      messageId: res.id,
      threadId: res.threadId,
      labelIds: res.labelIds || ["SENT"],
    };
  }

  /**
   * Sends an email directly via Gmail API.
   * Note: Application code MUST route through ApprovalService before invoking this!
   */
  async sendEmail(
    userId: string,
    options: GmailSendOptions
  ): Promise<{ messageId: string; threadId: string; labelIds: string[] }> {
    const raw = createRawEmail(options);
    const bodyPayload: Record<string, unknown> = {
      raw,
      threadId: options.threadId,
    };

    const res = await this.fetchGmail<{
      id: string;
      threadId: string;
      labelIds?: string[];
    }>(userId, "/messages/send", {
      method: "POST",
      body: JSON.stringify(bodyPayload),
    });

    logger.info("Email successfully sent via Gmail API", {
      userId,
      messageId: res.id,
      recipient: options.to,
      subject: options.subject,
    });

    return {
      messageId: res.id,
      threadId: res.threadId,
      labelIds: res.labelIds || ["SENT"],
    };
  }

  /**
   * Retrieves all labels (system & user created)
   */
  async getLabels(userId: string): Promise<GmailLabel[]> {
    const res = await this.fetchGmail<{ labels?: GmailLabel[] }>(userId, "/labels");
    return res.labels || [];
  }

  /**
   * Creates a user label
   */
  async createLabel(
    userId: string,
    name: string,
    options: { messageListVisibility?: string; labelListVisibility?: string } = {}
  ): Promise<GmailLabel> {
    return this.fetchGmail<GmailLabel>(userId, "/labels", {
      method: "POST",
      body: JSON.stringify({ name, ...options }),
    });
  }

  /**
   * Modifies labels on a message (e.g. archive = remove 'INBOX', mark read = remove 'UNREAD')
   */
  async modifyMessageLabels(
    userId: string,
    messageId: string,
    addLabelIds: string[] = [],
    removeLabelIds: string[] = []
  ): Promise<{ id: string; labelIds: string[] }> {
    return this.fetchGmail<{ id: string; labelIds: string[] }>(
      userId,
      `/messages/${encodeURIComponent(messageId)}/modify`,
      {
        method: "POST",
        body: JSON.stringify({ addLabelIds, removeLabelIds }),
      }
    );
  }

  /**
   * Moves a message to trash
   */
  async trashMessage(userId: string, messageId: string): Promise<boolean> {
    await this.fetchGmail(userId, `/messages/${encodeURIComponent(messageId)}/trash`, {
      method: "POST",
    });
    return true;
  }

  /**
   * Handles mock requests in test environments or when mock tokens are used
   */
  private handleMockRequest<T>(endpoint: string, options: RequestInit): T {
    if (
      endpoint.includes("/messages/send") ||
      endpoint.includes("/drafts/send") ||
      (options.method === "POST" && endpoint.includes("/send"))
    ) {
      return {
        id: `mock-msg-${Date.now()}`,
        threadId: `mock-thread-${Date.now()}`,
        labelIds: ["SENT"],
      } as T;
    }

    if (endpoint.includes("/drafts") && (options.method === "POST" || options.method === "PUT")) {
      const mockId = endpoint.includes("/drafts/")
        ? endpoint.split("/drafts/")[1]
        : `mock-draft-${Date.now()}`;
      return {
        id: mockId,
        message: { id: `mock-draft-msg-${Date.now()}`, threadId: `mock-thread-${Date.now()}` },
      } as T;
    }

    if (endpoint.includes("/drafts/") && (!options.method || options.method === "GET")) {
      const mockId = endpoint.split("/drafts/")[1];
      return {
        id: mockId,
        message: { id: `mock-draft-msg-${Date.now()}`, threadId: `mock-thread-${Date.now()}` },
      } as T;
    }

    if (
      (endpoint === "/drafts" || endpoint.startsWith("/drafts?")) &&
      (!options.method || options.method === "GET")
    ) {
      return {
        drafts: [
          {
            id: "mock-draft-001",
            message: { id: "mock-msg-001", threadId: "mock-thread-001" },
          },
        ],
        resultSizeEstimate: 1,
      } as T;
    }

    if (endpoint.includes("/messages/") && !endpoint.includes("/messages?")) {
      return {
        id: "mock-msg-001",
        threadId: "mock-thread-001",
        labelIds: ["INBOX"],
        snippet: "Project update meeting scheduled for Friday at 10 AM.",
        internalDate: String(Date.now()),
        payload: {
          headers: [
            { name: "From", value: "alex@example.com" },
            { name: "To", value: "user@example.com" },
            { name: "Subject", value: "Project Status Sync" },
            { name: "Date", value: new Date().toUTCString() },
          ],
          body: {
            data: Buffer.from(
              "Hi team, checking in on the project status and deliverables."
            ).toString("base64url"),
          },
        },
      } as T;
    }

    if (endpoint.includes("/messages")) {
      return {
        messages: [
          { id: "mock-msg-001", threadId: "mock-thread-001" },
          { id: "mock-msg-002", threadId: "mock-thread-002" },
        ],
        resultSizeEstimate: 2,
      } as T;
    }

    if (endpoint.includes("/labels")) {
      return {
        labels: [
          { id: "INBOX", name: "INBOX", type: "system" },
          { id: "SENT", name: "SENT", type: "system" },
          { id: "UNREAD", name: "UNREAD", type: "system" },
        ],
      } as T;
    }

    return {} as T;
  }
}

export const gmailService = new GmailService();
