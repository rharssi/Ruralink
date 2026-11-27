"""RURALINK - algorithmes d'indexation des douars (province de Chefchaouen).

Ce module contient TOUS les calculs mathématiques du projet. Chaque fonction
correspond à une section du document docs/methodologie_indexation.pdf.
Les formules « live » (qui dépendent des poids choisis dans l'application) sont
reproduites à l'identique dans js/app.js.

Dépendances : numpy, pandas, scipy, scikit-learn.
"""
import json
import random
import re

import numpy as np
import pandas as pd
from scipy import stats
from sklearn.cluster import KMeans
from sklearn.metrics import silhouette_score

# --------------------------------------------------------------------------
# 0. Paramètres
# --------------------------------------------------------------------------
# (code, nom, colonne source, distance "bonne" g en km, distance "mauvaise" b en km, poids expert en %)
STATS = [
    ("SAN", "Santé", "distance_centre_sante_km", 2.5, 24.0, 25),
    ("PRI", "Primaire", "distance_ecole_primaire_km", 0.5, 4.0, 15),
    ("COL", "Collège", "distance_college_km", 3.0, 25.0, 15),
    ("LYC", "Lycée", "distance_lycee_km", 4.0, 34.0, 15),
    ("ROU", "Route", "distance_route_goudronnee_km", 0.5, 17.0, 20),
    ("PIS", "Piste", "distance_route_carrossable_km", 0.0, 2.5, 10),
]
COLS = [s[2] for s in STATS]
G = np.array([s[3] for s in STATS])
B = np.array([s[4] for s in STATS])
W_EXPERT = np.array([s[5] for s in STATS], dtype=float)
W_EXPERT /= W_EXPERT.sum()

NOTE_MIN, NOTE_MAX = 5.0, 99.0
SEUIL_PRIVATION = 55      # une note < 55 = privation (Alkire-Foster)
SEUIL_MULTI = 1 / 3       # multi-privé si la part pondérée de privations >= 1/3
PRIORITE = (0.45, 0.25, 0.30)  # sévérité, intensité de privation, rang de population
K_PROFILS = 6
MC_DRAWS, MC_KAPPA = 2000, 40  # Monte-Carlo : tirages et concentration de Dirichlet
SEED = 7

CERCLES = {"باب برد": "Bab Berred", "باب تازة": "Bab Taza", "بني احمد": "Beni Ahmed",
           "بواحمد": "Bou Ahmed", "بو أحمد": "Bou Ahmed", "الجبهة": "Jebha"}
TYPES = {"دوار مجمع": 0, "دوار مجزأ": 1, "دوار مشتت": 2}  # groupé / éclaté / dispersé


# --------------------------------------------------------------------------
# 1. Chargement
# --------------------------------------------------------------------------
def charger(raw):
    d = pd.read_csv(f"{raw}/chefchaouen_population.csv")
    c = pd.read_csv(f"{raw}/douars_rgph2024.csv")
    com = c[["commune_arabe", "commune"]].drop_duplicates()
    communes = sorted(zip(com.commune_arabe, com.commune), key=lambda x: x[1])
    idx = {ar: i for i, (ar, _) in enumerate(communes)}
    cercles = sorted(set(CERCLES.values()))
    df = pd.DataFrame({
        "code": d.code_douar.astype(int).astype(str),
        "nom": d.nom_douar.str.strip(),
        "ci": d.commune.map(idx),
        "cer": d.cercle.map(CERCLES).map(cercles.index),
        "frac": d.fraction.str.strip(),
        "typ": d.type_douar.map(TYPES),
        "men": d.nombre_menages.astype(int),
        "pop": d.population.astype(int),
    })
    for k in COLS:
        df[k] = d[k].astype(float)
    return df, communes, cercles


# --------------------------------------------------------------------------
# 2. Imputation hiérarchique (douars sans distances)
# --------------------------------------------------------------------------
def imputer(df):
    """Médiane de la fraction (>= 2 douars mesurés), sinon de la commune, sinon de la province.
    Renvoie les distances complètes, la source (0 mesuré, 1 fraction, 2 commune, 3 province)
    et les quartiles Q25/Q75 du groupe utilisé (pour l'intervalle d'incertitude)."""
    X = df[COLS].to_numpy(float)
    mesure = ~np.isnan(X).any(axis=1)
    D = X.copy()
    src = np.zeros(len(df), int)
    q25, q75 = X.copy(), X.copy()
    prov = np.nanmedian(X[mesure], axis=0)
    pq25, pq75 = np.nanpercentile(X[mesure], 25, axis=0), np.nanpercentile(X[mesure], 75, axis=0)
    for j in np.where(~mesure)[0]:
        f = (df.ci == df.ci[j]) & (df.frac == df.frac[j]) & mesure
        c = (df.ci == df.ci[j]) & mesure
        if f.sum() >= 2:
            g, s = f, 1
        elif c.sum() >= 2:
            g, s = c, 2
        else:
            g, s = None, 3
        if g is None:
            D[j], q25[j], q75[j] = prov, pq25, pq75
        else:
            D[j] = np.median(X[g.to_numpy()], axis=0)
            q25[j] = np.percentile(X[g.to_numpy()], 25, axis=0)
            q75[j] = np.percentile(X[g.to_numpy()], 75, axis=0)
        src[j] = s
    return D, ~mesure, src, q25, q75


