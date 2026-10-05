"use client";

import { Suspense } from "react";
import { AccountSettingsPageView } from "@/client/views/AccountSettingsPageView";
import { Spinner } from "@/client/components/ui/Spinner";

export default function AccountSettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#0d0d0d]">
          <Spinner size="lg" />
        </div>
      }
    >
      <AccountSettingsPageView />
    </Suspense>
  );
}
