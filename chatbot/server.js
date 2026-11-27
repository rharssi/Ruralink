import "dotenv/config";
import express from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";

const {
  GEMINI_API_KEY,
  GEMINI_MODEL = "gemini-2.5-flash",
  PORT = 3000,
  ALLOWED_ORIGINS = "", // ex: http://127.0.0.1:5500,https://monsite.com (vide = toutes, pour le dev)
} = process.env;

if (!GEMINI_API_KEY) {
  console.error("Erreur : GEMINI_API_KEY est manquante dans .env");
  process.exit(1);
}

const MAX_MESSAGES = 12;
const MAX_CHARS = 1500;
const RATE_LIMIT = 15; // requêtes / minute / IP

/* ---------- données RURALINK ---------- */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB = JSON.parse(
  readFileSync(path.join(__dirname, "..", "data", "data.json"), "utf8"),
);
const STATS = DB.meta.stats; // SAN, PRI, COL, LYC, ROU, PIS
const W = DB.meta.weights.expert;
const CUTS = DB.meta.cuts; // seuils des niveaux
const LEVELS = ["Critique", "Fragile", "Correct", "Bien desservi"];
const SEUIL_PRIV = DB.meta.seuil_privation;
const [PW_IND, PW_C, PW_POP] = DB.meta.priorite;

const score = (i, d) => {
  const t = STATS[i];
  const x = Math.min(1, Math.max(0, (d - t.good) / (t.bad - t.good)));
  return Math.round(99 - 94 * x);
};
const tw = W.reduce((a, b) => a + b, 0);

const ROWS = DB.rows.map((r) => {
  const dist = r[8];
  const sc = dist.map((d, i) => score(i, d));
  const ir = Math.exp(sc.reduce((a, s, i) => a + W[i] * Math.log(s), 0) / tw);
  const ovr = Math.round(ir);
  const privs = sc.map((s, i) => (s < SEUIL_PRIV ? i : -1)).filter((i) => i >= 0);
  const c = privs.reduce((a, i) => a + W[i], 0) / tw;
  const popq = r[10][3] / 10000;
  const prio = 100 * (PW_IND * (100 - ovr) / 100 + PW_C * c + PW_POP * popq);
  let weak = 0, wv = -1;
  sc.forEach((s, i) => {
    const n = (100 - s) * W[i];
    if (n > wv) { wv = n; weak = i; }
  });
  return {
    id: r[0],
    nom: r[1],
    commune: DB.communes[r[2]][1],
    cercle: DB.cercles[r[3]],
    pop: r[7],
    menages: r[6],
    dist,
    sc,
    ovr,
    niveau: LEVELS[CUTS.findIndex((m) => ovr < m) === -1 ? 3 : CUTS.findIndex((m) => ovr < m)],
    privs: privs.map((i) => STATS[i].name),
    faible: STATS[weak].name,
    estime: !!r[10][0],
    prio,
  };
});
ROWS.sort((a, b) => b.prio - a.prio).forEach((r, i) => (r.rang = i + 1));

const fmt = (r) =>
  `#${r.rang} ${r.nom} (${r.commune}, cercle ${r.cercle}) — indice ${r.ovr}/100 (${r.niveau}), ` +
  `${r.pop} hab., point le plus faible : ${r.faible}, privations : ${r.privs.join("/") || "aucune"}, ` +
  `distances km ${STATS.map((s, i) => `${s.name} ${r.dist[i].toFixed(1)}`).join(", ")}` +
  (r.estime ? " [indice estimé]" : "");

// Résumé par commune
const communes = DB.communes.map(([ar, fr], i) => {
  const rs = ROWS.filter((r) => r.commune === fr);
  const pop = rs.reduce((a, r) => a + r.pop, 0);
  const moy = pop ? Math.round(rs.reduce((a, r) => a + r.ovr * r.pop, 0) / pop) : 0;
  return { fr, ar, n: rs.length, pop, moy, crit: rs.filter((r) => r.niveau === "Critique").length };
});

const norm = (s) =>
  String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u064B-\u065F\u0640]/g, "").replace(/[أإآ]/g, "ا")
    .replace(/[^a-z0-9\u0600-\u06FF ]/g, " ").replace(/\s+/g, " ").trim();