# --------------------------------------------------------------------------
# 3. Notation, indices, niveaux
# --------------------------------------------------------------------------
def notes(D, g=G, b=B):
    """Note linéaire par morceaux : 99 si d <= g, 5 si d >= b, arrondie à l'entier (demi vers le haut)."""
    t = np.clip((D - g) / (b - g), 0, 1)
    return np.floor(NOTE_MAX - (NOTE_MAX - NOTE_MIN) * t + 0.5)


def indice_arith(S, w=W_EXPERT):
    return (S * w).sum(axis=1) / w.sum()


def indice_geo(S, w=W_EXPERT):
    """Moyenne géométrique pondérée : indice renforcé (non compensatoire)."""
    return np.exp((np.log(S) * w).sum(axis=1) / w.sum())


def jenks(values, k=4):
    """Ruptures naturelles de Jenks (Fisher) : minimise la variance intra-classes. Retourne k-1 seuils."""
    x = np.sort(np.asarray(values, float))
    n = len(x)
    c1, c2 = np.concatenate([[0], np.cumsum(x)]), np.concatenate([[0], np.cumsum(x * x)])

    def cost(i, j):  # SSE de x[i:j]
        m = j - i
        s = c1[j] - c1[i]
        return (c2[j] - c2[i]) - s * s / m

    INF = 1e18
    dp = np.full((k + 1, n + 1), INF)
    bk = np.zeros((k + 1, n + 1), int)
    dp[0][0] = 0
    for kk in range(1, k + 1):
        for j in range(kk, n + 1):
            for i in range(kk - 1, j):
                v = dp[kk - 1][i] + cost(i, j)
                if v < dp[kk][j]:
                    dp[kk][j], bk[kk][j] = v, i
    cuts, j = [], n
    for kk in range(k, 1, -1):
        j = bk[kk][j]
        cuts.append((x[j - 1] + x[j]) / 2)
    return sorted(cuts)


def niveau(ir, cuts):
    return np.digitize(ir, cuts)  # 0 critique, 1 élevé, 2 modéré, 3 faible


# --------------------------------------------------------------------------
# 4. Privations (méthode d'Alkire-Foster) et déséquilibre
# --------------------------------------------------------------------------
def privations(S, w=W_EXPERT, z=SEUIL_PRIVATION):
    dep = (S < z).astype(float)
    nb = dep.sum(axis=1)
    c = (dep * w).sum(axis=1) / w.sum()       # intensité de privation c_j in [0, 1]
    return nb, c, c >= SEUIL_MULTI


def desequilibre(S, w=W_EXPERT):
    m = (S * w).sum(axis=1) / w.sum()
    return np.sqrt((w * (S - m[:, None]) ** 2).sum(axis=1) / w.sum())


def m0(pop, c, multi):
    """M0 = H x A (Alkire-Foster) pondéré par la population : H = part de population multi-privée,
    A = intensité moyenne chez les multi-privés."""
    P = pop.sum()
    H = pop[multi].sum() / P if P else 0
    A = (pop[multi] * c[multi]).sum() / pop[multi].sum() if multi.any() else 0
    return H, A, H * A


# --------------------------------------------------------------------------
# 5. Priorité d'intervention
# --------------------------------------------------------------------------
def rang_percentile(x):
    r = stats.rankdata(x, method="average")
    return (r - 1) / (len(x) - 1)


def priorite(ir, c, popq, p=PRIORITE):
    sev = (100 - ir) / 100
    return 100 * (p[0] * sev + p[1] * c + p[2] * popq)


# --------------------------------------------------------------------------
# 6. Profils de douars (k-means sur notes standardisées)
# --------------------------------------------------------------------------
def profils(S, mesure, k=K_PROFILS):
    mu, sd = S[mesure].mean(0), S[mesure].std(0)
    Z = (S - mu) / sd
    km = KMeans(k, n_init=50, random_state=SEED).fit(Z[mesure])
    sil = {kk: float(silhouette_score(Z[mesure], KMeans(kk, n_init=30, random_state=SEED).fit(Z[mesure]).labels_))
           for kk in range(3, 9)}
    lab = km.predict(Z)  # les douars estimés sont rattachés au centre le plus proche
    cen = np.array([S[mesure][km.labels_[:mesure.sum()] == c].mean(0) for c in range(k)])
    # ordre : du plus en besoin au mieux desservi (moyenne géométrique des notes du centre)
    ordre = np.argsort(np.exp(np.log(cen).mean(1)))
    remap = {int(old): new for new, old in enumerate(ordre)}
    lab = np.array([remap[int(x)] for x in lab])
    cen = cen[ordre]
    return lab, cen, sil


