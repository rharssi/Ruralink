"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ChatMode = "closed" | "widget" | "fullscreen";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  content: string;
}

interface ChatbotContextValue {
  mode: ChatMode;
  messages: ChatMessage[];
  loading: boolean;
  pageContext: string;
  open: (mode?: ChatMode) => void;
  close: () => void;
  setMode: (mode: ChatMode) => void;
  setPageContext: (ctx: string) => void;
  sendMessage: (text: string) => Promise<void>;
  reset: () => void;
}

const ChatbotContext = createContext<ChatbotContextValue | null>(null);

const GREETING =
  "Bonjour ! Je réponds à partir des données de RURALINK (792 douars, 27 communes). Demandez-moi quels douars aider, avec quel type d'aide, ou comment lire l'indice.";

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

interface ProviderProps {
  children: ReactNode;
  /** URL de base de l'API (ex. http://localhost:3000) */
  apiBase?: string;
}

export function ChatbotProvider({
  children,
  apiBase = typeof window !== "undefined"
    ? (window as unknown as { RURALINK_CHAT_URL?: string }).RURALINK_CHAT_URL ||
      (["localhost", "127.0.0.1"].includes(window.location.hostname)
        ? "http://localhost:3000"
        : "")
    : "",
}: ProviderProps) {
  const [mode, setModeState] = useState<ChatMode>("closed");
  const [messages, setMessages] = useState<ChatMessage[]>([
    { id: uid(), role: "assistant", content: GREETING },
  ]);
  const [loading, setLoading] = useState(false);
  const [pageContext, setPageContext] = useState("");

  const setMode = useCallback((m: ChatMode) => setModeState(m), []);
  const open = useCallback(
    (m: ChatMode = "widget") => setModeState(m === "closed" ? "widget" : m),
    []
  );
  const close = useCallback(() => setModeState("closed"), []);

  const reset = useCallback(() => {
    setMessages([{ id: uid(), role: "assistant", content: GREETING }]);
    setLoading(false);
  }, []);

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;

      const userMsg: ChatMessage = {
        id: uid(),
        role: "user",
        content: trimmed,
      };
      setMessages((prev) => [...prev, userMsg]);
      setLoading(true);

      const history = [...messages, userMsg]
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content }));

      try {
        const res = await fetch(`${apiBase.replace(/\/$/, "")}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: history,
            context: pageContext,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: "assistant",
            content: data.reply || "…",
          },
        ]);
      } catch (err) {
        const msg =
          err instanceof TypeError
            ? "Serveur de l'assistant injoignable. Vérifiez que le backend tourne (port 3000)."
            : err instanceof Error
              ? err.message
              : "Erreur inconnue";
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: "error", content: msg },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [apiBase, loading, messages, pageContext]
  );

  const value = useMemo(
    () => ({
      mode,
      messages,
      loading,
      pageContext,
      open,
      close,
      setMode,
      setPageContext,
      sendMessage,
      reset,
    }),
    [
      mode,
      messages,
      loading,
      pageContext,
      open,
      close,
      setMode,
      sendMessage,
      reset,
    ]
  );

  return (
    <ChatbotContext.Provider value={value}>{children}</ChatbotContext.Provider>
  );
}

export function useChatbot() {
  const ctx = useContext(ChatbotContext);
  if (!ctx)
    throw new Error("useChatbot must be used within <ChatbotProvider>");
  return ctx;
}
