"use client";

import React, { useEffect, useRef } from "react";
import { Sparkles, Maximize2, RotateCcw, X, Send } from "lucide-react";
import { useChatbot } from "../context/ChatbotContext";
import { MessageList } from "./MessageList";

export function FloatingChatbotWidget() {
  const {
    mode,
    messages,
    loading,
    open,
    close,
    setMode,
    sendMessage,
    reset,
  } = useChatbot();
  const inputRef = useRef<HTMLInputElement>(null);
  const isOpen = mode === "widget";

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  if (mode === "fullscreen") return null;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const v = inputRef.current?.value ?? "";
    if (inputRef.current) inputRef.current.value = "";
    sendMessage(v);
  };

  return (
    <>
      {/* FAB */}
      {!isOpen && (
        <button
          type="button"
          onClick={() => open("widget")}
          className="fixed bottom-6 right-6 z-50 flex h-12 items-center gap-2 rounded-full border border-zinc-200 bg-zinc-900 px-4 text-sm font-medium text-white shadow-lg transition hover:opacity-90 dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-900"
          aria-label="Ouvrir l'assistant IA"
        >
          <Sparkles className="h-4 w-4" />
          <span>Assistant IA</span>
        </button>
      )}

      {/* Panel */}
      {isOpen && (
        <div
          role="dialog"
          aria-label="Assistant RURALINK"
          className="fixed bottom-20 right-6 z-50 flex h-[500px] w-96 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
        >
          <header className="flex items-center justify-between gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-700">
            <div>
              <p className="text-sm font-semibold">Assistant RURALINK</p>
              <p className="text-xs text-zinc-500">Gemini 2.5 Flash</p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setMode("fullscreen")}
                className="rounded-full border border-zinc-200 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                title="Agrandir"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={reset}
                className="rounded-full border border-zinc-200 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                title="Réinitialiser"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={close}
                className="rounded-full border border-zinc-200 px-2.5 py-1 text-xs hover:bg-zinc-100 dark:border-zinc-600 dark:hover:bg-zinc-800"
                aria-label="Fermer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </header>

          <MessageList messages={messages} loading={loading} compact />

          <form
            onSubmit={onSubmit}
            className="flex gap-2 border-t border-zinc-200 p-3 dark:border-zinc-700"
          >
            <input
              ref={inputRef}
              type="text"
              maxLength={1500}
              placeholder="Posez votre question…"
              className="min-w-0 flex-1 rounded-full border-0 bg-zinc-100 px-4 py-2 text-sm outline-none ring-zinc-400 focus:ring-1 dark:bg-zinc-800"
              disabled={loading}
            />
            <button
              type="submit"
              disabled={loading}
              className="rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