def nommer_profil(c):
    """Nom lisible à partir des notes moyennes du centre (c : 6 notes)."""
    mots = {0: "santé", 1: "primaire", 2: "collège", 3: "lycée", 4: "route", 5: "piste"}
    bas = [(c[i], mots[i]) for i in range(6) if c[i] < 50]
    if not bas:
        return "Bien desservi" if c.mean() >= 80 else "Accès correct, secondaire à surveiller"
    bas.sort()
    noms = [m for _, m in bas][:3]
    if len(bas) >= 5:
        return "Isolement général"
    return "Éloigné de : " + ", ".join(noms)


# --------------------------------------------------------------------------
# 7. Incertitude et robustesse (Monte-Carlo) + fiabilité
# --------------------------------------------------------------------------
def monte_carlo(S, cuts, w=W_EXPERT, n=MC_DRAWS, kappa=MC_KAPPA):
    """Perturbe les poids (loi de Dirichlet centrée sur les poids experts) et mesure la stabilité de l'indice."""
    rng = np.random.default_rng(SEED)
    W = rng.dirichlet(kappa * w, size=n)                 # n x 6
    IR = np.exp(np.log(S) @ W.T)                          # douars x n (W somme à 1)
    lv0 = niveau(indice_geo(S, w), cuts)
    stab = (niveau(IR, cuts) == lv0[:, None]).mean(axis=1)
    return np.percentile(IR, 5, axis=1), np.percentile(IR, 95, axis=1), stab


def fiabilite(est, lo, hi, stab, cuts):
    """0 faible, 1 moyenne, 2 haute."""
    f = np.zeros(len(lo), int)
    lvlo, lvhi = niveau(lo, cuts), niveau(hi, cuts)
    for j in range(len(f)):
        if not est[j]:
            f[j] = 2 if stab[j] >= 0.9 else 1 if stab[j] >= 0.7 else 0
        else:
            f[j] = 1 if (lvlo[j] == lvhi[j] and stab[j] >= 0.7) else 0
    return f


def bornes_estimation(D, q25, q75, est, w=W_EXPERT):
    """Intervalle de l'indice quand les distances sont imputées (quartiles du groupe)."""
    lo = indice_geo(notes(np.where(est[:, None], q75, D)), w)   # distances plus grandes -> indice plus bas
    hi = indice_geo(notes(np.where(est[:, None], q25, D)), w)
    return lo, hi


# --------------------------------------------------------------------------
# 8. Poids objectifs et validation statistique
# --------------------------------------------------------------------------
def critic(S):
    """CRITIC (Diakoulaki, 1995) : poids selon contraste (écart-type) et conflit (1 - corrélation)."""
    Z = (S - S.min(0)) / (S.max(0) - S.min(0))
    sd, r = Z.std(0, ddof=1), np.corrcoef(Z.T)
    C = sd * (1 - r).sum(axis=0)
    return C / C.sum()


def acp(S):
    Z = (S - S.mean(0)) / S.std(0, ddof=1)
    cov = np.cov(Z.T)
    val, vec = np.linalg.eigh(cov)
    o = np.argsort(val)[::-1]
    val, vec = val[o], vec[:, o]
    if vec[:, 0].sum() < 0:
        vec[:, 0] = -vec[:, 0]
    return val / val.sum(), vec, Z @ vec[:, 0]


def alpha_cronbach(S):
    Z = (S - S.mean(0)) / S.std(0, ddof=1)
    k = Z.shape[1]
    return float(k / (k - 1) * (1 - Z.var(0, ddof=1).sum() / Z.sum(1).var(ddof=1)))


def eta2(x, groupes):
    """Part de variance expliquée par un regroupement (rapport de corrélation η²)."""
    x = np.asarray(x, float)
    tot = ((x - x.mean()) ** 2).sum()
    inter = sum(len(x[groupes == g]) * (x[groupes == g].mean() - x.mean()) ** 2 for g in np.unique(groupes))
    return float(inter / tot)


def gini(x, w):
    o = np.argsort(x)
    x, w = np.asarray(x, float)[o], np.asarray(w, float)[o]
    cw = np.cumsum(w) / w.sum()
    cx = np.cumsum(x * w) / (x * w).sum()
    return float(1 - np.sum((cw - np.concatenate([[0], cw[:-1]])) * (cx + np.concatenate([[0], cx[:-1]]))))


