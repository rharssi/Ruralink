"""Lecture des données d'entrée de l'indice depuis le data warehouse PostgreSQL.

Remplace, quand on lance build_data.py --source dwh :
  - indexation.charger()   (chefchaouen_population.csv + douars_rgph2024.csv)
  - indexation.positions() (villages.csv)            -> positions géocodées du DWH (dim_douar)
  - indexation.couches()   (écoles, sommets, eau)    -> dim_infrastructure, dim_geographie
Les fonctions renvoient EXACTEMENT les mêmes structures que leurs équivalents CSV :
tous les algorithmes de indexation.py restent inchangés.
"""
import random

import numpy as np
import pandas as pd
import psycopg

import indexation as ix

# colonne de l'indice (indexation.COLS) -> colonne du DWH et nom dans colonnes_imputees
MAP_DIST = {
    "distance_centre_sante_km":      ("dist_centre_sante_km",      "centre_sante"),
    "distance_ecole_primaire_km":    ("dist_ecole_primaire_km",    "ecole_primaire"),
    "distance_college_km":           ("dist_college_km",           "college"),
    "distance_lycee_km":             ("dist_lycee_km",             "lycee"),
    "distance_route_goudronnee_km":  ("dist_route_goudronnee_km",  "route_goudronnee"),
    "distance_route_carrossable_km": ("dist_route_carrossable_km", "route_carrossable"),
}
METHODES_EXACTES = ("manuel", "osm_exact_unique", "osm_exact_proche", "osm_flou")


def connecter(url):
    return psycopg.connect(url)


def _q(cx, sql, params=None):
    cur = cx.execute(sql, params or ())
    cols = [c.name for c in cur.description]
    return pd.DataFrame(cur.fetchall(), columns=cols)


def charger(cx):
    """Équivalent de indexation.charger() : (df, communes, cercles)."""
    com = _q(cx, """SELECT nom_ar, nom_fr FROM dwh.dim_commune WHERE nom_fr IS NOT NULL""")
    communes = sorted(zip(com.nom_ar, com.nom_fr), key=lambda x: x[1])
    idx = {ar: i for i, (ar, _) in enumerate(communes)}
    cercles = sorted(set(ix.CERCLES.values()))

    d = _q(cx, """
      WITH acc AS (   -- mesure HCP la plus récente de chaque douar
        SELECT DISTINCT ON (dd.code_douar) dd.code_douar, f.*
        FROM dwh.fait_accessibilite_douar f JOIN dwh.dim_douar dd USING (douar_sk)
        WHERE f.source_mesure = 'HCP_RGPH2024'
        ORDER BY dd.code_douar, f.date_mesure_key DESC
      ), pop AS (
        SELECT DISTINCT ON (dd.code_douar) dd.code_douar, p.population, p.menages
        FROM dwh.fait_population_douar p JOIN dwh.dim_douar dd USING (douar_sk)
        ORDER BY dd.code_douar, p.millesime DESC
      )
      SELECT d.code_douar, d.nom_ar, c.nom_ar AS commune_ar, d.cercle_ar, d.fraction_ar, d.type_douar_ar,
             pop.population, pop.menages, coalesce(acc.colonnes_imputees, '{}') AS imputees,
             acc.dist_centre_sante_km, acc.dist_ecole_primaire_km, acc.dist_college_km, acc.dist_lycee_km,
             acc.dist_route_goudronnee_km, acc.dist_route_carrossable_km
      FROM dwh.dim_douar d
      JOIN dwh.dim_commune c USING (commune_sk)
      LEFT JOIN pop ON pop.code_douar = d.code_douar
      LEFT JOIN acc ON acc.code_douar = d.code_douar
      WHERE d.est_courant
      ORDER BY d.code_douar""")
    if d.empty:
        raise SystemExit("Le DWH ne contient aucun douar : lancez d'abord pipeline/charger_csv_dwh.py")

    manquants = sorted(set(d.commune_ar) - set(idx))
    if manquants:
        raise SystemExit(f"Communes sans nom français dans dwh.dim_commune : {manquants}")

    df = pd.DataFrame({
        "code": d.code_douar.astype(str),
        "nom": d.nom_ar.str.strip(),
        "ci": d.commune_ar.map(idx),
        "cer": d.cercle_ar.str.strip().map(ix.CERCLES).map(cercles.index),
        "frac": d.fraction_ar.str.strip(),
        "typ": d.type_douar_ar.str.strip().map(ix.TYPES),
        "men": d.menages.astype(int),
        "pop": d.population.astype(int),
    })
    # Distances : valeurs EXACTES de la source, conservées dans la couche staging du DWH
    # (dwh.fait_accessibilite_douar les arrondit à 3 décimales, ce qui décalerait parfois
    # l'indice d'un point). Repli sur le fait d'accessibilité si le staging a été purgé.
    brut = _q(cx, """
      SELECT r.data->>'code_douar' AS code_douar, """ + ", ".join(
        f"staging.to_num(r.data->>'{c}')::float8 AS \"{c}\"" for c in MAP_DIST) + """
      FROM staging.raw_record r
      WHERE r.batch_id = (SELECT max(batch_id) FROM meta.batch
                           WHERE source_code = 'population_douars' AND statut IN ('stage', 'integre'))""")
    if len(brut):
        brut = brut.drop_duplicates("code_douar").set_index("code_douar")
        for col in MAP_DIST:
            df[col] = df.code.map(brut[col]).astype(float).to_numpy()
    else:
        # Le DWH a imputé les distances manquantes (médiane de commune) et l'a tracé dans
        # colonnes_imputees : on remet ces valeurs à vide pour que indexation.imputer()
        # applique SA méthode, comme avec les CSV.
        for col, (col_dwh, nom_imp) in MAP_DIST.items():
            v = d[col_dwh].astype(float).to_numpy(copy=True)
            imp = d.imputees.map(lambda a, n=nom_imp: n in (a or [])).to_numpy()
            v[imp] = np.nan
            df[col] = v
    for k in ("ci", "cer", "typ"):
        if df[k].isna().any():
            raise SystemExit(f"Valeurs inconnues dans la colonne {k} : vérifiez les noms de communes / cercles / types")
        df[k] = df[k].astype(int)
    return df, communes, cercles


