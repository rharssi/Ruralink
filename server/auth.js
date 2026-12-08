/* RURALINK — comptes (aidants et personnes qui déclarent un besoin)
   Tables SQLite : utilisateur, acteur, acteur_contact, session, code_email (database/schema.sql)

   Sécurité
   - mot de passe haché avec scrypt (sel aléatoire de 16 octets), jamais stocké ni journalisé en clair ;
   - jeton de session aléatoire (256 bits) ; la base ne garde que son empreinte SHA-256 ;
   - « rester connecté » : session de 30 jours prolongée à chaque visite ; sinon 12 heures ;
   - mail vérifié par un code à 6 chiffres (15 minutes, 5 essais) avant toute connexion ;
   - mot de passe oublié : code par mail, puis toutes les sessions du compte sont fermées ;
   - limites d'essais par adresse IP et par mail ; réponses identiques que le mail existe ou non ;
   - téléphone, mail et adresse vont dans la table acteur_contact, jamais au chatbot ni aux aidants.

   Envoi des mails : variables SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM dans .env (à la racine du projet).
   Sans SMTP_HOST (développement), le code est affiché dans la console du serveur. */
import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";

const scrypt = (mdp, sel, len, opt) =>
  new Promise((ok, ko) =>
    scryptCb(mdp, sel, len, opt, (e, k) => (e ? ko(e) : ok(k))),
  );
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const sha = (s) => createHash("sha256").update(String(s)).digest();

