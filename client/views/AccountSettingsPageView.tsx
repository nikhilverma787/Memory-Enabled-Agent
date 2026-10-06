"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { User, Shield, Database, LogOut, Mail, CheckCircle2 } from "lucide-react";
import { Button } from "@/client/components/ui/Button";
import { Spinner } from "@/client/components/ui/Spinner";
import { apiClient } from "@/client/services/api-client";

export function AccountSettingsPageView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [user, setUser] = useState<{ id: string; email: string; display_name?: string } | null>(
    null
  );
  const [gmailStatus, setGmailStatus] = useState<{
    connected: boolean;
    email?: string;
    scopes?: string[];
  } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);
  const [isDisconnectingGmail, setIsDisconnectingGmail] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const fetchGmailStatus = async () => {
    try {
      const data = await apiClient.getGmailStatus();
      setGmailStatus(data as { connected: boolean; email?: string; scopes?: string[] });
    } catch (err) {
      console.error("Failed to load Gmail integration status:", err);
    }
  };

  useEffect(() => {
    Promise.all([
      apiClient
        .getMe()
        .then((data) => {
          if (data?.user) {
            setUser(data.user as { id: string; email: string; display_name?: string });
          }
        })
        .catch(() => null),
      fetchGmailStatus(),
    ]).finally(() => setIsLoading(false));

    if (searchParams.get("gmail_connected") === "true") {
      setStatusMessage("Gmail account successfully connected!");
      setTimeout(() => setStatusMessage(null), 5000);
    }
  }, [searchParams]);

  const handleConnectGmail = async () => {
    try {
      setIsConnectingGmail(true);
      const data = (await apiClient.request<{ url: string }>("/integrations/gmail/connect")) as {
        url?: string;
        authorizationUrl?: string;
      };
      const targetUrl = data?.url || data?.authorizationUrl;
      if (targetUrl) {
        window.location.href = targetUrl;
      }
    } catch (err) {
      console.error(err);
      setStatusMessage("Failed to initiate Google OAuth.");
    } finally {
      setIsConnectingGmail(false);
    }
  };

  const handleDisconnectGmail = async () => {
    try {
      setIsDisconnectingGmail(true);
      await apiClient.disconnectGmail();
      setGmailStatus({ connected: false });
      setStatusMessage("Gmail integration disconnected.");
      setTimeout(() => setStatusMessage(null), 4000);
    } catch (err) {
      console.error(err);
    } finally {
      setIsDisconnectingGmail(false);
    }
  };

  const handleLogout = async () => {
    await apiClient.logout();
    router.push("/login");
  };

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-6">
      <div className="border-b border-white/10 pb-4">
        <h1 className="text-xl font-semibold text-white">Account Settings</h1>
        <p className="text-xs text-zinc-400 mt-1">
          Manage your personal profile, OAuth integrations, and authentication settings.
        </p>
      </div>

      {statusMessage && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{statusMessage}</span>
        </div>
      )}

      <div className="space-y-4">
        {/* Profile Card */}
        <div className="rounded-2xl border border-white/10 bg-[#171717] p-5 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-emerald-600/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center font-bold text-lg">
              {user?.email ? user.email[0].toUpperCase() : <User className="w-6 h-6" />}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                {user?.display_name || user?.email?.split("@")[0] || "User"}
              </h2>
              <p className="text-xs text-zinc-400">{user?.email}</p>
            </div>
          </div>

          <div className="pt-3 border-t border-white/5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <span className="text-zinc-500 block">User Identifier</span>
              <span className="font-mono text-zinc-300 select-all">{user?.id}</span>
            </div>
            <div>
              <span className="text-zinc-500 block">Security Status</span>
              <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                <Shield className="w-3.5 h-3.5" />
                Session Authenticated
              </span>
            </div>
          </div>
        </div>

        {/* Gmail MCP Integration Card */}
        <div className="rounded-2xl border border-white/10 bg-[#171717] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/10 text-red-400 border border-red-500/20 flex items-center justify-center">
                <Mail className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">Gmail MCP Integration</h3>
                <p className="text-xs text-zinc-400">
                  Allow your AI agent to search, read, and draft emails on your behalf.
                </p>
              </div>
            </div>

            {gmailStatus?.connected ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-950/60 text-emerald-400 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                Connected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-zinc-800 text-zinc-400 border border-white/10">
                <span className="w-1.5 h-1.5 rounded-full bg-zinc-500" />
                Not Connected
              </span>
            )}
          </div>

          <div className="pt-3 border-t border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            {gmailStatus?.connected ? (
              <>
                <div>
                  <span className="text-zinc-500 block">Connected Gmail Account</span>
                  <span className="text-zinc-200 font-mono">{gmailStatus.email || "Active"}</span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleDisconnectGmail}
                  disabled={isDisconnectingGmail}
                  className="text-xs text-red-400 hover:text-red-300 border-red-500/20"
                >
                  {isDisconnectingGmail ? "Disconnecting..." : "Disconnect Gmail"}
                </Button>
              </>
            ) : (
              <>
                <p className="text-zinc-400">
                  Connect your Google account to enable email search and agentic drafting.
                </p>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleConnectGmail}
                  disabled={isConnectingGmail}
                  className="gap-2 shrink-0 bg-red-600 hover:bg-red-500 border-red-500 text-white"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>{isConnectingGmail ? "Connecting..." : "Connect Gmail"}</span>
                </Button>
              </>
            )}
          </div>
        </div>

        {/* System & Architecture Info */}
        <div className="rounded-2xl border border-white/10 bg-[#171717]/60 p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-300">
            <Database className="w-4 h-4 text-purple-400" />
            <span>Architecture & Data Storage</span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Your conversations, Gmail tokens, and long-term memories are stored securely in
            PostgreSQL with AES-256-GCM encryption and strict ownership isolation. No other user can
            view or modify your data.
          </p>
        </div>

        {/* Actions */}
        <div className="pt-4 flex justify-end">
          <Button variant="danger" size="sm" onClick={handleLogout} className="gap-2">
            <LogOut className="w-4 h-4" />
            <span>Log out</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
