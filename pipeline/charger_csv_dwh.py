"""Charge les fichiers CSV de data/raw dans le data warehouse PostgreSQL RURALINK.

Étapes : CSV -> staging.raw_record (1 ligne CSV = 1 ligne JSONB) -> dwh.sp_integrer_tout()
-> mart.sp_refresh(). Idempotent : un fichier déjà chargé (même contenu, empreinte sha256)
n'est pas rechargé.

Usage (depuis la racine du projet) :
    set DATABASE_URL=postgresql://postgres:motdepasse@localhost:5432/ruralink     (Windows)
    export DATABASE_URL=postgresql://postgres:motdepasse@localhost:5432/ruralink  (Mac/Linux)
    python pipeline/charger_csv_dwh.py                 # dossier data/raw
    python pipeline/charger_csv_dwh.py --raw autre/dossier --forcer
"""
import argparse
import csv
import fnmatch
import hashlib
import io
import json
import os
import sys

import psycopg

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# source_code attendu par les fonctions SQL (05_chargement_dwh.sql / 10_orchestration.sql)
# -> motifs de noms de fichiers (le premier fichier trouvé est utilisé)
SOURCES = [
    ("population_douars",     ["chefchaouen_population.csv"]),
    ("rgph_communes",         ["douars_rgph2024.csv"]),
    ("indicateurs_communes",  ["*indicateur*.csv", "*ipm*.csv"]),
    ("villages_osm",          ["villages.csv"]),
    ("ecoles_osm",            ["ecoles.csv"]),
    ("sante_osm",             ["*sante*.csv", "*santé*.csv"]),
    ("marches_osm",           ["*marche*.csv", "*souk*.csv"]),
    ("barrages_projets",      ["hydro_relief_barrages*.csv"]),
    ("barrages_etat",         ["hydrographie_barrages*.csv"]),
    ("routes_osm",            ["routes*.csv"]),
    ("climat_mensuel",        ["*climat*.csv"]),
    ("pluviometrie_stations", ["*pluvio*.csv"]),
    ("montagnes",             ["hydro_relief_montagnes*.csv"]),
    ("cascades",              ["hydrographie_cascades*.csv"]),
    ("oueds",                 ["*oued*.csv"]),
    ("plans_eau",             ["hydro_relief_plans_eau*.csv"]),
    ("sites_naturels",        ["*sites*naturel*.csv"]),
]
EXCLURE = ["douars_rgph2024_detail.csv"]  # identique à douars_rgph2024.csv (grain commune)


def trouver(raw, motifs):
    fichiers = sorted(f for f in os.listdir(raw) if f.lower().endswith(".csv") and f not in EXCLURE)
    for m in motifs:
        for f in fichiers:
            if fnmatch.fnmatch(f.lower(), m.lower()):
                return os.path.join(raw, f)
    return None


def lire_csv(chemin):
    """Lit un CSV en gardant les valeurs brutes (texte). Gère UTF-8 / Windows-1252 et ',' / ';'."""
    brut = open(chemin, "rb").read()
    for enc in ("utf-8-sig", "cp1252"):
        try:
            texte = brut.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    entete = texte.splitlines()[0] if texte else ""
    sep = ";" if entete.count(";") > entete.count(",") else ","
    lignes = list(csv.DictReader(io.StringIO(texte), delimiter=sep))
    propre = []
    for l in lignes:
        propre.append({(k or "").strip(): (v if v is None else v.strip()) for k, v in l.items() if k})
    return propre, hashlib.sha256(brut).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default=os.path.join(RACINE, "data", "raw"))
    ap.add_argument("--forcer", action="store_true", help="recharger même si le fichier est déjà en base")
    a = ap.parse_args()
    url = os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("DATABASE_URL manquante (ex. postgresql://postgres:motdepasse@localhost:5432/ruralink)")
    if not os.path.isdir(a.raw):
        sys.exit(f"Dossier introuvable : {a.raw}")

    with psycopg.connect(url) as cx:
        for src, motifs in SOURCES:
            chemin = trouver(a.raw, motifs)
            if not chemin:
                print(f"  - {src:24s} : aucun fichier (ignoré)")
                continue
            lignes, sha = lire_csv(chemin)
            batch = cx.execute("SELECT meta.fn_batch_demarrer(%s, %s, %s, %s)",
                               (src, os.path.basename(chemin), sha, a.forcer)).fetchone()[0]
            if batch is None:
                print(f"  = {src:24s} : {os.path.basename(chemin)} déjà chargé")
                continue
            with cx.cursor().copy("COPY staging.raw_record (batch_id, source_code, num_ligne, data) FROM STDIN") as cp:
                for i, l in enumerate(lignes, 1):
                    cp.write_row((batch, src, i, json.dumps(l, ensure_ascii=False)))
            cx.execute("UPDATE meta.batch SET statut = 'stage', nb_lignes = %s WHERE batch_id = %s", (len(lignes), batch))
            print(f"  + {src:24s} : {os.path.basename(chemin)} ({len(lignes)} lignes, batch {batch})")
        cx.commit()

        print("Intégration dans le DWH (dwh.sp_integrer_tout) ...")
        r = cx.execute("SELECT dwh.sp_integrer_tout()").fetchone()[0]
        cx.commit()
        print("  ", json.dumps(r, ensure_ascii=False)[:600])
        print("Rafraîchissement des vues (mart.sp_refresh) ...")
        cx.execute("SELECT mart.sp_refresh(true)")
        cx.commit()
        n = cx.execute("SELECT count(*) FROM mart.mv_douar_profil").fetchone()[0]
        print(f"OK : {n} douars dans mart.mv_douar_profil")


if __name__ == "__main__":
    main()
