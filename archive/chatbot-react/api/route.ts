/**
 * Exemple de route API Next.js (App Router) — alternative au serveur Express.
 * Placez ce fichier dans app/api/chat/route.ts de votre projet Next.js.
 *
 * Variables d'environnement :
 *   GEMINI_API_KEY=...
 *   GEMINI_MODEL=gemini-2.5-flash   (optionnel)
 */
import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const SYSTEM_PROMPT = `Tu es l'assistant de RURALINK, une application qui aide les donateurs à choisir quels douars de la province de Chefchaouen aider.
Réponds en français, de façon claire et factuelle. Utilise les données fournies dans le contexte.`;

export async function POST(req: NextRequest) {
  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY manquante" },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    const incoming = Array.isArray(body?.messages) ? body.messages : [];
    const pageContext =
      typeof body?.context === "string" ? body.context.slice(0, 300) : "";

    const msgs = incoming
      .filter(
        (m: { role?: string; content?: string }) =>
          ["user", "assistant"].includes(m?.role ?? "") &&
          typeof m.content === "string"
      )
      .slice(-12)
      .map((m: { role: string; content: string }) => ({
        role: m.role === "assistant" ? "model" : "user",
        text: m.content.slice(0, 1500),
      }));

    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    if (!msgs.length || msgs.at(-1)?.role !== "user") {
      return NextResponse.json({ error: "Message invalide." }, { status: 400 });
    }

    const system =
      SYSTEM_PROMPT +
      (pageContext ? `\n\nCONTEXTE PAGE UTILISATEUR : ${pageContext}` : "");

    const response = await ai.models.generateContent({
      model: MODEL,
      contents: msgs.map((m: { role: string; text: string }) => ({
        role: m.role,
        parts: [{ text: m.text }],
      })),
      config: {
        systemInstruction: system,
        temperature: 0.4,
        maxOutputTokens: 1500,
      },
    });

    const reply = response.text?.trim();
    if (!reply) {
      return NextResponse.json(
        { error: "Réponse vide du modèle." },
        { status: 502 }
      );
    }
    return NextResponse.json({ reply });
  } catch (err: unknown) {
    console.error("Gemini error:", err);
    const status =
      err && typeof err === "object" && "status" in err && (err as { status: number }).status === 429
        ? 429
        : 502;
    return NextResponse.json(
      {
        error:
          status === 429
            ? "Quota Gemini atteint."
            : "Impossible de joindre le modèle Gemini.",
      },
      { status }
    );
  }
}
