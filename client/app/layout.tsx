import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Conversation AI",
  description: "Secure, memory-enabled conversational AI agent",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full dark" suppressHydrationWarning>
      <body
        className="h-full flex flex-col antialiased bg-[#212121] text-[#ececec]"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
