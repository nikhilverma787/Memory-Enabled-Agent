"use client";

import type { ReactNode } from "react";
import { ChatLayout } from "@/client/components/chat/ChatLayout";

export default function ChatAppLayout({ children }: { children: ReactNode }) {
  return <ChatLayout>{children}</ChatLayout>;
}
