import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Supply Chain & Operations Copilot — Audit-First Triage",
  description:
    "Audit-first OPS triage, 3-way reconciliation, n8n/Excel/Power Query builder, B.Com study mode, and 2-minute executive briefs. Deterministic checks in code; human approval before action.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-stone-100 text-stone-900 antialiased">{children}</body>
    </html>
  );
}
