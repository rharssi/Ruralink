# ⚠ Script d'archive : nécessite data/chirps/ (rasters CHIRPS + modèle de risque), non inclus dans ce dossier.
# data/risque_pluie.js est déjà généré et suffit au site.
import pandas as pd, json, sys
# Lancer depuis le dossier ruralink :  python pipeline/gen_pluie.py
M='data/chirps/modele/'
lien=pd.read_csv('data/chirps/douar_cellule.csv',encoding='utf-8-sig',dtype={'code_douar':str})
seu=pd.read_csv(M+'seuils_douars.csv',encoding='utf-8-sig',dtype={'code_douar':str})
ris=pd.read_csv(M+'risque_isolement_douars.csv',encoding='utf-8-sig',dtype={'code_douar':str})
cal=pd.read_csv(M+'calendrier_risque.csv',encoding='utf-8-sig',dtype={'code_douar':str})
cells=lien[['cellule','lat_cellule','lon_cellule']].drop_duplicates('cellule').sort_values('cellule').reset_index(drop=True)
idx={c:i for i,c in enumerate(cells.cellule)}
NIV=['très élevé','élevé','modéré','faible']
d={}
s=seu.set_index('code_douar'); r=ris.set_index('code_douar'); l=lien.set_index('code_douar')
ce=cal.pivot(index='code_douar',columns='mois',values='proba_episode_extreme_pct')
cf=cal.pivot(index='code_douar',columns='mois',values='proba_episode_fort_pct')
for code in lien.code_douar:
    a=s.loc[code]; b=r.loc[code]
    d[code]=[idx[l.loc[code,'cellule']], float(a.seuil_vigilance_72h_mm), float(a.seuil_alerte_72h_mm),
             float(b.score_risque), NIV.index(b.niveau_risque), float(a.annees_avec_episode_extreme_pct),
             float(a.pluie_3j_retour_2ans_mm), float(a.pluie_3j_retour_10ans_mm), float(a.cumul_annuel_moyen_mm),
             [round(float(x)) for x in ce.loc[code]], [round(float(x)) for x in cf.loc[code]]]
out={'periode':'1995-2025','points':[[round(a,3),round(b,3)] for a,b in zip(cells.lat_cellule,cells.lon_cellule)],
     'champs':['point','seuil_vigilance','seuil_alerte','score_risque','niveau','annees_extreme_pct','retour2','retour10','cumul_annuel','cal_extreme','cal_fort'],
     'douars':d}
js='/* RURALINK — pluie et isolement (CHIRPS 1995-2025, modèle pipeline/modele_risque_pluie.py). Fichier généré. */\nwindow.RURALINK_PLUIE = '+json.dumps(out,ensure_ascii=False,separators=(',',':'))+';\n'
open(sys.argv[1] if len(sys.argv)>1 else 'data/risque_pluie.js','w',encoding='utf-8').write(js); print(len(js), len(cells))
