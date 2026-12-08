import dotenv from "dotenv";
import express from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import { installerAuth } from "./auth.js";
import { ouvrirBase } from "./db.js";
import { comptesDemo } from "./demo.js";
import { createHash, timingSafeEqual } from "node:crypto";

const __dir0 = path.dirname(fileURLToPath(import.meta.url));
// le fichier .env est à la racine du projet (à côté de index.html)
dotenv.config({ path: path.join(__dir0, "..", ".env") });

const {
  GEMINI_API_KEY,
  GEMINI_MODEL = "gemini-2.5-flash",
  GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite", // modèle de secours si le principal est surchargé (503)
  GEMINI_THINKING = "", // Gemini 3 uniquement : minimal | low | medium | high (vide = réglage par défaut du modèle)
  GEMINI_TIMEOUT_MS = "90000",
  PORT = 3000,
  ALLOWED_ORIGINS = "", // ex: http://127.0.0.1:5500,https://monsite.com (vide = toutes, pour le dev)
  DB_FILE = "", // fichier SQLite (vide = database/ruralink.db)
  GOOGLE_ROUTES_KEY = "", // clé SERVEUR avec la Routes API activée (vide = distances à vol d'oiseau seulement)
} = process.env;

if (!GEMINI_API_KEY) {
  console.warn(
    "\n*** GEMINI_API_KEY manquante : le site fonctionne, mais l'assistant IA est désactivé.\n" +
      "*** Ouvrez le fichier .env (racine du projet), collez votre clé (https://aistudio.google.com/apikey) puis relancez.\n",
  );
}

const MAX_MESSAGES = 12;
const MAX_CHARS = 1500;
const RATE_LIMIT = 15; // requêtes / minute / IP

/* ---------- données RURALINK ----------
   Les douars et l'indice viennent du fichier data/data.json (calculé par pipeline/build_data.py). */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_DONNEES = "fichier data/data.json";
const DB = JSON.parse(readFileSync(path.join(__dirname, "..", "data", "data.json"), "utf8"));

/* ---------- base SQLite : comptes, besoins déclarés, interventions ---------- */
const idsDouars = new Set(DB.rows.map((r) => String(r[0])));
const bdd = await ouvrirBase({
  fichier: DB_FILE ? path.resolve(DB_FILE) : "",
  douars: [...idsDouars],
});
if (bdd) console.log(`Base SQLite : ${path.relative(process.cwd(), bdd.chemin) || bdd.chemin} (${bdd.moteur})`);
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
  const privs = sc
    .map((s, i) => (s < SEUIL_PRIV ? i : -1))
    .filter((i) => i >= 0);
  const c = privs.reduce((a, i) => a + W[i], 0) / tw;
  const popq = r[10][3] / 10000;
  const prio = 100 * ((PW_IND * (100 - ovr)) / 100 + PW_C * c + PW_POP * popq);
  let weak = 0,
    wv = -1;
  sc.forEach((s, i) => {
    const n = (100 - s) * W[i];
    if (n > wv) {
      wv = n;
      weak = i;
    }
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
    niveau:
      LEVELS[
        CUTS.findIndex((m) => ovr < m) === -1
          ? 3
          : CUTS.findIndex((m) => ovr < m)
      ],
    privs: privs.map((i) => STATS[i].name),
    faible: STATS[weak].name,
    estime: !!r[10][0],
    lat: r[9]?.[0],
    lon: r[9]?.[1],
    gpsExact: !!r[9]?.[2],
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
  const moy = pop
    ? Math.round(rs.reduce((a, r) => a + r.ovr * r.pop, 0) / pop)
    : 0;
  return {
    fr,
    ar,
    n: rs.length,
    pop,
    moy,
    crit: rs.filter((r) => r.niveau === "Critique").length,
  };
});

