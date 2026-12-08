/* RURALINK — assistant IA en mode DIRECT (aucun serveur, aucun Node.js).
   Le navigateur appelle l'API Gemini avec la clé de js/config.js, et construit le contexte RURALINK
   (douars, indice, guidage GPS) à partir de data/data.js. Même logique que server/server.js. */
(function () {
  "use strict";
  const CFG = window.RL_CONFIG || {};
  const GEMINI_MODEL = CFG.GEMINI_MODEL || "gemini-2.5-flash";
  const GEMINI_FALLBACK_MODEL = CFG.GEMINI_FALLBACK_MODEL || "gemini-2.5-flash-lite";
  const GOOGLE_ROUTES_KEY = CFG.GOOGLE_ROUTES_KEY || "";
  const MAX_MESSAGES = 12, MAX_CHARS = 1500;
  const LS = "rl_gemini_key";
  const cleConfig = () => (CFG.GEMINI_API_KEY && !/COLLEZ/i.test(CFG.GEMINI_API_KEY) ? CFG.GEMINI_API_KEY : "");
  const getKey = () => { try { return (localStorage.getItem(LS) || "").trim() || cleConfig(); } catch (e) { return cleConfig(); } };
  const setKey = (k) => { try { k ? localStorage.setItem(LS, k.trim()) : localStorage.removeItem(LS); } catch (e) {} };
  let CTX = null;
  function init() {
    if (CTX) return CTX;
    const DB = window.RURALINK_DATA;
    if (!DB) throw new Error("Données RURALINK introuvables (data/data.js).");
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


    CTX = { ROWS, retrieve, guidage, SYSTEM_PROMPT };
    return CTX;
  }

  window.RURALINK_DIRECT = {
    disponible: function () { return !!getKey(); },
    getKey: getKey,
    setKey: setKey,
    model: GEMINI_MODEL,
    async chat(payload) {
      const key = getKey();
      const { retrieve, guidage, SYSTEM_PROMPT } = init();
      const loc = payload.location;
      const hasLoc = loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng);
      const msgs = (payload.messages || [])
        .filter((m) => ["user", "assistant"].includes(m.role) && typeof m.content === "string")
        .slice(-MAX_MESSAGES)
        .map((m) => ({ role: m.role === "assistant" ? "model" : "user", text: m.content.slice(0, MAX_CHARS) }));
      while (msgs.length && msgs[0].role !== "user") msgs.shift();
      if (!msgs.length || msgs.at(-1).role !== "user") throw new Error("Message invalide.");
      const lastQ = msgs.filter((m) => m.role === "user").slice(-2).map((m) => m.text).join(" ");
      const blocks = [];
      if (payload.context) blocks.push("CONTEXTE PAGE UTILISATEUR : " + String(payload.context).slice(0, 800));
      if (hasLoc) {
        blocks.push("POSITION GPS UTILISATEUR : latitude " + loc.lat.toFixed(6) + ", longitude " + loc.lng.toFixed(6) +
          (loc.accuracy != null ? " (précision ~" + Math.round(loc.accuracy) + " m)" : ""));
      }
      if (payload.travelMode) blocks.push("MOYEN DE DÉPLACEMENT : " + payload.travelMode);
      if (hasLoc) blocks.push(await guidage(lastQ, loc, payload.travelMode));
      const extra = retrieve(lastQ);
      if (extra) blocks.push(extra);
      const body = {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT + (blocks.length ? "\n\n" + blocks.join("\n\n") : "") }] },
        contents: msgs.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
        generationConfig: { maxOutputTokens: 8192 },
      };
      const appel = async (model) => {
        const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90000),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { const e = new Error(j?.error?.message || "HTTP " + r.status); e.status = r.status; throw e; }
        const txt = (j.candidates?.[0]?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
        if (!txt) throw new Error("Réponse vide du modèle, reformulez la question.");
        return txt;
      };
      const modeles = [GEMINI_MODEL, GEMINI_FALLBACK_MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite"].filter((m, i, a) => m && a.indexOf(m) === i);
      let derniere;
      for (const m of modeles) {
        try { return await appel(m); }
        catch (e) {
          derniere = e;
          if (![404, 429, 500, 503].includes(e.status)) break; // clé refusée, requête invalide : inutile de réessayer
        }
      }
      const st = derniere && derniere.status;
      if (st === 400 && /API key/i.test(derniere.message)) throw new Error("Clé Gemini refusée : cliquez sur « 🔑 Clé API » pour en saisir une nouvelle.");
      if (st === 403 || st === 401) throw new Error("Clé Gemini refusée ou non autorisée : cliquez sur « 🔑 Clé API » pour en saisir une nouvelle.");
      if (st === 429) throw new Error("Quota Gemini atteint, réessayez dans une minute.");
      if (st === 503) throw new Error("Les serveurs de Gemini sont surchargés, réessayez dans une minute.");
      if (derniere && derniere.name === "TypeError") throw new Error("Connexion à Gemini impossible : vérifiez Internet.");
      throw new Error((derniere && derniere.message) || "Erreur Gemini.");
    },
  };
})();