export async function hacherMotDePasse(mdp) {
  const sel = randomBytes(16);
  const h = await scrypt(String(mdp).normalize("NFKC"), sel, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${sel.toString("base64")}$${h.toString("base64")}`;
}
async function verifierMotDePasse(mdp, stocke) {
  try {
    const [alg, N, r, p, sel, h] = String(stocke || "").split("$");
    if (alg !== "scrypt") return false;
    const attendu = Buffer.from(h, "base64");
    const calcule = await scrypt(
      String(mdp).normalize("NFKC"),
      Buffer.from(sel, "base64"),
      attendu.length,
      { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem },
    );
    return timingSafeEqual(calcule, attendu);
  } catch {
    return false;
  }
}

/* ---------- validation ---------- */
const PROFILS = {
  etudiant: ["Étudiant(e)", "benevole"],
  benevole: ["Bénévole", "benevole"],
  association: ["Membre d'une association", "association"],
  donateur: ["Donateur", "donateur"],
  sante: ["Professionnel(le) de santé", "equipe_terrain"],
  enseignant: ["Enseignant(e)", "benevole"],
  autorite_locale: ["Autorité locale", "autorite_locale"],
  entreprise: ["Entreprise", "entreprise"],
  autre: ["Autre", "benevole"],
};
// comptes des personnes qui déclarent un besoin (page « Besoin d'aide »)
const PROFILS_BENEF = {
  habitant: ["Habitant(e) du douar", "foyer"],
  chef_douar: ["Chef de douar / moqaddem", "communaute_douar"],
  association_locale: ["Association locale", "association"],
  enseignant_sante: ["Enseignant(e) ou agent de santé", "etablissement"],
  autorite_locale: ["Autorité locale", "autorite_locale"],
};
const libelleProfil = (p) => (PROFILS[p] || PROFILS_BENEF[p] || ["Autre"])[0];
const RE_MAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const RE_NOM = /^[\p{L}][\p{L}\p{M}' .-]{0,59}$/u;
const nettoyerMail = (v) => String(v || "").trim().toLowerCase();
function telephoneValide(v) {
  const t = String(v || "").replace(/[\s.()-]/g, "");
  const ma = t.match(/^(?:\+212|00212|0)([5-7]\d{8})$/); // Maroc : fixe 05, mobile 06 / 07
  if (ma) return "+212" + ma[1];
  return /^\+\d{8,15}$/.test(t) ? t : null; // numéro étranger au format international
}
function motDePasseValide(m) {
  m = String(m || "");
  return m.length >= 8 && m.length <= 128 && /\p{L}/u.test(m) && /\d/.test(m);
}
const MSG_MDP =
  "Le mot de passe doit contenir au moins 8 caractères, avec au moins une lettre et un chiffre.";

/* ---------- limites d'essais (mémoire du serveur) ---------- */
function limiteur(max, fenetreMs) {
  const m = new Map();
  return {
    trop(cle) {
      const now = Date.now();
      const a = (m.get(cle) || []).filter((t) => now - t < fenetreMs);
      m.set(cle, a);
      return a.length >= max;
    },
    noter(cle) {
      const a = m.get(cle) || [];
      a.push(Date.now());
      m.set(cle, a);
    },
    effacer(cle) {
      m.delete(cle);
    },
  };
}
const parIP = limiteur(30, 10 * 60_000); // 30 actions sensibles / 10 min / IP
const echecsMail = limiteur(5, 15 * 60_000); // 5 mauvais mots de passe / 15 min / compte

export function installerAuth(app, getBase, douarExiste = () => true) {
  const base = () => getBase();
  let FAUX_HASH = null; // temps de réponse identique quand le mail n'existe pas
  hacherMotDePasse(randomBytes(12).toString("hex")).then((h) => (FAUX_HASH = h));

  /* ---------- mails ---------- */
  let transport = null;
  const smtp = !!process.env.SMTP_HOST;
  if (smtp)
    import("nodemailer")
      .then((nm) => {
        const port = +process.env.SMTP_PORT || 587;
        transport = nm.default.createTransport({
          host: process.env.SMTP_HOST,
          port,
          secure: port === 465,
          auth: process.env.SMTP_USER
            ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
            : undefined,
        });
      })
      .catch((e) =>
        console.error(
          "RURALINK : nodemailer absent (lancez « npm install » à la racine du projet) :",
          e.message,
        ),
      );
  async function envoyerMail(to, sujet, texte) {
    if (!transport) {
      console.log(
        `\n[RURALINK — mail non envoyé : SMTP non configuré]\nÀ : ${to}\nObjet : ${sujet}\n${texte}\n`,
      );
      return;
    }
    await transport.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: sujet,
      text: texte,
    });
  }

  /* ---------- codes à 6 chiffres ---------- */
  const hex = (s) => sha(s).toString("hex");
  function creerCode(uid, objet) {
    const b = base();
    if (b.get("SELECT 1 AS ok FROM code_email WHERE utilisateur_id = ? AND objet = ? AND cree_le > ?", uid, objet, b.ilYa(60_000)))
      return null; // un code par minute au plus
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    b.run(
      "UPDATE code_email SET utilise_le = ? WHERE utilisateur_id = ? AND objet = ? AND utilise_le IS NULL",
      b.maintenant(), uid, objet,
    );
    b.run(
      "INSERT INTO code_email (code_id, utilisateur_id, objet, code_hash, cree_le, expire_le) VALUES (?,?,?,?,?,?)",
      randomUUID(), uid, objet, hex(uid + ":" + code), b.maintenant(), new Date(Date.now() + 15 * 60_000).toISOString(),
    );
    return code;
  }
  function verifierCode(uid, objet, code) {
    const b = base();
    const c = b.get(
      `SELECT code_id, code_hash, essais FROM code_email
        WHERE utilisateur_id = ? AND objet = ? AND utilise_le IS NULL AND expire_le > ?
        ORDER BY cree_le DESC, rowid DESC LIMIT 1`,
      uid, objet, b.maintenant(),
    );
    if (!c) return "expire";
    if (c.essais >= 5) return "bloque";
    const ok =
      /^\d{6}$/.test(String(code)) &&
      timingSafeEqual(Buffer.from(c.code_hash, "hex"), sha(uid + ":" + code));
    if (!ok) {
      b.run("UPDATE code_email SET essais = essais + 1 WHERE code_id = ?", c.code_id);
      return c.essais + 1 >= 5 ? "bloque" : "faux";
    }
    b.run("UPDATE code_email SET utilise_le = ? WHERE code_id = ?", b.maintenant(), c.code_id);
    return "ok";
  }
  const MSG_CODE = {
    expire: "Ce code a expiré. Demandez un nouveau code.",
    bloque: "Trop d'essais avec ce code. Demandez un nouveau code.",
    faux: "Code incorrect.",
  };
  async function envoyerCodeVerification(u) {
    const code = creerCode(u.utilisateur_id, "verification");
    if (code)
      await envoyerMail(
        u.email,
        "RURALINK : votre code de vérification",
        `Bonjour ${u.prenom || ""},\n\nVotre code de vérification RURALINK est : ${code}\n\nIl est valable 15 minutes. Si vous n'avez pas créé de compte, ignorez ce message.\n\nL'équipe RURALINK`,
      );
  }

  // Sans serveur de mail (SMTP), aucun code ne peut être reçu : le compte est validé directement.
  const AUTO_VERIFIER = !smtp && process.env.RURALINK_AUTO_VERIFY !== "0";
  function validerMailDirect(uid) {
    const b = base();
    b.run(
      "UPDATE utilisateur SET email_verifie_le = ? WHERE utilisateur_id = ? AND email_verifie_le IS NULL",
      b.maintenant(), uid,
    );
  }

  /* ---------- sessions ---------- */
  function ouvrirSession(uid, rester) {
    const b = base();
    const jeton = randomBytes(32).toString("base64url");
    const duree = rester ? 30 * 24 * 3600_000 : 12 * 3600_000;
    b.run(
      "INSERT INTO session (token_hash, utilisateur_id, persistante, cree_le, vu_le, expire_le) VALUES (?,?,?,?,?,?)",
      hex(jeton), uid, !!rester, b.maintenant(), b.maintenant(), new Date(Date.now() + duree).toISOString(),
    );
    b.run("UPDATE utilisateur SET derniere_connexion = ? WHERE utilisateur_id = ?", b.maintenant(), uid);
    return jeton;
  }
  const lireJeton = (req) => {
    const h = String(req.get("authorization") || "");
    const t = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    return /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null;
  };
  function compteDeLaRequete(req) {
    const t = lireJeton(req);
    const b = base();
    if (!t || !b) return null;
    const now = b.maintenant();
    const s = b.get(
      `SELECT s.persistante, s.expire_le, u.utilisateur_id, u.email, u.prenom, u.nom, u.profil, u.organisation, u.role_app
         FROM session s JOIN utilisateur u ON u.utilisateur_id = s.utilisateur_id
        WHERE s.token_hash = ? AND s.expire_le > ? AND u.est_actif = 1 AND u.email_verifie_le IS NOT NULL`,
      hex(t), now,
    );
    if (!s) return null;
    // la session persistante est prolongée à chaque visite
    const prolonge = new Date(Date.now() + 30 * 24 * 3600_000).toISOString();
    b.run(
      "UPDATE session SET vu_le = ?, expire_le = ? WHERE token_hash = ?",
      now, s.persistante && prolonge > s.expire_le ? prolonge : s.expire_le, hex(t),
    );
    const a = b.get(
      "SELECT nom_affiche, code_douar FROM acteur WHERE utilisateur_id = ? ORDER BY cree_le, rowid LIMIT 1",
      s.utilisateur_id,
    );
    const { persistante, expire_le, ...u } = s;
    return { ...u, nom_affiche: a?.nom_affiche ?? null, douar: a?.code_douar ?? null };
  }
  const publicCompte = (u) => ({
    email: u.email,
    prenom: u.prenom,
    nom: u.nom,
    profil: u.profil,
    profil_libelle: libelleProfil(u.profil),
    organisation: u.organisation,
    nom_affiche: u.nom_affiche,
    douar: u.douar,
    role: u.role_app,
  });

  // middleware : route réservée aux comptes connectés
  async function exigerCompte(req, res, next) {
    if (!base())
      return res
        .status(503)
        .json({ error: "Base de données SQLite indisponible : voir le terminal du serveur." });
    try {
      const u = compteDeLaRequete(req);
      if (!u)
        return res
          .status(401)
          .json({ error: "Connectez-vous pour accéder à l'espace aidants." });
      req.compte = u;
      if (req.exigerAidant && u.role_app === "beneficiaire")
        return res.status(403).json({
          error: "Cet espace est réservé aux aidants. Votre compte sert à déclarer des besoins.",
        });
      next();
    } catch (e) {
      console.error("Auth :", e.message);
      res.status(500).json({ error: "Erreur serveur" });
    }
  }

  // middleware : route réservée aux aidants (et coordinateurs), pas aux comptes bénéficiaires
  const exigerAidant = (req, res, next) => {
    req.exigerAidant = true;
    return exigerCompte(req, res, next);
  };

  /* ---------- routes ---------- */
  const r = (fn) => async (req, res) => {
    if (!base())
      return res
        .status(503)
        .json({ error: "Base de données SQLite indisponible : voir le terminal du serveur." });
    if (parIP.trop(req.ip))
      return res
        .status(429)
        .json({ error: "Trop de tentatives. Réessayez dans quelques minutes." });
    parIP.noter(req.ip);
    try {
      await fn(req, res);
    } catch (e) {
      console.error("Auth :", e.message);
      res.status(500).json({ error: "Erreur serveur" });
    }
  };
  const lireUtilisateur = (email) =>
    base().get(
      `SELECT utilisateur_id, email, prenom, mot_de_passe_hash, est_actif, email_verifie_le
         FROM utilisateur WHERE lower(email) = ?`,
      email,
    );

  // état : le site sait si les comptes sont disponibles
  app.get("/api/auth/etat", (_req, res) =>
    res.json({ comptes: !!base(), mail: smtp || AUTO_VERIFIER, profils: PROFILS, profils_benef: PROFILS_BENEF }),
  );

  app.post(
    "/api/auth/inscription",
    r(async (req, res) => {
      const b = req.body || {};
      const benef = b.type_compte === "beneficiaire";
      const LISTE = benef ? PROFILS_BENEF : PROFILS;
      const douar = String(b.douar || "");
      const email = nettoyerMail(b.email);
      const prenom = String(b.prenom || "").trim();
      const nom = String(b.nom || "").trim();
      const tel = telephoneValide(b.telephone);
      const adresse = String(b.adresse || "").trim();
      const organisation = String(b.organisation || "").trim().slice(0, 80) || null;
      const erreurs = [];
      if (!RE_MAIL.test(email) || email.length > 254) erreurs.push("Adresse mail invalide.");
      if (!RE_NOM.test(prenom)) erreurs.push("Prénom invalide.");
      if (!RE_NOM.test(nom)) erreurs.push("Nom invalide.");
      if (!LISTE[b.profil]) erreurs.push("Choisissez votre profil.");
      if (benef) {
        if (!(/^\d{13}$/.test(douar) && douarExiste(douar))) erreurs.push("Choisissez votre douar dans la liste.");
      }
      if (!tel) erreurs.push("Numéro de téléphone invalide (ex. 06 12 34 56 78 ou +33 6…).");
      if (adresse.length < 5 || adresse.length > 200) erreurs.push("Adresse invalide (5 à 200 caractères).");
      if (!motDePasseValide(b.motdepasse)) erreurs.push(MSG_MDP);
      if (b.consentement !== true) erreurs.push("Vous devez accepter la conservation de vos coordonnées.");
      if (erreurs.length) return res.status(400).json({ error: erreurs.join(" ") });

      const exist = lireUtilisateur(email);
      if (exist && exist.email_verifie_le) {
        // compte déjà actif : on prévient le titulaire, sans le dire à l'auteur de la demande
        await envoyerMail(
          exist.email,
          "RURALINK : vous avez déjà un compte",
          `Bonjour,\n\nQuelqu'un a essayé de créer un compte RURALINK avec cette adresse, qui en a déjà un.\nSi c'est vous, connectez-vous ou utilisez « Mot de passe oublié ».\n\nL'équipe RURALINK`,
        );
        return res.json({ ok: true, etape: "code" });
      }
      const hash = await hacherMotDePasse(b.motdepasse);
      const [libelle, typeActeur] = LISTE[b.profil];
      const roleApp = benef ? "beneficiaire" : "aidant";
      const nomAffiche = organisation || `${prenom} ${nom}`;
      const bd = base();
      const u = bd.tx(() => {
        const t = bd.maintenant();
        let uid;
        if (exist) {
          // compte jamais vérifié : on remplace les informations
          uid = exist.utilisateur_id;
          bd.run(
            `UPDATE utilisateur SET mot_de_passe_hash = ?, prenom = ?, nom = ?, profil = ?,
                    organisation = ?, role_app = ?, maj_le = ? WHERE utilisateur_id = ?`,
            hash, prenom, nom, b.profil, organisation, roleApp, t, uid,
          );
        } else {
          uid = randomUUID();
          bd.run(
            `INSERT INTO utilisateur (utilisateur_id, email, mot_de_passe_hash, role_app, prenom, nom, profil, organisation, cree_le, maj_le)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            uid, email, hash, roleApp, prenom, nom, b.profil, organisation, t, t,
          );
        }
        // un compte = un acteur (aidant ou bénéficiaire) ; un compte jamais vérifié peut changer de rôle
        let acteur = bd.get("SELECT acteur_id FROM acteur WHERE utilisateur_id = ? ORDER BY cree_le, rowid LIMIT 1", uid)?.acteur_id;
        if (acteur)
          bd.run(
            `UPDATE acteur SET role_acteur = ?, type_acteur = ?, nom_affiche = ?, organisation = ?, code_douar = ?, maj_le = ?
              WHERE acteur_id = ?`,
            roleApp, typeActeur, nomAffiche, organisation, benef ? douar : null, t, acteur,
          );
        else {
          acteur = randomUUID();
          bd.run(
            `INSERT INTO acteur (acteur_id, utilisateur_id, role_acteur, type_acteur, nom_affiche, organisation, code_douar, cree_le, maj_le)
             VALUES (?,?,?,?,?,?,?,?,?)`,
            acteur, uid, roleApp, typeActeur, nomAffiche, organisation, benef ? douar : null, t, t,
          );
        }
        bd.run(
          `INSERT INTO acteur_contact (acteur_id, nom_complet, telephone, email, adresse, consentement, consentement_le)
           VALUES (?,?,?,?,?,1,?)
           ON CONFLICT (acteur_id) DO UPDATE SET nom_complet = excluded.nom_complet, telephone = excluded.telephone,
             email = excluded.email, adresse = excluded.adresse, consentement = 1, consentement_le = excluded.consentement_le`,
          acteur, `${prenom} ${nom}`, tel, email, adresse, t,
        );
        return { utilisateur_id: uid, email, prenom };
      });
      console.info(`RURALINK : inscription ${libelle} (${email.replace(/^(.).*@/, "$1***@")})`);
      if (AUTO_VERIFIER) {
        validerMailDirect(u.utilisateur_id);
        const jeton = ouvrirSession(u.utilisateur_id, false);
        return res.json({
          ok: true,
          jeton,
          compte: publicCompte(compteDeLaRequete({ get: () => "Bearer " + jeton })),
        });
      }
      await envoyerCodeVerification(u);
      res.json({ ok: true, etape: "code" });
    }),
  );

  app.post(
    "/api/auth/verifier",
    r(async (req, res) => {
      const email = nettoyerMail(req.body?.email);
      const u = lireUtilisateur(email);
      if (!u || u.email_verifie_le)
        return res.status(400).json({ error: "Code incorrect ou expiré." });
      const v = verifierCode(u.utilisateur_id, "verification", String(req.body?.code || ""));
      if (v !== "ok") return res.status(400).json({ error: MSG_CODE[v] });
      validerMailDirect(u.utilisateur_id);
      const jeton = ouvrirSession(u.utilisateur_id, req.body?.rester === true);
      res.json({ jeton, compte: publicCompte(compteDeLaRequete({ get: () => "Bearer " + jeton })) });
    }),
  );

  app.post(
    "/api/auth/renvoyer-code",
    r(async (req, res) => {
      const u = lireUtilisateur(nettoyerMail(req.body?.email));
      if (u && !u.email_verifie_le) await envoyerCodeVerification(u);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/auth/connexion",
    r(async (req, res) => {
      const email = nettoyerMail(req.body?.email);
      if (echecsMail.trop(email))
        return res.status(429).json({
          error: "Trop d'essais pour ce compte. Réessayez dans 15 minutes ou utilisez « Mot de passe oublié ».",
        });
      const u = lireUtilisateur(email);
      const ok = await verifierMotDePasse(
        req.body?.motdepasse,
        u ? u.mot_de_passe_hash : FAUX_HASH,
      );
      if (!u || !ok || !u.est_actif) {
        echecsMail.noter(email);
        return res.status(401).json({ error: "Mail ou mot de passe incorrect." });
      }
      echecsMail.effacer(email);
      if (!u.email_verifie_le && AUTO_VERIFIER) validerMailDirect(u.utilisateur_id);
      else if (!u.email_verifie_le) {
        await envoyerCodeVerification(u);
        return res.status(403).json({
          error: "Votre adresse mail n'est pas encore vérifiée : un code vient de vous être envoyé.",
          etape: "code",
        });
      }
      const jeton = ouvrirSession(u.utilisateur_id, req.body?.rester === true);
      res.json({ jeton, compte: publicCompte(compteDeLaRequete({ get: () => "Bearer " + jeton })) });
    }),
  );

  app.post(
    "/api/auth/mot-de-passe-oublie",
    r(async (req, res) => {
      const u = lireUtilisateur(nettoyerMail(req.body?.email));
      if (u && u.est_actif) {
        const code = creerCode(u.utilisateur_id, "reinitialisation");
        if (code)
          await envoyerMail(
            u.email,
            "RURALINK : réinitialisation du mot de passe",
            `Bonjour ${u.prenom || ""},\n\nVotre code pour choisir un nouveau mot de passe RURALINK est : ${code}\n\nIl est valable 15 minutes. Si vous n'avez rien demandé, ignorez ce message : votre mot de passe ne change pas.\n\nL'équipe RURALINK`,
          );
      }
      // même réponse que le compte existe ou non
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/auth/reinitialiser",
    r(async (req, res) => {
      const u = lireUtilisateur(nettoyerMail(req.body?.email));
      if (!motDePasseValide(req.body?.motdepasse))
        return res.status(400).json({ error: MSG_MDP });
      if (!u) return res.status(400).json({ error: "Code incorrect ou expiré." });
      const v = verifierCode(u.utilisateur_id, "reinitialisation", String(req.body?.code || ""));
      if (v !== "ok") return res.status(400).json({ error: MSG_CODE[v] });
      const hash = await hacherMotDePasse(req.body.motdepasse);
      const b = base();
      const t = b.maintenant();
      b.run(
        `UPDATE utilisateur SET mot_de_passe_hash = ?, mdp_change_le = ?, maj_le = ?,
                email_verifie_le = coalesce(email_verifie_le, ?)
          WHERE utilisateur_id = ?`,
        hash, t, t, t, u.utilisateur_id,
      );
      // toutes les anciennes sessions sont fermées
      b.run("DELETE FROM session WHERE utilisateur_id = ?", u.utilisateur_id);
      echecsMail.effacer(nettoyerMail(req.body?.email));
      const jeton = ouvrirSession(u.utilisateur_id, req.body?.rester === true);
      res.json({ jeton, compte: publicCompte(compteDeLaRequete({ get: () => "Bearer " + jeton })) });
    }),
  );

  app.get("/api/auth/moi", exigerCompte, (req, res) =>
    res.set("Cache-Control", "no-store").json({ compte: publicCompte(req.compte) }),
  );

  app.post("/api/auth/deconnexion", (req, res) => {
    const t = lireJeton(req);
    if (t && base()) {
      try {
        base().run("DELETE FROM session WHERE token_hash = ?", hex(t));
      } catch {}
    }
    res.json({ ok: true });
  });

  // ménage des sessions expirées
  setInterval(() => {
    try {
      base()?.store.nettoyerAuth();
    } catch {}
  }, 3600_000).unref();

  return { exigerCompte, exigerAidant };
}
