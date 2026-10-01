import { ChatWindow } from "@/client/components/chat/ChatWindow";

interface ChatSessionPageProps {
  params: Promise<{ sessionId: string }>;
}

export default async function ChatSessionPage({ params }: ChatSessionPageProps) {
  const { sessionId } = await params;

  return <ChatWindow sessionId={sessionId} />;
}
