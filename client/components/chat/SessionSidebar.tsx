import { useState, type FC } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Search, Brain, User, LogOut, PanelLeftClose, Sparkles } from "lucide-react";
import type { Session } from "@/lib/db/queries/sessions";
import { SessionList } from "./SessionList";

export interface SessionSidebarProps {
  sessions: Session[];
  activeSessionId?: string;
  userEmail?: string;
  onRefreshSessions: () => Promise<void>;
  onCloseMobile?: () => void;
}

export const SessionSidebar: FC<SessionSidebarProps> = ({
  sessions,
  activeSessionId,
  userEmail,
  onRefreshSessions,
  onCloseMobile,
}) => {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "archived">("active");
  const [isCreating, setIsCreating] = useState(false);

  const handleNewChat = async () => {
    try {
      setIsCreating(true);
      const res = await fetch("/api/v1/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "New chat" }),
      });
      const data = await res.json();
      if (data.session) {
        await onRefreshSessions();
        router.push(`/chat/${data.session.id}`);
        if (onCloseMobile) onCloseMobile();
      }
    } catch (err) {
      console.error("Failed to create new chat:", err);
    } finally {
      setIsCreating(false);
    }
  };

  const handleRename = async (id: string, newTitle: string) => {
    try {
      await fetch(`/api/v1/sessions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });
      await onRefreshSessions();
    } catch (err) {
      console.error("Failed to rename session:", err);
    }
  };

  const handleArchive = async (id: string, currentStatus: string) => {
    try {
      const nextStatus = currentStatus === "archived" ? "active" : "archived";
      await fetch(`/api/v1/sessions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      await onRefreshSessions();
    } catch (err) {
      console.error("Failed to archive/unarchive session:", err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await fetch(`/api/v1/sessions/${id}`, {
        method: "DELETE",
      });
      await onRefreshSessions();
      if (activeSessionId === id) {
        router.push("/chat");
      }
    } catch (err) {
      console.error("Failed to delete session:", err);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/v1/auth/logout", { method: "POST" });
      router.push("/login");
    } catch (err) {
      console.error("Logout failed:", err);
    }
  };

  const filteredSessions = sessions.filter((s) => {
    if (filter !== "all" && s.status !== filter) return false;
    if (search.trim() && !s.title.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <aside className="w-64 h-full flex flex-col bg-[#171717] border-r border-white/10 text-zinc-300 select-none">
      {/* Top Header / New Chat */}
      <div className="p-3 border-b border-white/5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={handleNewChat}
            disabled={isCreating}
            className="flex-1 flex items-center justify-between px-3 py-2 bg-transparent hover:bg-[#212121] border border-white/10 text-white rounded-xl text-sm font-medium transition-all shadow-sm group"
          >
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400 group-hover:rotate-12 transition-transform" />
              <span>New chat</span>
            </div>
            <Plus className="w-4 h-4 text-zinc-400 group-hover:text-white transition-colors" />
          </button>
          {onCloseMobile && (
            <button
              onClick={onCloseMobile}
              className="md:hidden p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-[#212121] transition-colors"
            >
              <PanelLeftClose className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-zinc-500" />
          <input
            type="text"
            placeholder="Search chats..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-[#212121] border border-white/5 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-white/20 transition-colors"
          />
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-1 text-[11px] pt-0.5">
          <button
            onClick={() => setFilter("active")}
            className={`px-2.5 py-1 rounded-md transition-colors ${
              filter === "active"
                ? "bg-[#2f2f2f] text-white font-medium"
                : "text-zinc-400 hover:text-zinc-200 hover:bg-[#212121]"
            }`}
          >
            Active
          </button>
          <button
            onClick={() => setFilter("archived")}
            className={`px-2.5 py-1 rounded-md transition-colors ${
              filter === "archived"
                ? "bg-[#2f2f2f] text-white font-medium"
                : "text-zinc-400 hover:text-zinc-200 hover:bg-[#212121]"
            }`}
          >
            Archived
          </button>
          <button
            onClick={() => setFilter("all")}
            className={`px-2.5 py-1 rounded-md transition-colors ${
              filter === "all"
                ? "bg-[#2f2f2f] text-white font-medium"
                : "text-zinc-400 hover:text-zinc-200 hover:bg-[#212121]"
            }`}
          >
            All
          </button>
        </div>
      </div>

      {/* Sessions Scrollable List */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
        <SessionList
          sessions={filteredSessions}
          activeSessionId={activeSessionId}
          onRename={handleRename}
          onArchive={handleArchive}
          onDelete={handleDelete}
        />
      </div>

      {/* Bottom User & Navigation Area */}
      <div className="p-2 border-t border-white/10 bg-[#171717] flex flex-col gap-1 text-xs">
        <Link
          href="/settings/memory"
          className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[#212121] text-zinc-300 hover:text-white transition-colors"
        >
          <div className="w-5 h-5 rounded-md bg-purple-500/20 text-purple-400 flex items-center justify-center">
            <Brain className="w-3.5 h-3.5" />
          </div>
          <span className="font-medium">Saved Memories</span>
        </Link>
        <Link
          href="/settings/account"
          className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[#212121] text-zinc-300 hover:text-white transition-colors"
        >
          <div className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold text-[10px]">
            {userEmail ? userEmail[0].toUpperCase() : <User className="w-3.5 h-3.5" />}
          </div>
          <span className="truncate font-medium">{userEmail || "Account"}</span>
        </Link>
        <button
          onClick={handleLogout}
          className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[#212121] text-zinc-400 hover:text-red-400 transition-colors text-left"
        >
          <div className="w-5 h-5 rounded-md bg-zinc-800 flex items-center justify-center text-zinc-400">
            <LogOut className="w-3.5 h-3.5" />
          </div>
          <span>Log out</span>
        </button>
      </div>
    </aside>
  );
};
