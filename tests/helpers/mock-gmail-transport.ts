import { GmailApiError, type GmailTransport } from "@/lib/integrations/gmail/gmail-service";

export interface StoredMockDraft {
  id: string;
  messageId: string;
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
}

/**
 * Explicit test-only Gmail transport for offline integration suites.
 * Never loaded in production runtime code.
 */
export function createMockGmailTransport(): GmailTransport & {
  drafts: Map<string, StoredMockDraft>;
  sentMessages: Array<{ draftId?: string; to: string; subject: string; body: string }>;
} {
  const drafts = new Map<string, StoredMockDraft>();
  const messagesById = new Map<string, StoredMockDraft>();
  const deletedDraftIds = new Set<string>();
  const sentMessages: Array<{ draftId?: string; to: string; subject: string; body: string }> = [];

  function parseRawPayload(bodyStr: unknown): Partial<StoredMockDraft> {
    if (typeof bodyStr !== "string") return {};
    try {
      const parsed = JSON.parse(bodyStr) as {
        id?: string;
        message?: { raw?: string; threadId?: string };
        raw?: string;
      };
      const rawB64 = parsed.message?.raw || parsed.raw;
      if (!rawB64) return { threadId: parsed.message?.threadId };
      const rawText = Buffer.from(rawB64, "base64url").toString("utf8");
      const [headersPart, ...bodyParts] = rawText.split("\r\n\r\n");
      const out: Partial<StoredMockDraft> = {
        body: bodyParts.join("\r\n\r\n"),
        threadId: parsed.message?.threadId,
      };
      for (const line of headersPart.split("\r\n")) {
        const lower = line.toLowerCase();
        if (lower.startsWith("to:")) out.to = line.slice(3).trim();
        else if (lower.startsWith("subject:")) out.subject = line.slice(8).trim();
        else if (lower.startsWith("cc:")) out.cc = line.slice(3).trim();
        else if (lower.startsWith("bcc:")) out.bcc = line.slice(4).trim();
      }
      return out;
    } catch {
      return {};
    }
  }

  return {
    drafts,
    sentMessages,
    async request<T>(_accessToken: string, endpoint: string, options: RequestInit): Promise<T> {
      const method = (options.method || "GET").toUpperCase();

      if (endpoint.includes("/drafts/send") && method === "POST") {
        let draftId = "";
        try {
          draftId = (JSON.parse(String(options.body || "{}")) as { id?: string }).id || "";
        } catch {
          draftId = "";
        }
        if (deletedDraftIds.has(draftId)) {
          throw new GmailApiError(404, endpoint, `Draft "${draftId}" was deleted`);
        }
        const stored = drafts.get(draftId);
        if (stored) {
          sentMessages.push({
            draftId,
            to: stored.to,
            subject: stored.subject,
            body: stored.body,
          });
          drafts.delete(draftId);
          messagesById.delete(stored.messageId);
        }
        return {
          id: `mock-msg-${Date.now()}`,
          threadId: stored?.threadId || `mock-thread-${Date.now()}`,
          labelIds: ["SENT"],
        } as T;
      }

      if (endpoint.includes("/messages/send") && method === "POST") {
        const parsed = parseRawPayload(options.body);
        sentMessages.push({
          to: parsed.to || "",
          subject: parsed.subject || "",
          body: parsed.body || "",
        });
        return {
          id: `mock-msg-${Date.now()}`,
          threadId: parsed.threadId || `mock-thread-${Date.now()}`,
          labelIds: ["SENT"],
        } as T;
      }

      if (endpoint === "/drafts" && method === "POST") {
        const parsed = parseRawPayload(options.body);
        const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const mockId = `mock-draft-${uid}`;
        const messageId = `mock-draft-msg-${uid}`;
        const stored: StoredMockDraft = {
          id: mockId,
          messageId,
          to: parsed.to || "",
          subject: parsed.subject || "",
          body: parsed.body || "",
          cc: parsed.cc,
          bcc: parsed.bcc,
          threadId: parsed.threadId,
        };
        drafts.set(mockId, stored);
        messagesById.set(messageId, stored);
        return {
          id: mockId,
          message: {
            id: messageId,
            threadId: stored.threadId || `mock-thread-${uid}`,
          },
        } as T;
      }

      if (endpoint.startsWith("/drafts/") && method === "PUT") {
        const draftId = decodeURIComponent(endpoint.split("/drafts/")[1].split("?")[0]);
        const prev = drafts.get(draftId);
        const parsed = parseRawPayload(options.body);
        const messageId = prev?.messageId || `mock-draft-msg-${draftId}`;
        const stored: StoredMockDraft = {
          id: draftId,
          messageId,
          to: parsed.to || "",
          subject: parsed.subject || "",
          body: parsed.body || "",
          cc: parsed.cc,
          bcc: parsed.bcc,
          threadId: parsed.threadId,
        };
        drafts.set(draftId, stored);
        messagesById.set(messageId, stored);
        return {
          id: draftId,
          message: {
            id: messageId,
            threadId: stored.threadId || `mock-thread-${Date.now()}`,
          },
        } as T;
      }

      if (endpoint.startsWith("/drafts/") && method === "DELETE") {
        const draftId = decodeURIComponent(endpoint.split("/drafts/")[1].split("?")[0]);
        const prev = drafts.get(draftId);
        if (prev) messagesById.delete(prev.messageId);
        drafts.delete(draftId);
        deletedDraftIds.add(draftId);
        return {} as T;
      }

      if (endpoint.startsWith("/drafts/") && method === "GET") {
        const draftId = decodeURIComponent(endpoint.split("/drafts/")[1].split("?")[0]);
        if (deletedDraftIds.has(draftId)) {
          throw new GmailApiError(404, endpoint, `Draft "${draftId}" not found`);
        }
        const stored = drafts.get(draftId);
        if (!stored && drafts.size > 0) {
          throw new GmailApiError(404, endpoint, `Draft "${draftId}" not found`);
        }
        const messageId = stored?.messageId || `mock-draft-msg-${draftId}`;
        return {
          id: draftId,
          message: {
            id: messageId,
            threadId: stored?.threadId || `mock-thread-${Date.now()}`,
          },
        } as T;
      }

      if (endpoint === "/drafts" || endpoint.startsWith("/drafts?")) {
        if (drafts.size > 0) {
          return {
            drafts: Array.from(drafts.values()).map((d) => ({
              id: d.id,
              message: { id: d.messageId, threadId: d.threadId || "mock-thread-001" },
            })),
            resultSizeEstimate: drafts.size,
          } as T;
        }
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
        const msgId = decodeURIComponent(endpoint.split("/messages/")[1].split("?")[0]);
        const storedDraftMsg = messagesById.get(msgId);
        if (storedDraftMsg) {
          return {
            id: msgId,
            threadId: storedDraftMsg.threadId || "mock-thread-001",
            labelIds: ["DRAFT"],
            snippet: storedDraftMsg.body.slice(0, 120),
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: "From", value: "me@gmail.com" },
                { name: "To", value: storedDraftMsg.to },
                { name: "Subject", value: storedDraftMsg.subject },
                ...(storedDraftMsg.cc ? [{ name: "Cc", value: storedDraftMsg.cc }] : []),
                ...(storedDraftMsg.bcc ? [{ name: "Bcc", value: storedDraftMsg.bcc }] : []),
              ],
              body: {
                data: Buffer.from(storedDraftMsg.body, "utf8").toString("base64url"),
              },
            },
          } as T;
        }

        return {
          id: msgId || "mock-msg-001",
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
    },
  };
}