const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/[^a-z0-9\u0600-\u06FF ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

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
  const comHits = communes.filter(
    (c) =>
      q.includes(" " + norm(c.fr) + " ") || q.includes(" " + norm(c.ar) + " "),
  );
  let extra = "";
  if (hits.size)
    extra +=
      "\nFICHES DES DOUARS CITÉS :\n" +
      [...hits.values()].slice(0, 8).map(fmt).join("\n");
  for (const c of comHits.slice(0, 2)) {
    const worst = ROWS.filter((r) => r.commune === c.fr).slice(0, 10);
    extra +=
      `\nDOUARS LES PLUS PRIORITAIRES DE LA COMMUNE ${c.fr} :\n` +
      worst.map(fmt).join("\n");
  }
  // question par thème : meilleurs candidats pour chaque service
  const themes = {
    SAN: /sante|hopital|dispensaire|medecin/,
    PRI: /ecole|primaire/,
    COL: /college/,
    LYC: /lycee/,
    ROU: /route|goudron/,
    PIS: /piste/,
  };
  for (const [k, re] of Object.entries(themes)) {
    if (re.test(q)) {
      const i = STATS.findIndex((s) => s.k === k);
      const top = [...ROWS]
        .sort(
          (a, b) => b.dist[i] * Math.sqrt(b.pop) - a.dist[i] * Math.sqrt(a.pop),
        )
        .slice(0, 12);
      extra +=
        `\nDOUARS LES PLUS ÉLOIGNÉS DU SERVICE « ${STATS[i].name} » (distance × √population) :\n` +
        top.map(fmt).join("\n");
    }
  }
  return extra;
}

