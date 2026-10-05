"use client";

import { useState, useEffect, useCallback, type FC, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SessionSidebar } from "./SessionSidebar";
import type { Session } from "@/lib/db/queries/sessions";
import { apiClient } from "@/client/services/api-client";
import { Menu } from "lucide-react";

export interface ChatLayoutProps {
  children: ReactNode;
  activeSessionId?: string;
}

export const ChatLayout: FC<ChatLayoutProps> = ({ children, activeSessionId }) => {
  const pathname = usePathname();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [userEmail, setUserEmail] = useState<string>("");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const fetchUserAndSessions = useCallback(async () => {
    try {
      const [userData, sessionsData] = await Promise.all([
        apiClient.getMe().catch(() => null),
        apiClient.listSessions().catch(() => null),
      ]);

      if (userData?.user) {
        setUserEmail(userData.user.email || "");
      }

      if (sessionsData?.sessions) {
        setSessions(sessionsData.sessions as unknown as Session[]);
      }
    } catch (err) {
      console.error("Failed to load layout data:", err);
    }
  }, []);

  useEffect(() => {
    fetchUserAndSessions();
    setIsMobileSidebarOpen(false);
  }, [fetchUserAndSessions, pathname]);

  return (
    <div className="flex h-screen w-full bg-[#212121] text-[#ececec] overflow-hidden">
      {/* Desktop Sidebar */}
      <div className="hidden md:block shrink-0 h-full">
        <SessionSidebar
          sessions={sessions}
          activeSessionId={activeSessionId}
          userEmail={userEmail}
          onRefreshSessions={fetchUserAndSessions}
        />
      </div>

      {/* Mobile Sidebar Overlay */}
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
          <div className="relative z-50 flex-1 max-w-[280px] w-full h-full shadow-2xl">
            <SessionSidebar
              sessions={sessions}
              activeSessionId={activeSessionId}
              userEmail={userEmail}
              onRefreshSessions={fetchUserAndSessions}
              onCloseMobile={() => setIsMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden bg-[#212121]">
        {/* Mobile Header Toggle */}
        <div className="md:hidden flex items-center justify-between px-4 py-3 border-b border-white/10 bg-[#171717]">
          <button
            onClick={() => setIsMobileSidebarOpen(true)}
            className="p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-zinc-800 transition-colors"
            aria-label="Open sidebar"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="text-sm font-semibold text-zinc-200">Conversation AI</span>
          <div className="w-5" />
        </div>

        <main className="flex-1 overflow-hidden flex flex-col">{children}</main>
      </div>
    </div>
  );
};
