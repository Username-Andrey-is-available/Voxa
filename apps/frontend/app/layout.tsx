import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Voxa",
  description: "Desktop-first lightweight community chat with calls"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
