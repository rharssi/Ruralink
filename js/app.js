/* RURALINK - application (JavaScript pur, sans dépendance).
   Les formules « live » ci-dessous reproduisent pipeline/indexation.py.
   Les variables qui ne dépendent pas des poids (profil, fiabilité, imputation, rang de population)
   sont calculées une fois par pipeline/build_data.py et lues dans data/data.json. */
(()=>{
const STATS=[
 {k:'SAN',name:'Santé',long:'Centre de santé',good:2.5,bad:24,w:25,max:40},
 {k:'PRI',name:'Primaire',long:'École primaire',good:.5,bad:4,w:15,max:8},
 {k:'COL',name:'Collège',long:'Collège',good:3,bad:25,w:15,max:40},
 {k:'LYC',name:'Lycée',long:'Lycée',good:4,bad:34,w:15,max:50},
 {k:'ROU',name:'Route',long:'Route goudronnée',good:.5,bad:17,w:20,max:30},
 {k:'PIS',name:'Piste',long:'Piste carrossable',good:0,bad:2.5,w:10,max:6}
];
const LV=[
 {id:'crit',n:1,max:36,label:'Critique',what:'Aller en priorité'},
 {id:'hi',n:2,max:60,label:'Élevé',what:'Besoin important'},
 {id:'mod',n:3,max:79,label:'Modéré',what:'À surveiller'},
 {id:'low',n:4,max:101,label:'Faible',what:'Pas prioritaire'}
];
const TYPES=['Groupé','Éclaté','Dispersé'];
const TABS=['carte','aider','tableau','communes','comprendre'];
const FIAB=['Faible','Moyenne','Haute'];
const SEUIL_PRIV=55,SEUIL_MULTI=1/3,PRIO=[.45,.25,.30];
const W0=STATS.map(s=>s.w);let W=W0.slice();
let DB,R=[],COM=[],GEO,HERO,PROF=[],META;
const M0prov={H:0,A:0,M0:0};
const S={tab:'carte',q:'',com:'',cer:'',typ:'',lvl:'',dat:'',prof:'',sort:'ovr',dir:1,shown:60};

const LV_BY_ID=Object.fromEntries(LV.map(l=>[l.id,l.label]));
function publishChatState(extra){
  try{
    const filtreCom=S.com!==''&&COM[S.com]?COM[S.com].fr:'';
    let selected=null;
    if(window.__chatSelId!=null&&typeof R!=='undefined'&&R.length){
      const r=R.find(x=>x.id===window.__chatSelId);
      if(r) selected={
        nom:r.nom,
        commune:(COM[r.ci]&&COM[r.ci].fr)||'',
        ovr:r.ovr,
        niveau:r.lv?r.lv.label:'',
        estime:!!r.est,
        faible:STATS[r.weak]?STATS[r.weak].name:undefined,
        pop:r.pop
      };
    }
    window.__RURALINK_STATE={
      tab:S.tab,
      commune:filtreCom||undefined,
      niveau:S.lvl?LV_BY_ID[S.lvl]:undefined,
      query:S.q||undefined,
      selectedDouar:selected,
      ...(extra||{})
    };
    if(window.RURALINK_CHAT&&typeof window.RURALINK_CHAT.setContext==='function'){
      const labels={carte:'Carte',aider:'Que donner ?',tableau:'Tableau',communes:'Communes',comprendre:"Comprendre l'indice"};
      const parts=['Section active : '+(labels[S.tab]||S.tab)];
      if(filtreCom) parts.push('Filtre commune : '+filtreCom);
      if(S.lvl) parts.push('Filtre niveau : '+(LV_BY_ID[S.lvl]||S.lvl));
      if(S.q) parts.push('Recherche : « '+S.q+' »');
      if(selected) parts.push('Douar sélectionné : '+selected.nom+' (commune '+selected.commune+', indice '+selected.ovr+', niveau '+selected.niveau+(selected.estime?', estimé':'')+')');
      window.RURALINK_CHAT.setContext(parts.join(' | '));
    }
  }catch(e){}
}

const CALC=[14,3,12,18,6,0.8];
const nf=new Intl.NumberFormat('fr-FR');
const f1=v=>(Math.round(v*10)/10).toLocaleString('fr-FR');
const km=v=>f1(v)+' km';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>[...r.querySelectorAll(s)];
const norm=s=>String(s).toLowerCase().replace(/[ً-ٟـ]/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
const lvOf=o=>LV.find(l=>o<l.max);
const band=s=>s<40?0:s<60?1:s<75?2:3;
const css=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const comName=r=>COM[r.ci].fr;

/* ---------- formules (voir pipeline/indexation.py) ---------- */
// note linéaire par morceaux : 99 si d <= bon, 5 si d >= mauvais
const score=(i,d)=>{const t=STATS[i];const x=Math.min(1,Math.max(0,(d-t.good)/(t.bad-t.good)));return Math.round(99-94*x)};
const wsum=()=>W.reduce((a,b)=>a+b,0)||1;
// indice d'accès : moyenne arithmétique pondérée
const iaOf=sc=>{const tw=wsum();return sc.reduce((a,s,i)=>a+s*W[i],0)/tw};
// indice renforcé : moyenne géométrique pondérée (non compensatoire)
const irOf=sc=>{const tw=wsum();return Math.exp(sc.reduce((a,s,i)=>a+W[i]*Math.log(s),0)/tw)};
const ovrOf=sc=>Math.round(irOf(sc));
const median=a=>{a=a.slice().sort((x,y)=>x-y);const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2};
// coefficient de Gini pondéré par la population
function gini(x,w){const o=x.map((v,i)=>i).sort((a,b)=>x[a]-x[b]);let sw=0,sx=0;w.forEach((v,i)=>{sw+=v;sx+=v*x[i]});
  let cw=0,cx=0,g=0;o.forEach(i=>{const pw=cw,px=cx;cw+=w[i]/sw;cx+=w[i]*x[i]/sx;g+=(cw-pw)*(cx+px)});return 1-g}

function prep(){
  META=DB.meta;GEO=DB.geo;
  META.cuts.forEach((c,i)=>{LV[i].max=c});
  PROF=META.profils;
  COM=DB.communes.map(([ar,fr],i)=>({ar,fr,cen:GEO.cen[i]}));
  R=DB.rows.map(r=>({id:r[0],nom:r[1],ci:r[2],cer:r[3],frac:r[4],typ:r[5],men:r[6],pop:r[7],dist:r[8],
    lat:r[9][0],lon:r[9][1],exact:!!r[9][2],
    est:!!r[10][0],src:r[10][1],prof:r[10][2],popq:r[10][3]/10000,lo:r[10][4],hi:r[10][5],stab:r[10][6],fiab:r[10][7]}));
  compute();
}
function compute(){
  const tw=wsum();
  R.forEach(r=>{
    r.sc=r.dist.map((d,i)=>score(i,d));
    r.ia=iaOf(r.sc);r.ir=irOf(r.sc);r.ovr=Math.round(r.ir);r.lv=lvOf(r.ovr);
    r.pen=r.ia-r.ir;                                   // pénalité de déséquilibre
    r.privs=r.sc.map((s,i)=>s<SEUIL_PRIV?i:-1).filter(i=>i>=0);
    r.nb=r.privs.length;
    r.c=r.privs.reduce((a,i)=>a+W[i],0)/tw;            // intensité de privation (Alkire-Foster)
    r.multi=r.c>=SEUIL_MULTI-1e-9;
    r.sig=Math.sqrt(r.sc.reduce((a,s,i)=>a+W[i]*(s-r.ia)**2,0)/tw);
    r.prio=100*(PRIO[0]*(100-r.ovr)/100+PRIO[1]*r.c+PRIO[2]*r.popq);
    r.impact=Math.round(r.pop*(100-r.ovr)/100);
    let wi=0,wv=-1;r.sc.forEach((s,i)=>{const n=(100-s)*W[i];if(n>wv){wv=n;wi=i}});r.weak=wi;
  });
  [...R].sort((a,b)=>b.prio-a.prio).forEach((r,i)=>{r.prank=i+1});
  // contexte local : fraction et commune
  const gk=new Map(),ck=new Map();
  R.forEach(r=>{const k=r.ci+'|'+r.frac;let g=gk.get(k);if(!g){g={n:0,p:0,s:0,list:[]};gk.set(k,g)}g.n++;g.p+=r.pop;g.s+=r.ovr*r.pop;g.list.push(r);r.g=g;
    let c=ck.get(r.ci);if(!c){c={n:0,p:0,s:0};ck.set(r.ci,c)}c.n++;c.p+=r.pop;c.s+=r.ovr*r.pop});
  R.forEach(r=>{const g=r.g,c=ck.get(r.ci);r.fmean=Math.round(g.s/g.p);r.cmean=Math.round(c.s/c.p);
    r.fother=g.n>1?Math.round((g.s-r.ovr*r.pop)/(g.p-r.pop)):null;r.delta=r.fother==null?null:r.ovr-r.fother;
    r.zone=g.n>=2&&g.s/g.p<LV[1].max});
  const pm=R.filter(r=>r.multi);const P=R.reduce((a,r)=>a+r.pop,0);
  M0prov.H=pm.reduce((a,r)=>a+r.pop,0)/P;M0prov.A=pm.length?pm.reduce((a,r)=>a+r.pop*r.c,0)/pm.reduce((a,r)=>a+r.pop,0):0;M0prov.M0=M0prov.H*M0prov.A;
  // douar d'exemple pour l'accueil : critique, mesuré, bien positionné, aux notes contrastées (pédagogique)
  const cand=R.filter(r=>!r.est&&r.exact&&r.lv.id==='crit'&&r.prank<=80&&r.pop>=300).sort((a,b)=>b.sig-a.sig);
  HERO=cand[0]||R.filter(r=>!r.est).sort((a,b)=>b.prio-a.prio)[0]||R[0];
}

/* ---------- carte FIFA ---------- */
function card(r,pins){
  const st=STATS.map((s,i)=>`<div class="${i===r.weak?'weak':''}"><span>${s.name}</span><b>${r.sc[i]}</b></div>`).join('');
  const c=`<div class="fcard k${r.lv.n}"><div class="fc-top"><div><div class="fc-ovr">${r.ovr}</div><div class="fc-lbl">Indice</div></div><div class="fc-pop"><b>${nf.format(r.pop)}</b><span>habitants</span></div></div>
  <div><span class="fc-lv">${r.lv.label}</span></div><div class="fc-name">${esc(r.nom)}</div><div class="fc-sub">${esc(comName(r))}</div><div class="fc-stats">${st}</div>${r.est?'<div class="fc-est">Indice estimé</div>':''}</div>`;
  return pins?`<div class="cw">${c}<i class="pin" style="left:-10px;top:6px">1</i><i class="pin" style="right:-10px;top:6px">2</i><i class="pin" style="left:-10px;top:112px">3</i><i class="pin" style="right:-10px;bottom:56px">4</i></div>`:c;
}

/* ---------- recommandations ---------- */
function recos(r){
  const d=r.dist,sc=r.sc,out=[],ok=[];
  const [SAN,PRI,COL,LYC,ROU,PIS]=[0,1,2,3,4,5];
  const sev=i=>(100-sc[i])*W[i];
  const people=`${nf.format(r.pop)} habitants · ${nf.format(r.men)} ménages concernés`;
  if(r.multi)out.push({th:'Coordination',sev:1e9,t:'Une seule aide ne suffira pas : coordonner',
    p:`Ce douar cumule ${r.nb} privations sur 6 (${r.privs.map(i=>STATS[i].name.toLowerCase()).join(', ')}). Réunir la commune et les services concernés pour un plan commun plutôt que des aides séparées.`,w:people});
  if(r.zone&&r.g.n>=2)out.push({th:'Action groupée',sev:1e8,t:'Agir avec les douars voisins',
    p:`La fraction ${esc(r.frac)} compte ${r.g.n} douars et son indice moyen est ${r.fmean} (niveau ${lvOf(r.fmean).label.toLowerCase()}). Une caravane, un véhicule ou une piste profite à plusieurs douars à la fois.`,w:`${nf.format(r.g.p)} habitants dans la fraction`});
  if(sc[SAN]<55){const far=d[SAN]>=15;
    out.push({th:'Santé',sev:sev(SAN),t:far?'Amener les soins jusqu\'au douar':'Renforcer l\'accès aux soins',
      p:`Le centre de santé le plus proche est à ${km(d[SAN])}. `+(far?'Organiser des caravanes médicales régulières (consultation, vaccination, suivi des grossesses, médicaments de base) et prévoir un transport sanitaire pour les urgences et les accouchements.':'Organiser des journées de santé ponctuelles, former un relais communautaire aux premiers secours et faciliter le transport vers le centre.')+(r.pop>=400?` Avec ${nf.format(r.pop)} habitants, demander aussi une consultation avancée régulière à la délégation de la santé.`:''),w:people});
  }else if(sc[SAN]>=75)ok.push(`Santé (${km(d[SAN])})`);
  if(sc[COL]<55||sc[LYC]<55){
    out.push({th:'Éducation',sev:Math.max(sev(COL),sev(LYC)),t:'Garder les collégiens et lycéens à l\'école',
      p:`Collège à ${km(d[COL])}, lycée à ${km(d[LYC])}. Soutenir le transport scolaire, l'hébergement (internat, Dar Taliba) ou des bourses de transport. Les filles sont souvent les premières à arrêter quand la distance augmente.`,w:people});
  }else if(sc[COL]>=75&&sc[LYC]>=75)ok.push(`Collège et lycée (${km(d[COL])} / ${km(d[LYC])})`);
  if(sc[PRI]<55){
    out.push({th:'Éducation',sev:sev(PRI),t:'Rapprocher l\'école primaire',
      p:`L'école primaire est à ${km(d[PRI])}. Étudier une classe satellite ou un ramassage scolaire pour les plus jeunes, avant tout don de matériel.`,w:people});
  }else if(sc[PRI]>=75)ok.push(`École primaire (${km(d[PRI])})`);
  if(sc[PIS]<55||sc[ROU]<55){const piste=sc[PIS]<55;
    out.push({th:'Désenclavement',sev:Math.max(sev(ROU),sev(PIS)),t:piste?'Ouvrir ou remettre en état la piste d\'accès':'Fiabiliser l\'accès jusqu\'à la route',
      p:`Route goudronnée à ${km(d[ROU])}, piste carrossable à ${km(d[PIS])}. `+(piste?'Aménager une piste praticable toute l\'année (drainage, ouvrages). Cela conditionne aussi le passage des ambulances et des convois d\'aide.':'Entretenir la piste (drainage, points de passage difficiles) et organiser une liaison régulière vers la route principale.'),w:people});
  }else if(sc[ROU]>=75&&sc[PIS]>=75)ok.push(`Accès routier (${km(d[ROU])} / ${km(d[PIS])})`);
  out.sort((a,b)=>b.sev-a.sev);
  const notes=[];
  if(r.typ===2)notes.push('Habitat dispersé : privilégier des services mobiles et des points de rassemblement.');
  if(r.pop<80)notes.push('Très petit douar : mutualiser l\'action avec les douars voisins de la fraction.');
  if(r.pop>=800)notes.push('Population importante : une infrastructure fixe est justifiée.');
  if(r.est)notes.push(`Distances estimées à partir de la médiane de ${r.src===1?'la fraction':r.src===2?'la commune':'la province'}. L'indice est probablement entre ${r.lo} et ${r.hi}. Vérifier sur le terrain avant d'agir.`);
  return{out,ok,notes};
}
const gmUrl=r=>r.exact?`https://www.google.com/maps/@${r.lat},${r.lon},17z/data=!3m1!1e3`:`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.nom+' '+comName(r)+' Chefchaouen')}`;
const gmLink=r=>`<a href="${gmUrl(r)}" target="_blank" rel="noopener">${r.exact?'Ouvrir en vue satellite sur Google Maps':'Chercher ce douar sur Google Maps'}</a>`;
const posNote=r=>r.exact?`Position trouvée dans OpenStreetMap à partir du nom du douar : ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}. À confirmer sur place.`:`Position approximative : le point est placé dans la commune ${esc(comName(r))}, pas à l'endroit exact du douar.`;

/* ---------- catalogue des aides ---------- */
const AIDS=[
 {id:'sante',t:'Santé mobile',cols:[0],rule:r=>r.sc[0]<55,imp:r=>r.pop*(100-r.sc[0])/100,
  when:'Centre de santé à plus de 12 km (note de santé sous 55).',
  what:'Caravane médicale régulière : consultation, vaccination, suivi des grossesses, médicaments de base, trousse de premiers secours.',
  how:['Choisir le douar le plus central de la fraction comme point de rassemblement.','Fixer un rythme (par exemple une visite par mois) et l\'annoncer par le chef de douar.','Associer la délégation provinciale de la santé pour les actes médicaux et le suivi.'],
  avoid:'Inutile de construire un dispensaire là où le centre de santé est à moins de 5 km.'},
 {id:'ambu',t:'Transport sanitaire',cols:[0,5],rule:r=>r.sc[0]<40,imp:r=>r.pop*(100-r.sc[0])/100,
  when:'Centre de santé à plus de 16 km (note de santé sous 40).',
  what:'Solution pour les urgences et les accouchements : ambulance rurale, véhicule convenu avec le douar, numéros d\'urgence affichés.',
  how:['Identifier avec le douar un véhicule et un conducteur disponibles de jour comme de nuit.','Convenir d\'un point de départ et d\'un itinéraire praticable en hiver.','Former deux ou trois personnes aux gestes de premiers secours.'],
  avoid:'Sans piste praticable l\'ambulance n\'arrive pas : traiter la piste en même temps.'},
 {id:'sec',t:'Transport et hébergement scolaires',cols:[2,3],rule:r=>r.sc[2]<55||r.sc[3]<55,imp:r=>r.pop*(100-Math.min(r.sc[2],r.sc[3]))/100,
  when:'Collège à plus de 13 km ou lycée à plus de 18 km.',
  what:'Transport scolaire, place en internat ou Dar Taliba, bourses de transport. Priorité aux filles, souvent les premières à arrêter.',
  how:['Compter les collégiens et lycéens du douar avec le chef de douar et l\'école primaire.','Regrouper les douars voisins pour remplir un même véhicule.','Contacter la direction provinciale de l\'éducation et la commune pour les places d\'internat.'],
  avoid:'Inutile de financer du soutien scolaire si les élèves ne peuvent pas atteindre l\'établissement.'},
 {id:'prim',t:'Rapprocher l\'école primaire',cols:[1],rule:r=>r.sc[1]<55,imp:r=>r.pop*(100-r.sc[1])/100,
  when:'École primaire à plus de 2 km (note sous 55).',
  what:'Classe satellite dans le douar ou ramassage scolaire pour les plus jeunes.',
  how:['Vérifier le nombre d\'enfants d\'âge primaire auprès du chef de douar.','Étudier avec la direction de l\'éducation une classe satellite rattachée à l\'école la plus proche.','En attendant, organiser un accompagnement sûr sur le trajet.'],
  avoid:'Ne pas distribuer de matériel scolaire avant d\'avoir réglé l\'accès à l\'école.'},
 {id:'mat',t:'Fournitures et kits scolaires',cols:[1],rule:r=>r.sc[1]>=60,imp:r=>r.pop,
  when:'École primaire à moins de 2 km : les enfants peuvent s\'y rendre.',
  what:'Cartables, cahiers, vêtements de saison, kits de rentrée.',
  how:['Remettre les kits via l\'école pour toucher les bons enfants.','Distribuer avant la rentrée.','Privilégier les douars les plus peuplés pour atteindre plus d\'élèves.'],
  avoid:'Peu utile dans les douars où l\'école est loin : le besoin est l\'accès, pas le matériel.'},
 {id:'piste',t:'Piste et désenclavement',cols:[4,5],rule:r=>r.sc[5]<55||r.sc[4]<55,imp:r=>r.pop*(100-Math.min(r.sc[4],r.sc[5]))/100,
  when:'Route goudronnée à plus de 8 km ou piste carrossable à plus de 1,2 km.',
  what:'Aménager ou remettre en état la piste d\'accès (drainage, ouvrages) pour qu\'elle soit praticable toute l\'année.',
  how:['Relever l\'état de la piste avec la commune avant de chiffrer.','Traiter d\'abord les points de passage difficiles (oueds, pentes).','Chercher un cofinancement avec la commune et les programmes de développement local.'],
  avoid:'Ne pas lancer de grands travaux dans un douar de moins de 80 habitants sans le mutualiser avec ses voisins.'},
 {id:'hiver',t:'Stocks d\'hiver',cols:[4,5],rule:r=>r.sc[4]<40||r.sc[5]<40,imp:r=>r.pop*(100-Math.min(r.sc[4],r.sc[5]))/100,
  when:'Route à plus de 11 km ou piste à plus de 1,6 km : douars faciles à isoler.',
  what:'Couvertures, vivres, chauffage et médicaments de base, mis en place avant les pluies et la neige.',
  how:['Livrer avant l\'hiver, quand la piste est encore praticable.','Laisser le stock chez une personne de confiance désignée par le douar.','Confirmer l\'altitude et l\'exposition avec la commune : l\'indice ne les mesure pas.'],
  avoid:'À confirmer sur place : l\'indice ne voit ni le froid ni l\'altitude.'}
];
const aidRel=(a,r)=>a.cols.map(i=>`${STATS[i].name} ${r.sc[i]} (${km(r.dist[i])})`).join(' · ');

/* ---------- fiche détaillée ---------- */
let lastFocus=null;
function kv(t,v,d){return `<div class="kv"><span>${t}</span><b>${v}</b><p>${d}</p></div>`}
function openDetail(id){
  const r=R.find(x=>x.id===id);if(!r)return;
  window.__chatSelId=r.id;publishChatState();
  lastFocus=document.activeElement;
  const {out,ok,notes}=recos(r);
  const nb=r.g.list.filter(x=>x.id!==r.id).sort((a,b)=>a.ovr-b.ovr).slice(0,6);
  const dist=STATS.map((s,i)=>{const c=['var(--c1)','var(--c2)','var(--c3)','var(--c4)'][band(r.sc[i])];
    return `<span>${s.long}</span><div class="bar2"><i style="width:${r.sc[i]}%;background:${c}"></i></div><span class="num"><b>${r.sc[i]}</b> · ${km(r.dist[i])}</span>`}).join('');
  const P=PROF[r.prof];const taille=r.pop/r.men;
  const why=r.pen>=4?`L'indice renforcé (${r.ovr}) est plus bas que la moyenne simple (${Math.round(r.ia)}) : le point faible (${STATS[r.weak].name.toLowerCase()}, note ${r.sc[r.weak]}) ne peut pas être compensé par les bonnes notes.`:`Les notes sont assez homogènes : l'indice renforcé (${r.ovr}) et la moyenne simple (${Math.round(r.ia)}) sont proches.`;
  $('#dlg').innerHTML=`<button class="btn x" id="close" aria-label="Fermer">Fermer</button>
  <div class="dl-card"><div class="cwrap" style="cursor:default">${card(r)}</div><span class="tag lv L${r.lv.n}">Besoin ${r.lv.label.toLowerCase()} · ${r.lv.what.toLowerCase()}</span>
  <button class="btn" id="cp">Copier la fiche</button><button class="btn" id="onmap">Voir sur la carte</button></div>
  <div class="dl-main"><div><h2 class="ar" dir="rtl">${esc(r.nom)}</h2><div class="sub" style="margin-top:4px">Commune ${esc(comName(r))} (indice moyen ${r.cmean}) · Cercle ${esc(DB.cercles[r.cer])} · Douar ${TYPES[r.typ].toLowerCase()} · Code ${r.id}</div></div>
  ${r.est?'<div class="note">Données d\'accès manquantes pour ce douar : l\'indice est estimé à partir des douars voisins.</div>':''}
  <section><h3>Aides adaptées</h3><div class="chips">${AIDS.filter(a=>a.rule(r)).map(a=>`<span class="chip a">${a.t}</span>`).join('')||'<span class="sub">Aucune aide d\'accès à prévoir.</span>'}</div></section>
  <section><h3>Que faire en priorité</h3>${out.length?`<ol class="recs">${out.map(o=>`<li class="rec"><div class="rh"><span class="tag">${o.th}</span><b>${o.t}</b></div><p>${o.p}</p><div class="who">${o.w}</div></li>`).join('')}</ol>`:`<div class="rec"><b>Aucun déficit d'accès majeur</b><p>Les six distances sont acceptables. Ce douar n'est pas à prioriser sur ces critères.</p></div>`}</section>
  ${notes.length?`<section><h3>À prendre en compte</h3><ul class="recs">${notes.map(n=>`<li class="rec"><p>${n}</p></li>`).join('')}</ul></section>`:''}
  ${ok.length?`<section><h3>Inutile d'envoyer de l'aide sur</h3><div class="chips">${ok.map(o=>`<span class="chip">${o}</span>`).join('')}</div></section>`:''}
  <section><h3>Détail des six notes</h3><div class="dist">${dist}</div><p class="sub" style="margin:8px 0 0">Note haute = service proche. Note basse = service loin. ${why}</p></section>
  <section><h3>Lecture approfondie</h3><div class="kvs">
   ${kv('Priorité d\'intervention',`${Math.round(r.prio)}<small> / 100</small>`,`Rang ${r.prank} sur ${R.length}. Combine la sévérité, le cumul de privations et la taille de la population.`)}
   ${kv('Privations',`${r.nb}<small> sur 6</small>`,r.nb?`Notes sous ${SEUIL_PRIV} : ${r.privs.map(i=>STATS[i].name.toLowerCase()).join(', ')}. ${r.multi?'Douar multi-privé (au moins un tiers du poids total).':'Pas multi-privé.'}`:'Aucune note sous '+SEUIL_PRIV+'.')}
   ${kv('Profil',`<span style="font-size:17px;letter-spacing:-.01em">${esc(P.nom)}</span>`,`${P.n} douars ressemblent à celui-ci. Profil trouvé par classification automatique des six notes.`)}
   ${kv('Contexte local',r.delta==null?'Seul':(r.delta>0?'+':'')+r.delta,r.delta==null?`Seul douar de sa fraction ${esc(r.frac)}.`:`Écart avec les ${r.g.n-1} autres douars de la fraction ${esc(r.frac)} (indice moyen ${r.fother}). ${r.zone?'Zone prioritaire : toute la fraction est en difficulté.':r.delta<=-10?'Ce douar est nettement plus isolé que ses voisins.':''}`)}
   ${kv('Fiabilité',FIAB[r.fiab],`Indice probablement entre ${r.lo} et ${r.hi}. Le niveau reste le même dans ${r.stab} % des tests de pondération.`)}
   ${kv('Déséquilibre',f1(r.sig),`Écart-type des six notes. Plus il est grand, plus le profil est contrasté (${f1(r.pen)} points perdus par rapport à la moyenne simple).`)}
   ${kv('Taille des ménages',f1(taille),`personnes par ménage (${nf.format(r.pop)} habitants, ${nf.format(r.men)} ménages).`)}
  </div></section>
  ${nb.length?`<section><h3>Douars voisins (fraction ${esc(r.frac)})</h3><div class="nb">${nb.map(n=>`<button data-open="${n.id}"><span class="ovr L${n.lv.n}" style="min-width:40px;height:28px;font-size:17px">${n.ovr}</span><span class="ar">${esc(n.nom)}</span><span class="sub" style="margin-left:auto">${nf.format(n.pop)} hab.</span></button>`).join('')}</div></section>`:''}
  <p class="sub">${posNote(r)} ${gmLink(r)}</p></div>`;
  const ov=$('#ov');ov.hidden=false;ov.scrollTop=0;document.body.style.overflow='hidden';
  $('#close').focus();$('#close').onclick=closeDetail;
  $('#cp').onclick=()=>copy(summary(r,out),$('#cp'));
  $('#onmap').onclick=()=>{closeDetail();M.sel=r.id;go('carte');setTimeout(()=>{focusOn(r);},60)};
  $$('[data-open]',$('#dlg')).forEach(b=>b.onclick=()=>openDetail(b.dataset.open));
}
function closeDetail(){$('#ov').hidden=true;document.body.style.overflow='';if(lastFocus&&lastFocus.focus)try{lastFocus.focus()}catch(e){}}
$('#ov').addEventListener('click',e=>{if(e.target.id==='ov')closeDetail()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#ov').hidden)closeDetail()});
function summary(r,out){
  return [`Douar ${r.nom} (${comName(r)}) · indice ${r.ovr}/99 · besoin ${r.lv.label.toLowerCase()}${r.est?' · estimé':''}`,
   `${nf.format(r.pop)} habitants, ${nf.format(r.men)} ménages · priorité n°${r.prank} sur ${R.length} · ${r.nb} privations sur 6 · fiabilité ${FIAB[r.fiab].toLowerCase()}`,
   STATS.map((s,i)=>`${s.name} ${r.sc[i]} (${km(r.dist[i])})`).join(' · '),
   ...(out.length?['Priorités :',...out.map((o,i)=>`${i+1}. ${o.t}`)]:['Aucun déficit d\'accès majeur.'])].join('\n');
}
function copy(text,btn){
  const done=()=>{const t=btn.textContent;btn.textContent='Copié';setTimeout(()=>btn.textContent=t,1400)};
  const fb=()=>{const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();try{document.execCommand('copy');done()}catch(e){btn.textContent='Sélectionnez et copiez'}ta.remove()};
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(done,fb);else fb();
}

/* ---------- filtres du tableau ---------- */
function filtered(){
  const q=norm(S.q);
  let a=R.filter(r=>{
    if(S.com!==''&&r.ci!==+S.com)return false;
    if(S.cer!==''&&r.cer!==+S.cer)return false;
    if(S.typ!==''&&r.typ!==+S.typ)return false;
    if(S.prof!==''&&r.prof!==+S.prof)return false;
    if(S.lvl&&r.lv.id!==S.lvl)return false;
    if(S.dat==='m'&&r.est)return false;
    if(S.dat==='e'&&!r.est)return false;
    if(q&&!(norm(r.nom).includes(q)||norm(r.frac).includes(q)||norm(comName(r)).includes(q)||norm(COM[r.ci].ar).includes(q)))return false;
    return true});
  const k=S.sort,dir=S.dir;
  const val=r=>k==='ovr'?r.ovr:k==='impact'?r.impact:k==='prio'?r.prio:k==='pop'?r.pop:k==='nb'?r.nb:k==='nom'?r.nom:k.startsWith('s')?r.sc[+k.slice(1)]:r.ovr;
  a.sort((x,y)=>{const u=val(x),v=val(y);const c=typeof u==='string'?u.localeCompare(v):u-v;return c*dir||x.ovr-y.ovr||y.pop-x.pop});
  return a;
}
function filterBar(){
  const opt=(arr,sel,all)=>`<option value="">${all}</option>`+arr.map((t,i)=>`<option value="${i}"${String(sel)===String(i)?' selected':''}>${esc(t)}</option>`).join('');
  return `<div class="filters">
  <label>Rechercher<input id="f-q" type="search" placeholder="Nom du douar (arabe), fraction, commune" value="${esc(S.q)}" autocomplete="off"></label>
  <label>Commune<select id="f-com">${opt(COM.map(c=>c.fr),S.com,'Toutes')}</select></label>
  <label>Cercle<select id="f-cer">${opt(DB.cercles,S.cer,'Tous')}</select></label>
  <label>Habitat<select id="f-typ">${opt(TYPES,S.typ,'Tous')}</select></label>
  <label>Profil<select id="f-prof">${opt(PROF.map(p=>p.nom),S.prof,'Tous')}</select></label>
  <label>Besoin<select id="f-lvl"><option value="">Tous</option>${LV.map(l=>`<option value="${l.id}"${S.lvl===l.id?' selected':''}>${l.label}</option>`).join('')}</select></label>
  <label>Données<select id="f-dat"><option value="">Toutes</option><option value="m"${S.dat==='m'?' selected':''}>Mesurées</option><option value="e"${S.dat==='e'?' selected':''}>Estimées</option></select></label></div>`;
}
function bindFilters(){
  const m={'f-com':'com','f-cer':'cer','f-typ':'typ','f-prof':'prof','f-lvl':'lvl','f-dat':'dat'};
  Object.entries(m).forEach(([id,k])=>{const el=$('#'+id);if(el)el.onchange=()=>{S[k]=el.value;S.shown=60;render()}});
  const q=$('#f-q');if(q)q.oninput=()=>{S.q=q.value;S.shown=60;render(true)};
}

/* ---------- vues : tableau / communes ---------- */
function viewTable(){
  const a=filtered();
  const th=(k,l,c='',t='')=>`<th class="${c}" ${t?`title="${t}"`:''} data-sort="${k}"${S.sort===k?` aria-sort="${S.dir>0?'ascending':'descending'}"`:''}>${l}${S.sort===k?(S.dir>0?' ▲':' ▼'):''}</th>`;
  const rows=a.slice(0,S.shown).map(r=>`<tr data-id="${r.id}" tabindex="0">
  <td><div class="dn ar" dir="rtl" style="text-align:left">${esc(r.nom)}</div><div class="sub">${esc(comName(r))}</div></td>
  <td class="num c">${nf.format(r.pop)}</td>
  <td class="c"><span class="L${r.lv.n}"><span class="ovr${r.est?' est':''}" title="${r.est?'Indice estimé':''}">${r.ovr}</span></span></td>
  ${r.sc.map(s=>`<td class="c hs"><span class="st h${band(s)}">${s}</span></td>`).join('')}
  <td><span class="tag lv L${r.lv.n}">${r.lv.label}</span>${r.est?' <span class="tag">estimé</span>':''}</td>
  <td class="num c">${r.nb}/6</td>
  <td class="num c"><b>${r.prank}</b></td>
  <td class="hs"><span class="sub">${esc(PROF[r.prof].nom)}</span></td></tr>`).join('');
  return `<div class="sec"><h2>Tous les douars</h2><p>Triez par colonne. Cliquez sur une ligne pour ouvrir la fiche et les recommandations.</p></div>${filterBar()}
  <div class="bar"><span><b class="num">${nf.format(a.length)}</b> douars</span><button class="btn" id="cptab">Copier le tableau</button></div>
  <div class="tw"><table><thead><tr>${th('nom','Douar')}${th('pop','Habitants','c')}${th('ovr','Indice','c','Indice renforcé de 0 à 99. Bas = besoin élevé.')}${STATS.map((s,i)=>th('s'+i,s.name,'c hs',s.long+' : note de 0 à 99')).join('')}<th>Niveau</th>${th('nb','Privations','c','Nombre de services avec une note sous '+SEUIL_PRIV)}${th('prio','Priorité','c','Rang de priorité d\'intervention (1 = le plus prioritaire)')}<th class="hs">Profil</th></tr></thead><tbody>${rows}</tbody></table>${a.length?'':'<div class="empty">Aucun douar ne correspond à ces filtres.</div>'}</div>
  ${a.length>S.shown?`<div class="more"><button class="btn" id="more">Afficher 60 de plus (${nf.format(a.length-S.shown)} restants)</button></div>`:''}
  <p class="sub" style="margin-top:12px">Indice de 0 à 99 : plus il est bas, plus le douar est loin des services. Priorité : rang de 1 à ${R.length}, combine la sévérité, le cumul de privations et la population. Pointillés : indice estimé.</p>`;
}
function communeStats(){
  return COM.map((c,ci)=>{const rs=R.filter(r=>r.ci===ci);const P=rs.reduce((a,r)=>a+r.pop,0);
    const avg=Math.round(rs.reduce((a,r)=>a+r.ovr*r.pop,0)/P);const crit=rs.filter(r=>r.lv.id==='crit');
    const mp=rs.filter(r=>r.multi);const H=mp.reduce((a,r)=>a+r.pop,0)/P;
    const wk=STATS.map((s,i)=>({i,v:rs.reduce((a,r)=>a+r.sc[i]*r.pop,0)/P})).sort((x,y)=>x.v-y.v)[0];
    return{ci,c,n:rs.length,P,avg,H,gini:gini(rs.map(r=>r.ovr),rs.map(r=>r.pop)),crit:crit.length,critP:crit.reduce((a,r)=>a+r.pop,0),wk:STATS[wk.i].name,lv:lvOf(avg)}}).sort((a,b)=>a.avg-b.avg);
}
function viewCommunes(){
  const rows=communeStats();
  return `<div class="sec"><h2>Les 27 communes</h2><p>De la commune la plus en besoin à la mieux desservie. L'indice de commune est la moyenne de ses douars, pondérée par le nombre d'habitants. Une commune à forte inégalité cache des douars très isolés derrière une moyenne correcte.</p></div>
  <div class="tw"><table style="min-width:900px"><thead><tr><th>Commune</th><th class="c">Indice</th><th>Niveau</th><th class="c">Douars</th><th class="c">Habitants</th><th class="c">Douars critiques</th><th class="c" title="Part des habitants vivant dans un douar multi-privé (au moins un tiers du poids en privations)">Multi-privés</th><th class="c" title="Coefficient de Gini de l'indice entre douars de la commune (0 = égalité, 1 = inégalité maximale)">Inégalité</th><th>Point faible</th><th></th></tr></thead><tbody>
  ${rows.map(x=>`<tr data-com="${x.ci}"><td><b>${esc(x.c.fr)}</b><div class="sub ar">${esc(x.c.ar)}</div></td><td class="c"><span class="L${x.lv.n}"><span class="ovr">${x.avg}</span></span></td><td><span class="tag lv L${x.lv.n}">${x.lv.label}</span></td><td class="c num">${x.n}</td><td class="c num">${nf.format(x.P)}</td><td class="c num">${x.crit} <span class="sub">(${nf.format(x.critP)} hab.)</span></td><td class="c num">${Math.round(x.H*100)} %</td><td class="c num">${x.gini.toFixed(2).replace('.',',')}</td><td>${x.wk}</td><td><div class="cm-bar"><i style="width:${x.avg}%;background:var(--c${x.lv.n})"></i></div></td></tr>`).join('')}
  </tbody></table></div><p class="sub" style="margin-top:12px">Cliquez sur une commune pour voir ses douars sur la carte. Multi-privés : part des habitants dont le douar cumule les privations. Inégalité : indice de Gini entre les douars de la commune.</p>`;
}

/* ---------- accueil : carte ---------- */
function viewCarte(){
  const crit=R.filter(r=>r.lv.id==='crit'),P=R.reduce((a,r)=>a+r.pop,0);
  const L=LV.map(l=>`<div class="lgi L${l.n}"><div class="n">${l.n===1?'0':LV[l.n-2].max} à ${l.max>100?99:l.max-1}</div><b>${l.label}</b><span>${l.what}</span></div>`).join('');
  const lvbtn=LV.map(l=>`<button class="chipbtn L${l.n}" data-lv="${l.id}" aria-pressed="${M.lv.has(l.id)}"><i></i>${l.label}</button>`).join('');
  const x=HERO;
  return `<section class="hero2"><span class="pillk">RURALINK · Province de Chefchaouen</span>
   <h1>Où l'aide manque le plus.</h1>
   <p class="lead">Chaque douar reçoit une carte et un indice de 0 à 99, calculé d'après la distance à la santé, à l'école et à la route. Repérez où aller, et quoi apporter.</p>
   <div class="cta"><a href="#map" class="btn pri" id="go-map">Ouvrir la carte</a><button class="btn" id="go-aider">Que donner ?</button><button class="btn" id="go-comp">Comprendre l'indice</button></div>
   <div class="showcase"><div class="sc-grid">
    <ol><li><i>1</i><div><b>Indice global, de 0 à 99.</b> Bas = très éloigné des services. Ici ${x.ovr}.</div></li><li><i>3</i><div><b>Six notes.</b> Haute = service proche, basse = service loin. Le chiffre souligné est le point le plus faible.</div></li></ol>
    <div class="sc-c">${card(x,true)}</div>
    <ol><li><i>2</i><div><b>Habitants</b> du douar : ${nf.format(x.pop)} ici.</div></li><li><i>4</i><div><b>La couleur</b> dit l'urgence : rouge critique, orange élevé, bleu modéré, vert faible.</div></li></ol></div></div>
   <div class="kpirow"><div class="hot"><b class="num">${nf.format(crit.length)}</b><span>douars en besoin critique</span></div><div><b class="num">${nf.format(crit.reduce((a,r)=>a+r.pop,0))}</b><span>habitants dans ces douars</span></div><div><b class="num">${nf.format(P)}</b><span>habitants dans les ${R.length} douars</span></div></div></section>
  <div class="lg">${L}</div>
  <div class="sec" id="map"><h2>La carte des douars</h2><p>Un point est un douar : sa couleur est son niveau, sa taille sa population. Cliquez un point, puis ouvrez-le en vue satellite sur Google Maps.</p></div>
  <div class="mapgrid"><div class="mapbox" id="mapbox"><canvas id="cv" aria-label="Carte des douars. Utilisez l'onglet Tableau pour une version en liste."></canvas>
   <div class="mtools">${lvbtn}<select class="msel" id="m-com" aria-label="Commune"><option value="">Toutes les communes</option>${COM.map((c,i)=>`<option value="${i}"${String(M.com)===String(i)?' selected':''}>${esc(c.fr)}</option>`).join('')}</select><input class="msearch" id="m-q" type="search" placeholder="Chercher un douar" aria-label="Chercher un douar" value="${esc(M.q)}" autocomplete="off">
   <div class="layers"><button class="chipbtn" data-ly="approx" aria-pressed="${M.ly.approx}" style="--c:var(--fg-2)"><i></i>Positions approx.</button><button class="chipbtn" data-ly="sch" aria-pressed="${M.ly.sch}" style="--c:var(--fg-2)"><i></i>Écoles</button><button class="chipbtn" data-ly="rel" aria-pressed="${M.ly.rel}" style="--c:var(--water)"><i></i>Relief et eau</button></div></div>
   <div class="mzoom"><button id="zin" aria-label="Zoom avant">+</button><button id="zout" aria-label="Zoom arrière">−</button><button id="zfit" aria-label="Tout voir" style="font-size:13px">Tout</button></div>
   <div class="mleg"><span><i class="dotx"></i>Position OpenStreetMap</span><span><i class="dotx h"></i>Position approximative</span><span>Taille = habitants</span></div>
   <div class="tip" id="tip" hidden></div></div>
   <aside class="side" id="side" aria-live="polite"></aside></div>
  <div class="sec"><h2>Le système en 3 étapes</h2><p>Tout part de distances mesurées au recensement.</p></div>
  ${steps()}`;
}
function steps(){
  const x=HERO,s=STATS[0];
  return `<div class="steps">
  <div class="step"><span class="no">Étape 1</span><h3>On mesure 6 distances</h3><p>Pour chaque douar, le recensement 2024 donne la distance moyenne aux services essentiels. Exemple pour le douar le plus prioritaire de la carte :</p>
   <div class="rows">${STATS.map((t,i)=>`<div><span>${t.long}</span><b class="num">${km(x.dist[i])}</b></div>`).join('')}</div></div>
  <div class="step"><span class="no">Étape 2</span><h3>Chaque distance devient une note</h3><p>Près d'un service, la note monte jusqu'à 99. Loin, elle descend jusqu'à 5. Pour la santé : ${km(s.good)} ou moins vaut 99, ${km(s.bad)} ou plus vaut 5.</p>
   <div><div class="scale"><i style="left:${Math.min(100,Math.max(0,(x.dist[0]-s.good)/(s.bad-s.good)*100))}%"></i></div><div class="scale-l"><span>${km(s.good)} · note 99</span><span>${km(s.bad)} · note 5</span></div></div>
   <p class="bigeq">${km(x.dist[0])} de santé → note ${x.sc[0]}</p></div>
  <div class="step"><span class="no">Étape 3</span><h3>L'indice classe l'urgence</h3><p>Les six notes sont combinées par une moyenne qui pénalise les gros déficits : une bonne route ne compense pas l'absence de santé. Chaque niveau dit quoi faire.</p>
   <div class="rows">${LV.map(l=>`<div class="L${l.n}"><span><span class="tag lv L${l.n}">${l.label}</span> ${l.n===1?'0':LV[l.n-2].max} à ${l.max>100?99:l.max-1}</span><b>${l.what}</b></div>`).join('')}</div>
   <button class="btn" id="go-comp2" style="align-self:flex-start;margin-top:auto">Essayer avec vos propres chiffres</button></div></div>`;
}
function sidePanel(){
  const el=$('#side');if(!el)return;
  const r=R.find(x=>x.id===M.sel);
  if(!r){el.innerHTML=`<h3>Fiche du douar</h3><p style="margin:0;color:var(--fg-2)">Cliquez un point sur la carte pour voir sa carte, son point faible et les actions à mener.</p>`;return}
  const {out}=recos(r);const top=out.find(o=>o.sev<1e8);
  const mini=STATS.map((s,i)=>`<div><span>${s.name}</span><span class="b"><i style="width:${r.sc[i]}%;background:var(--c${[1,2,3,4][band(r.sc[i])]})"></i></span><b class="num">${r.sc[i]}</b></div>`).join('');
  el.innerHTML=`<h3>Douar sélectionné</h3><div class="cardrow">${card(r)}</div>
  <div class="pname">${esc(r.nom)}</div><div class="psub">Commune ${esc(comName(r))} · ${TYPES[r.typ].toLowerCase()}</div>
  <div class="chips" style="justify-content:center"><span class="chip a">Priorité n°${r.prank}</span><span class="chip a">${r.nb} privation${r.nb>1?'s':''} sur 6</span><span class="chip a">Fiabilité ${FIAB[r.fiab].toLowerCase()}</span></div>
  <div class="headline L${r.lv.n}">${top?`Priorité n°1 : ${top.t.toLowerCase()}. ${STATS[r.weak].long} à ${km(r.dist[r.weak])}.`:'Aucun déficit d\'accès majeur. Pas prioritaire.'}</div>
  <div class="mini">${mini}</div>
  <button class="btn pri" id="full">Fiche complète et actions</button>
  <div class="pnote">Profil : ${esc(PROF[r.prof].nom)}. ${posNote(r)} ${gmLink(r)}${r.est?' Indice estimé (distances manquantes).':''}</div>`;
  $('#full').onclick=()=>openDetail(r.id);
}

/* ---------- moteur de carte (canvas) ---------- */
const M={sel:null,lv:new Set(LV.map(l=>l.id)),com:'',q:'',ly:{approx:true,sch:false,rel:true},k:1,k0:1,ox:0,oy:0,w:0,h:0,cv:null,ctx:null,ro:null};
const LAT1=35.45,LON0=-5.56,COSL=Math.cos(35.1*Math.PI/180);
const px=(lat,lon)=>[(lon-LON0)*COSL*M.k+M.ox,(LAT1-lat)*M.k+M.oy];
function mvis(r){
  if(!M.lv.has(r.lv.id))return false;
  if(!M.ly.approx&&!r.exact)return false;
  if(M.com!==''&&r.ci!==+M.com)return false;
  if(M.q){const q=norm(M.q);if(!(norm(r.nom).includes(q)||norm(comName(r)).includes(q)||norm(r.frac).includes(q)))return false}
  return true;
}
function fitBounds(lat0,lat1,lon0,lon1,pad=40){
  const dx=(lon1-lon0)*COSL,dy=lat1-lat0;
  const k=Math.min((M.w-2*pad)/Math.max(dx,.01),(M.h-2*pad)/Math.max(dy,.01));
  M.k=k;M.ox=(M.w-dx*k)/2-(lon0-LON0)*COSL*k;M.oy=(M.h-dy*k)/2-(LAT1-lat1)*k;
}
function fitAll(){
  const a=R.filter(r=>M.com===''||r.ci===+M.com);
  const la=a.map(r=>r.lat),lo=a.map(r=>r.lon);
  fitBounds(Math.min(...la),Math.max(...la),Math.min(...lo),Math.max(...lo),M.com===''?30:60);
  if(M.com==='')M.k0=M.k;
}
function focusOn(r){
  if(!M.cv)return;
  M.k=Math.max(M.k,M.k0*3.2);
  const [x,y]=px(r.lat,r.lon);M.ox+=M.w/2-x;M.oy+=M.h/2-y;draw();
}
const dotR=r=>(2.6+Math.sqrt(r.pop)*.12)*Math.max(.85,Math.min(2.2,Math.pow(M.k/M.k0,.4)));
function draw(){
  const c=M.ctx;if(!c)return;
  const dpr=window.devicePixelRatio||1;c.setTransform(dpr,0,0,dpr,0,0);
  c.fillStyle=css('--map-bg');c.fillRect(0,0,M.w,M.h);
  const ink=css('--map-ink'),grid=css('--map-grid');
  const cols=[css('--c1'),css('--c2'),css('--c3'),css('--c4')];
  c.strokeStyle=grid;c.lineWidth=1;c.fillStyle=ink;c.font='11px Inter,sans-serif';c.globalAlpha=1;
  for(let la=34.7;la<=35.5;la+=.1){const y=px(la,LON0)[1];if(y<0||y>M.h)continue;c.beginPath();c.moveTo(0,y);c.lineTo(M.w,y);c.stroke()}
  for(let lo=-5.6;lo<=-4.4;lo+=.1){const x=px(35,lo)[0];if(x<0||x>M.w)continue;c.beginPath();c.moveTo(x,0);c.lineTo(x,M.h);c.stroke()}
  R.forEach(r=>{if(!mvis(r))return;const [x,y]=px(r.lat,r.lon);c.fillStyle=cols[r.lv.n-1]+'0d';c.beginPath();c.arc(x,y,14*Math.max(.8,Math.pow(M.k/M.k0,.5)),0,7);c.fill()});
  c.textAlign='center';c.fillStyle=ink;c.font=`600 ${Math.round(10+Math.min(4,Math.log2(M.k/M.k0)*1.5))}px Inter,sans-serif`;c.globalAlpha=.6;
  COM.forEach((cm,i)=>{if(M.com!==''&&+M.com!==i)return;const [x,y]=px(cm.cen[0],cm.cen[1]);if(x<-50||x>M.w+50||y<-20||y>M.h+20)return;c.fillText(cm.fr.toUpperCase(),x,y-16)});
  c.globalAlpha=1;
  if(M.ly.sch){c.fillStyle=ink;c.globalAlpha=.55;GEO.sch.forEach(([la,lo])=>{const [x,y]=px(la,lo);if(x<0||y<0||x>M.w||y>M.h)return;c.fillRect(x-2,y-2,4,4)});c.globalAlpha=1}
  if(M.ly.rel){
    c.fillStyle=css('--water');GEO.lk.forEach(([la,lo,h])=>{const [x,y]=px(la,lo);c.globalAlpha=.7;c.beginPath();c.arc(x,y,3+Math.min(6,Math.sqrt(h)),0,7);c.fill()});
    c.globalAlpha=1;c.strokeStyle=css('--water');c.lineWidth=2;
    GEO.wf.forEach(([n,la,lo])=>{const [x,y]=px(la,lo);c.beginPath();c.moveTo(x,y-6);c.quadraticCurveTo(x+5,y+2,x,y+5);c.quadraticCurveTo(x-5,y+2,x,y-6);c.stroke()});
    c.fillStyle=ink;c.textAlign='left';c.font='600 11px Inter,sans-serif';
    GEO.pk.forEach(([n,a,la,lo])=>{const [x,y]=px(la,lo);c.beginPath();c.moveTo(x,y-8);c.lineTo(x+8,y+5);c.lineTo(x-8,y+5);c.closePath();c.globalAlpha=.8;c.fill();c.globalAlpha=1;c.fillText(`${n==='Sommet'?'':n+' '}${a} m`,x+11,y+4)});
  }
  {const [x,y]=px(GEO.city[0],GEO.city[1]);c.fillStyle='#ffb27d';c.beginPath();c.moveTo(x,y-9);c.lineTo(x+7,y);c.lineTo(x,y+9);c.lineTo(x-7,y);c.closePath();c.fill();c.fillStyle=ink;c.font='700 12px Inter,sans-serif';c.textAlign='left';c.fillText('Chefchaouen (ville)',x+11,y+4)}
  {const kmpx=M.k/111;let len=10;while(len*kmpx<60&&len<100)len*=2;const wpx=len*kmpx,x0=M.w-wpx-16,y0=M.h-18;c.strokeStyle=ink;c.lineWidth=2;c.beginPath();c.moveTo(x0,y0-5);c.lineTo(x0,y0);c.lineTo(x0+wpx,y0);c.lineTo(x0+wpx,y0-5);c.stroke();c.fillStyle=ink;c.textAlign='center';c.font='600 11px Inter,sans-serif';c.fillText(len+' km',x0+wpx/2,y0-8)}
  const vis=R.filter(mvis).sort((a,b)=>b.pop-a.pop);
  const dim=R.filter(r=>!mvis(r));
  c.globalAlpha=.16;dim.forEach(r=>{const [x,y]=px(r.lat,r.lon);c.fillStyle=ink;c.beginPath();c.arc(x,y,2.2,0,7);c.fill()});c.globalAlpha=1;
  vis.forEach(r=>{const [x,y]=px(r.lat,r.lon);if(x<-20||y<-20||x>M.w+20||y>M.h+20)return;const rad=dotR(r),col=cols[r.lv.n-1];
    c.beginPath();c.arc(x,y,rad,0,7);
    if(r.exact){c.fillStyle=col;c.fill();c.lineWidth=1.5;c.strokeStyle='#fff';c.stroke()}
    else{c.fillStyle=col+'40';c.fill();c.lineWidth=2;c.strokeStyle=col;c.stroke()}});
  const s=R.find(r=>r.id===M.sel);
  if(s){const [x,y]=px(s.lat,s.lon),rad=dotR(s)+5;c.lineWidth=3;c.strokeStyle='#fff';c.beginPath();c.arc(x,y,rad,0,7);c.stroke();c.lineWidth=2;c.strokeStyle='#0c1216';c.beginPath();c.arc(x,y,rad+3,0,7);c.stroke()}
}
function hit(mx,my){
  let best=null,bd=1e9;
  R.forEach(r=>{if(!mvis(r))return;const [x,y]=px(r.lat,r.lon);const d=Math.hypot(x-mx,y-my);const rad=dotR(r)+4;if(d<=rad&&d<bd){bd=d;best=r}});
  return best;
}
function sizeCanvas(){
  const b=$('#mapbox');if(!b||!M.cv)return;
  const dpr=window.devicePixelRatio||1,w=b.clientWidth,h=b.clientHeight;
  if(w===M.w&&h===M.h)return;
  const first=M.w===0;M.w=w;M.h=h;M.cv.width=w*dpr;M.cv.height=h*dpr;
  if(first)fitAll();draw();
}
function initMap(){
  M.cv=$('#cv');M.ctx=M.cv.getContext('2d');M.w=0;M.h=0;
  if(M.ro)M.ro.disconnect();
  M.ro=new ResizeObserver(sizeCanvas);M.ro.observe($('#mapbox'));
  sizeCanvas();
  const tip=$('#tip'),cv=M.cv;
  const ptrs=new Map();let drag=null,pinch=null,moved=0;
  const rect=()=>cv.getBoundingClientRect();
  const zoomAt=(f,cx,cy)=>{const nk=Math.min(M.k0*40,Math.max(M.k0*.8,M.k*f));f=nk/M.k;M.ox=cx-(cx-M.ox)*f;M.oy=cy-(cy-M.oy)*f;M.k=nk;draw()};
  cv.addEventListener('wheel',e=>{e.preventDefault();const b=rect();zoomAt(e.deltaY<0?1.25:.8,e.clientX-b.left,e.clientY-b.top)},{passive:false});
  cv.addEventListener('pointerdown',e=>{cv.setPointerCapture(e.pointerId);ptrs.set(e.pointerId,[e.clientX,e.clientY]);moved=0;
    if(ptrs.size===1)drag=[e.clientX,e.clientY,M.ox,M.oy];
    if(ptrs.size===2){const p=[...ptrs.values()];pinch=Math.hypot(p[0][0]-p[1][0],p[0][1]-p[1][1])}});
  cv.addEventListener('pointermove',e=>{
    const b=rect(),mx=e.clientX-b.left,my=e.clientY-b.top;
    if(ptrs.has(e.pointerId))ptrs.set(e.pointerId,[e.clientX,e.clientY]);
    if(ptrs.size===2&&pinch){const p=[...ptrs.values()];const d=Math.hypot(p[0][0]-p[1][0],p[0][1]-p[1][1]);zoomAt(d/pinch,(p[0][0]+p[1][0])/2-b.left,(p[0][1]+p[1][1])/2-b.top);pinch=d;moved=99;return}
    if(drag&&ptrs.size===1){const dx=e.clientX-drag[0],dy=e.clientY-drag[1];moved=Math.max(moved,Math.hypot(dx,dy));if(moved>5){M.ox=drag[2]+dx;M.oy=drag[3]+dy;cv.classList.add('drag');draw();tip.hidden=true}return}
    const h=hit(mx,my);cv.style.cursor=h?'pointer':'grab';
    if(h){tip.hidden=false;tip.style.setProperty('--c',css('--c'+h.lv.n));tip.innerHTML=`<b>${esc(h.nom)}</b>${esc(comName(h))} · indice <b style="display:inline;font:600 15px var(--f-body)">${h.ovr}</b> · priorité n°${h.prank} · ${nf.format(h.pop)} hab.`;
      tip.style.left=Math.min(mx+14,M.w-tip.offsetWidth-8)+'px';tip.style.top=Math.max(8,my-tip.offsetHeight-12)+'px'}else tip.hidden=true});
  const up=e=>{const was=moved<=5&&ptrs.size===1;ptrs.delete(e.pointerId);cv.classList.remove('drag');
    if(ptrs.size<2)pinch=null;if(!ptrs.size)drag=null;
    if(was){const b=rect();const h=hit(e.clientX-b.left,e.clientY-b.top);if(h){M.sel=h.id;draw();sidePanel();if(innerWidth<1000)$('#side').scrollIntoView({behavior:'smooth',block:'start'})}}};
  cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',e=>{ptrs.delete(e.pointerId);pinch=null;drag=null});
  cv.addEventListener('pointerleave',()=>{tip.hidden=true});
  $('#zin').onclick=()=>zoomAt(1.5,M.w/2,M.h/2);$('#zout').onclick=()=>zoomAt(1/1.5,M.w/2,M.h/2);$('#zfit').onclick=()=>{fitAll();draw()};
  $$('[data-lv]').forEach(b=>b.onclick=()=>{const id=b.dataset.lv;if(M.lv.has(id)&&M.lv.size>1)M.lv.delete(id);else M.lv.add(id);b.setAttribute('aria-pressed',M.lv.has(id));draw()});
  $$('[data-ly]').forEach(b=>b.onclick=()=>{const k=b.dataset.ly;M.ly[k]=!M.ly[k];b.setAttribute('aria-pressed',M.ly[k]);draw()});
  $('#m-com').onchange=e=>{M.com=e.target.value;fitAll();draw()};
  $('#m-q').oninput=e=>{M.q=e.target.value;draw()};
  $('#m-q').onkeydown=e=>{if(e.key==='Enter'){const a=R.filter(mvis).sort((x,y)=>x.prank-y.prank)[0];if(a){M.sel=a.id;focusOn(a);sidePanel()}}};
  sidePanel();
}

/* ---------- page « Que donner ? » ---------- */
const AF={id:'sante',com:'',n:15};
function typicalAids(p){const fake={sc:p.centre};return AIDS.filter(a=>a.rule(fake)).map(a=>a.t)}
function viewAider(){
  const lvRows=[
   'Plan d\'action complet. Visiter d\'abord, puis combiner deux ou trois aides sur les points faibles (santé, école secondaire, piste). Les urgences vitales passent en premier.',
   'Une ou deux aides ciblées sur le point faible du douar. Mutualiser avec les douars voisins de la même fraction.',
   'Suivi. N\'aider que sur une note passée sous 55. Du matériel scolaire est possible si l\'école est proche.',
   'Pas d\'aide d\'accès. Pour aider quand même, chercher sur place d\'autres besoins : eau, énergie, revenus.'];
  const cards=AIDS.map(a=>{const m=R.filter(a.rule);const P=m.reduce((s,r)=>s+r.pop,0);const c=m.filter(r=>r.lv.id==='crit').length;
    return `<article class="acard"><h3>${a.t}</h3><div class="meta"><span class="tag">${nf.format(m.length)} douars</span><span class="tag">${nf.format(P)} habitants</span>${c?`<span class="tag lv L1">${c} critiques</span>`:''}</div>
    <p><b style="color:var(--fg)">Quand :</b> ${a.when}</p><h4>Quoi donner</h4><p>${a.what}</p><h4>Comment faire</h4><ul>${a.how.map(h=>`<li>${h}</li>`).join('')}</ul>
    <div class="avoid"><b>À éviter.</b> ${a.avoid}</div><button class="btn sm" data-aid="${a.id}">Voir les douars concernés</button></article>`}).join('');
  const profs=PROF.map(p=>{const aids=typicalAids(p);return `<article class="pcard"><h3>${esc(p.nom)}</h3><div class="meta"><span class="tag">${nf.format(p.n)} douars</span><span class="tag">${nf.format(p.pop)} habitants</span><span class="tag lv L${lvOf(Math.round(p.ir)).n}">indice moyen ${Math.round(p.ir)}</span></div>
    <div class="mini">${STATS.map((s,i)=>`<div><span>${s.name}</span><span class="b"><i style="width:${p.centre[i]}%;background:var(--c${[1,2,3,4][band(p.centre[i])]})"></i></span><b class="num">${p.centre[i]}</b></div>`).join('')}</div>
    <p class="sub" style="margin:0"><b style="color:var(--fg)">Aides typiques :</b> ${aids.length?aids.join(', '):'aucune aide d\'accès'}.</p><button class="btn sm" data-prof="${p.id}">Voir ces douars</button></article>`}).join('');
  return `<section class="hero2" style="padding-bottom:0"><span class="pillk">Que donner, et comment</span><h1>La bonne aide, au bon douar.</h1>
  <p class="lead">L'indice dit où aller. Cette page dit quoi apporter selon le niveau, le profil et le point faible de chaque douar, et où ne pas l'envoyer.</p></section>
  <div class="flow"><div><i>Question 1</i><b>Quel niveau ?</b><span>Lisez la couleur de la carte : critique, élevé, modéré ou faible.</span></div>
  <div><i>Question 2</i><b>Quel point faible ?</b><span>Le chiffre souligné sur la carte est la note la plus basse.</span></div>
  <div><i>Question 3</i><b>Quelle aide ?</b><span>Choisissez dans le catalogue ci-dessous. Chaque aide a sa règle.</span></div>
  <div><i>Question 4</i><b>Est-ce fiable ?</b><span>Vérifiez la fiabilité de l'indice et confirmez sur place, surtout si l'indice est estimé.</span></div></div>
  <div class="sec"><h2>Ce que le niveau change</h2><p>Plus le niveau est critique, plus l'aide doit être complète et rapide.</p></div>
  <div class="lvl-rows">${LV.map((l,i)=>{const m=R.filter(r=>r.lv.id===l.id);return `<div class="lvl-row L${l.n}"><div><h3>${l.label}</h3><span class="sub">${l.n===1?'0':LV[l.n-2].max} à ${l.max>100?99:l.max-1}</span></div><div class="cnt"><b class="num">${nf.format(m.length)}</b>douars · ${nf.format(m.reduce((s,r)=>s+r.pop,0))} hab.</div><p><b>${l.what}.</b> ${lvRows[i]}</p></div>`}).join('')}</div>
  <div class="sec"><h2>Six profils de douars</h2><p>Une classification automatique regroupe les douars qui se ressemblent. Deux douars du même niveau peuvent avoir des besoins très différents : le profil dit lequel.</p></div>
  <div class="agrid">${profs}</div>
  <div class="sec"><h2>Le catalogue des aides</h2><p>Sept aides, chacune avec la règle qui dit où elle est utile. Les nombres changent si vous modifiez les poids dans « Comprendre l'indice ».</p></div>
  <div class="agrid">${cards}
  <article class="acard"><h3>Ce que l'indice ne voit pas</h3><p>Eau potable, électricité, revenus, alimentation : ces besoins ne sont pas dans les données. Une visite de terrain reste nécessaire avant toute aide, et surtout avant une aide lourde.</p><h4>Comment faire</h4><ul><li>Demander au chef de douar et à la commune les besoins qu'ils jugent urgents.</li><li>Noter l'état de l'eau, de l'énergie et des revenus lors de la visite.</li><li>Partager ces informations pour compléter l'indice.</li></ul></article></div>
  <div class="sec" id="finder"><h2>Trouver où donner</h2><p>Choisissez une aide : la liste classe les douars où elle est utile, en commençant par ceux où elle touche le plus de monde.</p></div>
  <div class="afind" id="afind">${finderHTML()}</div>`;
}
function finderHTML(){
  const a=AIDS.find(x=>x.id===AF.id);
  let m=R.filter(a.rule).filter(r=>AF.com===''||r.ci===+AF.com).sort((x,y)=>a.imp(y)-a.imp(x));
  const tot=R.filter(a.rule).length;
  const rows=m.slice(0,AF.n).map((r,i)=>`<tr data-id="${r.id}" tabindex="0"><td class="sub num">${i+1}</td><td><div class="dn ar" dir="rtl" style="text-align:left">${esc(r.nom)}</div><div class="sub">${esc(comName(r))}</div></td><td class="num c">${nf.format(r.pop)}</td><td>${aidRel(a,r)}</td><td class="c"><span class="L${r.lv.n}"><span class="ovr${r.est?' est':''}">${r.ovr}</span></span></td><td class="num c">${r.prank}</td></tr>`).join('');
  return `<div class="apick" role="group" aria-label="Type d'aide">${AIDS.map(x=>`<button data-pick="${x.id}" aria-pressed="${x.id===AF.id}">${x.t}</button>`).join('')}</div>
  <div class="filters" style="grid-template-columns:minmax(0,260px) 1fr;margin-top:0"><label>Commune<select id="a-com">${`<option value="">Toutes</option>`+COM.map((c,i)=>`<option value="${i}"${String(AF.com)===String(i)?' selected':''}>${esc(c.fr)}</option>`).join('')}</select></label>
  <div style="align-self:end;color:var(--fg-2);font-size:14.5px"><b style="color:var(--fg)" class="num">${nf.format(m.length)}</b> douars où « ${a.t.toLowerCase()} » est utile${AF.com===''?`. Elle n'est pas utile dans les <b class="num" style="color:var(--fg)">${nf.format(R.length-tot)}</b> autres : ne pas y envoyer cette aide.`:' dans cette commune.'}</div></div>
  <div class="tw" style="margin-top:12px"><table style="min-width:700px"><thead><tr><th>#</th><th>Douar</th><th class="c">Habitants</th><th>Pourquoi</th><th class="c">Indice</th><th class="c">Priorité</th></tr></thead><tbody>${rows}</tbody></table>${m.length?'':'<div class="empty">Aucun douar dans cette commune pour cette aide.</div>'}</div>
  <div class="bar" style="margin-bottom:0">${m.length>AF.n?`<button class="btn" id="a-more">Afficher 15 de plus</button>`:'<span></span>'}<button class="btn" id="a-copy">Copier la liste</button></div>`;
}
function bindAider(){
  const rb=()=>{$('#afind').innerHTML=finderHTML();bf()};
  const bf=()=>{
    $$('[data-pick]').forEach(b=>b.onclick=()=>{AF.id=b.dataset.pick;AF.n=15;rb()});
    $('#a-com').onchange=e=>{AF.com=e.target.value;AF.n=15;rb()};
    $$('#afind tbody tr[data-id]').forEach(t=>{t.onclick=()=>openDetail(t.dataset.id);t.onkeydown=e=>{if(e.key==='Enter')openDetail(t.dataset.id)}});
    const mo=$('#a-more');if(mo)mo.onclick=()=>{AF.n+=15;rb()};
    $('#a-copy').onclick=e=>{const a=AIDS.find(x=>x.id===AF.id);const m=R.filter(a.rule).filter(r=>AF.com===''||r.ci===+AF.com).sort((x,y)=>a.imp(y)-a.imp(x));
      copy([`${a.t} : douars classés par habitants concernés`,...m.slice(0,AF.n).map((r,i)=>`${i+1}. ${r.nom} (${comName(r)}) · ${nf.format(r.pop)} hab. · ${aidRel(a,r)}`)].join('\n'),e.target)};
  };
  bf();
  $$('button[data-aid]').forEach(b=>b.onclick=()=>{AF.id=b.dataset.aid;AF.n=15;rb();$('#finder').scrollIntoView({behavior:'smooth'})});
  $$('button[data-prof]').forEach(b=>b.onclick=()=>{S.prof=b.dataset.prof;S.lvl='';S.com='';S.q='';S.sort='prio';S.dir=-1;S.sort='prio';S.dir=-1;S.shown=60;go('tableau')});
}

/* ---------- page « Comprendre l'indice » ---------- */
function eq(sc,ov,lv){
  const ia=Math.round(iaOf(sc));
  return `<span class="bigeq">Indice renforcé ${ov}</span> <span class="tag lv L${lv.n}">${lv.label}</span><p class="sub" style="margin:6px 0 0">Moyenne simple des six notes : ${ia}. L'écart de ${ia-ov} point${ia-ov>1?'s':''} vient du déséquilibre entre les notes : l'indice renforcé baisse quand une note est très basse.</p>`;
}
function fakeRec(CALC){const sc=CALC.map((d,i)=>score(i,d));const ov=ovrOf(sc);return {sc,ov,lv:lvOf(ov),rec:{ovr:ov,lv:lvOf(ov),pop:450,nom:'دوار مثال',ci:0,sc,est:false,weak:sc.indexOf(Math.min(...sc))}}}
function viewComprendre(){
  const tw=wsum();
  const f=fakeRec(CALC);
  const ex=[99,99,99,10,99,99],exW=1/6;const exIA=Math.round(ex.reduce((a,s)=>a+s*exW,0)),exIR=Math.round(Math.exp(ex.reduce((a,s)=>a+exW*Math.log(s),0)));
  const nest=R.filter(r=>r.est);
  const vars=[
   ['Indice renforcé','Moyenne géométrique pondérée des six notes. C\'est l\'indice affiché. Une note très basse tire l\'indice vers le bas.'],
   ['Privations','Nombre de services dont la note est sous '+SEUIL_PRIV+'. Un douar est « multi-privé » quand ses privations pèsent au moins un tiers du total (méthode d\'Alkire et Foster).'],
   ['Déséquilibre','Écart-type des six notes. Il distingue un douar moyennement servi partout d\'un douar très bien servi sauf sur un point.'],
   ['Profil','Groupe de douars aux notes semblables, trouvé par classification automatique (k-moyennes). Il indique le type de besoin.'],
   ['Contexte local','Écart entre l\'indice du douar et celui des autres douars de sa fraction. Il repère les zones entières en difficulté.'],
   ['Priorité','Score de 0 à 100 : 45 % sévérité, 25 % cumul de privations, 30 % rang de population. Il classe les douars du plus au moins prioritaire.'],
   ['Fiabilité','Mesure la confiance dans l\'indice : douar mesuré ou estimé, et stabilité du niveau quand on modifie un peu les poids (2 000 tirages).'],
   ['Taille des ménages','Habitants divisés par ménages. Un contrôle de qualité : une valeur très éloignée des autres signale une erreur possible.']];
  return `<div class="sec"><h2>Comprendre l'indice</h2><p>Quatre minutes pour tout comprendre. Déplacez les curseurs : la carte d'exemple se met à jour comme celle d'un vrai douar.</p></div>
  <div class="panel"><h2>1. Essayez : mesure, note, indice</h2><div class="calc"><div style="justify-self:center" id="calc-card">${card(f.rec)}</div>
  <div id="calc-rows">${STATS.map((s,i)=>`<div class="crow"><label for="c${i}">${s.long}</label><input type="range" id="c${i}" min="0" max="${s.max}" step="${s.max>10?0.5:0.1}" value="${CALC[i]}" data-c="${i}">
   <div class="out"><span id="cs${i}">${f.sc[i]}</span><small id="cd${i}">${km(CALC[i])}</small></div>
   <div class="sc"><i id="ci${i}" style="left:${CALC[i]/s.max*100}%"></i><u style="left:${s.good/s.max*100}%">99 à ${f1(s.good)} km</u><u style="left:${s.bad/s.max*100}%">5 à ${f1(s.bad)} km</u></div></div>`).join('')}
  <div style="margin-top:14px" id="calc-eq">${eq(f.sc,f.ov,f.lv)}</div></div></div></div>
  <div class="panel"><h2>2. Comment lire une carte</h2><p>Le grand chiffre est l'indice global. Les six notes dessous disent où le douar est bien ou mal servi. La couleur résume l'urgence. Un indice bas ne veut pas dire que les habitants sont moins capables : il veut dire que les services sont loin.</p>
  <div class="lg" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">${LV.map(l=>`<div class="lgi L${l.n}"><div class="n">${l.n===1?'0':LV[l.n-2].max} à ${l.max>100?99:l.max-1}</div><b>${l.label}</b><span>${l.what}. ${['Envoyer une équipe en premier.','À programmer dans les prochains mois.','Suivre, aider si les moyens le permettent.','Ne pas envoyer d\'aide sur ces critères.'][l.n-1]}</span></div>`).join('')}</div>
  <p style="margin-top:12px">Les seuils entre niveaux (${META.cuts.join(', ')}) ne sont pas choisis au hasard : ils viennent d'un algorithme (ruptures naturelles de Jenks) qui coupe la liste des indices là où les douars se ressemblent le moins.</p></div>
  <div class="panel"><h2>3. Pourquoi ces notes ?</h2><p>Chaque note part d'une distance. Entre la « bonne » distance et la « mauvaise », la note baisse en ligne droite de 99 à 5. La « mauvaise » distance correspond environ au 5 % de douars les plus éloignés de la province pour ce service. La « bonne » distance est celle d'un service pratiquement accessible à pied. Faire varier ces seuils de 20 % change à peine le classement (corrélation supérieure à 0,99).</p>
  <div class="tw" style="margin-top:12px"><table style="min-width:520px"><thead><tr><th>Service</th><th class="c">Note 99 jusqu'à</th><th class="c">Note 5 à partir de</th><th class="c">Poids experts</th></tr></thead><tbody>${STATS.map(s=>`<tr style="cursor:default"><td><b>${s.long}</b></td><td class="c num">${km(s.good)}</td><td class="c num">${km(s.bad)}</td><td class="c num">${s.w} %</td></tr>`).join('')}</tbody></table></div></div>
  <div class="panel"><h2>4. Pourquoi une moyenne géométrique ?</h2><p>Avec une moyenne simple, une très bonne route peut cacher l'absence de santé. Exemple : un douar a la note 99 partout sauf 10 en santé. Sa moyenne simple est ${exIA}, ce qui paraît correct. Sa moyenne géométrique est ${exIR} : elle reconnaît que le manque de santé ne se compense pas. C'est cette valeur qui est utilisée.</p></div>
  <div class="panel"><h2>5. Les variables calculées pour chaque douar</h2><p>En plus de l'indice, chaque fiche affiche des variables qui donnent une vue plus complète du douar.</p>
  <div class="gl">${vars.map(v=>`<div><b>${v[0]}</b>${v[1]}</div>`).join('')}</div></div>
  <div class="panel"><h2>6. Donnez plus de poids à votre mission</h2><p>Une ONG de santé peut augmenter le poids de la santé, une association scolaire celui des écoles. Les poids « objectifs » sont calculés automatiquement par la méthode CRITIC : ils donnent moins de poids aux notes qui répètent la même information (la santé et le collège sont souvent au même endroit). L'indice, la carte et les recommandations se recalculent aussitôt.</p>
  <div class="apick" style="margin:6px 0 14px"><button id="wp-expert">Poids experts</button><button id="wp-critic">Poids objectifs (CRITIC)</button><button id="wp-egaux">Poids égaux</button></div>
  <div class="wgrid">${STATS.map((s,i)=>`<label for="w${i}"><b>${s.name}</b></label><input type="range" id="w${i}" min="0" max="60" step="0.5" value="${W[i]}" data-w="${i}"><span class="num" id="wv${i}">${Math.round(W[i]/tw*100)} %</span>`).join('')}</div></div>
  <div class="panel"><h2>7. Impact et priorité</h2><p>L'impact est le nombre d'habitants multiplié par le déficit d'indice (100 moins l'indice). La priorité va plus loin : elle combine la sévérité du déficit (45 %), le cumul de privations (25 %) et le rang de population du douar (30 %). Elle donne un rang de 1 à ${R.length} : utilisez-la pour choisir entre deux douars de même niveau.</p></div>
  <div class="panel"><h2>8. Que vaut l'indice quand les données manquent ?</h2><p>Pour ${nest.length} douars (${nf.format(nest.reduce((a,r)=>a+r.pop,0))} habitants) les distances manquent. Elles sont estimées avec la médiane des douars voisins (la fraction, sinon la commune) et l'indice est marqué « estimé » avec un intervalle de valeurs probables. La fiabilité de chaque douar tient compte de cette incertitude.</p></div>
  <div class="panel"><h2>Ce que l'indice ne mesure pas</h2><ul>
  <li>L'eau potable, l'électricité, les revenus et la nutrition ne sont pas dans les fichiers fournis. Un douar bien noté peut quand même avoir ces besoins.</li>
  <li>Les distances sont des moyennes par douar. Un douar éclaté ou dispersé a des écarts internes importants.</li>
  <li>Positions sur la carte : ${R.filter(r=>r.exact).length} douars ont un point issu d'OpenStreetMap, trouvé par le nom du douar. Les ${R.filter(r=>!r.exact).length} autres sont placés de façon approximative dans leur commune (cercles creux). Ne vous fiez pas à ces points pour naviguer.</li>
  <li>Les données de logement du RGPH n'existent que par commune, elles ne sont pas utilisées.</li></ul></div>
  <div class="panel"><h2>Petit lexique</h2><div class="gl"><div><b>Douar</b>Village rural, unité de base du recensement.</div><div><b>Fraction</b>Groupe de douars, subdivision d'une commune.</div><div><b>Commune</b>Collectivité rurale (27 dans la province).</div><div><b>Habitat groupé, éclaté, dispersé</b>Maisons regroupées, en plusieurs noyaux, ou éparpillées.</div><div><b>Indice estimé</b>Calculé avec les distances des douars voisins faute de mesure.</div><div><b>Multi-privé</b>Douar qui cumule plusieurs services lointains.</div></div></div>
  <div class="panel"><h2>Sources</h2><p>chefchaouen_population.csv (RGPH 2024 : population, ménages, distances), douars_rgph2024.csv (noms français des communes), villages.csv, ecoles.csv et fichiers de relief et d'hydrographie (OpenStreetMap et sources publiques) pour la carte. Le détail de tous les algorithmes est dans docs/methodologie_indexation.pdf.</p></div>`;
}
function bindCalc(){
  const upd=()=>{const f=fakeRec(CALC);
    f.sc.forEach((s,j)=>{$('#cs'+j).textContent=s;$('#cd'+j).textContent=km(CALC[j]);$('#ci'+j).style.left=CALC[j]/STATS[j].max*100+'%'});
    $('#calc-card').innerHTML=card(f.rec);$('#calc-eq').innerHTML=eq(f.sc,f.ov,f.lv)};
  $$('input[data-c]').forEach(inp=>inp.oninput=()=>{CALC[+inp.dataset.c]=+inp.value;upd()});
  const setW=v=>{W=v.slice();compute();render()};
  $$('input[data-w]').forEach(i=>i.oninput=()=>{W[+i.dataset.w]=+i.value;compute();const tot=wsum();W.forEach((w,j)=>{$('#wv'+j).textContent=Math.round(w/tot*100)+' %'});upd()});
  $('#wp-expert').onclick=()=>setW(W0);$('#wp-critic').onclick=()=>setW(META.weights.critic);$('#wp-egaux').onclick=()=>setW(META.weights.egaux);
}

/* ---------- rendu ---------- */
function render(keepFocus){
  try{publishChatState()}catch(e){}
  $$('nav [role=tab]').forEach(b=>b.setAttribute('aria-selected',b.dataset.tab===S.tab));
  const app=$('#app');
  const ae=keepFocus&&document.activeElement&&document.activeElement.id==='f-q'?document.activeElement.selectionStart:null;
  if(M.ro&&S.tab!=='carte'){M.ro.disconnect();M.cv=null}
  if(S.tab==='carte'){
    if(!M.sel)M.sel=HERO.id;
    app.innerHTML=viewCarte();initMap();
    $('#go-map').onclick=e=>{e.preventDefault();$('#map').scrollIntoView({behavior:'smooth'})};
    $('#go-comp').onclick=()=>go('comprendre');$('#go-comp2').onclick=()=>go('comprendre');$('#go-aider').onclick=()=>go('aider');
  }else if(S.tab==='aider'){app.innerHTML=viewAider();bindAider();
  }else if(S.tab==='tableau'){
    app.innerHTML=viewTable();bindFilters();
    $$('th[data-sort]').forEach(h=>h.onclick=()=>{const k=h.dataset.sort;if(S.sort===k)S.dir*=-1;else{S.sort=k;S.dir=(k==='nom')?1:(k==='impact'||k==='pop'||k==='nb')?-1:k==='prio'?-1:1}render()});
    $$('tbody tr[data-id]').forEach(t=>{t.onclick=()=>openDetail(t.dataset.id);t.onkeydown=e=>{if(e.key==='Enter')openDetail(t.dataset.id)}});
    const mo=$('#more');if(mo)mo.onclick=()=>{S.shown+=60;render()};
    $('#cptab').onclick=e=>copy(tsv(filtered()),e.target);
  }else if(S.tab==='communes'){
    app.innerHTML=viewCommunes();
    $$('tbody tr[data-com]').forEach(t=>t.onclick=()=>{M.com=t.dataset.com;go('carte');setTimeout(()=>$('#map')&&$('#map').scrollIntoView({behavior:'smooth'}),80)});
  }else{app.innerHTML=viewComprendre();bindCalc()}
  if(ae!==null){const q=$('#f-q');if(q){q.focus();q.setSelectionRange(ae,ae)}}
}
function tsv(a){return ['Douar\tCommune\tCode\tPopulation\tMénages\tIndice\tNiveau\t'+STATS.map(s=>s.name).join('\t')+'\tPrivations\tPriorité\tProfil\tFiabilité\tEstimé',...a.map(r=>[r.nom,comName(r),r.id,r.pop,r.men,r.ovr,r.lv.label,...r.sc,r.nb,r.prank,PROF[r.prof].nom,FIAB[r.fiab],r.est?'oui':'non'].join('\t'))].join('\n')}
function go(t){S.tab=t;if(location.hash.slice(1)!==t)location.hash=t;render();window.scrollTo(0,0);publishChatState()}
$$('nav [role=tab]').forEach(b=>b.onclick=()=>go(b.dataset.tab));
window.addEventListener('hashchange',()=>{const t=location.hash.slice(1);if(TABS.includes(t)&&t!==S.tab){S.tab=t;render()}});
const redraw=()=>{if(M.cv)draw()};
$('#theme').onclick=()=>{const r=document.documentElement;const dark=r.dataset.theme?r.dataset.theme==='dark':matchMedia('(prefers-color-scheme:dark)').matches;r.dataset.theme=dark?'light':'dark';requestAnimationFrame(redraw)};
matchMedia('(prefers-color-scheme:dark)').addEventListener('change',()=>requestAnimationFrame(redraw));
const t0=location.hash.slice(1);if(TABS.includes(t0))S.tab=t0;
// données : data/data.js (fonctionne en double-clic) ou data/data.json (serveur local)
const loadData=()=>window.RURALINK_DATA?Promise.resolve(window.RURALINK_DATA):fetch(window.RURALINK_DATA_URL||'data/data.json').then(r=>r.json());
loadData().then(j=>{DB=j;prep();render();window.__ready=true;publishChatState()}).catch(e=>{$('#app').innerHTML='<div class="empty">Impossible de charger les données.</div>'});
window.__R=()=>R;window.__M=M;window.__W=()=>W;
})();
