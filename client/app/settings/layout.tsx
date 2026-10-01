"use client";

import type { ReactNode } from "react";
import { ChatLayout } from "@/client/components/chat/ChatLayout";

export default function SettingsAppLayout({ children }: { children: ReactNode }) {
  return <ChatLayout>{children}</ChatLayout>;
}
