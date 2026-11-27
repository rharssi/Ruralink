"use client";

import React from "react";
import { Sparkles } from "lucide-react";
import { useChatbot } from "../context/ChatbotContext";

/** Bouton à placer dans la Navbar pour ouvrir le mode plein écran */
export function ChatbotHeaderButton({ className = "" }: { className?: string }) {
  const { open } = useChatbot();
  return (
    <button
      type="button"
      onClick={() => open("fullscreen")}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition hover:bg-zinc-100 dark:hover:bg-zinc-800 ${className}`}
      aria-label="Ouvrir l'assistant IA"
    >
      <Sparkles className="h-4 w-4" />
      <span>Assistant IA</span>
    </button>
  );
}