def positions(cx, df, ncom):
    """Positions du DWH (géocodage + corrections manuelles). Même format que indexation.positions() :
    [[lat, lon, exact], ...] et {commune_index: [lat, lon]}. Les douars sans position exacte sont
    répartis autour du centre de leur commune (même méthode que l'application d'origine)."""
    g = _q(cx, """SELECT code_douar, lat::float, lng::float, geocodage_methode
                  FROM dwh.dim_douar WHERE est_courant""").set_index("code_douar")
    exact = {}
    for code in df.code:
        if code in g.index and g.at[code, "geocodage_methode"] in METHODES_EXACTES and pd.notna(g.at[code, "lat"]):
            exact[code] = (float(g.at[code, "lat"]), float(g.at[code, "lng"]))
    cen, spread = {}, {}
    for i in range(ncom):
        pts = np.array([exact[c] for c, ci in zip(df.code, df.ci) if ci == i and c in exact])
        if len(pts):
            cen[i] = (float(np.median(pts[:, 0])), float(np.median(pts[:, 1])))
            spread[i] = (max(pts[:, 0].std(), 0.02), max(pts[:, 1].std(), 0.02))
        else:   # aucune position exacte : centroïde de la commune calculé par le DWH
            c = cx.execute("""SELECT avg(d.lat)::float, avg(d.lng)::float FROM dwh.dim_douar d
                              WHERE d.est_courant AND d.code_douar = ANY(%s)""",
                           ([cd for cd, ci in zip(df.code, df.ci) if ci == i],)).fetchone()
            cen[i] = (c[0] or 35.1688, c[1] or -5.2636)
            spread[i] = (0.02, 0.02)
    out = []
    for code, ci in zip(df.code, df.ci):
        ci = int(ci)
        if code in exact:
            lat, lon = exact[code]
            fl = 1
        else:
            rnd = random.Random(code)
            while True:
                dy, dx = rnd.gauss(0, .8), rnd.gauss(0, .8)
                if dy * dy + dx * dx <= 2.2:
                    break
            lat, lon, fl = cen[ci][0] + dy * spread[ci][0], cen[ci][1] + dx * spread[ci][1], 0
        out.append([round(float(lat), 5), round(float(lon), 5), fl])
    return out, {i: [round(cen[i][0], 4), round(cen[i][1], 4)] for i in range(ncom)}


def couches(cx, cen):
    """Couches de la carte depuis le DWH. Même format que indexation.couches()."""
    sch = cx.execute("""SELECT lat::float, lng::float FROM dwh.dim_infrastructure
                        WHERE est_courant AND famille = 'education' AND lat IS NOT NULL
                        ORDER BY code_source""").fetchall()
    pk = cx.execute("""SELECT coalesce(nullif(nom, 'sans nom'), 'Sommet'), altitude_m::float, lat::float, lng::float
                       FROM dwh.dim_geographie WHERE categorie = 'sommet' AND altitude_m IS NOT NULL AND lat IS NOT NULL
                       ORDER BY geo_sk""").fetchall()
    wf = cx.execute("""SELECT nom, lat::float, lng::float FROM dwh.dim_geographie
                       WHERE categorie = 'cascade' AND lat IS NOT NULL ORDER BY geo_sk""").fetchall()
    lk = cx.execute("""SELECT lat::float, lng::float, surface_ha::float FROM dwh.dim_geographie
                       WHERE categorie = 'plan_eau' AND surface_ha >= 1 AND lat IS NOT NULL ORDER BY geo_sk""").fetchall()
    return {
        "sch": [[round(a, 4), round(b, 4)] for a, b in sch],
        "pk": [[n, int(a), round(la, 4), round(lo, 4)] for n, a, la, lo in pk],
        "wf": [[n, la, lo] for n, la, lo in wf],
        "lk": [[round(la, 4), round(lo, 4), round(h, 1)] for la, lo, h in lk],
        "cen": [cen[i] for i in sorted(cen)], "city": [35.1688, -5.2636],
    }