"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LedgerProvider } from "@/hooks/use-ledger";

function isRecoveryLocation() {
  if (typeof window === "undefined") return false;
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return url.searchParams.get("recovery") === "1" ||
    url.searchParams.get("type") === "recovery" ||
    hash.get("type") === "recovery";
}

function AuthenticatedLedger({ children }: { children: ReactNode }) {
  return <LedgerProvider>{children}</LedgerProvider>;
}

export function LedgerGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const authOnly = pathname === "/login" || isRecoveryLocation();
  if (authOnly) return children;
  return <AuthenticatedLedger>{children}</AuthenticatedLedger>;
}
