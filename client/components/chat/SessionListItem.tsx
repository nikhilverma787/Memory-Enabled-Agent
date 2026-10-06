import { useState, type FC, type FormEvent } from "react";
import Link from "next/link";
import { MessageSquare, Edit2, Archive, Trash2, Check, X } from "lucide-react";
import type { Session } from "@/lib/db/queries/sessions";

export interface SessionListItemProps {
  session: Session;
  isActive: boolean;
  onRename: (id: string, newTitle: string) => Promise<void>;
  onArchive: (id: string, currentStatus: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export const SessionListItem: FC<SessionListItemProps> = ({
  session,
  isActive,
  onRename,
  onArchive,
  onDelete,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(session.title);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleSaveRename = async (e: FormEvent) => {
    e.preventDefault();
    if (title.trim() && title !== session.title) {
      await onRename(session.id, title.trim());
    }
    setIsEditing(false);
  };

  if (isEditing) {
    return (
      <form
        onSubmit={handleSaveRename}
        className="flex items-center gap-1 px-2.5 py-1.5 bg-[#212121] rounded-lg border border-white/10"
      >
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="flex-1 bg-transparent text-xs text-white outline-none"
          autoFocus
        />
        <button type="submit" className="p-1 text-emerald-400 hover:text-emerald-300">
          <Check className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setTitle(session.title);
            setIsEditing(false);
          }}
          className="p-1 text-zinc-400 hover:text-zinc-200"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </form>
    );
  }

  return (
    <div
      className={`group relative flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors ${
        isActive
          ? "bg-[#212121] text-white font-medium"
          : "text-zinc-400 hover:bg-[#212121]/70 hover:text-zinc-200"
      }`}
    >
      <Link
        href={`/chat/${session.id}`}
        className="flex items-center gap-2.5 flex-1 min-w-0 pr-1 overflow-hidden"
      >
        <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
        <span className="truncate">{session.title}</span>
      </Link>

      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-[#212121] pl-1 rounded">
        <button
          onClick={() => setIsEditing(true)}
          className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800 transition-colors"
          title="Rename chat"
        >
          <Edit2 className="w-3 h-3" />
        </button>
        <button
          onClick={() => onArchive(session.id, session.status)}
          className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-800 transition-colors"
          title={session.status === "archived" ? "Unarchive" : "Archive"}
        >
          <Archive className="w-3 h-3" />
        </button>
        <button
          onClick={() => {
            if (isDeleting) {
              onDelete(session.id);
            } else {
              setIsDeleting(true);
              setTimeout(() => setIsDeleting(false), 3000);
            }
          }}
          className={`p-1 rounded transition-colors ${
            isDeleting
              ? "text-red-400 font-bold bg-red-950/40"
              : "text-zinc-400 hover:text-red-400 hover:bg-zinc-800"
          }`}
          title={isDeleting ? "Click again to confirm delete" : "Delete chat"}
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
