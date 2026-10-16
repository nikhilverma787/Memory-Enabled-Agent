"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Input } from "@/client/components/ui/Input";
import { Button } from "@/client/components/ui/Button";
import { apiClient } from "@/client/services/api-client";
import { Sparkles, CheckCircle } from "lucide-react";

export function ResetPasswordPageView() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("token");
    if (t) setToken(t);
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      await apiClient.resetPassword(email);
      setSubmitted(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmReset = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    setError(null);
    setIsLoading(true);

    try {
      await apiClient.confirmPasswordReset(token, newPassword);
      setResetDone(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to reset password");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[#171717]">
      <div className="w-full max-w-sm rounded-3xl bg-[#212121] border border-white/10 p-8 shadow-2xl space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-full bg-emerald-600/10 border border-emerald-500/20 text-emerald-400 mx-auto flex items-center justify-center shadow-sm">
            <Sparkles className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-semibold text-white">
            {token ? "Choose a new password" : "Reset password"}
          </h1>
          <p className="text-xs text-zinc-400">
            {token
              ? "Enter a new password for your account"
              : "Enter your email to receive password reset instructions"}
          </p>
        </div>

        {error && (
          <div className="bg-red-950/60 border border-red-800/80 rounded-xl p-3 text-xs text-red-300 text-center">
            {error}
          </div>
        )}

        {resetDone ? (
          <div className="space-y-4 text-center">
            <div className="w-10 h-10 rounded-full bg-emerald-950/60 border border-emerald-800 text-emerald-400 flex items-center justify-center mx-auto">
              <CheckCircle className="w-5 h-5" />
            </div>
            <p className="text-xs text-zinc-300">
              Your password has been updated. All previous sessions were invalidated.
            </p>
            <Link
              href="/login"
              className="block text-xs text-white hover:underline font-medium pt-2"
            >
              Sign in with new password
            </Link>
          </div>
        ) : token ? (
          <form onSubmit={handleConfirmReset} className="space-y-4">
            <Input
              label="New password"
              type="password"
              required
              minLength={8}
              placeholder="At least 8 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <Input
              label="Confirm password"
              type="password"
              required
              minLength={8}
              placeholder="Re-enter password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />

            <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
              Update password
            </Button>

            <div className="text-center pt-2">
              <Link href="/login" className="text-xs text-zinc-400 hover:text-white">
                Back to sign in
              </Link>
            </div>
          </form>
        ) : submitted ? (
          <div className="space-y-4 text-center">
            <div className="w-10 h-10 rounded-full bg-emerald-950/60 border border-emerald-800 text-emerald-400 flex items-center justify-center mx-auto">
              <CheckCircle className="w-5 h-5" />
            </div>
            <p className="text-xs text-zinc-300">
              If an account with that email exists, reset instructions have been sent.
            </p>
            <Link
              href="/login"
              className="block text-xs text-white hover:underline font-medium pt-2"
            >
              Return to sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Email address"
              type="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />

            <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
              Send reset instructions
            </Button>

            <div className="text-center pt-2">
              <Link href="/login" className="text-xs text-zinc-400 hover:text-white">
                Back to sign in
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
