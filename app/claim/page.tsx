"use client";

import SiteHeader from "@/components/SiteHeader";
import ClaimFlow from "./ClaimFlow";
import { CLAIM_ENABLED, HIGHLIGHT_MINT_URL } from "@/constants";

export default function ClaimPage() {
  return (
    <main className="min-h-screen px-4 pt-4 pb-10 sm:px-6 lg:px-8 max-w-lg mx-auto">
      <SiteHeader />
      {CLAIM_ENABLED ? (
        <ClaimFlow />
      ) : (
        <a
          href={HIGHLIGHT_MINT_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block text-body text-white/90 underline underline-offset-4 hover:text-white transition-colors rounded"
        >
          get a sleeve on Highlight →
        </a>
      )}
    </main>
  );
}
