/* RURALINK — base de données SQLite (comptes, besoins déclarés, interventions).

   Aucune installation : on utilise le module SQLite intégré à Node.js (node:sqlite, Node 22.5+),
   et, si votre Node est plus ancien, le paquet « better-sqlite3 » (dépendance facultative).
   Le fichier de la base est database/ruralink.db (créé tout seul, schéma dans database/schema.sql).

   Ce fichier reprend, en JavaScript, la logique des anciennes fonctions PostgreSQL
   (api.site_* de archive/postgres/13 à 16) : mêmes règles, mêmes réponses JSON. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.join(DIR, "..");

/* ---------- erreurs métier (codes repris de PostgreSQL pour server.js) ----------
   22023 : donnée invalide · 23514 : transition de statut interdite · P0002 : introuvable */
export class ErreurBase extends Error {
  constructor(message, code = "22023") {
    super(message);
    this.code = code;
  }
}

/* ---------- moteur SQLite ---------- */
async function chargerMoteur() {
  // 1) node:sqlite (inclus dans Node 22.5+) — on masque son avertissement « expérimental »
  const emit = process.emitWarning;
  process.emitWarning = (w, ...a) =>
    /SQLite/i.test(String(w?.message || w)) ? undefined : emit.call(process, w, ...a);
  try {
    const m = await import("node:sqlite");
    return { nom: "node:sqlite", ouvrir: (f) => new m.DatabaseSync(f) };
  } catch {
    /* Node trop ancien : on essaie better-sqlite3 */
  } finally {
    process.emitWarning = emit;
  }
  try {
    const m = await import("better-sqlite3");
    return { nom: "better-sqlite3", ouvrir: (f) => new m.default(f) };
  } catch {
    return null;
  }
}

const maintenant = () => new Date().toISOString();
const ilYa = (ms) => new Date(Date.now() - ms).toISOString();
const JOUR = 24 * 3600_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v) => (v == null ? "" : String(v));
const coupe = (s, n) => txt(s).trim().slice(0, n);

// nombre positif lu dans un champ JSON (nombre ou texte), sinon null
function fnNum(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(v, 0);
  if (typeof v === "string" && /^[0-9]+([.,][0-9]+)?$/.test(v.trim()))
    return parseFloat(v.trim().replace(",", "."));
  return null;
}
const entier = (v) => (v == null ? null : Math.round(v));

// statuts autorisés (ancienne table ref.transition_statut)
const TRANSITIONS = {
  intervention: {
    planifiee: ["en_cours", "annulee", "realisee"],
    en_cours: ["realisee", "annulee"],
    realisee: [],
    annulee: [],
  },
  demande: {
    ouverte: ["en_relation", "en_cours", "annulee", "satisfaite"],
    en_relation: ["en_cours", "ouverte", "annulee", "satisfaite"],
    en_cours: ["satisfaite", "ouverte", "annulee"],
    satisfaite: [],
    annulee: [],
  },
};
const ORGS_VALIDES = ["donateur", "benevole", "association", "equipe_terrain", "autorite_locale", "entreprise"];
const DECLARANTS = ["habitant", "chef_douar", "association_locale", "enseignant_sante", "autorite_locale"];

