"use client";

import React, { useEffect, useRef } from "react";
import type { ChatMessage } from "../context/ChatbotContext";

/** Rendu Markdown minimal (listes, gras, code, titres) */
function renderMarkdown(text: string): string {
  if (!text) return "";
  let html = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  html = html.replace(
    /```(\w*)\n?([\s\S]*?)```/g,
    (_m, _lang, code) =>
      `<pre class="overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-700 dark:bg-zinc-900"><code>${code.trim()}</code></pre>`
  );
  html = html.replace(/`([^`]+)`/g, "<code class=\"rounded bg-zinc-100 px-1 text-[0.88em] dark:bg-zinc-800\">$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  html = html.replace(/^### (.+)$/gm, "<h4 class=\"mt-2 mb-1 font-semibold\">$1</h4>");
  html = html.replace(/^## (.+)$/gm, "<h3 class=\"mt-2 mb-1 font-semibold\">$1</h3>");
  html = html.replace(/^(?:- |\* )(.+)$/gm, "<li>$1</li>");
  html = html.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul class="my-1 list-disc pl-5">${m}</ul>`);
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener" class="underline">$1</a>'
  );
  return html
    .split(/\n{2,}/)
    .map((p) => {
      p = p.trim();
      if (!p) return "";
      if (p.startsWith("<ul") || p.startsWith("<pre") || p.startsWith("<h")) return p;
      return `<p class="mb-2 last:mb-0">${p.replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

interface Props {
  messages: ChatMessage[];
  loading: boolean;
  compact?: boolean;
}

export function MessageList({ messages, loading, compact }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  return (
    <div
      className={`flex-1 overflow-y-auto ${
        compact ? "space-y-2.5 p-3.5" : "space-y-3 p-5"
      }`}
      aria-live="polite"
    >
      {messages.map((m) => (
        <div
          key={m.id}
          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-relaxed ${
            m.role === "user"
              ? "ml-auto rounded-br-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
              : m.role === "error"
                ? "mx-auto rounded-xl bg-red-50 text-red-800 text-sm dark:bg-red-950 dark:text-red-200"
                : "rounded-bl-md bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
          }`}
        >
          {m.role === "user" ? (
            m.content
          ) : (
            <div
              dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }}
            />
          )}
        </div>
      ))}
      {loading && (
        <div className="flex max-w-[85%] items-center gap-1.5 rounded-2xl rounded-bl-md bg-zinc-100 px-4 py-3 dark:bg-zinc-800">
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-400 [animation-delay:0ms]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-400 [animation-delay:150ms]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-400 [animation-delay:300ms]" />
        </div>
      )}
      <div ref={bottomRef} />
    </div>
  );
}
