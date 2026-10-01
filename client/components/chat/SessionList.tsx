import type { FC } from "react";
import type { Session } from "@/lib/db/queries/sessions";
import { SessionListItem } from "./SessionListItem";

export interface SessionListProps {
  sessions: Session[];
  activeSessionId?: string;
  onRename: (id: string, newTitle: string) => Promise<void>;
  onArchive: (id: string, currentStatus: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export const SessionList: FC<SessionListProps> = ({
  sessions,
  activeSessionId,
  onRename,
  onArchive,
  onDelete,
}) => {
  if (sessions.length === 0) {
    return (
      <div className="px-3 py-6 text-center text-xs text-zinc-500">
        No chats yet. Start a new chat!
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {sessions.map((session) => (
        <SessionListItem
          key={session.id}
          session={session}
          isActive={session.id === activeSessionId}
          onRename={onRename}
          onArchive={onArchive}
          onDelete={onDelete}
        />
      ))}
    </div>
  );
};