/* ---------- ouverture ---------- */
/** Ouvre (ou crée) la base. Renvoie null si aucun moteur SQLite n'est disponible. */
export async function ouvrirBase({ fichier, douars }) {
  const moteur = await chargerMoteur();
  if (!moteur) {
    console.warn(
      "\n*** SQLite indisponible : installez Node.js 22 ou plus récent (https://nodejs.org, version LTS)\n" +
        "*** ou lancez « npm install » dans le dossier du projet. Le site et l'IA fonctionnent, mais pas les comptes.\n",
    );
    return null;
  }
  const chemin = fichier || path.join(RACINE, "database", "ruralink.db");
  fs.mkdirSync(path.dirname(chemin), { recursive: true });
  const db = moteur.ouvrir(chemin);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(fs.readFileSync(path.join(RACINE, "database", "schema.sql"), "utf8"));

  /* ---- outils de requête (paramètres : booléens -> 0/1, undefined -> null) ---- */
  const prm = (p) => p.map((x) => (x === undefined ? null : typeof x === "boolean" ? +x : x));
  const get = (sql, ...p) => db.prepare(sql).get(...prm(p));
  const all = (sql, ...p) => db.prepare(sql).all(...prm(p));
  const run = (sql, ...p) => db.prepare(sql).run(...prm(p));
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw e;
    }
  };
  const idsDouars = new Set(douars);

  /* ---- journal des statuts ---- */
  const journaliser = (entite, id, ancien, nouveau, par) =>
    run(
      "INSERT INTO journal_statut (entite, entite_id, ancien, nouveau, change_par, change_le) VALUES (?,?,?,?,?,?)",
      entite, id, ancien, nouveau, par || null, maintenant(),
    );
  const historique = (entite, id) =>
    all("SELECT ancien, nouveau, change_le FROM journal_statut WHERE entite = ? AND entite_id = ? ORDER BY change_le, id", entite, id)
      .map((j) => ({ de: j.ancien, vers: j.nouveau, le: j.change_le }));

  /** Change le statut d'une demande (transition vérifiée + journal). */
  function statutDemande(id, vers, par, champs = {}) {
    const d = get("SELECT statut FROM demande_aide WHERE demande_id = ?", id);
    if (!d || d.statut === vers) return;
    if (!TRANSITIONS.demande[d.statut]?.includes(vers))
      throw new ErreurBase(`Transition de statut interdite pour demande : ${d.statut} -> ${vers}`, "23514");
    const sets = ["statut = ?", "maj_le = ?"];
    const vals = [vers, maintenant()];
    for (const [k, v] of Object.entries(champs)) {
      sets.push(`${k} = ?`);
      vals.push(v);
    }
    run(`UPDATE demande_aide SET ${sets.join(", ")} WHERE demande_id = ?`, ...vals, id);
    journaliser("demande", id, d.statut, vers, par);
  }

  /* ---- formats JSON du site (champs courts, comme js/app.js les attend) ---- */
  function interventionJson(id) {
    const i = get(
      `SELECT i.*, a.nom_affiche, a.type_acteur FROM intervention i
         LEFT JOIN acteur a ON a.acteur_id = i.responsable_id WHERE i.intervention_id = ?`,
      id,
    );
    if (!i) return null;
    return {
      id: i.intervention_id,
      douar: i.code_douar,
      type: i.type_intervention_code,
      titre: i.titre,
      statut: i.statut,
      org: i.nom_affiche,
      org_type: i.type_acteur,
      date_planifiee: i.date_planifiee,
      debut: i.debut_reel,
      fin: i.fin_reelle,
      nb_benef: i.nb_beneficiaires,
      quantite: i.quantite_livree,
      unite: i.unite,
      cout: i.cout_estime_mad,
      notes: i.notes,
      motif: i.motif_annulation,
      demande: i.demande_id,
      cree_le: i.cree_le,
      maj_le: i.maj_le,
      hist: historique("intervention", id),
    };
  }
  function demandeJson(id) {
    const d = get("SELECT * FROM demande_aide WHERE demande_id = ?", id);
    if (!d) return null;
    return {
      id: d.demande_id,
      douar: d.code_douar,
      type: d.type_intervention_code,
      description: d.description,
      nb_pers: d.nb_personnes,
      urgence: d.urgence,
      declarant: d.declarant_type,
      statut: d.statut,
      motif: d.motif_retrait,
      cree_le: d.cree_le,
      maj_le: d.maj_le,
      satisfaite_le: d.satisfaite_le,
      hist: historique("demande", id),
    };
  }

  /* ================= interventions ================= */
  const store = {
    listeInterventions(codeDouar = null, limite = 2000) {
      const n = Math.min(Math.max(Number(limite) || 2000, 1), 5000);
      const lignes = codeDouar
        ? all("SELECT intervention_id FROM intervention WHERE code_douar = ? ORDER BY maj_le DESC LIMIT ?", codeDouar, n)
        : all("SELECT intervention_id FROM intervention ORDER BY maj_le DESC LIMIT ?", n);
      return lignes.map((l) => interventionJson(l.intervention_id));
    },

    /** p = {douar, type, titre, org, org_type, date_planifiee, nb_benef, quantite, unite, cout, notes, demande} */
    creerIntervention(p, uid) {
      return tx(() => {
        const douar = coupe(p.douar, 20);
        const type = coupe(p.type, 60);
        let org = coupe(p.org, 80);
        let orgt = txt(p.org_type) || "association";
        const user = UUID_RE.test(txt(uid)) ? uid : null;
        let uact = null, unom = null;
        if (user) {
          const a = get(
            "SELECT acteur_id, nom_affiche FROM acteur WHERE utilisateur_id = ? AND role_acteur = 'aidant' ORDER BY cree_le, rowid LIMIT 1",
            user,
          );
          uact = a?.acteur_id ?? null;
          unom = a?.nom_affiche ?? null;
          if (org === "") org = unom || "";
        }
        if (!idsDouars.has(douar)) throw new ErreurBase(`Douar inconnu : ${douar}`);
        const ti = get("SELECT libelle, unite_defaut FROM type_intervention WHERE code = ?", type);
        if (!ti) throw new ErreurBase(`Type d'intervention inconnu : ${type}`);

        // réponse à un besoin déclaré : même douar, besoin encore en attente
        let dem = null;
        if (UUID_RE.test(txt(p.demande))) {
          dem = get(
            "SELECT demande_id FROM demande_aide WHERE demande_id = ? AND code_douar = ? AND statut IN ('ouverte','en_relation')",
            p.demande, douar,
          )?.demande_id;
          if (!dem) throw new ErreurBase("Ce besoin n'est plus en attente (déjà pris en charge ou retiré).");
        }
        if (org === "") throw new ErreurBase("Indiquez qui intervient.");
        if (!ORGS_VALIDES.includes(orgt)) orgt = "association";

        // l'aidant connecté qui intervient sous son nom : son propre acteur ; sinon on retrouve ou on crée l'acteur
        let acteur;
        if (uact && org.toLowerCase() === (unom || "").toLowerCase()) acteur = uact;
        else
          acteur = get(
            "SELECT acteur_id FROM acteur WHERE role_acteur = 'aidant' AND type_acteur = ? AND lower(nom_affiche) = lower(?) ORDER BY cree_le, rowid LIMIT 1",
            orgt, org,
          )?.acteur_id;
        const t = maintenant();
        if (!acteur) {
          acteur = randomUUID();
          run(
            "INSERT INTO acteur (acteur_id, role_acteur, type_acteur, nom_affiche, organisation, competences, cree_le, maj_le) VALUES (?,?,?,?,?,?,?,?)",
            acteur, "aidant", orgt, org,
            ["association", "equipe_terrain", "autorite_locale", "entreprise"].includes(orgt) ? org : null,
            JSON.stringify([type]), t, t,
          );
        } else {
          const c = JSON.parse(get("SELECT competences FROM acteur WHERE acteur_id = ?", acteur).competences || "[]");
          if (!c.includes(type))
            run("UPDATE acteur SET competences = ?, maj_le = ? WHERE acteur_id = ?", JSON.stringify([...c, type]), t, acteur);
        }

        const titre = coupe(p.titre, 120) || ti.libelle;
        const date = /^\d{4}-\d{2}-\d{2}$/.test(txt(p.date_planifiee)) ? p.date_planifiee : null;
        const id = randomUUID();
        run(
          `INSERT INTO intervention (intervention_id, code_douar, type_intervention_code, responsable_id, titre, statut,
             date_planifiee, nb_beneficiaires, quantite_livree, unite, cout_estime_mad, notes, demande_id,
             cree_par_utilisateur, cree_le, maj_le)
           VALUES (?,?,?,?,?,'planifiee',?,?,?,?,?,?,?,?,?,?)`,
          id, douar, type, acteur, titre, date,
          entier(fnNum(p.nb_benef)), fnNum(p.quantite),
          coupe(p.unite, 20) || ti.unite_defaut,
          fnNum(p.cout), coupe(p.notes, 1000) || null, dem, user, t, t,
        );
        journaliser("intervention", id, null, "planifiee", user);
        // le besoin auquel l'intervention répond passe « en cours »
        if (dem) statutDemande(dem, "en_cours", user);
        return interventionJson(id);
      });
    },

    /** statut : en_cours | realisee | annulee — p = {nb_benef, quantite, note} ou {motif} */
    changerStatutIntervention(id, statut, p = {}, uid = null) {
      return tx(() => {
        const i = get("SELECT * FROM intervention WHERE intervention_id = ?", id);
        if (!i) throw new ErreurBase("Intervention introuvable.", "P0002");
        if (!["en_cours", "realisee", "annulee"].includes(statut))
          throw new ErreurBase(`Statut inconnu : ${statut}`);
        if (statut === "annulee" && coupe(p.motif, 300) === "")
          throw new ErreurBase("Indiquez le motif de l'annulation.");
        const change = i.statut !== statut;
        if (change && !TRANSITIONS.intervention[i.statut]?.includes(statut))
          throw new ErreurBase(`Transition de statut interdite pour intervention : ${i.statut} -> ${statut}`, "23514");

        const t = maintenant();
        const note = coupe(p.note, 1000) || null;
        let debut = i.debut_reel, fin = i.fin_reelle;
        if (statut === "en_cours" && !debut) debut = t;
        if (statut === "realisee") {
          debut = debut || (i.date_planifiee ? `${i.date_planifiee}T09:00:00+01:00` : t);
          fin = fin || t;
        }
        const realisee = statut === "realisee";
        run(
          `UPDATE intervention SET statut = ?, debut_reel = ?, fin_reelle = ?,
              nb_beneficiaires = ?, quantite_livree = ?, notes = ?, motif_annulation = ?, maj_le = ? WHERE intervention_id = ?`,
          statut, debut, fin,
          realisee ? (entier(fnNum(p.nb_benef)) ?? i.nb_beneficiaires) : i.nb_beneficiaires,
          realisee ? (fnNum(p.quantite) ?? i.quantite_livree) : i.quantite_livree,
          note ? [i.notes, note].filter(Boolean).join("\n") : i.notes,
          statut === "annulee" ? coupe(p.motif, 300) : i.motif_annulation,
          t, id,
        );
        if (change) journaliser("intervention", id, i.statut, statut, uid);

        // propagation vers le besoin lié
        if (i.demande_id && change) {
          if (statut === "en_cours") {
            const d = get("SELECT statut FROM demande_aide WHERE demande_id = ?", i.demande_id);
            if (d && ["ouverte", "en_relation"].includes(d.statut)) statutDemande(i.demande_id, "en_cours", uid);
          } else if (realisee) {
            const d = get("SELECT statut, satisfaite_le FROM demande_aide WHERE demande_id = ?", i.demande_id);
            if (d && ["ouverte", "en_relation", "en_cours"].includes(d.statut))
              statutDemande(i.demande_id, "satisfaite", uid, { satisfaite_le: d.satisfaite_le || t });
          } else if (statut === "annulee") {
            // le besoin redevient « en attente », sauf si une autre intervention active s'en occupe
            const autre = get(
              "SELECT 1 AS ok FROM intervention WHERE demande_id = ? AND statut IN ('planifiee','en_cours')",
              i.demande_id,
            );
            const d = get("SELECT statut FROM demande_aide WHERE demande_id = ?", i.demande_id);
            if (!autre && d?.statut === "en_cours") statutDemande(i.demande_id, "ouverte", uid);
          }
        }
        return interventionJson(id);
      });
    },

    /* ================= besoins déclarés ================= */
    /** Besoins en attente ou en cours + besoins clos depuis moins de 90 jours */
    listeDemandes(limite = 2000) {
      const n = Math.min(Math.max(Number(limite) || 2000, 1), 5000);
      return all(
        `SELECT demande_id FROM demande_aide
          WHERE statut IN ('ouverte','en_relation','en_cours') OR maj_le > ?
          ORDER BY maj_le DESC LIMIT ?`,
        ilYa(90 * JOUR), n,
      ).map((l) => demandeJson(l.demande_id));
    },

    /** p = {douar, type, urgence 1..5, nb_pers, declarant, description} — compte connecté obligatoire */
    creerDemande(p, uid) {
      return tx(() => {
        const user = UUID_RE.test(txt(uid)) ? uid : null;
        if (!user) throw new ErreurBase("Connectez-vous pour déclarer un besoin.");
        const douar = coupe(p.douar, 20);
        const type = coupe(p.type, 60);
        const urg = entier(fnNum(p.urgence)) ?? 3;
        const nb = entier(fnNum(p.nb_pers));
        let decl = txt(p.declarant) || "habitant";
        if (!idsDouars.has(douar)) throw new ErreurBase(`Douar inconnu : ${douar}`);
        const ti = get("SELECT unite_defaut FROM type_intervention WHERE code = ?", type);
        if (!ti) throw new ErreurBase(`Type de besoin inconnu : ${type}`);

        // le déclarant d'un compte bénéficiaire est son propre profil
        const prof = get("SELECT profil FROM utilisateur WHERE utilisateur_id = ?", user)?.profil;
        if (DECLARANTS.includes(prof)) decl = prof;
        if (!DECLARANTS.includes(decl)) decl = "habitant";
        const benef = get(
          "SELECT acteur_id FROM acteur WHERE utilisateur_id = ? AND role_acteur = 'beneficiaire' ORDER BY cree_le, rowid LIMIT 1",
          user,
        )?.acteur_id ?? null;

        // anti-doublon : même douar, même type, déjà en attente depuis moins de 24 h
        if (get(
          `SELECT 1 AS ok FROM demande_aide WHERE code_douar = ? AND type_intervention_code = ?
              AND statut IN ('ouverte','en_relation') AND cree_le > ?`,
          douar, type, ilYa(JOUR),
        )) throw new ErreurBase("Ce besoin est déjà déclaré pour ce douar depuis moins de 24 h.");
        // au plus 10 déclarations par compte et par jour
        if (get("SELECT count(*) AS n FROM demande_aide WHERE cree_par = ? AND cree_le > ?", user, ilYa(JOUR)).n >= 10)
          throw new ErreurBase("Limite atteinte : 10 déclarations par jour.");

        const id = randomUUID();
        const t = maintenant();
        run(
          `INSERT INTO demande_aide (demande_id, code_douar, type_intervention_code, description, nb_personnes,
             urgence, unite, declarant_type, statut, cree_par, beneficiaire_id, cree_le, maj_le)
           VALUES (?,?,?,?,?,?,?,?,'ouverte',?,?,?,?)`,
          id, douar, type, coupe(p.description, 600) || null,
          nb > 0 ? Math.min(nb, 100000) : null,
          Math.min(Math.max(urg, 1), 5), ti.unite_defaut, decl, user, benef, t, t,
        );
        journaliser("demande", id, null, "ouverte", user);
        return demandeJson(id);
      });
    },

    /** « Mes besoins » : besoins déclarés par ce compte, avec l'aidant qui s'en occupe */
    mesDemandes(uid) {
      return all("SELECT demande_id FROM demande_aide WHERE cree_par = ? ORDER BY cree_le DESC", uid).map((l) => {
        const iv = get(
          `SELECT a.nom_affiche, i.date_planifiee FROM intervention i
             JOIN acteur a ON a.acteur_id = i.responsable_id
            WHERE i.demande_id = ? AND i.statut <> 'annulee' ORDER BY i.cree_le DESC, i.rowid DESC LIMIT 1`,
          l.demande_id,
        );
        return { ...demandeJson(l.demande_id), aidant: iv?.nom_affiche ?? null, date_prevue: iv?.date_planifiee ?? null };
      });
    },

    demandeEstA(id, uid) {
      return !!get("SELECT 1 AS ok FROM demande_aide WHERE demande_id = ? AND cree_par = ?", id, uid);
    },

    /** Retrait d'un besoin encore en attente (doublon, besoin couvert autrement…) */
    retirerDemande(id, motif, uid = null) {
      return tx(() => {
        if (coupe(motif, 300) === "") throw new ErreurBase("Indiquez pourquoi le besoin est retiré.");
        const d = get("SELECT statut FROM demande_aide WHERE demande_id = ?", id);
        if (!d) throw new ErreurBase("Besoin introuvable.", "P0002");
        if (!["ouverte", "en_relation"].includes(d.statut))
          throw new ErreurBase("Ce besoin est déjà pris en charge : annulez d'abord l'intervention.", "23514");
        statutDemande(id, "annulee", uid, { motif_retrait: coupe(motif, 300) });
        return demandeJson(id);
      });
    },

    /** Ménage : sessions expirées et vieux codes (appelé toutes les heures) */
    nettoyerAuth() {
      run("DELETE FROM session WHERE expire_le < ?", maintenant());
      run("DELETE FROM code_email WHERE cree_le < ?", ilYa(2 * JOUR));
    },
  };

  return { moteur: moteur.nom, chemin, db, get, all, run, tx, store, maintenant, ilYa };
}
