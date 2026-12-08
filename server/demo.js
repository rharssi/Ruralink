/* RURALINK — comptes de démonstration (pour tester la connexion en local).
   Créés une seule fois, au premier lancement, quand la base ne contient encore aucun compte.
   Jamais créés si un serveur de mail (SMTP_HOST) est configuré, en production (NODE_ENV=production)
   ou si .env contient RURALINK_DEMO=0. Pour les supprimer : effacer database/ruralink.db. */
import { randomUUID } from "node:crypto";
import { hacherMotDePasse } from "./auth.js";

export const COMPTES_DEMO = [
  { email: "aidant@demo.ma", motdepasse: "Demo1234", role: "aidant", profil: "benevole", prenom: "Amine", nom: "Demo", type: "benevole", libelle: "Compte aidant (page Interventions)" },
  { email: "habitant@demo.ma", motdepasse: "Demo1234", role: "beneficiaire", profil: "habitant", prenom: "Fatima", nom: "Demo", type: "foyer", libelle: "Compte « j'ai besoin d'aide » (page Besoin d'aide)" },
];

export async function comptesDemo(bdd, douar) {
  if (process.env.RURALINK_DEMO === "0" || process.env.NODE_ENV === "production" || process.env.SMTP_HOST) return;
  try {
    if (bdd.get("SELECT count(*) AS n FROM utilisateur").n > 0) return;
    for (const c of COMPTES_DEMO) {
      const hash = await hacherMotDePasse(c.motdepasse);
      bdd.tx(() => {
        const t = bdd.maintenant();
        const uid = randomUUID();
        const aid = randomUUID();
        const benef = c.role === "beneficiaire";
        bdd.run(
          `INSERT INTO utilisateur (utilisateur_id, email, mot_de_passe_hash, role_app, prenom, nom, profil, email_verifie_le, cree_le, maj_le)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          uid, c.email, hash, c.role, c.prenom, c.nom, c.profil, t, t, t,
        );
        bdd.run(
          `INSERT INTO acteur (acteur_id, utilisateur_id, role_acteur, type_acteur, nom_affiche, code_douar, cree_le, maj_le)
           VALUES (?,?,?,?,?,?,?,?)`,
          aid, uid, c.role, c.type, `${c.prenom} ${c.nom}`, benef ? douar : null, t, t,
        );
        bdd.run(
          `INSERT INTO acteur_contact (acteur_id, nom_complet, telephone, email, adresse, consentement, consentement_le)
           VALUES (?,?,?,?,?,1,?)`,
          aid, `${c.prenom} ${c.nom}`, "+212600000000", c.email, "Adresse de démonstration", t,
        );
      });
    }
    console.log(
      "\n┌─ COMPTES DE TEST (créés automatiquement, mot de passe : " + COMPTES_DEMO[0].motdepasse + ") ─────────────\n" +
        COMPTES_DEMO.map((c) => `│  ${c.email.padEnd(18)} ${c.libelle}`).join("\n") +
        "\n└─ Désactivation : RURALINK_DEMO=0 dans .env · suppression : effacer database/ruralink.db\n",
    );
  } catch (e) {
    console.warn("Comptes de démonstration non créés :", e.message);
  }
}
