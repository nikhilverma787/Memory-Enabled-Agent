"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { User, Shield, Database, LogOut } from "lucide-react";
import { Button } from "@/client/components/ui/Button";
import { Spinner } from "@/client/components/ui/Spinner";

export function AccountSettingsPageView() {
  const router = useRouter();
  const [user, setUser] = useState<{ id: string; email: string; display_name?: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    fetch("/api/v1/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user) {
          setUser(data.user);
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  const handleLogout = async () => {
    await fetch("/api/v1/auth/logout", { method: "POST" });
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
          Manage your personal profile and authentication settings.
        </p>
      </div>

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

        {/* System & Architecture Info */}
        <div className="rounded-2xl border border-white/10 bg-[#171717]/60 p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-300">
            <Database className="w-4 h-4 text-purple-400" />
            <span>Architecture & Data Storage</span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Your conversations and long-term memories are stored securely in PostgreSQL with strict ownership isolation. No another user can view or modify your data.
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
