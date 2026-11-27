"use client";

import React, { useEffect, useRef } from "react";
import {
  Sparkles,
  Minimize2,
  RotateCcw,
  X,
  Send,
} from "lucide-react";
import { useChatbot } from "../context/ChatbotContext";
import { MessageList } from "./MessageList";

const SUGGESTIONS = [
  "Quels sont les 5 douars prioritaires ?",
  "Comment fonctionne l'indice d'accès ?",
  "Quels douars manquent d'accès à l'eau ?",
  "Aide-moi à choisir une commune à soutenir",
];

export function FullPageChatbot() {
  const {
    mode,
    messages,
    loading,
    pageContext,
    close,
    setMode,
    sendMessage,
    reset,
  } = useChatbot();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === "fullscreen") inputRef.current?.focus();
  }, [mode]);

  if (mode !== "fullscreen") return null;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const v = inputRef.current?.value ?? "";
    if (inputRef.current) inputRef.current.value = "";
    sendMessage(v);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Assistant IA — plein écran"
      className="fixed inset-0 z-[60] flex flex-col bg-white dark:bg-zinc-950"
    >
      <div className="mx-auto flex h-full w-full max-w-6xl flex-1 min-h-0">
        {/* Sidebar */}
        <aside className="hidden w-64 flex-shrink-0 flex-col border-r border-zinc-200 p-4 dark:border-zinc-800 md:flex">
          <div className="mb-4 flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-5 w-5" />
            Assistant IA
          </div>
          <p className="mb-2 text-xs uppercase tracking-wide text-zinc-500">
            Suggestions
          </p>
          <div className="flex flex-1 flex-col gap-2 overflow-y-auto">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => sendMessage(s)}
                className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-left text-sm leading-snug hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
              >
                {s}
              </button>
            ))}
          </div>
          <div className="mt-auto flex flex-col gap-2 pt-4">
            <button
              type="button"
              onClick={reset}
              className="flex items-center gap-2 rounded-full border border-zinc-200 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Réinitialiser
            </button>
            <button
              type="button"
              onClick={() => setMode("widget")}
              className="flex items-center gap-2 rounded-full border border-zinc-200 px-3 py-1.5 text-xs hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              <Minimize2 className="h-3.5 w-3.5" />
              Réduire en widget
            </button>
          </div>
        </aside>

        {/* Main */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
            <div>
              <p className="text-sm font-semibold">Conversation</p>
              {pageContext && (
                <p className="text-xs text-zinc-500">{pageContext}</p>
              )}
            </div>
            <button
              type="button"
              onClick={close}
              className="rounded-full border border-zinc-200 p-1.5 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              aria-label="Fermer"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <MessageList messages={messages} loading={loading} />

          <form
            onSubmit={onSubmit}
            className="mx-auto flex w-full max-w-3xl gap-2 border-t border-zinc-200 p-4 dark:border-zinc-800"
          >
            <input
              ref={inputRef}
              type="text"
              maxLength={1500}
              placeholder="Posez votre question sur les douars, l'indice, les priorités…"
              className="min-w-0 flex-1 rounded-full border-0 bg-zinc-100 px-5 py-2.5 text-sm outline-none ring-zinc-400 focus:ring-1 dark:bg-zinc-800"
              disabled={loading}
            />
            <button
              type="submit"
              disabled={loading}
              className="rounded-full bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
