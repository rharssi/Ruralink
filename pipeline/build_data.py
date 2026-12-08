"""Construit data/data.json, data/data.js et data/analysis.json à partir des CSV bruts.

Usage (depuis la racine du projet) :
    python pipeline/build_data.py                              # lit les CSV de data/raw
    python pipeline/build_data.py --source dwh                 # lit le data warehouse PostgreSQL
    python pipeline/build_data.py --source dwh --publier       # ... et publie le résultat dans le DWH
                                                               #     (le site le lit via /api/app/data)
La connexion au DWH vient de la variable d'environnement DATABASE_URL
(ex. postgresql://postgres:motdepasse@localhost:5432/ruralink).
"""
import argparse
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import indexation as ix  # noqa: E402

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(RACINE, "data", "raw")
OUT = os.path.join(RACINE, "data")

arr = lambda a, n=2: [round(float(x), n) for x in a]  # noqa: E731
rond = lambda x: np.floor(np.asarray(x, float) + 0.5)  # arrondi « demi vers le haut » comme Math.round  # noqa: E731

ap = argparse.ArgumentParser()
ap.add_argument("--source", choices=["csv", "dwh"], default="csv", help="origine des données d'entrée")
ap.add_argument("--publier", action="store_true", help="enregistrer le résultat dans le DWH (dwh.publication_indice)")
ARGS = ap.parse_args()
CX = None
if ARGS.source == "dwh" or ARGS.publier:
    import source_dwh  # noqa: E402
    if not os.environ.get("DATABASE_URL"):
        sys.exit("DATABASE_URL manquante (ex. postgresql://postgres:motdepasse@localhost:5432/ruralink)")
    CX = source_dwh.connecter(os.environ["DATABASE_URL"])

# ---- données et imputation --------------------------------------------------
if ARGS.source == "dwh":
    df, communes, cercles = source_dwh.charger(CX)
    print("source : data warehouse PostgreSQL")
else:
    df, communes, cercles = ix.charger(RAW)
    print("source : fichiers CSV de", RAW)
D, est, src, q25, q75 = ix.imputer(df)
D, q25, q75 = np.round(D, 2), np.round(q25, 2), np.round(q75, 2)  # mêmes valeurs que celles lues par l'application
mesure = ~est
S = ix.notes(D)
w = ix.W_EXPERT

# ---- indices ---------------------------------------------------------------
IA = ix.indice_arith(S, w)
IR = ix.indice_geo(S, w)
cuts_raw = ix.jenks(IR, 4)
cuts = [int(round(c)) for c in cuts_raw]
OVR = rond(IR)
lv = ix.niveau(OVR, cuts)

# ---- privations, déséquilibre, priorité -------------------------------------
nb, c, multi = ix.privations(S, w)
sig = ix.desequilibre(S, w)
pop = df["pop"].to_numpy(float)
popq = ix.rang_percentile(pop)
prio = ix.priorite(OVR, c, popq)

# ---- profils ----------------------------------------------------------------
prof, cen, sil = ix.profils(S, mesure)
noms_profils = [ix.nommer_profil(x) for x in cen]

# ---- robustesse, incertitude, fiabilité -------------------------------------
mc_lo, mc_hi, stab = ix.monte_carlo(S, cuts, w)
e_lo, e_hi = ix.bornes_estimation(D, q25, q75, est, w)
lo = np.minimum(mc_lo, e_lo)
hi = np.maximum(mc_hi, e_hi)
fiab = ix.fiabilite(est, rond(lo), rond(hi), stab, cuts)

# ---- poids objectifs, validation --------------------------------------------
Sm = S[mesure]
w_critic = ix.critic(Sm)
w_egal = np.ones(6) / 6
var_acp, charges, pc1 = ix.acp(Sm)
rho_pc1_ia = float(ix.stats.spearmanr(pc1, ix.indice_arith(Sm, w))[0])
rho_ia_ir = float(ix.stats.spearmanr(IA, IR)[0])
alpha = ix.alpha_cronbach(Sm)
corr = np.corrcoef(Sm.T)
sens = ix.sensibilite_seuils(D, IR)
rho_w = {
    "critic": float(ix.stats.spearmanr(IR, ix.indice_geo(S, w_critic))[0]),
    "egaux": float(ix.stats.spearmanr(IR, ix.indice_geo(S, w_egal))[0]),
}
# priorité : sensibilité aux pondérations normatives
rho_prio = {}
for nom, p in (("égaux (1/3 chacun)", (1 / 3, 1 / 3, 1 / 3)), ("sans population", (0.6, 0.4, 0.0)), ("population forte", (0.3, 0.2, 0.5))):
    rho_prio[nom] = float(ix.stats.spearmanr(prio, ix.priorite(OVR, c, popq, p))[0])

