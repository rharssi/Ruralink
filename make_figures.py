"""Génère les figures du document docs/methodologie_indexation.pdf (dossier docs/figures).
Usage : python pipeline/make_figures.py   (après build_data.py)"""
import json
import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
import indexation as ix  # noqa: E402

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(RACINE, "data")
OUT = os.path.join(RACINE, "docs", "figures")
os.makedirs(OUT, exist_ok=True)
A = json.load(open(os.path.join(DATA, "analysis.json"), encoding="utf-8"))
V = np.load(os.path.join(DATA, "vectors.npz"), allow_pickle=True)
S, IA, IR, OVR, lv = V["S"], V["IA"], V["IR"], V["OVR"], V["lv"]
lo, hi, est, prof, pop = V["lo"], V["hi"], V["est"], V["prof"], V["pop"]
NOMS = [s[1] for s in ix.STATS]
COUL = ["#e5484d", "#e08a00", "#2f6fe4", "#0f9d78"]
NIV = ["Critique", "Élevé", "Modéré", "Faible"]
plt.rcParams.update({"font.size": 10, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.titleweight": "bold", "figure.dpi": 150})


def save(name):
    plt.tight_layout()
    plt.savefig(os.path.join(OUT, name), dpi=170)
    plt.close()


# 1. courbes de notation
fig, ax = plt.subplots(figsize=(7.2, 3.6))
for i, (k, nom, _, g, b, _) in enumerate(ix.STATS):
    x = np.linspace(0, b * 1.25, 200)
    ax.plot(x / b * 100, ix.notes(x[:, None] * np.ones((1, 6)), ix.G, ix.B)[:, i], label=f"{nom} ({g:g} à {b:g} km)", lw=2)
ax.set_xlabel("Distance exprimée en % de la distance « mauvaise » b")
ax.set_ylabel("Note (5 à 99)")
ax.set_title("Fonction de notation : linéaire entre la distance « bonne » g et « mauvaise » b")
ax.legend(fontsize=8, frameon=False)
save("fig_notation.png")

# 2. matrice de corrélation
C = np.array(A["corr"])
fig, ax = plt.subplots(figsize=(4.6, 4))
im = ax.imshow(C, cmap="RdBu_r", vmin=-1, vmax=1)
ax.set_xticks(range(6), NOMS, rotation=45, ha="right")
ax.set_yticks(range(6), NOMS)
for i in range(6):
    for j in range(6):
        ax.text(j, i, f"{C[i, j]:.2f}", ha="center", va="center", fontsize=8, color="white" if abs(C[i, j]) > .6 else "black")
ax.set_title("Corrélation entre les six notes")
plt.colorbar(im, fraction=.046)
save("fig_correlation.png")

# 3. ACP
fig, axs = plt.subplots(1, 2, figsize=(7.4, 3.2))
v = np.array(A["acp_variance"]) * 100
axs[0].bar(range(1, 7), v, color="#2f6fe4")
axs[0].plot(range(1, 7), np.cumsum(v), "o-", color="#e08a00", label="cumulé")
axs[0].set_xlabel("Composante")
axs[0].set_ylabel("Variance expliquée (%)")
axs[0].legend(frameon=False)
axs[0].set_title("Valeurs propres")
axs[1].barh(NOMS[::-1], np.array(A["acp_charges_pc1"])[::-1], color="#0f9d78")
axs[1].set_title("Charges de la composante 1")
save("fig_acp.png")

# 4. indice simple vs renforcé
fig, ax = plt.subplots(figsize=(5.2, 4.4))
for k in range(4):
    m = lv == k
    ax.scatter(IA[m], IR[m], s=9, c=COUL[k], label=NIV[k], alpha=.8)
ax.plot([0, 100], [0, 100], "k--", lw=.8)
ax.set_xlabel("Indice d'accès IA (moyenne simple)")
ax.set_ylabel("Indice renforcé IR (moyenne géométrique)")
ax.set_title("IR ≤ IA : les déséquilibres sont pénalisés")
ax.legend(frameon=False, fontsize=8)
save("fig_ia_ir.png")

# 5. Jenks
fig, ax = plt.subplots(figsize=(7.2, 3.3))
ax.hist(IR, bins=45, color="#9aa5b1")
for c_ in A["jenks_brut"]:
    ax.axvline(c_, color="#0d0d0d", lw=1.4, ls="--")
    ax.text(c_ + .6, ax.get_ylim()[1] * .92, f"{c_:.1f}", fontsize=8)
ax.set_xlabel("Indice renforcé IR")
ax.set_ylabel("Nombre de douars")
ax.set_title("Ruptures naturelles de Jenks (4 niveaux)")
save("fig_jenks.png")

# 6. profils
P = A["profils"]
fig, ax = plt.subplots(figsize=(7.2, 3.6))
M = np.array([p["centre"] for p in P])
im = ax.imshow(M, cmap="RdYlGn", vmin=5, vmax=99, aspect="auto")
ax.set_xticks(range(6), NOMS)
ax.set_yticks(range(6), [f"{p['nom']}\n({p['n']} douars)" for p in P], fontsize=7.5)
for i in range(6):
    for j in range(6):
        ax.text(j, i, int(M[i, j]), ha="center", va="center", fontsize=8)
ax.set_title("Profils : notes moyennes de chaque groupe")
save("fig_profils.png")

# 7. robustesse
o = np.argsort(IR)
fig, ax = plt.subplots(figsize=(7.4, 3.6))
x = np.arange(len(IR))
ax.fill_between(x, lo[o], hi[o], color="#9aa5b1", alpha=.45, label="intervalle (5e–95e percentile)")
ax.plot(x, IR[o], color="#0d0d0d", lw=1.2, label="IR")
ax.scatter(x[est[o]], IR[o][est[o]], s=6, c="#e5484d", label="indice estimé", zorder=3)
for c_ in A["jenks_brut"]:
    ax.axhline(c_, color="#2f6fe4", lw=.7, ls=":")
ax.set_xlabel("Douars classés par IR croissant")
ax.set_ylabel("Indice")
ax.set_title("Incertitude de l'indice (Monte-Carlo + imputation)")
ax.legend(frameon=False, fontsize=8)
save("fig_robustesse.png")

# 8. communes
cs = sorted(A["communes"], key=lambda c: c["ir_moyen"])
fig, ax = plt.subplots(figsize=(7.2, 5.2))
y = np.arange(len(cs))
ax.barh(y, [c["ir_moyen"] for c in cs], color=["#e5484d" if c["ir_moyen"] < A["cuts"][0] else "#e08a00" if c["ir_moyen"] < A["cuts"][1] else "#2f6fe4" if c["ir_moyen"] < A["cuts"][2] else "#0f9d78" for c in cs])
ax.set_yticks(y, [c["commune"] for c in cs], fontsize=7.5)
ax.set_xlabel("IR moyen pondéré par la population")
ax2 = ax.twiny()
ax2.plot([c["gini"] for c in cs], y, "k.", ms=6)
ax2.set_xlabel("Gini (points noirs)")
ax2.spines["top"].set_visible(True)
ax.set_title("Communes : moyenne et inégalité interne", pad=28)
save("fig_communes.png")

# 9. schéma du pipeline
fig, ax = plt.subplots(figsize=(7.4, 3.0))
ax.axis("off")
steps = ["CSV bruts\n(RGPH 2024)", "Imputation\nhiérarchique", "Notation\n(6 notes)", "Indices\nIA / IR", "Niveaux\n(Jenks)", "Privations,\nprofils,\npriorité", "Robustesse\net fiabilité", "Application\nweb"]
for i, s in enumerate(steps):
    xx = i * 1.0
    ax.add_patch(plt.Rectangle((xx, 0.2), .86, .6, fc="#f4f4f5", ec="#0d0d0d", lw=1))
    ax.text(xx + .43, .5, s, ha="center", va="center", fontsize=7.2)
    if i < len(steps) - 1:
        ax.annotate("", xy=(xx + 1.0, .5), xytext=(xx + .86, .5), arrowprops=dict(arrowstyle="->"))
ax.set_xlim(-.1, len(steps) - .05)
ax.set_ylim(0, 1)
save("fig_flux.png")
print("figures écrites dans", OUT)