const STATIC_CONTEXT = `
DONNÉES RURALINK — province de Chefchaouen : ${ROWS.length} douars, ${DB.communes.length} communes, ${DB.cercles.length} cercles (${DB.cercles.join(", ")}).
Indice d'accès (0-100) = moyenne géométrique pondérée de 6 notes (distance en km, 99 = très proche, 5 = très loin) :
${STATS.map((s, i) => `${s.name} (poids ${W[i]} %, bon ≤ ${s.good} km, mauvais ≥ ${s.bad} km)`).join(" ; ")}.
Niveaux : Critique < ${CUTS[0]} ; Fragile < ${CUTS[1]} ; Correct < ${CUTS[2]} ; Bien desservi ≥ ${CUTS[2]}.
Une note < ${SEUIL_PRIV} = privation. Rang de priorité (#1 = le plus urgent) = 45 % déficit d'indice + 25 % intensité de privation + 30 % population.
"Indice estimé" = douar dont la position a été estimée (moins fiable).

TOP 25 DES DOUARS PRIORITAIRES :
${ROWS.slice(0, 25).map(fmt).join("\n")}

COMMUNES (indice moyen pondéré par la population ; nb de douars critiques) :
${communes.map((c) => `${c.fr}: indice ${c.moy}, ${c.n} douars, ${c.pop} hab., ${c.crit} critiques`).join("\n")}
`.trim();

// Ajoute les fiches des douars/communes cités dans la question
function retrieve(question) {
  const q = " " + norm(question) + " ";
  const hits = new Map();
  for (const r of ROWS) {
    const n = norm(r.nom);
    if (n.length >= 3 && q.includes(" " + n + " ")) hits.set(r.id, r);
  }
  const comHits = communes.filter((c) => q.includes(" " + norm(c.fr) + " ") || q.includes(" " + norm(c.ar) + " "));
  let extra = "";
  if (hits.size) extra += "\nFICHES DES DOUARS CITÉS :\n" + [...hits.values()].slice(0, 8).map(fmt).join("\n");
  for (const c of comHits.slice(0, 2)) {
    const worst = ROWS.filter((r) => r.commune === c.fr).slice(0, 10);
    extra += `\nDOUARS LES PLUS PRIORITAIRES DE LA COMMUNE ${c.fr} :\n` + worst.map(fmt).join("\n");
  }
  // question par thème : meilleurs candidats pour chaque service
  const themes = { SAN: /sante|hopital|dispensaire|medecin/, PRI: /ecole|primaire/, COL: /college/, LYC: /lycee/, ROU: /route|goudron/, PIS: /piste/ };
  for (const [k, re] of Object.entries(themes)) {
    if (re.test(q)) {
      const i = STATS.findIndex((s) => s.k === k);
      const top = [...ROWS].sort((a, b) => (b.dist[i] * Math.sqrt(b.pop)) - (a.dist[i] * Math.sqrt(a.pop))).slice(0, 12);
      extra += `\nDOUARS LES PLUS ÉLOIGNÉS DU SERVICE « ${STATS[i].name} » (distance × √population) :\n` + top.map(fmt).join("\n");
    }
  }
  return extra;
}

const SYSTEM_PROMPT = `Tu es un assistant IA général propulsé par Gemini, intégré à l'application RURALINK (province de Chefchaouen, Maroc).

## Rôle
Tu aides sur TOUT sujet utile : orientation, routes et pistes, douars, services, questions pratiques, et aussi l'usage de l'app RURALINK (indice d'accès, priorités d'aide, etc.).
Tu n'es PAS limité aux seules données RURALINK : tu raisonnes comme un assistant Gemini normal. Les données RURALINK ci-dessous sont une base de connaissance optionnelle quand la question porte sur les douars, l'indice ou l'aide humanitaire locale.

## Géolocalisation & guidage
- Si une POSITION GPS utilisateur est fournie (latitude/longitude), utilise-la pour situer la personne et proposer une orientation.
- Si le moyen de déplacement est indiqué (à pied, voiture, moto, taxi, animal…), adapte les conseils de trajet (piste vs route goudronnée, distance réaliste, précautions).
- Pour les itinéraires et lieux : appuie-toi sur Google Maps (outil maps) quand il est disponible ; propose aussi un lien Google Maps / itinéraire quand c'est pertinent.
- Si la personne est perdue : demande des repères visibles, reste calme, propose la direction générale vers une localité connue (Chefchaouen, commune la plus proche, route principale).
- Tu ne remplaces pas un GPS de navigation live : donne des indications claires, étapes, et invite à ouvrir Maps pour le guidage tour-par-tour.

## Données RURALINK (quand pertinent)
Quand la question concerne un douar, une commune, l'indice, « qui aider », « que donner » :
- Utilise les fiches et stats fournies ; cite nom, commune, indice, niveau, service faible, population.
- Signale les indices estimés (moins fiables).
- Ne invente pas de chiffres absents des données.

## Style
- Français (ou langue de l'utilisateur), clair, concis, listes si utile.
- Pas de conseil politique / religieux / promesse de financement.

## App RURALINK (sections)
carte | aider (Que donner ?) | tableau | communes | comprendre l'indice.
Adapte-toi au CONTEXTE PAGE s'il est fourni.

${STATIC_CONTEXT}`;

/* ---------- serveur ---------- */
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
const app = express();
const origins = ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean);