# ---- structure spatiale / inégalités ----------------------------------------
ci = df.ci.to_numpy()
eta = {
    "commune": ix.eta2(IR[mesure], ci[mesure]),
    "cercle": ix.eta2(IR[mesure], df.cer.to_numpy()[mesure]),
    "fraction": ix.eta2(IR[mesure], (df.ci.astype(str) + "|" + df.frac).to_numpy()[mesure]),
}
com_stats = []
for i, (ar, fr) in enumerate(communes):
    m = ci == i
    H, A, M0 = ix.m0(pop[m], c[m], multi[m])
    com_stats.append({
        "commune": fr, "douars": int(m.sum()), "pop": int(pop[m].sum()),
        "ir_moyen": float((IR[m] * pop[m]).sum() / pop[m].sum()),
        "gini": ix.gini(IR[m], pop[m]), "H": H, "A": A, "M0": M0,
    })
Hp, Ap, M0p = ix.m0(pop, c, multi)

# ---- qualité des données ----------------------------------------------------
taille = pop / df.men.to_numpy(float)
q1, q3 = np.percentile(taille, [25, 75])
iqr = q3 - q1
anomal = [(df.code[j], df.nom[j], round(float(taille[j]), 2)) for j in np.where((taille < q1 - 3 * iqr) | (taille > q3 + 3 * iqr))[0]]

# ---- positions --------------------------------------------------------------
if ARGS.source == "dwh":
    geo, cen_com = source_dwh.positions(CX, df, len(communes))
    couches = source_dwh.couches(CX, cen_com)
else:
    geo, cen_com = ix.positions(df, RAW, len(communes))
    couches = ix.couches(RAW, cen_com)

# ---- lignes de l'application -------------------------------------------------
rows = []
for j in range(len(df)):
    r = df.iloc[j]
    rows.append([
        r.code, r.nom, int(r.ci), int(r.cer), r.frac, int(r.typ), int(r["men"]), int(r["pop"]),
        arr(D[j]), geo[j],
        [int(est[j]), int(src[j]), int(prof[j]), int(round(popq[j] * 10000)), int(rond(lo[j])), int(rond(hi[j])),
         int(round(stab[j] * 100)), int(fiab[j])],
    ])

meta = {
    "stats": [{"k": s[0], "name": s[1], "good": s[3], "bad": s[4], "w": s[5]} for s in ix.STATS],
    "cuts": cuts,
    "weights": {"expert": [round(float(x) * 100, 1) for x in w], "critic": [round(float(x) * 100, 1) for x in w_critic],
                "egaux": [round(100 / 6, 1)] * 6},
    "profils": [{"id": i, "nom": noms_profils[i], "centre": arr(cen[i], 0), "n": int((prof == i).sum()),
                 "pop": int(pop[prof == i].sum()), "ir": float(IR[prof == i].mean())} for i in range(len(cen))],
    "priorite": list(ix.PRIORITE), "seuil_privation": ix.SEUIL_PRIVATION, "seuil_multi": ix.SEUIL_MULTI,
    "mc": {"tirages": ix.MC_DRAWS, "kappa": ix.MC_KAPPA},
    "m0_province": {"H": Hp, "A": Ap, "M0": M0p},
}
blob = {"meta": meta, "communes": communes, "cercles": cercles, "rows": rows, "geo": couches}
with open(os.path.join(OUT, "data.json"), "w", encoding="utf-8") as f:
    json.dump(blob, f, ensure_ascii=False, separators=(",", ":"))
with open(os.path.join(OUT, "data.js"), "w", encoding="utf-8") as f:
    f.write("window.RURALINK_DATA=" + json.dumps(blob, ensure_ascii=False, separators=(",", ":")) + ";\n")