def sensibilite_seuils(D, ir0, delta=0.2):
    """Corrélation de Spearman entre le classement de base et celui obtenu quand tous les seuils g, b varient de ±delta."""
    res = {}
    for nom, fg, fb in (("b -20 %", 1, 1 - delta), ("b +20 %", 1, 1 + delta), ("g -20 %", 1 - delta, 1), ("g +20 %", 1 + delta, 1)):
        ir = indice_geo(notes(D, G * fg, B * fb))
        res[nom] = float(stats.spearmanr(ir0, ir)[0])
    return res


# --------------------------------------------------------------------------
# 9. Positions géographiques (appariement OpenStreetMap par le nom)
# --------------------------------------------------------------------------
def _norm(s):
    s = re.sub(r"[ً-ٟـ]", "", str(s))
    s = re.sub("[أإآ]", "ا", s).replace("ة", "ه").replace("ى", "ي")
    return re.sub(r"\s+", " ", s).strip()


def positions(df, raw, ncom):
    """Apparie les noms de douars aux villages OSM. Si plusieurs candidats, on garde celui le plus proche
    du centroïde de la commune (calculé sur les appariements sans ambiguïté), à moins de 0,2 degré.
    Les douars sans appariement sont placés de façon APPROXIMATIVE dans leur commune (loi normale)."""
    v = pd.read_csv(f"{raw}/villages.csv").dropna(subset=["nom_ar"])
    v["k"] = v.nom_ar.map(_norm)
    cands = {k: list(zip(g.lat, g.lon)) for k, g in v.groupby("k")}
    dk = df.nom.map(_norm).tolist()
    cnt = pd.Series(dk).value_counts().to_dict()
    pts = {i: [] for i in range(ncom)}
    for ci, k in zip(df.ci, dk):
        if len(cands.get(k, [])) == 1 and cnt[k] == 1:
            pts[ci].append(cands[k][0])
    cen = {i: (np.median([p[0] for p in ps]), np.median([p[1] for p in ps])) for i, ps in pts.items()}
    order = []
    for idx, (ci, k) in enumerate(zip(df.ci, dk)):
        for c in cands.get(k, []):
            dist = np.hypot(c[0] - cen[ci][0], (c[1] - cen[ci][1]) * 0.82)
            if dist <= 0.2:
                order.append((dist, idx, c))
    assign, used = {}, set()
    for dist, idx, c in sorted(order):
        if idx in assign or c in used:
            continue
        assign[idx] = c
        used.add(c)
    ex = {i: [] for i in range(ncom)}
    for idx, c in assign.items():
        ex[int(df.ci.iloc[idx])].append(c)
    spread = {}
    for i, ps in ex.items():
        a = np.array(ps)
        spread[i] = (max(a[:, 0].std(), 0.02), max(a[:, 1].std(), 0.02))
        cen[i] = (float(np.median(a[:, 0])), float(np.median(a[:, 1])))
    out = []
    for idx in range(len(df)):
        ci = int(df.ci.iloc[idx])
        if idx in assign:
            lat, lon = assign[idx]
            fl = 1
        else:
            rnd = random.Random(df.code.iloc[idx])
            while True:
                dy, dx = rnd.gauss(0, .8), rnd.gauss(0, .8)
                if dy * dy + dx * dx <= 2.2:
                    break
            lat, lon, fl = cen[ci][0] + dy * spread[ci][0], cen[ci][1] + dx * spread[ci][1], 0
        out.append([round(float(lat), 5), round(float(lon), 5), fl])
    return out, {i: [round(cen[i][0], 4), round(cen[i][1], 4)] for i in range(ncom)}


def couches(raw, cen):
    e = pd.read_csv(f"{raw}/ecoles.csv")
    pk = pd.read_csv(f"{raw}/hydro_relief_montagnes.csv")
    pk = pk[pk.type.str.contains("Sommet", na=False) & pk.altitude_m.notna()]
    wf = pd.read_csv(f"{raw}/hydrographie_cascades.csv")
    lk = pd.read_csv(f"{raw}/hydro_relief_plans_eau.csv")
    lk = lk[lk.surface_ha >= 1]
    return {
        "sch": [[round(a, 4), round(b, 4)] for a, b in zip(e.lat, e.lon)],
        "pk": [[n if n != "sans nom" else "Sommet", int(a), round(la, 4), round(lo, 4)]
               for n, a, la, lo in zip(pk.nom, pk.altitude_m, pk.latitude, pk.longitude)],
        "wf": [[n, la, lo] for n, la, lo in zip(wf.nom, wf.latitude, wf.longitude)],
        "lk": [[round(la, 4), round(lo, 4), round(h, 1)] for la, lo, h in zip(lk.latitude, lk.longitude, lk.surface_ha)],
        "cen": [cen[i] for i in sorted(cen)], "city": [35.1688, -5.2636],
    }