/* ---------- guidage depuis la position GPS (calculé ici, pas par le modèle) ---------- */
const VILLE = {
  nom: "Ville de Chefchaouen",
  lat: DB.geo?.city?.[0] ?? 35.1688,
  lon: DB.geo?.city?.[1] ?? -5.2636,
};
const rad = (x) => (x * Math.PI) / 180;
function distKm(a1, o1, a2, o2) {
  const h =
    Math.sin(rad(a2 - a1) / 2) ** 2 +
    Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(rad(o2 - o1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
function direction(a1, o1, a2, o2) {
  const y = Math.sin(rad(o2 - o1)) * Math.cos(rad(a2));
  const x =
    Math.cos(rad(a1)) * Math.sin(rad(a2)) -
    Math.sin(rad(a1)) * Math.cos(rad(a2)) * Math.cos(rad(o2 - o1));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return [
    "au nord",
    "au nord-est",
    "à l'est",
    "au sud-est",
    "au sud",
    "au sud-ouest",
    "à l'ouest",
    "au nord-ouest",
  ][Math.round(deg / 45) % 8];
}
const MODE_GMAPS = {
  voiture: "driving",
  taxi: "driving",
  moto: "driving",
  pied: "walking",
  autre: "driving",
};
function lienItineraire(loc, dest, mode) {
  const o = `${loc.lat.toFixed(6)},${loc.lng.toFixed(6)}`;
  const d =
    dest.lat != null && dest.exact !== false
      ? `${dest.lat},${dest.lon}`
      : encodeURIComponent(`${dest.nom} ${dest.commune || ""} Chefchaouen`);
  return `https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${d}&travelmode=${MODE_GMAPS[mode] || "driving"}`;
}
/* Trajet réel par la route : Google Routes API (computeRoutes), appelée par le serveur.
   La clé reste sur le serveur ; Gemini reçoit seulement le résultat (distance, durée, étapes). */
const MODE_ROUTES = {
  voiture: "DRIVE",
  taxi: "DRIVE",
  moto: "TWO_WHEELER",
  pied: "WALK",
  autre: "DRIVE",
};
const cacheRoutes = new Map();
async function trajetRoute(loc, dest, mode) {
  if (!GOOGLE_ROUTES_KEY || dest.lat == null || dest.exact === false)
    return null;
  const travelMode = MODE_ROUTES[mode] || "DRIVE";
  const cle = [
    loc.lat.toFixed(3),
    loc.lng.toFixed(3),
    dest.lat,
    dest.lon,
    travelMode,
  ].join("|");
  const c = cacheRoutes.get(cle);
  if (c && Date.now() - c.t < 10 * 60_000) return c.v;
  const appel = async (tm) => {
    const r = await fetch(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": GOOGLE_ROUTES_KEY,
          "X-Goog-FieldMask":
            "routes.distanceMeters,routes.duration,routes.legs.steps.distanceMeters,routes.legs.steps.navigationInstruction",
        },
        body: JSON.stringify({
          origin: {
            location: { latLng: { latitude: loc.lat, longitude: loc.lng } },
          },
          destination: {
            location: { latLng: { latitude: dest.lat, longitude: dest.lon } },
          },
          travelMode: tm,
          languageCode: "fr",
          units: "METRIC",
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message || "HTTP " + r.status);
    return j.routes?.[0] || null;
  };
  let route = null,
    modeUtilise = travelMode;
  try {
    route = await appel(travelMode);
    if (!route && travelMode === "TWO_WHEELER") {
      modeUtilise = "DRIVE";
      route = await appel("DRIVE");
    } // moto non couverte ici
  } catch (e) {
    console.warn("Routes API :", e.message);
    if (travelMode === "TWO_WHEELER") {
      try {
        modeUtilise = "DRIVE";
        route = await appel("DRIVE");
      } catch {
        route = null;
      }
    }
  }
  let v = null;
  if (route) {
    const etapes = (route.legs?.[0]?.steps || [])
      .map(
        (st) =>
          st.navigationInstruction?.instructions &&
          `${st.navigationInstruction.instructions} (${((st.distanceMeters || 0) / 1000).toFixed(1)} km)`,
      )
      .filter(Boolean);
    const min = Math.round(parseInt(route.duration || "0", 10) / 60);
    v = {
      km: (route.distanceMeters || 0) / 1000,
      duree:
        min >= 60
          ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`
          : `${min} min`,
      mode: { DRIVE: "voiture", TWO_WHEELER: "deux-roues", WALK: "à pied" }[
        modeUtilise
      ],
      etapes,
    };
  }
  cacheRoutes.set(cle, { t: Date.now(), v });
  return v;
}

function douarsCites(question) {
  const q = " " + norm(question) + " ";
  return ROWS.filter((r) => {
    const n = norm(r.nom);
    return n.length >= 3 && q.includes(" " + n + " ");
  }).slice(0, 5);
}
async function guidage(question, loc, mode) {
  const ligne = (nom, dest) => {
    const km = distKm(loc.lat, loc.lng, dest.lat, dest.lon);
    return (
      `- ${nom} : ${km.toFixed(1)} km à vol d'oiseau, ${direction(loc.lat, loc.lng, dest.lat, dest.lon)}` +
      (dest.exact === false ? " (position approximative du douar)" : "") +
      ` — itinéraire : ${lienItineraire(loc, dest, mode)}`
    );
  };
  // Destinations principales : la ville + les douars cités (au plus 3) => trajet réel par la route
  const cites = douarsCites(question).slice(0, 3);
  const dests = [
    { titre: VILLE.nom, d: { ...VILLE, exact: true } },
    ...cites.map((r) => ({
      titre: `Douar ${r.nom} (${r.commune})`,
      d: {
        nom: r.nom,
        commune: r.commune,
        lat: r.lat,
        lon: r.lon,
        exact: r.gpsExact,
      },
    })),
  ];
  const trajets = await Promise.all(
    dests.map(({ d }) => trajetRoute(loc, d, mode)),
  );
  const out = [
    "GUIDAGE (calculé par le serveur depuis le GPS de l'utilisateur) :",
  ];
  dests.forEach(({ titre, d }, i) => {
    out.push(ligne(titre, d));
    const t = trajets[i];
    if (t) {
      out.push(
        `  TRAJET RÉEL (Google Routes, ${t.mode}) : ${t.km.toFixed(1)} km par la route, environ ${t.duree}`,
      );
      if (t.etapes.length)
        out.push(
          "  Étapes : " +
            t.etapes
              .slice(0, 15)
              .map((e, k) => `${k + 1}. ${e}`)
              .join(" | "),
        );
    }
  });
  const proches = ROWS.filter((r) => r.gpsExact && r.lat != null)
    .map((r) => ({ r, km: distKm(loc.lat, loc.lng, r.lat, r.lon) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 5);
  if (proches.length) {
    out.push("DOUARS LES PLUS PROCHES DE L'UTILISATEUR :");
    for (const { r } of proches)
      out.push(
        ligne(`Douar ${r.nom} (${r.commune}, indice ${r.ovr}/100)`, {
          nom: r.nom,
          lat: r.lat,
          lon: r.lon,
          exact: true,
        }),
      );
  }
  return out.join("\n");
}

const SYSTEM_PROMPT = `Tu es un assistant IA général propulsé par Gemini, intégré à l'application RURALINK (province de Chefchaouen, Maroc).

## Rôle
Tu aides sur TOUT sujet utile : orientation, routes et pistes, douars, services, questions pratiques, et aussi l'usage de l'app RURALINK (indice d'accès, priorités d'aide, etc.).
Tu n'es PAS limité aux seules données RURALINK : tu raisonnes comme un assistant Gemini normal. Les données RURALINK ci-dessous sont une base de connaissance optionnelle quand la question porte sur les douars, l'indice ou l'aide humanitaire locale.

## Géolocalisation & guidage
- Si une POSITION GPS utilisateur est fournie (latitude/longitude), utilise-la pour situer la personne et proposer une orientation.
- Si le moyen de déplacement est indiqué (à pied, voiture, moto, taxi, animal…), adapte les conseils de trajet (piste vs route goudronnée, distance réaliste, précautions).
- Pour guider vers un lieu : utilise UNIQUEMENT les données du bloc « GUIDAGE ». S'il contient un « TRAJET RÉEL », donne la distance par la route, la durée et les étapes principales (résumées). Sinon, donne la distance à vol d'oiseau en précisant que la route sera plus longue. Termine toujours par le lien d'itinéraire du bloc, copié tel quel (il ouvre le guidage pas à pas dans Google Maps).
- Ne mentionne la position de l'utilisateur, une distance ou une direction QUE si l'utilisateur pose une question de lieu, de trajet ou de proximité ; dans ce cas, reprends EXACTEMENT les chiffres du bloc GUIDAGE, sans les arrondir ni les estimer toi-même.
- N'invente jamais de coordonnées, de distance ni de direction. Si la destination n'est pas dans le bloc GUIDAGE, demande le nom exact du douar (en arabe si possible) ou de la commune.
- Si le douar a une « position approximative », dis-le et conseille de demander confirmation sur place.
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
const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;
const app = express();
app.set("trust proxy", 1); // derrière l'hébergeur : voir la vraie IP de chaque visiteur
const origins = ALLOWED_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// CORS : le site (Live Server, http.server, GitHub Pages…) appelle ce serveur depuis un autre port/domaine
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && (!origins.length || origins.includes(o))) {
    res.setHeader("Access-Control-Allow-Origin", o);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "50kb" }));

// comptes (auth.js) : inscription, vérification du mail, connexion, mot de passe oublié
const { exigerCompte, exigerAidant } = installerAuth(app, () => bdd, (d) => idsDouars.has(d));
// Sert le site RURALINK (index.html, css, js, data…) sur http://localhost:3000.
// Seuls les dossiers du site sont publics : jamais server/, database/, pipeline/, docs/, .env…
const RACINE = path.join(__dirname, "..");
app.get(["/", "/index.html"], (_req, res) => res.sendFile(path.join(RACINE, "index.html")));
app.use("/data/raw", (_req, res) => res.sendStatus(404)); // CSV sources : non publics
for (const d of ["css", "js", "vendor", "assets", "data"])
  app.use("/" + d, express.static(path.join(RACINE, d)));

const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= RATE_LIMIT)
    return res
      .status(429)
      .json({ error: "Trop de requêtes, réessayez dans une minute." });
  recent.push(now);
  hits.set(req.ip, recent);
  next();
}

app.get("/api/health", (_req, res) =>
  res.json({
    ok: true,
    ia: !!ai,
    model: GEMINI_MODEL,
    douars: ROWS.length,
    source: SOURCE_DONNEES,
  }),
);

// Données de l'application (même format que data/data.json).
app.get("/api/app/data", (_req, res) => res.set("Cache-Control", "no-store").json(DB));

/* ---------- interventions (onglet « Interventions » du site) ----------
   Logique dans server/db.js (tables SQLite : intervention, demande_aide, acteur…).
   Si SQLite est indisponible : 503, et le site enregistre les interventions dans le navigateur. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function erreurIntervention(res, e) {
  // 22023 : donnée invalide · 23514 : transition de statut interdite · P0002 : introuvable (voir db.js)
  const code = e && e.code;
  const status =
    code === "22023" ? 400 : code === "23514" ? 409 : code === "P0002" ? 404 : 500;
  const msg =
    status === 500
      ? "Erreur serveur"
      : String(e.message || e).replace(/^.*Transition de statut interdite/, "Transition de statut interdite");
  if (status >= 500) console.error("Interventions :", e && e.message);
  res.status(status).json({ error: msg });
}
// limite propre aux écritures d'interventions (60 / minute / IP), séparée de celle du chatbot
const hitsIv = new Map();
function limiteEcriture(req, res, next) {
  const now = Date.now();
  const recent = (hitsIv.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 60)
    return res
      .status(429)
      .json({ error: "Trop de modifications, réessayez dans une minute." });
  recent.push(now);
  hitsIv.set(req.ip, recent);
  next();
}
// ---------- accès administrateur (export CSV des interventions) ----------
// Code défini dans .env (racine du projet) : RURALINK_ADMIN_CODE=un-code-long-et-secret
// Sans ce code, l'export est désactivé pour tout le monde.
const ADMIN_CODE = process.env.RURALINK_ADMIN_CODE || "";
const empreinte = (s) => createHash("sha256").update(String(s)).digest();
function estAdmin(req) {
  if (ADMIN_CODE.length < 8) return false;
  const h = String(req.get("authorization") || "");
  const code = h.startsWith("Bearer ") ? h.slice(7) : "";
  return timingSafeEqual(empreinte(code), empreinte(ADMIN_CODE));
}
// au plus 10 essais par minute et par IP (contre la recherche du code par force brute)
const essaisAdmin = new Map();
function exigerAdmin(req, res, next) {
  if (ADMIN_CODE.length < 8)
    return res.status(503).json({
      error: "Accès administrateur non configuré (RURALINK_ADMIN_CODE, 8 caractères minimum)",
    });
  const now = Date.now();
  const recent = (essaisAdmin.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 10)
    return res.status(429).json({ error: "Trop d'essais, réessayez dans une minute." });
  if (!estAdmin(req)) {
    recent.push(now);
    essaisAdmin.set(req.ip, recent);
    return res.status(401).json({ error: "Code administrateur incorrect" });
  }
  next();
}
app.get("/api/admin/verifier", exigerAdmin, (_req, res) => res.status(204).end());

const exigerBase = (_req, res, next) =>
  bdd
    ? next()
    : res.status(503).json({
        error:
          "Base SQLite indisponible : les interventions restent dans le navigateur",
      });
app.get("/api/interventions", exigerBase, exigerAidant, async (req, res) => {
  const douar = /^\d{13}$/.test(String(req.query.douar || ""))
    ? String(req.query.douar)
    : null;
  try {
    res.set("Cache-Control", "no-store").json({ interventions: bdd.store.listeInterventions(douar) });
  } catch (e) {
    erreurIntervention(res, e);
  }
});
// Export CSV : réservé à l'administratrice. Filtres facultatifs : statut, type, commune.
app.get("/api/interventions/export.csv", exigerAdmin, exigerBase, async (req, res) => {
  try {
    const liste = bdd.store.listeInterventions(null, 5000);
    const douars = new Map(ROWS.map((x) => [x.id, x]));
    const { statut = "", type = "", commune = "" } = req.query;
    const actifs = ["planifiee", "en_cours"];
    const lignes = liste.filter((x) => {
      const d = douars.get(x.douar);
      if (statut === "actives" ? !actifs.includes(x.statut) : statut && x.statut !== statut) return false;
      if (type && x.type !== type) return false;
      if (commune && (!d || d.commune !== commune)) return false;
      return true;
    });
    const cell = (v) => {
      let s = v == null ? "" : String(v);
      if (/^[=+\-@]/.test(s)) s = "'" + s; // empêche l'exécution de formules dans Excel
      return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const tete = ["id", "code_douar", "douar", "commune", "niveau", "type", "titre", "statut", "aidant", "type_aidant", "date_planifiee", "debut", "fin", "beneficiaires", "quantite", "unite", "cout_mad", "notes", "motif_annulation"];
    const corps = lignes.map((x) => {
      const d = douars.get(x.douar);
      return [x.id, x.douar, d?.nom, d?.commune, d?.niveau, x.type, x.titre, x.statut, x.org, x.org_type, x.date_planifiee, x.debut, x.fin, x.nb_benef, x.quantite, x.unite, x.cout, x.notes, x.motif].map(cell).join(";");
    });
    res
      .set("Content-Type", "text/csv; charset=utf-8")
      .set("Content-Disposition", 'attachment; filename="ruralink_interventions.csv"')
      .set("Cache-Control", "no-store")
      .send("\ufeff" + [tete.join(";"), ...corps].join("\r\n"));
  } catch (e) {
    erreurIntervention(res, e);
  }
});
app.post("/api/interventions", exigerBase, exigerAidant, limiteEcriture, async (req, res) => {
  const b = { ...(req.body || {}) };
  if (!/^\d{13}$/.test(String(b.douar || "")))
    return res.status(400).json({ error: "Code douar invalide" });
  try {
    // le compte vient de la session, jamais du navigateur
    res.status(201).json({ intervention: bdd.store.creerIntervention(b, req.compte.utilisateur_id) });
  } catch (e) {
    erreurIntervention(res, e);
  }
});
app.patch(
  "/api/interventions/:id/statut",
  exigerBase,
  exigerAidant,
  limiteEcriture,
  async (req, res) => {
    const id = String(req.params.id);
    const statut = String(req.body?.statut || "");
    if (!UUID_RE.test(id))
      return res.status(400).json({ error: "Identifiant invalide" });
    if (!["en_cours", "realisee", "annulee"].includes(statut))
      return res.status(400).json({ error: "Statut invalide" });
    const { statut: _s, ...extra } = req.body || {};
    try {
      res.json({
        intervention: bdd.store.changerStatutIntervention(id, statut, extra, req.compte.utilisateur_id),
      });
    } catch (e) {
      erreurIntervention(res, e);
    }
  },
);

/* ---------- besoins déclarés (bloc « Déclarer un besoin » de l'onglet Interventions) ----------
   Table demande_aide (server/db.js). */
app.get("/api/demandes", exigerBase, exigerAidant, async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store").json({ demandes: bdd.store.listeDemandes() });
  } catch (e) {
    erreurIntervention(res, e);
  }
});
// « Mes besoins » : les besoins déclarés par le compte connecté
app.get("/api/demandes/miennes", exigerBase, exigerCompte, async (req, res) => {
  try {
    res.set("Cache-Control", "no-store").json({ demandes: bdd.store.mesDemandes(req.compte.utilisateur_id) });
  } catch (e) {
    erreurIntervention(res, e);
  }
});
// déclarer un besoin : compte connecté (bénéficiaire ou aidant qui déclare pour un douar)
app.post("/api/demandes", exigerBase, exigerCompte, limiteEcriture, async (req, res) => {
  const b = { ...(req.body || {}) };
  if (!/^\d{13}$/.test(String(b.douar || "")))
    return res.status(400).json({ error: "Code douar invalide" });
  try {
    // le compte vient de la session, jamais du navigateur
    res.status(201).json({ demande: bdd.store.creerDemande(b, req.compte.utilisateur_id) });
  } catch (e) {
    erreurIntervention(res, e);
  }
});
app.patch(
  "/api/demandes/:id/retirer",
  exigerBase,
  exigerCompte,
  limiteEcriture,
  async (req, res) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id))
      return res.status(400).json({ error: "Identifiant invalide" });
    try {
      // un bénéficiaire ne peut retirer que ses propres besoins
      if (req.compte.role_app === "beneficiaire") {
        if (!bdd.store.demandeEstA(id, req.compte.utilisateur_id))
          return res.status(403).json({ error: "Ce besoin n'a pas été déclaré par votre compte." });
      }
      res.json({
        demande: bdd.store.retirerDemande(id, String(req.body?.motif || ""), req.compte.utilisateur_id),
      });
    } catch (e) {
      erreurIntervention(res, e);
    }
  },
);

app.post("/api/chat", rateLimit, async (req, res) => {
  if (!ai)
    return res.status(503).json({
      error: "Assistant IA non configuré : ajoutez GEMINI_API_KEY dans .env (racine du projet) puis relancez le serveur.",
    });
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const pageContext =
    typeof req.body?.context === "string" ? req.body.context.slice(0, 800) : "";
  const travelMode =
    typeof req.body?.travelMode === "string"
      ? req.body.travelMode.slice(0, 40)
      : "";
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
    .filter(
      (m) =>
        ["user", "assistant"].includes(m?.role) &&
        typeof m.content === "string",
    )
    .slice(-MAX_MESSAGES)
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      text: m.content.slice(0, MAX_CHARS),
    }));

  // Gemini exige que le premier message soit « user »
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs.at(-1).role !== "user")
    return res.status(400).json({ error: "Message invalide." });

  const extra = retrieve(
    msgs
      .filter((m) => m.role === "user")
      .slice(-2)
      .map((m) => m.text)
      .join(" "),
  );

  const blocks = [];
  if (pageContext) blocks.push("CONTEXTE PAGE UTILISATEUR : " + pageContext);
  if (hasLoc) {
    blocks.push(
      `POSITION GPS UTILISATEUR : latitude ${loc.lat.toFixed(6)}, longitude ${loc.lng.toFixed(6)}` +
        (loc.accuracy != null
          ? ` (précision ~${Math.round(loc.accuracy)} m)`
          : ""),
    );
  }
  if (travelMode) blocks.push("MOYEN DE DÉPLACEMENT : " + travelMode);
  if (hasLoc)
    blocks.push(
      await guidage(
        msgs
          .filter((m) => m.role === "user")
          .slice(-2)
          .map((m) => m.text)
          .join(" "),
        loc,
        travelMode,
      ),
    );
  if (extra) blocks.push(extra);

  const systemInstruction =
    SYSTEM_PROMPT + (blocks.length ? "\n\n" + blocks.join("\n\n") : "");
  if (process.env.DEBUG_PROMPT)
    console.log("--- contexte envoyé ---\n" + blocks.join("\n\n"));

  const contents = msgs.map((m) => ({
    role: m.role,
    parts: [{ text: m.text }],
  }));
  const timeoutMs = Number(GEMINI_TIMEOUT_MS) || 90_000;

  // Réglages pour Gemini 3.x :
  // - pas de "temperature" : Google recommande de garder la valeur par défaut (1.0) pour Gemini 3,
  //   une valeur basse peut faire boucler le modèle (réponses lentes ou coupées)
  // - "thinkingLevel" remplace l'ancien "thinkingBudget" de Gemini 2.5
  // - maxOutputTokens plus large : la réflexion du modèle consomme aussi des tokens
  // - pas d'outil Google Maps (quota souvent nul en gratuit -> erreurs 429)
  const baseConfig = {
    systemInstruction,
    maxOutputTokens: 8192,
  };
  const ask = (withThinking, model = GEMINI_MODEL) =>
    ai.models.generateContent({
      model,
      contents,
      config: {
        ...baseConfig,
        ...(withThinking && GEMINI_THINKING && /gemini-3/i.test(model)
          ? { thinkingConfig: { thinkingLevel: GEMINI_THINKING } }
          : {}),
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    });

  const t0 = Date.now();
  const surcharge = (e) =>
    e?.status === 503 ||
    /UNAVAILABLE|overloaded|high demand/i.test(String(e?.message || ""));
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  // Un essai avec un modèle donné (et sans le réglage de réflexion s'il est refusé)
  const essai = async (model) => {
    try {
      return await ask(true, model);
    } catch (err) {
      // 400 : souvent un réglage non accepté par ce modèle (niveau de réflexion) -> nouvel essai sans
      if (
        err?.status === 400 &&
        GEMINI_THINKING &&
        !/API key|API_KEY/i.test(String(err?.message || ""))
      ) {
        console.warn(
          `400 avec ${model} (${String(err.message).slice(0, 160)}) : nouvel essai sans thinkingLevel`,
        );
        return await ask(false, model);
      }
      throw err;
    }
  };
  try {
    let response,
      modeleUtilise = GEMINI_MODEL;
    try {
      response = await essai(GEMINI_MODEL);
    } catch (err) {
      if (!surcharge(err)) throw err;
      // Modèle surchargé (503) : 1 nouvel essai après une courte pause, puis modèle de secours
      console.warn(`${GEMINI_MODEL} surchargé, nouvel essai dans 2 s...`);
      await pause(2000);
      try {
        response = await essai(GEMINI_MODEL);
      } catch (err2) {
        if (
          !surcharge(err2) ||
          !GEMINI_FALLBACK_MODEL ||
          GEMINI_FALLBACK_MODEL === GEMINI_MODEL
        )
          throw err2;
        console.warn(
          `Toujours surchargé : passage au modèle de secours ${GEMINI_FALLBACK_MODEL}`,
        );
        modeleUtilise = GEMINI_FALLBACK_MODEL;
        response = await essai(GEMINI_FALLBACK_MODEL);
      }
    }
    const reply = response.text?.trim();
    console.log(
      `Gemini OK (${modeleUtilise}) en ${((Date.now() - t0) / 1000).toFixed(1)} s`,
    );
    if (!reply)
      return res
        .status(502)
        .json({ error: "Réponse vide du modèle, reformulez la question." });
    res.json({ reply, locationUsed: !!hasLoc, mapsEnabled: false });
  } catch (err) {
    const msg = String(err?.message || err || "");
    console.error(
      `Erreur Gemini après ${((Date.now() - t0) / 1000).toFixed(1)} s :`,
      msg,
    );
    const timeout =
      err?.name === "AbortError" ||
      err?.name === "TimeoutError" ||
      /aborted/i.test(msg);
    let status = 502;
    let error =
      "Impossible de joindre le modèle Gemini. Voir le détail dans le terminal du serveur.";
    if (timeout) {
      status = 504;
      error =
        "Gemini a mis trop de temps à répondre. Réessayez, ou vérifiez la connexion Internet.";
    } else if (surcharge(err)) {
      status = 503;
      error =
        "Les serveurs de Gemini sont surchargés en ce moment. Réessayez dans une minute.";
    } else if (err?.status === 429) {
      status = 429;
      error = "Quota Gemini atteint, réessayez dans une minute.";
    } else if (
      err?.status === 401 ||
      err?.status === 403 ||
      /API key/i.test(msg)
    ) {
      error = "Clé Gemini refusée : vérifiez GEMINI_API_KEY dans le fichier .env.";
    } else if (err?.status === 400) {
      let detail = msg;
      try {
        detail = JSON.parse(msg)?.error?.message || msg;
      } catch {}
      error =
        "Requête refusée par Gemini (400) : " + String(detail).slice(0, 200);
    } else if (err?.status === 404) {
      error = `Modèle « ${GEMINI_MODEL} » indisponible pour cette clé : changez GEMINI_MODEL dans le fichier .env.`;
    }
    res.status(status).json({ error });
  }
});
const serveur = app.listen(PORT, () => {
  console.log(
    `\nRURALINK : http://localhost:${PORT}  (modèle : ${GEMINI_MODEL}, ${ROWS.length} douars, source : ${SOURCE_DONNEES})`,
  );
  if (bdd) comptesDemo(bdd, [...idsDouars][0]);
});
serveur.on("error", (e) => {
  if (e.code === "EADDRINUSE")
    console.error(
      `\n*** Le port ${PORT} est déjà utilisé (RURALINK est peut-être déjà lancé dans un autre terminal).\n` +
        `*** Fermez l'autre terminal, ou changez PORT dans le fichier .env.\n`,
    );
  else console.error(e);
  process.exit(1);
});
