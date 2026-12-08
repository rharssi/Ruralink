# RURALINK — Indice d'accès des douars de la province de Chefchaouen

Application web pour aider les donateurs à trouver **quels douars ont besoin d'aide, quel type d'aide, et par où commencer**.
792 douars · 27 communes · 5 cercles. Site + assistant IA (Gemini) + comptes + besoins déclarés + suivi des interventions.

## Démarrer (le plus simple)

Prérequis : **Node.js** (https://nodejs.org, version LTS). Rien d'autre : la base de données est un fichier SQLite créé automatiquement.

**Dans VS Code**
1. *Fichier ▸ Ouvrir le dossier…* ▸ choisir le dossier `ruralink`.
2. Ouvrir le terminal (`Ctrl+ù` ou *Terminal ▸ Nouveau terminal*) et taper :
   ```bash
   npm install
   npm start
   ```
   (la première fois seulement pour `npm install`)
3. Ouvrir **http://localhost:3000**. Arrêter : `Ctrl+C` dans le terminal.

Variante : touche **F5** (lancement préconfiguré dans `.vscode/`), ou double-clic sur **`start.bat`** (Windows) / **`start.sh`** (Mac, Linux), qui font tout (installation, `.env`, ouverture du navigateur).

L'assistant IA a besoin d'une clé Gemini gratuite (https://aistudio.google.com/apikey) dans le fichier `.env` (`GEMINI_API_KEY=`). Sans clé, tout le reste fonctionne.

## Tester la connexion

Au premier lancement, deux **comptes de test** sont créés et affichés dans le terminal (mot de passe `Demo1234`) :

| Compte | Où l'utiliser |
|---|---|
| `aidant@demo.ma` | page **Interventions** (prendre en charge un besoin, planifier, clôturer) |
| `habitant@demo.ma` | page **Besoin d'aide** (déclarer un besoin, « Mes besoins ») |

Vous pouvez aussi **créer un compte** : sans serveur de mail configuré, il est validé tout de suite (aucun code à saisir).
Parcours de test conseillé : connectez-vous en habitant → déclarez un besoin → déconnectez-vous → connectez-vous en aidant → « Prendre en charge » → *Démarrer* → *Clôturer* → revenez en habitant : le besoin est « satisfait ».
Pour repartir de zéro : arrêter le serveur et supprimer `database/ruralink.db`. Pour ne pas créer les comptes de test : `RURALINK_DEMO=0` dans `.env`.

## Organisation du dossier

| Chemin | Rôle |
|---|---|
| `index.html`, `css/`, `js/`, `assets/`, `vendor/leaflet/` | Le site (JavaScript pur, sans dépendance) |
| `data/` | Données calculées lues par le site (`data.js`, `data.json`, `analysis.json`…) ; `data/raw/` : CSV sources |
| `server/server.js` | Serveur : sert le site, assistant IA, routes `/api/…` |
| `server/auth.js` | Inscription, connexion, mot de passe oublié, sessions |
| `server/db.js` | Base SQLite : besoins déclarés, interventions, statuts |
| `server/demo.js` | Comptes de test du premier lancement |
| `database/schema.sql` | Structure de la base ; `database/ruralink.db` est créé automatiquement |
| `archive/postgres/` | Ancienne version PostgreSQL (non utilisée, gardée pour mémoire) |
| `pipeline/` | Calcul de l'indice (Python) : `indexation.py` contient tous les algorithmes |
| `docs/` | `RURALINK_Documentation_Projet.pdf` (projet de A à Z), `RURALINK_Guide_Lancement.pdf` (avant le lancement), `methodologie_indexation.pdf` (algorithmes), `DEPLOY.md` |
| `.env` | Votre configuration locale (clés, port) — ne jamais le partager ; modèle : `.env.example` |
| `archive/` | Éléments non utilisés par le site : ancienne base PostgreSQL, composants React, anciens fichiers |

## Configuration (`.env`)

| Variable | Rôle |
|---|---|
| `GEMINI_API_KEY` | Clé de l'assistant IA (facultative) |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Modèle principal et modèle de secours |
| `PORT` | Port du site (3000 par défaut) |
| `RURALINK_ADMIN_CODE` | Active l'export CSV des interventions (8 caractères minimum) |
| `GOOGLE_ROUTES_KEY` | Distances par la route pour le guidage (facultatif) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Envoi des codes par mail (facultatif) |
| `DB_FILE` | Autre emplacement du fichier SQLite (facultatif) |
| `RURALINK_DEMO=0` | Ne pas créer les comptes de test |

## Navigation du site

Menu latéral (bouton ☰, fermeture : ×, Échap ou clic à côté) :
- *Explorer* : Carte, Tableau, Communes, Comprendre l'indice, Pluie et alertes
- *Agir* : Que donner ?, **Besoin d'aide** (compte « j'ai besoin d'aide »), **Interventions** (compte aidant)
- *Aide* : Assistant IA

## Comptes

- **« J'ai besoin d'aide »** (page Besoin d'aide) : prénom, nom, mail, téléphone, douar, adresse ou lieu-dit, profil (habitant, chef de douar, association locale, enseignant ou agent de santé, autorité locale). Permet de déclarer des besoins (10 par jour au plus) et de suivre **« Mes besoins »** : en attente, pris en charge (nom de l'aidant, date prévue), aide reçue. Ses coordonnées ne sont jamais montrées aux aidants.
- **Aidant** (page Interventions) : même identité, profil (étudiant, bénévole, association, donateur, santé, enseignant, autorité locale, entreprise, autre), organisation facultative.
- **Sécurité** : mots de passe hachés (scrypt avec sel), jetons de session aléatoires dont seule l'empreinte est stockée, 5 essais de mot de passe par compte toutes les 15 minutes, 30 actions par IP toutes les 10 minutes, réponses identiques que le mail existe ou non. « Se souvenir de moi » : session de 30 jours, sinon 12 heures au plus.
- **Mail** : sans `SMTP_HOST`, les comptes sont validés directement et les codes (« mot de passe oublié ») s'affichent dans le terminal du serveur. Avec SMTP, un code à 6 chiffres est envoyé (15 minutes, 5 essais).
- En ligne, servir le site en **HTTPS** (voir `docs/DEPLOY.md`).

## Besoins et interventions

- **Besoin déclaré** : douar, type, urgence (1 à 5), nombre de personnes, description. Aucun nom ni téléphone n'est publié (loi 09-08). Un même besoin ne peut pas être déclaré deux fois en 24 h pour un douar.
- **Intervention** : un aidant prend en charge un besoin (ou planifie librement) : *planifiée* → *en cours* → *réalisée*, ou *annulée* avec motif obligatoire. Une intervention réalisée ou annulée ne peut plus changer.
- Le besoin suit l'intervention : *en attente* → *pris en charge* → *satisfait* ; si l'intervention est annulée, il redevient *en attente*. Un besoin encore en attente peut être retiré avec un motif.
- Chaque changement de statut est gardé dans un journal (qui, quand).
- **Export CSV** réservé à l'administratrice : lien discret « Accès administrateur » en bas de l'onglet Interventions, protégé par `RURALINK_ADMIN_CODE` (10 essais par minute et par IP).
- Sans serveur lancé (double-clic sur `index.html`), les interventions restent dans le navigateur (démo) ; les comptes exigent le serveur.

## Vue satellite Google Maps (facultatif)

La carte fonctionne sans Google. Pour le fond satellite : copier `js/config.example.js` en `js/config.js`, y mettre `GOOGLE_MAPS_KEY`, et restreindre la clé aux domaines `http://localhost:*/*` dans Google Cloud Console. ⚠ `js/config.js` est lisible par quiconque ouvre le site : n'y mettez que des clés restreintes, et ne le partagez pas.

## Recalculer les données

```bash
pip install numpy pandas scipy scikit-learn matplotlib playwright
playwright install chromium          # seulement pour régénérer le PDF
python pipeline/build_data.py        # recalcule data.json, data.js, analysis.json
python pipeline/make_figures.py      # figures
python docs/build_pdf.py             # PDF
```
Les paramètres (poids, seuils…) sont en tête de `pipeline/indexation.py`. Résultats reproductibles (graine fixe).
`pipeline/charger_csv_dwh.py` et `pipeline/source_dwh.py` ne servent qu'avec l'ancien entrepôt PostgreSQL (facultatif, voir `archive/postgres/`).

## Limites à connaître

- Les distances mesurent l'accès physique, pas la qualité des services.
- 164 douars (14 864 habitants) ont des distances **estimées** ; ils sont signalés dans l'application.
- 336 positions sont approximatives (appariement par nom avec OpenStreetMap, 456 exactes).
- Poids, seuils et formule de priorité sont des choix normatifs : voir la section 16 du PDF et les tests de sensibilité.