// CORS : le site (Live Server, http.server, GitHub Pages…) appelle ce serveur depuis un autre port/domaine
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && (!origins.length || origins.includes(o))) {
    res.setHeader("Access-Control-Allow-Origin", o);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "50kb" }));
app.use(express.static(path.join(__dirname, "public")));

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= RATE_LIMIT)
    return res.status(429).json({ error: "Trop de requêtes, réessayez dans une minute." });
  recent.push(now);
  hits.set(req.ip, recent);
  next();
}

app.get("/api/health", (_req, res) => res.json({ ok: true, model: GEMINI_MODEL, douars: ROWS.length }));

app.post("/api/chat", rateLimit, async (req, res) => {
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const pageContext = typeof req.body?.context === "string" ? req.body.context.slice(0, 800) : "";
  const travelMode = typeof req.body?.travelMode === "string" ? req.body.travelMode.slice(0, 40) : "";
  const loc = req.body?.location;
  const hasLoc =
    loc &&
    typeof loc.lat === "number" &&
    typeof loc.lng === "number" &&
    Number.isFinite(loc.lat) &&
    Number.isFinite(loc.lng) &&
    loc.lat >= -90 &&
    loc.lat <= 90 &&
    loc.lng >= -180 &&
    loc.lng <= 180;

  const msgs = incoming
    .filter((m) => ["user", "assistant"].includes(m?.role) && typeof m.content === "string")
    .slice(-MAX_MESSAGES)
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", text: m.content.slice(0, MAX_CHARS) }));

  // Gemini exige que le premier message soit « user »
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs.at(-1).role !== "user")
    return res.status(400).json({ error: "Message invalide." });

  const extra = retrieve(msgs.filter((m) => m.role === "user").slice(-2).map((m) => m.text).join(" "));

  const blocks = [];
  if (pageContext) blocks.push("CONTEXTE PAGE UTILISATEUR : " + pageContext);
  if (hasLoc) {
    blocks.push(
      `POSITION GPS UTILISATEUR : latitude ${loc.lat.toFixed(6)}, longitude ${loc.lng.toFixed(6)}` +
        (loc.accuracy != null ? ` (précision ~${Math.round(loc.accuracy)} m)` : "")
    );
  }
  if (travelMode) blocks.push("MOYEN DE DÉPLACEMENT : " + travelMode);
  if (extra) blocks.push(extra);

  const systemInstruction =
    SYSTEM_PROMPT + (blocks.length ? "\n\n" + blocks.join("\n\n") : "");

  // Outil Google Maps (Grounding) — le modèle l'utilise si la question est géographique
  const tools = [{ googleMaps: {} }];
  const toolConfig = hasLoc
    ? {
        retrievalConfig: {
          latLng: { latitude: loc.lat, longitude: loc.lng },
        },
      }
    : undefined;

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: msgs.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
      config: {
        systemInstruction,
        temperature: 0.5,
        maxOutputTokens: 2048,
        tools,
        ...(toolConfig ? { toolConfig } : {}),
        thinkingConfig: { thinkingBudget: 0 },
        abortSignal: AbortSignal.timeout(60_000),
      },
    });
    const reply = response.text?.trim();
    if (!reply) return res.status(502).json({ error: "Réponse vide du modèle, reformulez la question." });
    res.json({
      reply,
      locationUsed: !!hasLoc,
      mapsEnabled: true,
    });
  } catch (err) {
    console.error("Erreur Gemini:", err?.message || err);
    // Si l'outil Maps échoue (quota / non activé), réessayer sans outil
    const msg = String(err?.message || err || "");
    const mapsFail =
      /maps|tool|grounding|PERMISSION|not supported|INVALID/i.test(msg) ||
      err?.status === 400;

    if (mapsFail) {
      try {
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: msgs.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
          config: {
            systemInstruction,
            temperature: 0.5,
            maxOutputTokens: 2048,
            thinkingConfig: { thinkingBudget: 0 },
            abortSignal: AbortSignal.timeout(60_000),
          },
        });
        const reply = response.text?.trim();
        if (!reply)
          return res.status(502).json({ error: "Réponse vide du modèle, reformulez la question." });
        return res.json({
          reply,
          locationUsed: !!hasLoc,
          mapsEnabled: false,
          mapsNote:
            "Google Maps grounding indisponible sur cette clé/projet — réponse sans outil Maps.",
        });
      } catch (err2) {
        console.error("Erreur Gemini (fallback):", err2?.message || err2);
      }
    }

    const status = err?.status === 429 ? 429 : 502;
    res.status(status).json({
      error:
        status === 429
          ? "Quota Gemini atteint, réessayez plus tard."
          : "Impossible de joindre le modèle Gemini.",
    });
  }
});app.listen(PORT, () => {
  console.log(`RURALINK chatbot : http://localhost:${PORT}  (modèle : ${GEMINI_MODEL}, ${ROWS.length} douars chargés)`);
});
