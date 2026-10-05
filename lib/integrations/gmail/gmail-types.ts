export interface GmailAttachmentMetadata {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  historyId?: string;
  internalDate: string;
  sender: string;
  recipient: string;
  cc?: string;
  bcc?: string;
  subject: string;
  date: string;
  bodyText: string;
  bodyHtml?: string;
  attachments?: GmailAttachmentMetadata[];
}

export interface GmailThread {
  id: string;
  historyId?: string;
  messages: GmailMessage[];
  snippet?: string;
}

export interface GmailDraft {
  id: string;
  message: GmailMessage;
}

export interface GmailLabel {
  id: string;
  name: string;
  type: "system" | "user";
  messageListVisibility?: string;
  labelListVisibility?: string;
  messagesTotal?: number;
  messagesUnread?: number;
}

export interface GmailConnectionStatus {
  connected: boolean;
  email?: string;
  scopes?: string[];
  connectedAt?: string;
  status: "connected" | "disconnected" | "revoked" | "not_connected";
}

export interface GmailSearchOptions {
  query?: string;
  maxResults?: number;
  pageToken?: string;
  includeSpamTrash?: boolean;
}

export interface GmailCreateDraftOptions {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
}

export interface GmailSendOptions {
  actionId?: string;
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
}

export type PendingActionStatus =
  | "drafted"
  | "waiting_for_approval"
  | "approved"
  | "sending"
  | "sent"
  | "cancelled"
  | "expired"
  | "failed"
  | "unknown";

export interface PendingActionPayload {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  threadId?: string;
  accountEmail?: string;
  [key: string]: unknown;
}

export interface PendingActionRecord {
  id: string;
  user_id: string;
  session_id: string | null;
  action_type: string;
  payload: PendingActionPayload;
  content_hash: string;
  status: PendingActionStatus;
  execution_result: Record<string, unknown> | null;
  error_message: string | null;
  expires_at: string;
  approved_at: string | null;
  executed_at: string | null;
  created_at: string;
  updated_at: string;
}