# ---- résultats d'analyse (utilisés par le PDF) -------------------------------
q = lambda col: [float(np.percentile(df[col].dropna(), p)) for p in (50, 90, 95)]  # noqa: E731
analysis = {
    "n_douars": len(df), "n_mesures": int(mesure.sum()), "n_estimes": int(est.sum()),
    "pop_estimes": int(pop[est].sum()), "sources_imputation": {str(k): int((src == k).sum()) for k in range(4)},
    "quantiles_distances": {s[0]: q(s[2]) for s in ix.STATS},
    "corr": corr.round(3).tolist(), "acp_variance": var_acp.round(4).tolist(), "acp_charges_pc1": charges[:, 0].round(3).tolist(),
    "rho_pc1_ia": rho_pc1_ia, "rho_ia_ir": rho_ia_ir, "alpha": alpha,
    "w_critic": w_critic.round(4).tolist(), "rho_poids": rho_w, "sensibilite_seuils": sens, "rho_priorite": rho_prio,
    "eta2": eta, "communes": com_stats, "m0_province": {"H": Hp, "A": Ap, "M0": M0p},
    "jenks_brut": [float(x) for x in cuts_raw], "cuts": cuts,
    "niveaux": {str(k): {"n": int((lv == k).sum()), "pop": int(pop[lv == k].sum())} for k in range(4)},
    "profils": meta["profils"], "silhouette": sil,
    "fiabilite": {str(k): int((fiab == k).sum()) for k in range(3)},
    "menage": {"q1": float(q1), "q3": float(q3), "min": float(taille.min()), "max": float(taille.max()), "anomalies": anomal},
    "multi_prives": int(multi.sum()), "pop_multi": int(pop[multi].sum()),
    "exacts": int(sum(g[2] for g in geo)),
    "ir_stats": {"moy": float(IR.mean()), "med": float(np.median(IR)), "ia_moy": float(IA.mean())},
    "penalite_max": float((IA - IR).max()), "penalite_moy": float((IA - IR).mean()),
}
with open(os.path.join(OUT, "analysis.json"), "w", encoding="utf-8") as f:
    json.dump(analysis, f, ensure_ascii=False, indent=1)
# vecteurs par douar pour la vérification croisée avec le JavaScript et les figures
np.savez(os.path.join(OUT, "vectors.npz"), S=S, IA=IA, IR=IR, OVR=OVR, lv=lv, nb=nb, c=c, sig=sig, prio=prio, popq=popq,
         prof=prof, lo=lo, hi=hi, stab=stab, fiab=fiab, est=est, pop=pop, ci=ci, D=D,
         codes=df.code.to_numpy(), pc1=pc1)

print("douars", len(df), "| mesurés", int(mesure.sum()), "| estimés", int(est.sum()))
print("cuts Jenks", [round(x, 1) for x in cuts_raw], "->", cuts, "| niveaux", [int((lv == k).sum()) for k in range(4)])
print("profils:", [(m["nom"], m["n"]) for m in meta["profils"]])
print("critic", np.round(w_critic * 100, 1), "| alpha", round(alpha, 3), "| ACP var", var_acp.round(3)[:3])
print("rho IA/IR", round(rho_ia_ir, 4), "| eta2", {k: round(v, 3) for k, v in eta.items()})
print("fiabilité", analysis["fiabilite"], "| multi-privés", int(multi.sum()), "| M0", round(M0p, 3))
print("taille ménage anomalies", len(anomal), "| sens", {k: round(v, 3) for k, v in sens.items()})

# ---- publication dans le data warehouse ----------------------------------------
if ARGS.publier:
    ordre_prio = np.argsort(-prio, kind="stable")
    rang = np.empty(len(prio), int)
    rang[ordre_prio] = np.arange(1, len(prio) + 1)
    calculs = [{"code": df.code.iloc[j], "indice": int(OVR[j]), "niveau": int(lv[j]), "notes": [int(x) for x in S[j]],
                "priorite": round(float(prio[j]), 2), "rang": int(rang[j])} for j in range(len(df))]
    pid = CX.execute("SELECT dwh.sp_publier_indice(%s::jsonb, %s::jsonb, %s)",
                     (json.dumps(blob, ensure_ascii=False), json.dumps(calculs), ARGS.source)).fetchone()[0]
    CX.commit()
    print(f"publié dans le DWH : publication {pid} (active) -> le site la lit via /api/app/data")
if CX is not None:
    CX.close()
