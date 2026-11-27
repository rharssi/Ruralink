# Ruralink
# RURALINK — Indice d'accès des douars de la province de Chefchaouen

Application web pour aider les donateurs à trouver **quels douars ont besoin d'aide, quel type d'aide, et par où commencer**.
792 douars · 27 communes · 6 cercles.

## Lancer l'application (VS Code)

**Option 1 — la plus simple** : double-cliquer sur `index.html` (ouvre dans le navigateur, aucun serveur requis).

**Option 2 — Live Server** : ouvrir le dossier dans VS Code → extension *Live Server* → clic droit sur `index.html` → *Open with Live Server*.

**Option 3 — terminal** :
```bash
python -m http.server 8000
# puis ouvrir http://localhost:8000
```

Aucune installation n'est nécessaire pour l'application elle-même (JavaScript pur, sans dépendance).

## Contenu du dossier

| Chemin | Rôle |
|---|---|
| `index.html`, `css/style.css`, `js/app.js` | L'application (carte, « Que donner ? », tableau, communes, « Comprendre l'indice ») |
| `data/data.js`, `data/data.json` | Données calculées lues par l'application |
| `data/raw/` | Fichiers CSV sources |
| `data/analysis.json` | Résultats d'analyse utilisés par le PDF |
| `pipeline/indexation.py` | **Tous les algorithmes** (imputation, notes, IA/IR, Jenks, privations, priorité, k-means, Monte-Carlo, CRITIC, ACP…) |
| `pipeline/build_data.py` | Exécute la chaîne de calcul et écrit les fichiers de `data/` |
| `pipeline/make_figures.py` | Génère les figures dans `docs/figures/` |
| `docs/methodologie_indexation.pdf` | **Document en français : tous les algorithmes expliqués** |
| `docs/build_pdf.py` | Régénère le PDF |

## Recalculer les données

```bash
pip install numpy pandas scipy scikit-learn matplotlib playwright
playwright install chromium          # seulement pour régénérer le PDF
python pipeline/build_data.py        # recalcule data.json, data.js, analysis.json
python pipeline/make_figures.py      # figures
python docs/build_pdf.py             # PDF
```
Les paramètres (poids, seuils, nombre de profils…) sont en tête de `pipeline/indexation.py`. Les résultats sont reproductibles (graine fixe).

## Limites à connaître

- Les distances mesurent l'accès physique, pas la qualité des services.
- 164 douars (14 864 habitants) ont des distances **estimées** ; ils sont signalés dans l'application.
- 377 positions sont approximatives (appariement par nom avec OpenStreetMap, 415 exactes). Le fond de carte satellite n'est pas intégré ; chaque douar a un lien vers Google Maps.
- Poids, seuils et formule de priorité sont des choix normatifs : voir la section 16 du PDF et les tests de sensibilité.
