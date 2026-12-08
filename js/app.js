/* RURALINK - application (JavaScript pur, sans dépendance).
   Les formules « live » ci-dessous reproduisent pipeline/indexation.py.
   Les variables qui ne dépendent pas des poids (profil, fiabilité, imputation, rang de population)
   sont calculées une fois par pipeline/build_data.py et lues dans data/data.json. */
(() => {
  const STATS = [
    {
      k: "SAN",
      name: "Santé",
      long: "Centre de santé",
      good: 2.5,
      bad: 24,
      w: 25,
      max: 40,
    },
    {
      k: "PRI",
      name: "Primaire",
      long: "École primaire",
      good: 0.5,
      bad: 4,
      w: 15,
      max: 8,
    },
    {
      k: "COL",
      name: "Collège",
      long: "Collège",
      good: 3,
      bad: 25,
      w: 15,
      max: 40,
    },
    {
      k: "LYC",
      name: "Lycée",
      long: "Lycée",
      good: 4,
      bad: 34,
      w: 15,
      max: 50,
    },
    {
      k: "ROU",
      name: "Route",
      long: "Route goudronnée",
      good: 0.5,
      bad: 17,
      w: 20,
      max: 30,
    },
    {
      k: "PIS",
      name: "Piste",
      long: "Piste carrossable",
      good: 0,
      bad: 2.5,
      w: 10,
      max: 6,
    },
  ];
  const LV = [
    { id: "crit", n: 1, max: 36, label: "Critique", what: "Aller en priorité" },
    { id: "hi", n: 2, max: 60, label: "Élevé", what: "Besoin important" },
    { id: "mod", n: 3, max: 79, label: "Modéré", what: "À surveiller" },
    { id: "low", n: 4, max: 101, label: "Faible", what: "Pas prioritaire" },
  ];
  const TYPES = ["Groupé", "Éclaté", "Dispersé"];
  const TABS = [
    "carte",
    "aider",
    "tableau",
    "communes",
    "besoin",
    "interventions",
    "comprendre",
    "pluie",
  ];
  const TAB_LAB = {
    carte: "Carte",
    aider: "Que donner ?",
    tableau: "Tableau",
    communes: "Communes",
    besoin: "Besoin d'aide",
    interventions: "Interventions",
    comprendre: "Comprendre l'indice",
    pluie: "Pluie et alertes",
  };
  const FIAB = ["Faible", "Moyenne", "Haute"];
  const SEUIL_PRIV = 55,
    SEUIL_MULTI = 1 / 3,
    PRIO = [0.45, 0.25, 0.3];
  const W0 = STATS.map((s) => s.w);
  let W = W0.slice();
  let DB,
    R = [],
    COM = [],
    GEO,
    HERO,
    PROF = [],
    RI = new Map(),
    META;
  const M0prov = { H: 0, A: 0, M0: 0 };
  const S = {
    tab: "carte",
    q: "",
    com: "",
    cer: "",
    typ: "",
    lvl: "",
    dat: "",
    prof: "",
    sort: "ovr",
    dir: 1,
    shown: 60,
  };
  const CALC = [14, 3, 12, 18, 6, 0.8];
  const nf = new Intl.NumberFormat("fr-FR");
  const f1 = (v) => (Math.round(v * 10) / 10).toLocaleString("fr-FR");
  const km = (v) => f1(v) + " km";
  const esc = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const norm = (s) =>
    String(s)
      .toLowerCase()
      .replace(/[ً-ٟـ]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/\s+/g, " ")
      .trim();
  const lvOf = (o) => LV.find((l) => o < l.max);
  const band = (s) => (s < 40 ? 0 : s < 60 ? 1 : s < 75 ? 2 : 3);
  const css = (n) =>
    getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const comName = (r) => COM[r.ci].fr;
  /* ---------- lien avec l'assistant IA (js/chatbot.js) ---------- */
  // Donne à l'assistant la section ouverte, les filtres et le douar affiché.
  function publishState(selId) {
    try {
      const lab = TAB_LAB;
      const lvl = S.lvl ? (LV.find((l) => l.id === S.lvl) || {}).label : "";
      const fc =
        S.com !== "" && COM[S.com]
          ? COM[S.com].fr
          : M && M.com !== undefined && M.com !== "" && COM[M.com]
            ? COM[M.com].fr
            : "";
      const r = selId ? R.find((x) => x.id === selId) : null;
      const sel = r
        ? {
            nom: r.nom,
            commune: comName(r),
            ovr: r.ovr,
            niveau: r.lv ? r.lv.label : "",
            estime: !!r.est,
            faible: STATS[r.weak] ? STATS[r.weak].name : undefined,
            pop: r.pop,
          }
        : null;
      window.__RURALINK_STATE = {
        tab: S.tab,
        commune: fc || undefined,
        niveau: lvl || undefined,
        query: S.q || undefined,
        selectedDouar: sel,
      };
      if (
        window.RURALINK_CHAT &&
        typeof window.RURALINK_CHAT.setContext === "function"
      ) {
        const parts = ["Section active : " + (lab[S.tab] || S.tab)];
        if (fc) parts.push("Filtre commune : " + fc);
        if (lvl) parts.push("Filtre niveau : " + lvl);
        if (S.q) parts.push("Recherche : « " + S.q + " »");
        if (IV.ready && (IV.list.length || IV.dem.length)) {
          const st = ivStats();
          parts.push(
            `Interventions : ${st.by.planifiee} planifiées, ${st.by.en_cours} en cours, ${st.by.realisee} réalisées (${st.benef} bénéficiaires), ${st.critSans.length} douars critiques sans intervention, ${st.attente.length} besoins déclarés en attente d'un aidant`,
          );
          const di = sel && r ? IV.list.filter((x) => x.douar === r.id) : [];
          if (di.length)
            parts.push(
              "Interventions sur ce douar : " +
                di
                  .map(
                    (x) =>
                      `${ITYPE[x.type] ? ITYPE[x.type].t : x.type} (${ISTAT[x.statut].t.toLowerCase()}, ${x.org || "?"})`,
                  )
                  .join(" ; "),
            );
        }
        if (sel)
          parts.push(
            "Douar sélectionné : " +
              sel.nom +
              " (commune " +
              sel.commune +
              ", indice " +
              sel.ovr +
              ", niveau " +
              sel.niveau +
              (sel.estime ? ", estimé" : "") +
              ")",
          );
        window.RURALINK_CHAT.setContext(parts.join(" | "));
      }
    } catch (e) {}
  }

  /* ---------- formules (voir pipeline/indexation.py) ---------- */
  // note linéaire par morceaux : 99 si d <= bon, 5 si d >= mauvais
  const score = (i, d) => {
    const t = STATS[i];
    const x = Math.min(1, Math.max(0, (d - t.good) / (t.bad - t.good)));
    return Math.round(99 - 94 * x);
  };
  const wsum = () => W.reduce((a, b) => a + b, 0) || 1;
  // indice d'accès : moyenne arithmétique pondérée
  const iaOf = (sc) => {
    const tw = wsum();
    return sc.reduce((a, s, i) => a + s * W[i], 0) / tw;
  };
  // indice renforcé : moyenne géométrique pondérée (non compensatoire)
  const irOf = (sc) => {
    const tw = wsum();
    return Math.exp(sc.reduce((a, s, i) => a + W[i] * Math.log(s), 0) / tw);
  };
  const ovrOf = (sc) => Math.round(irOf(sc));
  const median = (a) => {
    a = a.slice().sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  // coefficient de Gini pondéré par la population
  function gini(x, w) {
    const o = x.map((v, i) => i).sort((a, b) => x[a] - x[b]);
    let sw = 0,
      sx = 0;
    w.forEach((v, i) => {
      sw += v;
      sx += v * x[i];
    });
    let cw = 0,
      cx = 0,
      g = 0;
    o.forEach((i) => {
      const pw = cw,
        px = cx;
      cw += w[i] / sw;
      cx += (w[i] * x[i]) / sx;
      g += (cw - pw) * (cx + px);
    });
    return 1 - g;
  }

  function prep() {
    META = DB.meta;
    GEO = DB.geo;
    META.cuts.forEach((c, i) => {
      LV[i].max = c;
    });
    PROF = META.profils;
    COM = DB.communes.map(([ar, fr], i) => ({ ar, fr, cen: GEO.cen[i] }));
    R = DB.rows.map((r) => ({
      id: r[0],
      nom: r[1],
      ci: r[2],
      cer: r[3],
      frac: r[4],
      typ: r[5],
      men: r[6],
      pop: r[7],
      dist: r[8],
      lat: r[9][0],
      lon: r[9][1],
      exact: !!r[9][2],
      est: !!r[10][0],
      src: r[10][1],
      prof: r[10][2],
      popq: r[10][3] / 10000,
      lo: r[10][4],
      hi: r[10][5],
      stab: r[10][6],
      fiab: r[10][7],
    }));
    RI = new Map(R.map((r) => [r.id, r]));
    compute();
  }
  function compute() {
    const tw = wsum();
    R.forEach((r) => {
      r.sc = r.dist.map((d, i) => score(i, d));
      r.ia = iaOf(r.sc);
      r.ir = irOf(r.sc);
      r.ovr = Math.round(r.ir);
      r.lv = lvOf(r.ovr);
      r.pen = r.ia - r.ir; // pénalité de déséquilibre
      r.privs = r.sc
        .map((s, i) => (s < SEUIL_PRIV ? i : -1))
        .filter((i) => i >= 0);
      r.nb = r.privs.length;
      r.c = r.privs.reduce((a, i) => a + W[i], 0) / tw; // intensité de privation (Alkire-Foster)
      r.multi = r.c >= SEUIL_MULTI - 1e-9;
      r.sig = Math.sqrt(
        r.sc.reduce((a, s, i) => a + W[i] * (s - r.ia) ** 2, 0) / tw,
      );
      r.prio =
        100 *
        ((PRIO[0] * (100 - r.ovr)) / 100 + PRIO[1] * r.c + PRIO[2] * r.popq);
      r.impact = Math.round((r.pop * (100 - r.ovr)) / 100);
      let wi = 0,
        wv = -1;
      r.sc.forEach((s, i) => {
        const n = (100 - s) * W[i];
        if (n > wv) {
          wv = n;
          wi = i;
        }
      });
      r.weak = wi;
    });
    [...R]
      .sort((a, b) => b.prio - a.prio)
      .forEach((r, i) => {
        r.prank = i + 1;
      });
    // contexte local : fraction et commune
    const gk = new Map(),
      ck = new Map();
    R.forEach((r) => {
      const k = r.ci + "|" + r.frac;
      let g = gk.get(k);
      if (!g) {
        g = { n: 0, p: 0, s: 0, list: [] };
        gk.set(k, g);
      }
      g.n++;
      g.p += r.pop;
      g.s += r.ovr * r.pop;
      g.list.push(r);
      r.g = g;
      let c = ck.get(r.ci);
      if (!c) {
        c = { n: 0, p: 0, s: 0 };
        ck.set(r.ci, c);
      }
      c.n++;
      c.p += r.pop;
      c.s += r.ovr * r.pop;
    });
    R.forEach((r) => {
      const g = r.g,
        c = ck.get(r.ci);
      r.fmean = Math.round(g.s / g.p);
      r.cmean = Math.round(c.s / c.p);
      r.fother =
        g.n > 1 ? Math.round((g.s - r.ovr * r.pop) / (g.p - r.pop)) : null;
      r.delta = r.fother == null ? null : r.ovr - r.fother;
      r.zone = g.n >= 2 && g.s / g.p < LV[1].max;
    });
    const pm = R.filter((r) => r.multi);
    const P = R.reduce((a, r) => a + r.pop, 0);
    M0prov.H = pm.reduce((a, r) => a + r.pop, 0) / P;
    M0prov.A = pm.length
      ? pm.reduce((a, r) => a + r.pop * r.c, 0) /
        pm.reduce((a, r) => a + r.pop, 0)
      : 0;
    M0prov.M0 = M0prov.H * M0prov.A;
    // douar d'exemple pour l'accueil : critique, mesuré, bien positionné, aux notes contrastées (pédagogique)
    const cand = R.filter(
      (r) =>
        !r.est &&
        r.exact &&
        r.lv.id === "crit" &&
        r.prank <= 80 &&
        r.pop >= 300,
    ).sort((a, b) => b.sig - a.sig);
    HERO =
      cand[0] ||
      R.filter((r) => !r.est).sort((a, b) => b.prio - a.prio)[0] ||
      R[0];
  }

  /* ---------- carte FIFA ---------- */
  /* ---------- langue de la fiche : français ou arabe (bouton FR / العربية, voir js/langue.js) ---------- */
  const estAr = () => {
    if (document.documentElement.lang === "ar") return true;
    try {
      return localStorage.getItem("rl-langue") === "ar";
    } catch (e) {
      return false;
    }
  };
  const tr = (fr, ar) => (estAr() ? ar : fr); // ⚠ pas « L » : L est la carte (Leaflet)
  const kmL = (v) => f1(v) + tr(" km", " كلم");
  const AR_STAT = ["الصحة", "ابتدائي", "إعدادي", "ثانوي", "طريق معبدة", "مسلك"];
  const AR_STAT_LONG = [
    "المركز الصحي",
    "المدرسة الابتدائية",
    "الإعدادية",
    "الثانوية التأهيلية",
    "الطريق المعبدة",
    "المسلك القابل للسير",
  ];
  const AR_LV = {
    crit: ["حرج", "التدخل بالأولوية"],
    hi: ["مرتفع", "حاجة كبيرة"],
    mod: ["متوسط", "يستحق المتابعة"],
    low: ["ضعيف", "ليس أولوية"],
  };
  const AR_TYPES = ["مجمّع", "متفرّق", "مشتّت"];
  const AR_FIAB = ["ضعيفة", "متوسطة", "عالية"];
  const AR_PROF_MOT = {
    route: "الطريق",
    santé: "الصحة",
    collège: "الإعدادية",
    lycée: "الثانوية",
    piste: "المسلك",
    primaire: "الابتدائية",
  };
  const AR_ITYPE = {
    panier_alimentaire: "سلال غذائية",
    couvertures_chauffage: "أغطية / حطب / تدفئة",
    eau_potable: "توزيع الماء الصالح للشرب",
    caravane_medicale: "قافلة طبية / علاج",
    medicaments: "أدوية",
    fournitures_scolaires: "لوازم / دعم مدرسي",
    transport_evacuation: "نقل / إجلاء",
    desenclavement_route: "فك العزلة / إصلاح المسلك",
    vetements: "ملابس",
    aide_financiere: "مساعدة مالية",
  };
  const AR_ISTAT = { planifiee: "مبرمجة", en_cours: "جارية", realisee: "منجزة", annulee: "ملغاة" };
  const AR_DSTAT = {
    ouverte: "في انتظار متطوع",
    en_relation: "تم إيجاد متطوع",
    en_cours: "قيد التكفل",
    satisfaite: "تمت تلبيتها",
    annulee: "مسحوبة",
  };
  const AR_URG = ["", "ضعيفة", "متوسطة", "مهمة", "مستعجلة", "حيوية"];
  const sNom = (i) => tr(STATS[i].name, AR_STAT[i]);
  const sNomMin = (i) => tr(STATS[i].name.toLowerCase(), AR_STAT[i]);
  const sLong = (i) => tr(STATS[i].long, AR_STAT_LONG[i]);
  const lvLab = (lv) => tr(lv.label, (AR_LV[lv.id] || [lv.label])[0]);
  const lvWhat = (lv) => tr(lv.what, (AR_LV[lv.id] || [, lv.what])[1]);
  const comNom = (r) => (estAr() && COM[r.ci] && COM[r.ci].ar) || comName(r);
  const itNom = (c) => tr((ITYPE[c] && ITYPE[c].t) || c, AR_ITYPE[c] || (ITYPE[c] && ITYPE[c].t) || c);
  const fdateL = (s) => {
    if (!estAr()) return fdate(s);
    if (!s) return "—";
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T12:00:00" : s);
    return isNaN(d)
      ? "—"
      : d.toLocaleDateString("ar-MA", { day: "numeric", month: "long", year: "numeric" });
  };
  function profNom(nom) {
    if (!estAr()) return nom;
    if (nom.startsWith("Éloigné de :"))
      return (
        "بعيد عن: " +
        nom
          .slice(12)
          .split(",")
          .map((m) => AR_PROF_MOT[m.trim()] || m.trim())
          .join("، ")
      );
    return (
      {
        "Accès correct, secondaire à surveiller": "ولوج مقبول، التعليم الثانوي يحتاج متابعة",
        "Bien desservi": "مجهّز جيدًا",
      }[nom] || nom
    );
  }

  function card(r, pins) {
    const st = STATS.map(
      (s, i) =>
        `<div class="${i === r.weak ? "weak" : ""}"><span>${sNom(i)}</span><b>${r.sc[i]}</b></div>`,
    ).join("");
    const c = `<div class="fcard k${r.lv.n}"><div class="fc-top"><div><div class="fc-ovr">${r.ovr}</div><div class="fc-lbl">${tr("Indice", "المؤشر")}</div></div><div class="fc-pop"><b>${nf.format(r.pop)}</b><span>${tr("habitants", "نسمة")}</span></div></div>
  <div><span class="fc-lv">${lvLab(r.lv)}</span></div><div class="fc-name">${esc(r.nom)}</div><div class="fc-sub">${esc(comNom(r))}</div><div class="fc-stats">${st}</div>${r.est ? `<div class="fc-est">${tr("Indice estimé", "مؤشر تقديري")}</div>` : ""}</div>`;
    return pins
      ? `<div class="cw">${c}<i class="pin" style="left:-10px;top:6px">1</i><i class="pin" style="right:-10px;top:6px">2</i><i class="pin" style="left:-10px;top:112px">3</i><i class="pin" style="right:-10px;bottom:56px">4</i></div>`
      : c;
  }

  /* ---------- recommandations ---------- */
  function recos(r) {
    const d = r.dist,
      sc = r.sc,
      out = [],
      ok = [];
    const [SAN, PRI, COL, LYC, ROU, PIS] = [0, 1, 2, 3, 4, 5];
    const sev = (i) => (100 - sc[i]) * W[i];
    const people = tr(
      `${nf.format(r.pop)} habitants · ${nf.format(r.men)} ménages concernés`,
      `${nf.format(r.pop)} نسمة · ${nf.format(r.men)} أسرة معنية`,
    );
    const privs = r.privs.map(sNomMin).join(tr(", ", "، "));
    if (r.multi)
      out.push({
        th: tr("Coordination", "تنسيق"),
        sev: 1e9,
        t: tr("Une seule aide ne suffira pas : coordonner", "مساعدة واحدة لن تكفي: يجب التنسيق"),
        p: tr(
          `Ce douar cumule ${r.nb} privations sur 6 (${privs}). Réunir la commune et les services concernés pour un plan commun plutôt que des aides séparées.`,
          `يجمع هذا الدوار ${r.nb} أوجه حرمان من أصل 6 (${privs}). يجب جمع الجماعة والمصالح المعنية حول خطة مشتركة بدل مساعدات متفرقة.`,
        ),
        w: people,
      });
    if (r.zone && r.g.n >= 2)
      out.push({
        th: tr("Action groupée", "عمل مشترك"),
        sev: 1e8,
        t: tr("Agir avec les douars voisins", "التدخل مع الدواوير المجاورة"),
        p: tr(
          `La fraction ${esc(r.frac)} compte ${r.g.n} douars et son indice moyen est ${r.fmean} (niveau ${lvLab(lvOf(r.fmean)).toLowerCase()}). Une caravane, un véhicule ou une piste profite à plusieurs douars à la fois.`,
          `تضم الفخذة ${esc(r.frac)} ${r.g.n} دواوير، ومتوسط مؤشرها ${r.fmean} (مستوى ${lvLab(lvOf(r.fmean))}). قافلة أو سيارة أو مسلك واحد يستفيد منه عدة دواوير في آن واحد.`,
        ),
        w: tr(`${nf.format(r.g.p)} habitants dans la fraction`, `${nf.format(r.g.p)} نسمة في الفخذة`),
      });
    if (sc[SAN] < 55) {
      const far = d[SAN] >= 15;
      out.push({
        th: tr("Santé", "الصحة"),
        sev: sev(SAN),
        t: far
          ? tr("Amener les soins jusqu'au douar", "إيصال العلاج إلى الدوار")
          : tr("Renforcer l'accès aux soins", "تعزيز الولوج إلى العلاج"),
        p:
          tr(
            `Le centre de santé le plus proche est à ${kmL(d[SAN])}. `,
            `أقرب مركز صحي يبعد بـ ${kmL(d[SAN])}. `,
          ) +
          (far
            ? tr(
                "Organiser des caravanes médicales régulières (consultation, vaccination, suivi des grossesses, médicaments de base) et prévoir un transport sanitaire pour les urgences et les accouchements.",
                "تنظيم قوافل طبية منتظمة (فحص، تلقيح، تتبع الحمل، أدوية أساسية) وتوفير نقل صحي للحالات المستعجلة والولادات.",
              )
            : tr(
                "Organiser des journées de santé ponctuelles, former un relais communautaire aux premiers secours et faciliter le transport vers le centre.",
                "تنظيم أيام صحية ظرفية، وتكوين مرافق محلي في الإسعافات الأولية، وتسهيل النقل نحو المركز الصحي.",
              )) +
          (r.pop >= 400
            ? tr(
                ` Avec ${nf.format(r.pop)} habitants, demander aussi une consultation avancée régulière à la délégation de la santé.`,
                ` مع ${nf.format(r.pop)} نسمة، يجب أيضًا طلب استشارة طبية متنقلة منتظمة من المندوبية الإقليمية للصحة.`,
              )
            : ""),
        w: people,
      });
    } else if (sc[SAN] >= 75) ok.push(tr(`Santé (${kmL(d[SAN])})`, `الصحة (${kmL(d[SAN])})`));
    if (sc[COL] < 55 || sc[LYC] < 55) {
      out.push({
        th: tr("Éducation", "التعليم"),
        sev: Math.max(sev(COL), sev(LYC)),
        t: tr("Garder les collégiens et lycéens à l'école", "الحفاظ على تلاميذ الإعدادي والثانوي في الدراسة"),
        p: tr(
          `Collège à ${kmL(d[COL])}, lycée à ${kmL(d[LYC])}. Soutenir le transport scolaire, l'hébergement (internat, Dar Taliba) ou des bourses de transport. Les filles sont souvent les premières à arrêter quand la distance augmente.`,
          `الإعدادية على بعد ${kmL(d[COL])}، والثانوية على بعد ${kmL(d[LYC])}. يجب دعم النقل المدرسي أو الإيواء (داخلية، دار الطالبة) أو منح النقل. الفتيات غالبًا أول من ينقطع عن الدراسة كلما زادت المسافة.`,
        ),
        w: people,
      });
    } else if (sc[COL] >= 75 && sc[LYC] >= 75)
      ok.push(tr(`Collège et lycée (${kmL(d[COL])} / ${kmL(d[LYC])})`, `الإعدادية والثانوية (${kmL(d[COL])} / ${kmL(d[LYC])})`));
    if (sc[PRI] < 55) {
      out.push({
        th: tr("Éducation", "التعليم"),
        sev: sev(PRI),
        t: tr("Rapprocher l'école primaire", "تقريب المدرسة الابتدائية"),
        p: tr(
          `L'école primaire est à ${kmL(d[PRI])}. Étudier une classe satellite ou un ramassage scolaire pour les plus jeunes, avant tout don de matériel.`,
          `المدرسة الابتدائية على بعد ${kmL(d[PRI])}. يجب دراسة إحداث فرعية مدرسية أو نقل مدرسي للصغار، قبل أي تبرع بالأدوات.`,
        ),
        w: people,
      });
    } else if (sc[PRI] >= 75) ok.push(tr(`École primaire (${kmL(d[PRI])})`, `المدرسة الابتدائية (${kmL(d[PRI])})`));
    if (sc[PIS] < 55 || sc[ROU] < 55) {
      const piste = sc[PIS] < 55;
      out.push({
        th: tr("Désenclavement", "فك العزلة"),
        sev: Math.max(sev(ROU), sev(PIS)),
        t: piste
          ? tr("Ouvrir ou remettre en état la piste d'accès", "فتح المسلك أو إصلاحه")
          : tr("Fiabiliser l'accès jusqu'à la route", "تأمين الولوج إلى الطريق"),
        p:
          tr(
            `Route goudronnée à ${kmL(d[ROU])}, piste carrossable à ${kmL(d[PIS])}. `,
            `الطريق المعبدة على بعد ${kmL(d[ROU])}، والمسلك على بعد ${kmL(d[PIS])}. `,
          ) +
          (piste
            ? tr(
                "Aménager une piste praticable toute l'année (drainage, ouvrages). Cela conditionne aussi le passage des ambulances et des convois d'aide.",
                "تهيئة مسلك صالح للسير طوال السنة (تصريف المياه، منشآت فنية). فمرور سيارات الإسعاف وقوافل المساعدة متوقف عليه.",
              )
            : tr(
                "Entretenir la piste (drainage, points de passage difficiles) et organiser une liaison régulière vers la route principale.",
                "صيانة المسلك (تصريف المياه، النقط الصعبة) وتنظيم رحلات منتظمة نحو الطريق الرئيسية.",
              )),
        w: people,
      });
    } else if (sc[ROU] >= 75 && sc[PIS] >= 75)
      ok.push(tr(`Accès routier (${kmL(d[ROU])} / ${kmL(d[PIS])})`, `الولوج الطرقي (${kmL(d[ROU])} / ${kmL(d[PIS])})`));
    out.sort((a, b) => b.sev - a.sev);
    const notes = [];
    if (r.typ === 2)
      notes.push(
        tr(
          "Habitat dispersé : privilégier des services mobiles et des points de rassemblement.",
          "سكن مشتّت: يجب تفضيل الخدمات المتنقلة ونقط التجمع.",
        ),
      );
    if (r.pop < 80)
      notes.push(
        tr(
          "Très petit douar : mutualiser l'action avec les douars voisins de la fraction.",
          "دوار صغير جدًا: يجب إشراك الدواوير المجاورة من نفس الفخذة في التدخل.",
        ),
      );
    if (r.pop >= 800)
      notes.push(
        tr(
          "Population importante : une infrastructure fixe est justifiée.",
          "عدد سكان كبير: إحداث بنية تحتية دائمة له ما يبرره.",
        ),
      );
    if (r.est)
      notes.push(
        tr(
          `Distances estimées à partir de la médiane de ${r.src === 1 ? "la fraction" : r.src === 2 ? "la commune" : "la province"}. L'indice est probablement entre ${r.lo} et ${r.hi}. Vérifier sur le terrain avant d'agir.`,
          `المسافات مقدّرة انطلاقًا من وسيط ${r.src === 1 ? "الفخذة" : r.src === 2 ? "الجماعة" : "الإقليم"}. المؤشر غالبًا بين ${r.lo} و${r.hi}. يجب التحقق ميدانيًا قبل التدخل.`,
        ),
      );
    return { out, ok, notes };
  }
  const gmUrl = (r) =>
    r.exact
      ? `https://www.google.com/maps/@${r.lat},${r.lon},17z/data=!3m1!1e3`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.nom + " " + comName(r) + " Chefchaouen")}`;
  const gmLink = (r) =>
    `<a href="${gmUrl(r)}" target="_blank" rel="noopener">${
      r.exact
        ? tr("Ouvrir en vue satellite sur Google Maps", "فتح صورة القمر الصناعي على خرائط Google")
        : tr("Chercher ce douar sur Google Maps", "البحث عن هذا الدوار في خرائط Google")
    }</a>`;
  const posNote = (r) =>
    r.exact
      ? tr(
          `Position trouvée dans OpenStreetMap à partir du nom du douar : ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}. À confirmer sur place.`,
          `موقع عُثر عليه في OpenStreetMap انطلاقًا من اسم الدوار: ${r.lat.toFixed(5)}، ${r.lon.toFixed(5)}. يجب تأكيده ميدانيًا.`,
        )
      : tr(
          `Position approximative : le point est placé dans la commune ${esc(comName(r))}, pas à l'endroit exact du douar.`,
          `موقع تقريبي: النقطة موضوعة داخل جماعة ${esc(comNom(r))}، وليس في المكان الدقيق للدوار.`,
        );

  /* ---------- catalogue des aides ---------- */
  const AIDS = [
    {
      id: "sante",
      t: "Santé mobile",
      ta: "الصحة المتنقلة",
      cols: [0],
      rule: (r) => r.sc[0] < 55,
      imp: (r) => (r.pop * (100 - r.sc[0])) / 100,
      when: "Centre de santé à plus de 12 km (note de santé sous 55).",
      what: "Caravane médicale régulière : consultation, vaccination, suivi des grossesses, médicaments de base, trousse de premiers secours.",
      how: [
        "Choisir le douar le plus central de la fraction comme point de rassemblement.",
        "Fixer un rythme (par exemple une visite par mois) et l'annoncer par le chef de douar.",
        "Associer la délégation provinciale de la santé pour les actes médicaux et le suivi.",
      ],
      avoid:
        "Inutile de construire un dispensaire là où le centre de santé est à moins de 5 km.",
    },
    {
      id: "ambu",
      t: "Transport sanitaire",
      ta: "النقل الصحي",
      cols: [0, 5],
      rule: (r) => r.sc[0] < 40,
      imp: (r) => (r.pop * (100 - r.sc[0])) / 100,
      when: "Centre de santé à plus de 16 km (note de santé sous 40).",
      what: "Solution pour les urgences et les accouchements : ambulance rurale, véhicule convenu avec le douar, numéros d'urgence affichés.",
      how: [
        "Identifier avec le douar un véhicule et un conducteur disponibles de jour comme de nuit.",
        "Convenir d'un point de départ et d'un itinéraire praticable en hiver.",
        "Former deux ou trois personnes aux gestes de premiers secours.",
      ],
      avoid:
        "Sans piste praticable l'ambulance n'arrive pas : traiter la piste en même temps.",
    },
    {
      id: "sec",
      t: "Transport et hébergement scolaires",
      ta: "النقل والإيواء المدرسي",
      cols: [2, 3],
      rule: (r) => r.sc[2] < 55 || r.sc[3] < 55,
      imp: (r) => (r.pop * (100 - Math.min(r.sc[2], r.sc[3]))) / 100,
      when: "Collège à plus de 13 km ou lycée à plus de 18 km.",
      what: "Transport scolaire, place en internat ou Dar Taliba, bourses de transport. Priorité aux filles, souvent les premières à arrêter.",
      how: [
        "Compter les collégiens et lycéens du douar avec le chef de douar et l'école primaire.",
        "Regrouper les douars voisins pour remplir un même véhicule.",
        "Contacter la direction provinciale de l'éducation et la commune pour les places d'internat.",
      ],
      avoid:
        "Inutile de financer du soutien scolaire si les élèves ne peuvent pas atteindre l'établissement.",
    },
    {
      id: "prim",
      t: "Rapprocher l'école primaire",
      ta: "تقريب المدرسة الابتدائية",
      cols: [1],
      rule: (r) => r.sc[1] < 55,
      imp: (r) => (r.pop * (100 - r.sc[1])) / 100,
      when: "École primaire à plus de 2 km (note sous 55).",
      what: "Classe satellite dans le douar ou ramassage scolaire pour les plus jeunes.",
      how: [
        "Vérifier le nombre d'enfants d'âge primaire auprès du chef de douar.",
        "Étudier avec la direction de l'éducation une classe satellite rattachée à l'école la plus proche.",
        "En attendant, organiser un accompagnement sûr sur le trajet.",
      ],
      avoid:
        "Ne pas distribuer de matériel scolaire avant d'avoir réglé l'accès à l'école.",
    },
    {
      id: "mat",
      t: "Fournitures et kits scolaires",
      ta: "لوازم وحقائب مدرسية",
      cols: [1],
      rule: (r) => r.sc[1] >= 60,
      imp: (r) => r.pop,
      when: "École primaire à moins de 2 km : les enfants peuvent s'y rendre.",
      what: "Cartables, cahiers, vêtements de saison, kits de rentrée.",
      how: [
        "Remettre les kits via l'école pour toucher les bons enfants.",
        "Distribuer avant la rentrée.",
        "Privilégier les douars les plus peuplés pour atteindre plus d'élèves.",
      ],
      avoid:
        "Peu utile dans les douars où l'école est loin : le besoin est l'accès, pas le matériel.",
    },
    {
      id: "piste",
      t: "Piste et désenclavement",
      ta: "المسالك وفك العزلة",
      cols: [4, 5],
      rule: (r) => r.sc[5] < 55 || r.sc[4] < 55,
      imp: (r) => (r.pop * (100 - Math.min(r.sc[4], r.sc[5]))) / 100,
      when: "Route goudronnée à plus de 8 km ou piste carrossable à plus de 1,2 km.",
      what: "Aménager ou remettre en état la piste d'accès (drainage, ouvrages) pour qu'elle soit praticable toute l'année.",
      how: [
        "Relever l'état de la piste avec la commune avant de chiffrer.",
        "Traiter d'abord les points de passage difficiles (oueds, pentes).",
        "Chercher un cofinancement avec la commune et les programmes de développement local.",
      ],
      avoid:
        "Ne pas lancer de grands travaux dans un douar de moins de 80 habitants sans le mutualiser avec ses voisins.",
    },
    {
      id: "hiver",
      t: "Stocks d'hiver",
      ta: "مخزون الشتاء",
      cols: [4, 5],
      rule: (r) => r.sc[4] < 40 || r.sc[5] < 40,
      imp: (r) => (r.pop * (100 - Math.min(r.sc[4], r.sc[5]))) / 100,
      when: "Route à plus de 11 km ou piste à plus de 1,6 km : douars faciles à isoler.",
      what: "Couvertures, vivres, chauffage et médicaments de base, mis en place avant les pluies et la neige.",
      how: [
        "Livrer avant l'hiver, quand la piste est encore praticable.",
        "Laisser le stock chez une personne de confiance désignée par le douar.",
        "Confirmer l'altitude et l'exposition avec la commune : l'indice ne les mesure pas.",
      ],
      avoid:
        "À confirmer sur place : l'indice ne voit ni le froid ni l'altitude.",
    },
  ];
  const aidRel = (a, r) =>
    a.cols
      .map((i) => `${STATS[i].name} ${r.sc[i]} (${km(r.dist[i])})`)
      .join(" · ");

  /* ---------- diagramme des indicateurs de la commune (données : data/communes_indicateurs.js) ---------- */
  const CI = window.RURALINK_COMMUNES || null;
  const CI_LIGNES = [
    // [clé, libellé français, libellé arabe, true = une valeur haute est une bonne chose]
    ["eau", "Accès à l'eau courante", "الربط بالماء الصالح للشرب", true],
    ["elec", "Accès à l'électricité", "الربط بالكهرباء", true],
    ["scol", "Scolarisation des 6-11 ans", "تمدرس الأطفال 6-11 سنة", true],
    ["analph", "Analphabétisme (10 ans et +)", "الأمية (10 سنوات فأكثر)", false],
    ["neant", "Sans niveau d'études", "بدون مستوى دراسي", false],
    ["pauv", "Taux de pauvreté", "معدل الفقر", false],
    ["vuln", "Vulnérabilité à la pauvreté", "الهشاشة أمام الفقر", false],
    ["handi", "Prévalence du handicap", "انتشار الإعاقة", false],
  ];
  function communeChart(r) {
    const nom = comName(r);
    const c = CI && CI.communes[nom];
    if (!c)
      return `<section class="ci"><h3>${tr("La commune en chiffres", "الجماعة بالأرقام")}</h3><p class="sub">${
        CI
          ? tr("Pas de données pour la commune ", "لا توجد بيانات عن الجماعة ") + esc(comNom(r)) + "."
          : "Fichier data/communes_indicateurs.js non chargé : vérifiez index.html."
      }</p></section>`;
    const P = CI.province;
    const pct = (v) => f1(v) + " %";
    const prov = tr("province", "الإقليم");
    const lignes = CI_LIGNES.map(([k, fr, ar, haut]) => {
      const lab = tr(fr, ar);
      const v = c[k],
        p = P[k];
      const pire = haut ? v < p : v > p;
      return `<div class="ci-l">${lab}</div>
      <div class="ci-b" role="img" aria-label="${lab} : ${pct(v)} · ${prov} ${pct(p)}"><i style="width:${Math.max(v, 0.8)}%;background:${pire ? "var(--c1)" : "var(--c3)"}"></i><s style="left:${p}%"></s></div>
      <div class="ci-v"><b>${pct(v)}</b><small>${prov} ${pct(p)}</small></div>`;
    }).join("");
    const ipm = [
      ["ipm_san", tr("Santé", "الصحة"), "var(--c3)"],
      ["ipm_edu", tr("Éducation", "التعليم"), "var(--c2)"],
      ["ipm_vie", tr("Conditions de vie", "ظروف العيش"), "var(--c1)"],
    ];
    return `<section class="ci"><h3>${tr(`La commune ${esc(nom)} en chiffres`, `جماعة ${esc(comNom(r))} بالأرقام`)}</h3>
  <p class="sub" style="margin:0 0 4px">${tr(
    `${nf.format(c.pop)} habitants · ${nf.format(c.men)} ménages. Ces données couvrent toute la commune : elles sont les mêmes pour tous ses douars.`,
    `${nf.format(c.pop)} نسمة · ${nf.format(c.men)} أسرة. هذه المعطيات تخص الجماعة كاملة، وهي نفسها لكل دواويرها.`,
  )}</p>
  <div class="ci-leg"><span><em style="background:var(--c3)"></em>${tr("Mieux que la moyenne de la province", "أفضل من متوسط الإقليم")}</span><span><em style="background:var(--c1)"></em>${tr("Moins bien", "أقل من المتوسط")}</span><span><em class="tick"></em>${tr("Moyenne de la province", "متوسط الإقليم")}</span></div>
  <div class="ci-g">${lignes}</div>
  <h4>${tr("D'où vient la pauvreté dans la commune ?", "من أين يأتي الفقر في الجماعة؟")}</h4>
  <div class="ci-pile">${ipm.map(([k, lab, col]) => `<i style="width:${c[k]}%;background:${col}" title="${lab} : ${pct(c[k])}"></i>`).join("")}</div>
  <div class="ci-leg">${ipm.map(([k, lab, col]) => `<span><em style="background:${col}"></em>${lab} ${pct(c[k])}</span>`).join("")}</div>
  </section>`;
  }

  /* ---------- interventions sur le douar : version arabe de ivDouarSection ---------- */
  function ivDouarSectionL(r) {
    if (!estAr()) return ivDouarSection(r);
    const a = IV.list.filter((x) => x.douar === r.id);
    const dm = IV.dem.filter((d) => d.douar === r.id && (dmAttente(d) || d.statut === "en_cours"));
    const conseil = esc(itNom(ITYPE_WEAK[r.weak]));
    const dmHTML = dm.length
      ? `<section><h3>حاجيات صرّح بها السكان</h3><ul class="recs">${dm.map((d) => `<li class="rec"><div class="rh"><span class="urg u${d.urgence}">${AR_URG[d.urgence] || ""}</span><b>${esc(itNom(d.type))}</b><span class="sub">${AR_DSTAT[d.statut] || d.statut}</span></div>${d.description ? `<p>${esc(d.description)}</p>` : ""}<div class="who">${d.nb_pers ? nf.format(d.nb_pers) + " شخص · " : ""}صُرّح بها في ${fdateL(d.cree_le)}</div></li>`).join("")}</ul></section>`
      : "";
    const rows = a
      .map(
        (x) =>
          `<li class="rec"><div class="rh"><span class="ivst st-${x.statut}">${AR_ISTAT[x.statut] || x.statut}</span><b>${esc(x.titre || itNom(x.type))}</b></div><p>${esc(itNom(x.type))} · ${esc(x.org || "متطوع غير محدد")} · مبرمجة في ${fdateL(x.date_planifiee)}${x.statut === "realisee" && x.nb_benef ? ` · ${nf.format(x.nb_benef)} مستفيد` : ""}</p></li>`,
      )
      .join("");
    if (!AUTH.compte)
      return `<section><h3>التدخلات في هذا الدوار</h3><p class="sub" style="margin:0 0 10px">التدخلات متاحة في فضاء المساعدين. المساعدة المقترحة حسب نقطة الضعف: <b>${conseil}</b>.</p><button class="btn sm pri" id="iv-plan" style="margin-top:8px">تسجيل الدخول للبرمجة</button></section>`;
    return `<section><h3>التدخلات في هذا الدوار</h3>${a.length ? `<ul class="recs">${rows}</ul>` : `<p class="sub" style="margin:0 0 10px">لا يوجد أي تدخل مسجل. المساعدة المقترحة حسب نقطة الضعف: <b>${conseil}</b>.</p>`}<button class="btn sm pri" id="iv-plan" style="margin-top:8px">برمجة تدخل هنا</button></section>${dmHTML}`;
  }

  function kv(t, v, d) {
    return `<div class="kv"><span>${t}</span><b>${v}</b><p>${d}</p></div>`;
  }
  function openDetail(id) {
    const r = R.find((x) => x.id === id);
    if (!r) return;
    publishState(id);
    lastFocus = document.activeElement;
    const { out, ok, notes } = recos(r);
    const nb = r.g.list
      .filter((x) => x.id !== r.id)
      .sort((a, b) => a.ovr - b.ovr)
      .slice(0, 6);
    const dist = STATS.map((s, i) => {
      const c = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)"][
        band(r.sc[i])
      ];
      return `<span>${sLong(i)}</span><div class="bar2"><i style="width:${r.sc[i]}%;background:${c}"></i></div><span class="num"><b>${r.sc[i]}</b> · ${kmL(r.dist[i])}</span>`;
    }).join("");
    const P = PROF[r.prof];
    const taille = r.pop / r.men;
    const privs = r.privs.map(sNomMin).join(tr(", ", "، "));
    const why =
      r.pen >= 4
        ? tr(
            `L'indice renforcé (${r.ovr}) est plus bas que la moyenne simple (${Math.round(r.ia)}) : le point faible (${sNomMin(r.weak)}, note ${r.sc[r.weak]}) ne peut pas être compensé par les bonnes notes.`,
            `المؤشر المعزّز (${r.ovr}) أقل من المتوسط البسيط (${Math.round(r.ia)}): نقطة الضعف (${sNomMin(r.weak)}، نقطة ${r.sc[r.weak]}) لا يمكن تعويضها بالنقط الجيدة.`,
          )
        : tr(
            `Les notes sont assez homogènes : l'indice renforcé (${r.ovr}) et la moyenne simple (${Math.round(r.ia)}) sont proches.`,
            `النقط متقاربة: المؤشر المعزّز (${r.ovr}) والمتوسط البسيط (${Math.round(r.ia)}) قريبان.`,
          );
    const ctx =
      r.delta == null
        ? tr(`Seul douar de sa fraction ${esc(r.frac)}.`, `الدوار الوحيد في فخذته ${esc(r.frac)}.`)
        : tr(
            `Écart avec les ${r.g.n - 1} autres douars de la fraction ${esc(r.frac)} (indice moyen ${r.fother}). ${r.zone ? "Zone prioritaire : toute la fraction est en difficulté." : r.delta <= -10 ? "Ce douar est nettement plus isolé que ses voisins." : ""}`,
            `الفرق مع ${r.g.n - 1} دواوير أخرى في الفخذة ${esc(r.frac)} (متوسط المؤشر ${r.fother}). ${r.zone ? "منطقة ذات أولوية: الفخذة كلها في وضعية صعبة." : r.delta <= -10 ? "هذا الدوار أكثر عزلة بوضوح من جيرانه." : ""}`,
          );
    const ov = $("#ov");
    ov.hidden = false; // afficher d'abord : la traduction ne voit pas le contenu caché
    $("#dlg").classList.toggle("notranslate", estAr()); // en arabe, la fiche est déjà traduite ici
    $("#dlg").innerHTML =
      `<button class="btn x" id="close" aria-label="${tr("Fermer", "إغلاق")}">${tr("Fermer", "إغلاق")}</button>
  <div class="dl-card"><div class="cwrap" style="cursor:default">${card(r)}</div><span class="tag lv L${r.lv.n}">${tr(`Besoin ${r.lv.label.toLowerCase()} · ${r.lv.what.toLowerCase()}`, `حاجة ${lvLab(r.lv)} · ${lvWhat(r.lv)}`)}</span>
  <button class="btn" id="cp">${tr("Copier la fiche", "نسخ البطاقة")}</button><button class="btn" id="onmap">${tr("Voir sur la carte", "عرض على الخريطة")}</button></div>
  <div class="dl-main"><div><h2 class="ar" dir="rtl">${esc(r.nom)}</h2><div class="sub" style="margin-top:4px">${tr(
    `Commune ${esc(comName(r))} (indice moyen ${r.cmean}) · Cercle ${esc(DB.cercles[r.cer])} · Douar ${TYPES[r.typ].toLowerCase()} · Code ${r.id}`,
    `جماعة ${esc(comNom(r))} (متوسط المؤشر ${r.cmean}) · دائرة ${esc(DB.cercles[r.cer])} · دوار ${AR_TYPES[r.typ]} · الرمز ${r.id}`,
  )}</div></div>
  ${communeChart(r)}
  ${plFiche(r)}
  ${r.est ? `<div class="note">${tr("Données d'accès manquantes pour ce douar : l'indice est estimé à partir des douars voisins.", "معطيات الولوج غير متوفرة لهذا الدوار: المؤشر مقدّر انطلاقًا من الدواوير المجاورة.")}</div>` : ""}
  <section><h3>${tr("Aides adaptées", "المساعدات المناسبة")}</h3><div class="chips">${
    AIDS.filter((a) => a.rule(r))
      .map((a) => `<span class="chip a">${tr(a.t, a.ta)}</span>`)
      .join("") || `<span class="sub">${tr("Aucune aide d'accès à prévoir.", "لا حاجة لمساعدة في الولوج.")}</span>`
  }</div></section>
  <section><h3>${tr("Que faire en priorité", "ما العمل بالأولوية")}</h3>${out.length ? `<ol class="recs">${out.map((o) => `<li class="rec"><div class="rh"><span class="tag">${o.th}</span><b>${o.t}</b></div><p>${o.p}</p><div class="who">${o.w}</div></li>`).join("")}</ol>` : `<div class="rec"><b>${tr("Aucun déficit d'accès majeur", "لا يوجد نقص كبير في الولوج")}</b><p>${tr("Les six distances sont acceptables. Ce douar n'est pas à prioriser sur ces critères.", "المسافات الست مقبولة. هذا الدوار ليس أولوية حسب هذه المعايير.")}</p></div>`}</section>
  ${ivDouarSectionL(r)}
  ${notes.length ? `<section><h3>${tr("À prendre en compte", "يجب أخذه بعين الاعتبار")}</h3><ul class="recs">${notes.map((n) => `<li class="rec"><p>${n}</p></li>`).join("")}</ul></section>` : ""}
  ${ok.length ? `<section><h3>${tr("Inutile d'envoyer de l'aide sur", "لا داعي لإرسال مساعدة في")}</h3><div class="chips">${ok.map((o) => `<span class="chip">${o}</span>`).join("")}</div></section>` : ""}
  <section><h3>${tr("Détail des six notes", "تفاصيل النقط الست")}</h3><div class="dist">${dist}</div><p class="sub" style="margin:8px 0 0">${tr("Note haute = service proche. Note basse = service loin.", "نقطة مرتفعة = خدمة قريبة. نقطة منخفضة = خدمة بعيدة.")} ${why}</p></section>
  <section><h3>${tr("Lecture approfondie", "قراءة معمّقة")}</h3><div class="kvs">
   ${kv(tr("Priorité d'intervention", "أولوية التدخل"), `${Math.round(r.prio)}<small> / 100</small>`, tr(`Rang ${r.prank} sur ${R.length}. Combine la sévérité, le cumul de privations et la taille de la population.`, `الرتبة ${r.prank} من ${R.length}. تجمع بين حدة الوضع وتراكم أوجه الحرمان وعدد السكان.`))}
   ${kv(tr("Privations", "الحرمان"), `${r.nb}<small>${tr(" sur 6", " من 6")}</small>`, r.nb ? tr(`Notes sous ${SEUIL_PRIV} : ${privs}. ${r.multi ? "Douar multi-privé (au moins un tiers du poids total)." : "Pas multi-privé."}`, `نقط أقل من ${SEUIL_PRIV}: ${privs}. ${r.multi ? "دوار متعدد الحرمان (ثلث الوزن الإجمالي على الأقل)." : "ليس متعدد الحرمان."}`) : tr("Aucune note sous ", "لا توجد نقطة أقل من ") + SEUIL_PRIV + ".")}
   ${kv(tr("Profil", "الصنف"), `<span style="font-size:17px;letter-spacing:-.01em">${esc(profNom(P.nom))}</span>`, tr(`${P.n} douars ressemblent à celui-ci. Profil trouvé par classification automatique des six notes.`, `${P.n} دوارًا تشبه هذا الدوار. صنف محدد بتصنيف آلي للنقط الست.`))}
   ${kv(tr("Contexte local", "السياق المحلي"), r.delta == null ? tr("Seul", "وحيد") : (r.delta > 0 ? "+" : "") + r.delta, ctx)}
   ${kv(tr("Fiabilité", "الموثوقية"), tr(FIAB[r.fiab], AR_FIAB[r.fiab]), tr(`Indice probablement entre ${r.lo} et ${r.hi}. Le niveau reste le même dans ${r.stab} % des tests de pondération.`, `المؤشر غالبًا بين ${r.lo} و${r.hi}. يبقى المستوى نفسه في ${r.stab} % من اختبارات الترجيح.`))}
   ${kv(tr("Déséquilibre", "عدم التوازن"), f1(r.sig), tr(`Écart-type des six notes. Plus il est grand, plus le profil est contrasté (${f1(r.pen)} points perdus par rapport à la moyenne simple).`, `الانحراف المعياري للنقط الست. كلما كان أكبر كان الصنف أكثر تباينًا (${f1(r.pen)} نقطة مفقودة مقارنة بالمتوسط البسيط).`))}
   ${kv(tr("Taille des ménages", "حجم الأسر"), f1(taille), tr(`personnes par ménage (${nf.format(r.pop)} habitants, ${nf.format(r.men)} ménages).`, `فرد في كل أسرة (${nf.format(r.pop)} نسمة، ${nf.format(r.men)} أسرة).`))}
  </div></section>
  ${nb.length ? `<section><h3>${tr(`Douars voisins (fraction ${esc(r.frac)})`, `الدواوير المجاورة (فخذة ${esc(r.frac)})`)}</h3><div class="nb">${nb.map((n) => `<button data-open="${n.id}"><span class="ovr L${n.lv.n}" style="min-width:40px;height:28px;font-size:17px">${n.ovr}</span><span class="ar">${esc(n.nom)}</span><span class="sub" style="margin-left:auto">${nf.format(n.pop)} ${tr("hab.", "نسمة")}</span></button>`).join("")}</div></section>` : ""}
  <p class="sub">${posNote(r)} ${gmLink(r)}</p></div>`;
    ov.scrollTop = 0;
    document.body.style.overflow = "hidden";
    $("#close").focus();
    $("#close").onclick = closeDetail;
    $("#cp").onclick = () => copy(summary(r, out), $("#cp"));
    $("#onmap").onclick = () => {
      closeDetail();
      M.sel = r.id;
      go("carte");
      setTimeout(() => {
        focusOn(r);
      }, 60);
    };
    $$("[data-open]", $("#dlg")).forEach(
      (b) => (b.onclick = () => openDetail(b.dataset.open)),
    );
    $("#iv-plan").onclick = () => {
      closeDetail();
      ivPlanifier(r.id);
    };
  }
  function closeDetail() {
    $("#ov").hidden = true;
    publishState(S.tab === "carte" ? M.sel : null);
    document.body.style.overflow = "";
    if (lastFocus && lastFocus.focus)
      try {
        lastFocus.focus();
      } catch (e) {}
  }
  $("#ov").addEventListener("click", (e) => {
    if (e.target.id === "ov") closeDetail();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#ov").hidden) closeDetail();
  });
  function summary(r, out) {
    return [
      `Douar ${r.nom} (${comName(r)}) · indice ${r.ovr}/99 · besoin ${r.lv.label.toLowerCase()}${r.est ? " · estimé" : ""}`,
      `${nf.format(r.pop)} habitants, ${nf.format(r.men)} ménages · priorité n°${r.prank} sur ${R.length} · ${r.nb} privations sur 6 · fiabilité ${FIAB[r.fiab].toLowerCase()}`,
      STATS.map((s, i) => `${s.name} ${r.sc[i]} (${km(r.dist[i])})`).join(
        " · ",
      ),
      ...(out.length
        ? ["Priorités :", ...out.map((o, i) => `${i + 1}. ${o.t}`)]
        : ["Aucun déficit d'accès majeur."]),
    ].join("\n");
  }
  function copy(text, btn) {
    const done = () => {
      const t = btn.textContent;
      btn.textContent = "Copié";
      setTimeout(() => (btn.textContent = t), 1400);
    };
    const fb = () => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        done();
      } catch (e) {
        btn.textContent = "Sélectionnez et copiez";
      }
      ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(text).then(done, fb);
    else fb();
  }

  /* ---------- filtres du tableau ---------- */
  function filtered() {
    const q = norm(S.q);
    let a = R.filter((r) => {
      if (S.com !== "" && r.ci !== +S.com) return false;
      if (S.cer !== "" && r.cer !== +S.cer) return false;
      if (S.typ !== "" && r.typ !== +S.typ) return false;
      if (S.prof !== "" && r.prof !== +S.prof) return false;
      if (S.lvl && r.lv.id !== S.lvl) return false;
      if (S.dat === "m" && r.est) return false;
      if (S.dat === "e" && !r.est) return false;
      if (
        q &&
        !(
          norm(r.nom).includes(q) ||
          norm(r.frac).includes(q) ||
          norm(comName(r)).includes(q) ||
          norm(COM[r.ci].ar).includes(q)
        )
      )
        return false;
      return true;
    });
    const k = S.sort,
      dir = S.dir;
    const val = (r) =>
      k === "ovr"
        ? r.ovr
        : k === "impact"
          ? r.impact
          : k === "prio"
            ? r.prio
            : k === "pop"
              ? r.pop
              : k === "nb"
                ? r.nb
                : k === "nom"
                  ? r.nom
                  : k.startsWith("s")
                    ? r.sc[+k.slice(1)]
                    : r.ovr;
    a.sort((x, y) => {
      const u = val(x),
        v = val(y);
      const c = typeof u === "string" ? u.localeCompare(v) : u - v;
      return c * dir || x.ovr - y.ovr || y.pop - x.pop;
    });
    return a;
  }
  function filterBar() {
    const opt = (arr, sel, all) =>
      `<option value="">${all}</option>` +
      arr
        .map(
          (t, i) =>
            `<option value="${i}"${String(sel) === String(i) ? " selected" : ""}>${esc(t)}</option>`,
        )
        .join("");
    return `<div class="filters">
  <label>Rechercher<input id="f-q" type="search" placeholder="Nom du douar (arabe), fraction, commune" value="${esc(S.q)}" autocomplete="off"></label>
  <label>Commune<select id="f-com">${opt(
    COM.map((c) => c.fr),
    S.com,
    "Toutes",
  )}</select></label>
  <label>Cercle<select id="f-cer">${opt(DB.cercles, S.cer, "Tous")}</select></label>
  <label>Habitat<select id="f-typ">${opt(TYPES, S.typ, "Tous")}</select></label>
  <label>Profil<select id="f-prof">${opt(
    PROF.map((p) => p.nom),
    S.prof,
    "Tous",
  )}</select></label>
  <label>Besoin<select id="f-lvl"><option value="">Tous</option>${LV.map((l) => `<option value="${l.id}"${S.lvl === l.id ? " selected" : ""}>${l.label}</option>`).join("")}</select></label>
  <label>Données<select id="f-dat"><option value="">Toutes</option><option value="m"${S.dat === "m" ? " selected" : ""}>Mesurées</option><option value="e"${S.dat === "e" ? " selected" : ""}>Estimées</option></select></label></div>`;
  }
  function bindFilters() {
    const m = {
      "f-com": "com",
      "f-cer": "cer",
      "f-typ": "typ",
      "f-prof": "prof",
      "f-lvl": "lvl",
      "f-dat": "dat",
    };
    Object.entries(m).forEach(([id, k]) => {
      const el = $("#" + id);
      if (el)
        el.onchange = () => {
          S[k] = el.value;
          S.shown = 60;
          render();
        };
    });
    const q = $("#f-q");
    if (q)
      q.oninput = () => {
        S.q = q.value;
        S.shown = 60;
        render(true);
      };
  }

  /* ---------- vues : tableau / communes ---------- */
  function viewTable() {
    const a = filtered();
    const th = (k, l, c = "", t = "") =>
      `<th class="${c}" ${t ? `title="${t}"` : ""} data-sort="${k}"${S.sort === k ? ` aria-sort="${S.dir > 0 ? "ascending" : "descending"}"` : ""}>${l}${S.sort === k ? (S.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
    const rows = a
      .slice(0, S.shown)
      .map(
        (r) => `<tr data-id="${r.id}" tabindex="0">
  <td><div class="dn ar" dir="rtl" style="text-align:left">${esc(r.nom)}</div><div class="sub">${esc(comName(r))}</div></td>
  <td class="num c">${nf.format(r.pop)}</td>
  <td class="c"><span class="L${r.lv.n}"><span class="ovr${r.est ? " est" : ""}" title="${r.est ? "Indice estimé" : ""}">${r.ovr}</span></span></td>
  ${r.sc.map((s) => `<td class="c hs"><span class="st h${band(s)}">${s}</span></td>`).join("")}
  <td><span class="tag lv L${r.lv.n}">${r.lv.label}</span>${r.est ? ' <span class="tag">estimé</span>' : ""}</td>
  <td class="num c">${r.nb}/6</td>
  <td class="num c"><b>${r.prank}</b></td>
  <td class="hs"><span class="sub">${esc(PROF[r.prof].nom)}</span></td></tr>`,
      )
      .join("");
    return `<div class="sec"><h2>Tous les douars</h2><p>Triez par colonne. Cliquez sur une ligne pour ouvrir la fiche et les recommandations.</p></div>${filterBar()}
  <div class="bar"><span><b class="num">${nf.format(a.length)}</b> douars</span><button class="btn" id="cptab">Copier le tableau</button></div>
  <div class="tw"><table><thead><tr>${th("nom", "Douar")}${th("pop", "Habitants", "c")}${th("ovr", "Indice", "c", "Indice renforcé de 0 à 99. Bas = besoin élevé.")}${STATS.map((s, i) => th("s" + i, s.name, "c hs", s.long + " : note de 0 à 99")).join("")}<th>Niveau</th>${th("nb", "Privations", "c", "Nombre de services avec une note sous " + SEUIL_PRIV)}${th("prio", "Priorité", "c", "Rang de priorité d'intervention (1 = le plus prioritaire)")}<th class="hs">Profil</th></tr></thead><tbody>${rows}</tbody></table>${a.length ? "" : '<div class="empty">Aucun douar ne correspond à ces filtres.</div>'}</div>
  ${a.length > S.shown ? `<div class="more"><button class="btn" id="more">Afficher 60 de plus (${nf.format(a.length - S.shown)} restants)</button></div>` : ""}
  <p class="sub" style="margin-top:12px">Indice de 0 à 99 : plus il est bas, plus le douar est loin des services. Priorité : rang de 1 à ${R.length}, combine la sévérité, le cumul de privations et la population. Pointillés : indice estimé.</p>`;
  }
  function communeStats() {
    return COM.map((c, ci) => {
      const rs = R.filter((r) => r.ci === ci);
      const P = rs.reduce((a, r) => a + r.pop, 0);
      const avg = Math.round(rs.reduce((a, r) => a + r.ovr * r.pop, 0) / P);
      const crit = rs.filter((r) => r.lv.id === "crit");
      const mp = rs.filter((r) => r.multi);
      const H = mp.reduce((a, r) => a + r.pop, 0) / P;
      const wk = STATS.map((s, i) => ({
        i,
        v: rs.reduce((a, r) => a + r.sc[i] * r.pop, 0) / P,
      })).sort((x, y) => x.v - y.v)[0];
      return {
        ci,
        c,
        n: rs.length,
        P,
        avg,
        H,
        gini: gini(
          rs.map((r) => r.ovr),
          rs.map((r) => r.pop),
        ),
        crit: crit.length,
        critP: crit.reduce((a, r) => a + r.pop, 0),
        wk: STATS[wk.i].name,
        lv: lvOf(avg),
      };
    }).sort((a, b) => a.avg - b.avg);
  }
  function viewCommunes() {
    const rows = communeStats();
    return `<div class="sec"><h2>Les 27 communes</h2><p>De la commune la plus en besoin à la mieux desservie. L'indice de commune est la moyenne de ses douars, pondérée par le nombre d'habitants. Une commune à forte inégalité cache des douars très isolés derrière une moyenne correcte.</p></div>
  <div class="tw"><table style="min-width:900px"><thead><tr><th>Commune</th><th class="c">Indice</th><th>Niveau</th><th class="c">Douars</th><th class="c">Habitants</th><th class="c">Douars critiques</th><th class="c" title="Part des habitants vivant dans un douar multi-privé (au moins un tiers du poids en privations)">Multi-privés</th><th class="c" title="Coefficient de Gini de l'indice entre douars de la commune (0 = égalité, 1 = inégalité maximale)">Inégalité</th><th>Point faible</th><th></th></tr></thead><tbody>
  ${rows.map((x) => `<tr data-com="${x.ci}"><td><b>${esc(x.c.fr)}</b><div class="sub ar">${esc(x.c.ar)}</div></td><td class="c"><span class="L${x.lv.n}"><span class="ovr">${x.avg}</span></span></td><td><span class="tag lv L${x.lv.n}">${x.lv.label}</span></td><td class="c num">${x.n}</td><td class="c num">${nf.format(x.P)}</td><td class="c num">${x.crit} <span class="sub">(${nf.format(x.critP)} hab.)</span></td><td class="c num">${Math.round(x.H * 100)} %</td><td class="c num">${x.gini.toFixed(2).replace(".", ",")}</td><td>${x.wk}</td><td><div class="cm-bar"><i style="width:${x.avg}%;background:var(--c${x.lv.n})"></i></div></td></tr>`).join("")}
  </tbody></table></div><p class="sub" style="margin-top:12px">Cliquez sur une commune pour voir ses douars sur la carte. Multi-privés : part des habitants dont le douar cumule les privations. Inégalité : indice de Gini entre les douars de la commune.</p>`;
  }

  /* ---------- accueil : carte ---------- */
  function viewCarte() {
    const crit = R.filter((r) => r.lv.id === "crit"),
      P = R.reduce((a, r) => a + r.pop, 0);
    const L = LV.map(
      (l) =>
        `<div class="lgi L${l.n}"><div class="n">${l.n === 1 ? "0" : LV[l.n - 2].max} à ${l.max > 100 ? 99 : l.max - 1}</div><b>${l.label}</b><span>${l.what}</span></div>`,
    ).join("");
    const lvbtn = LV.map(
      (l) =>
        `<button class="chipbtn L${l.n}" data-lv="${l.id}" aria-pressed="${M.lv.has(l.id)}"><i></i>${l.label}</button>`,
    ).join("");
    const x = HERO;
    return `<section class="hero2"><span class="pillk">RURALINK · Province de Chefchaouen</span>
   <h1>Où l'aide manque le plus.</h1>
   <p class="lead">Chaque douar reçoit une carte et un indice de 0 à 99, calculé d'après la distance à la santé, à l'école et à la route. Repérez où aller, et quoi apporter.</p>
   <div class="cta"><a href="#map" class="btn pri" id="go-map">Ouvrir la carte</a><button class="btn" id="go-aider">Que donner ?</button><button class="btn" id="go-comp">Comprendre l'indice</button></div>
   <div class="showcase"><div class="sc-grid">
    <ol><li><i>1</i><div><b>Indice global, de 0 à 99.</b> Bas = très éloigné des services. Ici ${x.ovr}.</div></li><li><i>3</i><div><b>Six notes.</b> Haute = service proche, basse = service loin. Le chiffre souligné est le point le plus faible.</div></li></ol>
    <div class="sc-c">${card(x, true)}</div>
    <ol><li><i>2</i><div><b>Habitants</b> du douar : ${nf.format(x.pop)} ici.</div></li><li><i>4</i><div><b>La couleur</b> dit l'urgence : rouge critique, orange élevé, bleu modéré, vert faible.</div></li></ol></div></div>
   <div class="kpirow"><div class="hot"><b class="num">${nf.format(crit.length)}</b><span>douars en besoin critique</span></div><div><b class="num">${nf.format(crit.reduce((a, r) => a + r.pop, 0))}</b><span>habitants dans ces douars</span></div><div><b class="num">${nf.format(P)}</b><span>habitants dans les ${R.length} douars</span></div></div></section>
  <div class="lg">${L}</div>
  <div class="sec" id="map"><h2>La carte des douars</h2><p>Un point est un douar : sa couleur est son niveau, sa taille sa population. Cliquez un point, puis ouvrez-le en vue satellite sur Google Maps.</p></div>
  <div class="mapgrid"><div class="mapbox" id="mapbox"><div id="lmap"></div><canvas id="cv" aria-label="Carte des douars. Utilisez l'onglet Tableau pour une version en liste."></canvas>
   <div class="mtools">${lvbtn}<select class="msel" id="m-com" aria-label="Commune"><option value="">Toutes les communes</option>${COM.map((c, i) => `<option value="${i}"${String(M.com) === String(i) ? " selected" : ""}>${esc(c.fr)}</option>`).join("")}</select><input class="msearch" id="m-q" type="search" placeholder="Chercher un douar" aria-label="Chercher un douar" value="${esc(M.q)}" autocomplete="off">
   <div class="layers"><button class="chipbtn" data-ly="approx" aria-pressed="${M.ly.approx}" style="--c:var(--fg-2)"><i></i>Positions approx.</button><button class="chipbtn" data-ly="sch" aria-pressed="${M.ly.sch}" style="--c:var(--fg-2)"><i></i>Écoles</button><button class="chipbtn" data-ly="rel" aria-pressed="${M.ly.rel}" style="--c:var(--water)"><i></i>Relief et eau</button><button class="chipbtn" data-ly="sat" aria-pressed="${M.ly.sat}" style="--c:var(--fg-2)"><i></i>Satellite</button><button class="chipbtn" data-ly="iv" aria-pressed="${M.ly.iv}" style="--c:var(--c4)"><i></i>Interventions</button></div></div>
   <div class="mzoom"><button id="zin" aria-label="Zoom avant">+</button><button id="zout" aria-label="Zoom arrière">−</button><button id="zfit" aria-label="Tout voir" style="font-size:13px">Tout</button></div>
   <div class="mleg"><span><i class="dotx"></i>Position OpenStreetMap</span><span><i class="dotx h"></i>Position approximative</span><span>Taille = habitants</span><span><i class="dotx iv"></i>Intervention en cours</span><span><i class="dotx ivok"></i>Intervention réalisée</span><span><i class="dotx ivdm"></i>Besoin déclaré</span></div>
   <div class="tip" id="tip" hidden></div></div>
   <aside class="side" id="side" aria-live="polite"></aside></div>
  <div class="sec"><h2>Le système en 3 étapes</h2><p>Tout part de distances mesurées au recensement.</p></div>
  ${steps()}`;
  }
  function steps() {
    const x = HERO,
      s = STATS[0];
    return `<div class="steps">
  <div class="step"><span class="no">Étape 1</span><h3>On mesure 6 distances</h3><p>Pour chaque douar, le recensement 2024 donne la distance moyenne aux services essentiels. Exemple pour le douar le plus prioritaire de la carte :</p>
   <div class="rows">${STATS.map((t, i) => `<div><span>${t.long}</span><b class="num">${km(x.dist[i])}</b></div>`).join("")}</div></div>
  <div class="step"><span class="no">Étape 2</span><h3>Chaque distance devient une note</h3><p>Près d'un service, la note monte jusqu'à 99. Loin, elle descend jusqu'à 5. Pour la santé : ${km(s.good)} ou moins vaut 99, ${km(s.bad)} ou plus vaut 5.</p>
   <div><div class="scale"><i style="left:${Math.min(100, Math.max(0, ((x.dist[0] - s.good) / (s.bad - s.good)) * 100))}%"></i></div><div class="scale-l"><span>${km(s.good)} · note 99</span><span>${km(s.bad)} · note 5</span></div></div>
   <p class="bigeq">${km(x.dist[0])} de santé → note ${x.sc[0]}</p></div>
  <div class="step"><span class="no">Étape 3</span><h3>L'indice classe l'urgence</h3><p>Les six notes sont combinées par une moyenne qui pénalise les gros déficits : une bonne route ne compense pas l'absence de santé. Chaque niveau dit quoi faire.</p>
   <div class="rows">${LV.map((l) => `<div class="L${l.n}"><span><span class="tag lv L${l.n}">${l.label}</span> ${l.n === 1 ? "0" : LV[l.n - 2].max} à ${l.max > 100 ? 99 : l.max - 1}</span><b>${l.what}</b></div>`).join("")}</div>
   <button class="btn" id="go-comp2" style="align-self:flex-start;margin-top:auto">Essayer avec vos propres chiffres</button></div></div>`;
  }
  function sidePanel() {
    const el = $("#side");
    if (!el) return;
    const r = R.find((x) => x.id === M.sel);
    if (!r) {
      el.innerHTML = `<h3>Fiche du douar</h3><p style="margin:0;color:var(--fg-2)">Cliquez un point sur la carte pour voir sa carte, son point faible et les actions à mener.</p>`;
      return;
    }
    const { out } = recos(r);
    const top = out.find((o) => o.sev < 1e8);
    const mini = STATS.map(
      (s, i) =>
        `<div><span>${s.name}</span><span class="b"><i style="width:${r.sc[i]}%;background:var(--c${[1, 2, 3, 4][band(r.sc[i])]})"></i></span><b class="num">${r.sc[i]}</b></div>`,
    ).join("");
    el.innerHTML = `<h3>Douar sélectionné</h3><div class="cardrow">${card(r)}</div>
  <div class="pname">${esc(r.nom)}</div><div class="psub">Commune ${esc(comName(r))} · ${TYPES[r.typ].toLowerCase()}</div>
  <div class="chips" style="justify-content:center"><span class="chip a">Priorité n°${r.prank}</span><span class="chip a">${r.nb} privation${r.nb > 1 ? "s" : ""} sur 6</span><span class="chip a">Fiabilité ${FIAB[r.fiab].toLowerCase()}</span></div>
  <div class="headline L${r.lv.n}">${top ? `Priorité n°1 : ${top.t.toLowerCase()}. ${STATS[r.weak].long} à ${km(r.dist[r.weak])}.` : "Aucun déficit d'accès majeur. Pas prioritaire."}</div>
  <div class="mini">${mini}</div>
  <button class="btn pri" id="full">Fiche complète et actions</button>
  ${ivSideLine(r)}
  <div class="pnote">Profil : ${esc(PROF[r.prof].nom)}. ${posNote(r)} ${gmLink(r)}${r.est ? " Indice estimé (distances manquantes)." : ""}</div>`;
    $("#full").onclick = () => openDetail(r.id);
    $("#side-plan").onclick = () => ivPlanifier(r.id);
  }

  /* ---------- moteur de carte (canvas) ---------- */
  const M = {
    sel: null,
    lv: new Set(LV.map((l) => l.id)),
    com: "",
    q: "",
    ly: { approx: true, sch: false, rel: false, sat: false, iv: true },
    z0: 10,
    w: 0,
    h: 0,
    cv: null,
    ctx: null,
    ro: null,
    lf: null,
    base: null,
    tiles: null,
  };
  // conversion lat/lon -> pixel du canvas : c'est Leaflet (fond de carte réel) qui fait la projection,
  // donc chaque point reste exactement à sa position géographique quand on déplace ou zoome la carte
  const px = (lat, lon) => {
    const p = M.lf.latLngToContainerPoint([lat, lon]);
    return [p.x, p.y];
  };
  // facteur d'échelle par rapport à la vue d'ensemble (remplace l'ancien M.k/M.k0)
  const zr = () => Math.pow(2, M.lf.getZoom() - M.z0);
  const TILES = {
    plan: {
      url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      opt: {
        subdomains: "abc",
        maxZoom: 19,
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      },
    },
    sat: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      opt: {
        maxZoom: 19,
        maxNativeZoom: 18,
        attribution: "Imagerie © Esri, Maxar, Earthstar Geographics",
      },
    },
    // fond de secours si les tuiles OpenStreetMap sont refusées (fichier ouvert en double-clic, quota...)
    alt: {
      url: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
      opt: {
        subdomains: "abcd",
        maxZoom: 19,
        attribution:
          '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> © CARTO',
      },
    },
  };
  /* ---------- fond vectoriel personnalisé RURALINK (MapLibre) ---------- */
  // Tuiles vectorielles OpenFreeMap (gratuites, sans clé), recolorées aux couleurs de RURALINK.
  // Pour une version hors ligne : remplacer VEC_STYLE par un style.json local pointant vers un fichier .pmtiles.
  const VEC_STYLE = "https://tiles.openfreemap.org/styles/positron";
  const VEC_LIBS = {
    css: "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css",
    js: "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js",
    plugin:
      "https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.0.22/leaflet-maplibre-gl.js",
    // module officiel qui écrit l'arabe de droite à gauche avec les lettres liées
    rtl: "https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js",
  };
  // palettes : modifiez ces couleurs pour changer le style de la carte
  const VEC_PAL = {
    light: {
      bg: "#f3efe6",
      water: "#9cc9e6",
      waterLine: "#6aaedb",
      green: "#dde8cf",
      urban: "#e9e3d6",
      building: "#ddd5c5",
      road: "#3a4650",
      casing: "#ffffff",
      track: "#e08a2e",
      border: "#9a8f7e",
      text: "#2a343c",
      halo: "#ffffff",
    },
    dark: {
      bg: "#141b21",
      water: "#1f3a52",
      waterLine: "#2f5b80",
      green: "#18241d",
      urban: "#1b232a",
      building: "#222c34",
      road: "#8a97a2",
      casing: "#0c1216",
      track: "#f0a04b",
      border: "#4b5863",
      text: "#d5dde3",
      halo: "#0c1216",
    },
  };
  const isDark = () => {
    const r = document.documentElement;
    return r.dataset.theme
      ? r.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme:dark)").matches;
  };
  let vecLoading = null;
  function loadVecLibs() {
    if (window.maplibregl && L.maplibreGL) return Promise.resolve();
    if (vecLoading) return vecLoading;
    const add = (src) =>
      new Promise((ok, ko) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = ok;
        s.onerror = () => ko(new Error("chargement impossible : " + src));
        document.head.appendChild(s);
      });
    if (!document.querySelector('link[href*="maplibre-gl.css"]')) {
      const l = document.createElement("link");
      l.rel = "stylesheet";
      l.href = VEC_LIBS.css;
      document.head.appendChild(l);
    }
    vecLoading = (
      window.maplibregl ? Promise.resolve() : add(VEC_LIBS.js)
    )
      .then(() => {
        // noms arabes de la carte : activer l'écriture de droite à gauche (une seule fois)
        const m = window.maplibregl;
        if (m && m.setRTLTextPlugin && (!m.getRTLTextPluginStatus || m.getRTLTextPluginStatus() === "unavailable")) {
          try {
            Promise.resolve(m.setRTLTextPlugin(VEC_LIBS.rtl, true)).catch(() => {});
          } catch (e) {}
        }
      })
      .then(() => (L.maplibreGL ? null : add(VEC_LIBS.plugin)));
    return vecLoading;
  }
  // applique la palette RURALINK aux couches du style
  function restyleVec(map) {
    if (!map || !map.getStyle || !map.isStyleLoaded()) return;
    const P = VEC_PAL[isDark() ? "dark" : "light"];
    const set = (id, prop, val) => {
      try {
        map.setPaintProperty(id, prop, val);
      } catch (e) {}
    };
    map.getStyle().layers.forEach((l) => {
      const id = l.id.toLowerCase(),
        ty = l.type;
      if (ty === "background") set(l.id, "background-color", P.bg);
      else if (ty === "fill") {
        if (id.includes("water")) set(l.id, "fill-color", P.water);
        else if (/wood|forest|park|grass|landcover|wetland/.test(id))
          set(l.id, "fill-color", P.green);
        else if (id.includes("building")) set(l.id, "fill-color", P.building);
        else if (/residential|landuse|urban/.test(id))
          set(l.id, "fill-color", P.urban);
      } else if (ty === "line") {
        if (id.includes("water")) set(l.id, "line-color", P.waterLine);
        else if (id.includes("boundary") || id.includes("admin"))
          set(l.id, "line-color", P.border);
        else if (/highway|road|transportation|tunnel|bridge/.test(id)) {
          if (id.includes("casing")) set(l.id, "line-color", P.casing);
          // pistes, chemins, petites routes : orange pointillé (ce que mesure l'indice)
          else if (/track|path|minor|service/.test(id)) {
            set(l.id, "line-color", P.track);
            set(l.id, "line-dasharray", [2, 1.5]);
          } else set(l.id, "line-color", P.road);
        }
      } else if (ty === "symbol") {
        set(l.id, "text-color", P.text);
        set(l.id, "text-halo-color", P.halo);
      }
    });
  }
  function vecLayer() {
    const lyr = L.maplibreGL({
      style: VEC_STYLE,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> © <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>',
    });
    lyr.on("add", () => {
      const map = lyr.getMaplibreMap();
      if (!map) return;
      if (map.isStyleLoaded()) restyleVec(map);
      else map.once("load", () => restyleVec(map));
      // style introuvable (pas d'internet, service coupé) : retour au fond raster
      map.on("error", (e) => {
        if (M.tiles !== lyr || M.altBase) return;
        if (!map.isStyleLoaded()) {
          console.warn(
            "RURALINK : style vectoriel indisponible, fond raster",
            e && e.error,
          );
          M.altBase = true;
          setBase();
        }
      });
    });
    return lyr;
  }
  // appelé quand on change de thème clair / sombre
  function refreshVecTheme() {
    if (M.tiles && M.tiles.getMaplibreMap) restyleVec(M.tiles.getMaplibreMap());
  }

  function setBase() {
    if (!M.lf) return;
    if (M.tiles) M.lf.removeLayer(M.tiles);
    M.tiles = null;
    // 1) fond vectoriel personnalisé (par défaut)
    if (!M.ly.sat && !M.altBase) {
      if (window.maplibregl && L.maplibreGL) {
        M.tiles = vecLayer().addTo(M.lf);
        return;
      }
      // bibliothèques pas encore chargées : on les charge, puis on réessaie
      const lf = M.lf;
      loadVecLibs().then(
        () => {
          if (M.lf === lf && !M.ly.sat && !M.altBase && !M.tiles) setBase();
        },
        (e) => {
          console.warn(
            "RURALINK : MapLibre indisponible, fond raster",
            e.message,
          );
          M.altBase = true;
          if (M.lf === lf && !M.ly.sat && !M.tiles) setBase();
        },
      );
      return;
    }
    // 2) satellite, ou fond raster de secours
    // ordre de secours : CARTO, puis OpenStreetMap (le fond d'origine)
    const key = M.ly.sat ? "sat" : M.osmBase ? "plan" : "alt";
    const t = TILES[key];
    // keepBuffer + updateWhenZooming:false : on garde les anciennes tuiles affichées
    // tant que les nouvelles ne sont pas chargées (plus d'écran vide pendant le zoom)
    const lyr = L.tileLayer(t.url, {
      ...t.opt,
      keepBuffer: 4,
      updateWhenZooming: false,
      updateWhenIdle: true,
    }).addTo(M.lf);
    M.tiles = lyr;
    let err = 0,
      ok = 0;
    lyr.on("tileload", () => {
      ok++;
      mapNotice("");
    });
    lyr.on("tileerror", (e) => {
      if (M.tiles !== lyr || ok > 0 || ++err !== 4) return;
      console.warn(
        "RURALINK : tuiles refusées (" + key + ")",
        e && e.tile && e.tile.src,
      );
      if (key === "alt") {
        M.osmBase = true;
        setBase();
      } else
        mapNotice(
          "Le fond de carte ne se charge pas : vérifiez la connexion internet, ou une règle Content-Security-Policy dans index.html qui bloquerait les tuiles.",
        );
    });
  }
  // message affiché sur la carte quand aucun fond ne se charge
  function mapNotice(msg) {
    const box = $("#mapbox");
    if (!box) return;
    let n = $("#rl-map-notice", box);
    if (!msg) {
      if (n) n.remove();
      return;
    }
    if (!n) {
      n = document.createElement("div");
      n.id = "rl-map-notice";
      n.style.cssText =
        "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:3;max-width:360px;padding:12px 16px;border-radius:12px;background:rgba(12,18,22,.92);color:#fff;font-size:13.5px;text-align:center;pointer-events:none";
      box.appendChild(n);
    }
    n.textContent = msg;
  }
  // styles d'empilement de la carte : injectés ici pour ne pas dépendre du CSS
  (function mapStackCss() {
    if (document.getElementById("rl-map-stack")) return;
    const st = document.createElement("style");
    st.id = "rl-map-stack";
    st.textContent = `
      /* la carte devient un bloc isolé : rien de ce qu'elle contient ne passe au-dessus de la fiche */
      #mapbox{position:relative;isolation:isolate;overflow:hidden}
      /* fond Leaflet tout en bas (ses volets internes ont des z-index 200 à 1000) */
      #mapbox #lmap{position:absolute;inset:0;z-index:0}
      /* points au-dessus du fond, mais ne capturent pas la souris : Leaflet reçoit zoom et clics */
      #mapbox #cv{position:absolute;left:0;top:0;z-index:1;pointer-events:none}
      #mapbox .mtools,#mapbox .mzoom,#mapbox .mleg,#mapbox .tip{z-index:2}
      /* la fiche détaillée passe au-dessus de tout */
      #ov{z-index:5000}
    `;
    document.head.appendChild(st);
  })();
  function mvis(r) {
    if (!M.lv.has(r.lv.id)) return false;
    if (!M.ly.approx && !r.exact) return false;
    if (M.com !== "" && r.ci !== +M.com) return false;
    if (M.q) {
      const q = norm(M.q);
      if (
        !(
          norm(r.nom).includes(q) ||
          norm(comName(r)).includes(q) ||
          norm(r.frac).includes(q)
        )
      )
        return false;
    }
    return true;
  }
  function fitAll() {
    if (!M.lf) return;
    const a = R.filter((r) => M.com === "" || r.ci === +M.com);
    if (!a.length) return;
    const la = a.map((r) => r.lat),
      lo = a.map((r) => r.lon);
    M.lf.fitBounds(
      [
        [Math.min(...la), Math.min(...lo)],
        [Math.max(...la), Math.max(...lo)],
      ],
      { padding: [30, 30], animate: false },
    );
    if (M.com === "") M.z0 = M.lf.getZoom();
    draw();
  }
  function focusOn(r) {
    if (!M.lf) return;
    M.lf.setView([r.lat, r.lon], Math.max(M.lf.getZoom(), r.exact ? 15 : 13), {
      animate: false,
    });
    draw();
  }
  const dotR = (r) =>
    (2.6 + Math.sqrt(r.pop) * 0.12) *
    Math.max(0.85, Math.min(2.2, Math.pow(zr(), 0.4)));
  function draw() {
    const c = M.ctx;
    if (!c || !M.lf) return;
    const dpr = window.devicePixelRatio || 1;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, M.w, M.h); // transparent : on voit le fond de carte Leaflet
    const sat = M.ly.sat;
    const ink = sat ? "#ffffff" : "#14202a",
      halo = sat ? "rgba(0,0,0,.75)" : "rgba(255,255,255,.9)";
    const cols = [css("--c1"), css("--c2"), css("--c3"), css("--c4")];
    c.lineJoin = "round";
    const label = (t, x, y) => {
      c.lineWidth = 3;
      c.strokeStyle = halo;
      c.strokeText(t, x, y);
      c.fillStyle = ink;
      c.fillText(t, x, y);
    };
    c.font = "11px Inter,sans-serif";
    c.globalAlpha = 1;
    R.forEach((r) => {
      if (!mvis(r)) return;
      const [x, y] = px(r.lat, r.lon);
      if (x < -30 || y < -30 || x > M.w + 30 || y > M.h + 30) return;
      c.globalAlpha = 0.1;
      c.fillStyle = cols[r.lv.n - 1];
      c.beginPath();
      c.arc(x, y, 14 * Math.max(0.8, Math.pow(zr(), 0.5)), 0, 7);
      c.fill();
    });
    c.globalAlpha = 1;
    c.textAlign = "center";
    c.font = `700 ${Math.round(10 + Math.max(0, Math.min(4, (M.lf.getZoom() - M.z0) * 1.5)))}px Inter,sans-serif`;
    COM.forEach((cm, i) => {
      if (M.com !== "" && +M.com !== i) return;
      const [x, y] = px(cm.cen[0], cm.cen[1]);
      if (x < -50 || x > M.w + 50 || y < -20 || y > M.h + 20) return;
      label(cm.fr.toUpperCase(), x, y - 16);
    });
    c.globalAlpha = 1;
    if (M.ly.sch) {
      GEO.sch.forEach(([la, lo]) => {
        const [x, y] = px(la, lo);
        if (x < 0 || y < 0 || x > M.w || y > M.h) return;
        c.fillStyle = halo;
        c.fillRect(x - 3.5, y - 3.5, 7, 7);
        c.fillStyle = sat ? "#ffd54a" : "#14202a";
        c.fillRect(x - 2.5, y - 2.5, 5, 5);
      });
    }
    if (M.ly.rel) {
      c.fillStyle = css("--water");
      GEO.lk.forEach(([la, lo, h]) => {
        const [x, y] = px(la, lo);
        c.globalAlpha = 0.7;
        c.beginPath();
        c.arc(x, y, 3 + Math.min(6, Math.sqrt(h)), 0, 7);
        c.fill();
      });
      c.globalAlpha = 1;
      c.strokeStyle = css("--water");
      c.lineWidth = 2;
      GEO.wf.forEach(([n, la, lo]) => {
        const [x, y] = px(la, lo);
        c.beginPath();
        c.moveTo(x, y - 6);
        c.quadraticCurveTo(x + 5, y + 2, x, y + 5);
        c.quadraticCurveTo(x - 5, y + 2, x, y - 6);
        c.stroke();
      });
      c.textAlign = "left";
      c.font = "600 11px Inter,sans-serif";
      GEO.pk.forEach(([n, a, la, lo]) => {
        const [x, y] = px(la, lo);
        c.fillStyle = ink;
        c.strokeStyle = halo;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x, y - 8);
        c.lineTo(x + 8, y + 5);
        c.lineTo(x - 8, y + 5);
        c.closePath();
        c.stroke();
        c.fill();
        label(`${n === "Sommet" ? "" : n + " "}${a} m`, x + 11, y + 4);
      });
    }
    {
      const [x, y] = px(GEO.city[0], GEO.city[1]);
      c.fillStyle = "#ffb27d";
      c.strokeStyle = "#14202a";
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(x, y - 9);
      c.lineTo(x + 7, y);
      c.lineTo(x, y + 9);
      c.lineTo(x - 7, y);
      c.closePath();
      c.fill();
      c.stroke();
      c.font = "700 12px Inter,sans-serif";
      c.textAlign = "left";
      label("Chefchaouen (ville)", x + 11, y + 4);
    }
    const vis = R.filter(mvis).sort((a, b) => b.pop - a.pop);
    const dim = R.filter((r) => !mvis(r));
    c.globalAlpha = 0.3;
    dim.forEach((r) => {
      const [x, y] = px(r.lat, r.lon);
      if (x < 0 || y < 0 || x > M.w || y > M.h) return;
      c.fillStyle = ink;
      c.beginPath();
      c.arc(x, y, 2.2, 0, 7);
      c.fill();
    });
    c.globalAlpha = 1;
    vis.forEach((r) => {
      const [x, y] = px(r.lat, r.lon);
      if (x < -20 || y < -20 || x > M.w + 20 || y > M.h + 20) return;
      const rad = dotR(r),
        col = cols[r.lv.n - 1];
      c.beginPath();
      c.arc(x, y, rad, 0, 7);
      if (r.exact) {
        c.fillStyle = col;
        c.fill();
        c.lineWidth = 1.5;
        c.strokeStyle = "#fff";
        c.stroke();
      } else {
        c.globalAlpha = 0.25;
        c.fillStyle = col;
        c.fill();
        c.globalAlpha = 1;
        c.lineWidth = 2;
        c.strokeStyle = col;
        c.stroke();
      }
    });
    // calque « Interventions » : anneau pointillé = intervention planifiée ou en cours, anneau plein vert = réalisée
    if (M.ly.iv && IV.list.length) {
      const st = ivEtatParDouar();
      vis.forEach((r) => {
        const e = st.get(r.id);
        if (!e) return;
        const [x, y] = px(r.lat, r.lon);
        if (x < -20 || y < -20 || x > M.w + 20 || y > M.h + 20) return;
        c.beginPath();
        c.arc(x, y, dotR(r) + 3.5, 0, 7);
        c.lineWidth = 2.5;
        c.strokeStyle = e === "actif" ? ink : e === "besoin" ? cols[0] : cols[3];
        c.setLineDash(e === "actif" ? [3, 3] : e === "besoin" ? [1.5, 3] : []);
        c.stroke();
        c.setLineDash([]);
      });
    }
    if (M.proj) projDessin(c, cols, label);
    projBandeau();
    const s = R.find((r) => r.id === M.sel);
    if (s) {
      const [x, y] = px(s.lat, s.lon),
        rad = dotR(s) + 5;
      c.lineWidth = 3;
      c.strokeStyle = "#fff";
      c.beginPath();
      c.arc(x, y, rad, 0, 7);
      c.stroke();
      c.lineWidth = 2;
      c.strokeStyle = "#0c1216";
      c.beginPath();
      c.arc(x, y, rad + 3, 0, 7);
      c.stroke();
    }
  }
  function hit(mx, my) {
    let best = null,
      bd = 1e9;
    R.forEach((r) => {
      if (!mvis(r)) return;
      const [x, y] = px(r.lat, r.lon);
      const d = Math.hypot(x - mx, y - my);
      const rad = dotR(r) + 4;
      if (d <= rad && d < bd) {
        bd = d;
        best = r;
      }
    });
    return best;
  }
  function sizeCanvas() {
    const b = $("#mapbox");
    if (!b || !M.cv || !M.lf) return;
    const dpr = window.devicePixelRatio || 1,
      w = b.clientWidth,
      h = b.clientHeight;
    if (w === M.w && h === M.h) return;
    const first = M.w === 0;
    M.w = w;
    M.h = h;
    M.cv.width = w * dpr;
    M.cv.height = h * dpr;
    // taille d'affichage explicite : sans elle, sur un écran à 125 % ou 150 %,
    // le canvas s'affiche plus grand que la carte et les points se décalent
    M.cv.style.width = w + "px";
    M.cv.style.height = h + "px";
    M.lf.invalidateSize(false);
    if (first) fitAll();
    else draw();
  }
  function initMap() {
    if (M.lf) {
      M.lf.remove();
      M.lf = null;
      M.tiles = null;
    }
    M.cv = $("#cv");
    M.ctx = M.cv.getContext("2d");
    M.w = 0;
    M.h = 0;
    // fond de carte réel centré sur la région de Chefchaouen
    M.lf = L.map("lmap", {
      zoomControl: false,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
      zoomSnap: 0.5,
      wheelPxPerZoomLevel: 90,
      minZoom: 8,
      maxZoom: 19,
      attributionControl: true,
    }).setView([35.17, -5.27], 10);
    L.control
      .scale({ position: "bottomleft", imperial: false, metric: true })
      .addTo(M.lf);
    setBase();
    // un seul dessin par image écran (le zoom à la molette envoie des dizaines d'événements)
    let raf = 0;
    const drawSoon = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };
    M.lf.on("move zoom viewreset resize moveend zoomend", drawSoon);
    M.lf.on("resize", sizeCanvas);
    if (M.ro) M.ro.disconnect();
    M.ro = new ResizeObserver(sizeCanvas);
    M.ro.observe($("#mapbox"));
    sizeCanvas();
    const tip = $("#tip"),
      lf = M.lf,
      box = lf.getContainer();
    // survol : infobulle du douar sous le curseur
    lf.on("mousemove", (e) => {
      const mx = e.containerPoint.x,
        my = e.containerPoint.y,
        h = hit(mx, my);
      box.style.cursor = h ? "pointer" : "";
      if (h) {
        tip.hidden = false;
        tip.style.setProperty("--c", css("--c" + h.lv.n));
        tip.innerHTML = `<b>${esc(h.nom)}</b>${esc(comName(h))} · indice <b style="display:inline;font:600 15px var(--f-body)">${h.ovr}</b> · priorité n°${h.prank} · ${nf.format(h.pop)} hab.`;
        tip.style.left =
          Math.max(8, Math.min(mx + 14, M.w - tip.offsetWidth - 8)) + "px";
        tip.style.top = Math.max(8, my - tip.offsetHeight - 12) + "px";
      } else tip.hidden = true;
    });
    lf.on("mouseout movestart zoomstart", () => {
      tip.hidden = true;
    });
    // clic ou toucher : sélection d'un douar
    lf.on("click", (e) => {
      const h = hit(e.containerPoint.x, e.containerPoint.y);
      if (h) {
        M.sel = h.id;
        draw();
        sidePanel();
        if (innerWidth < 1000)
          $("#side").scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    $("#zin").onclick = () => lf.zoomIn();
    $("#zout").onclick = () => lf.zoomOut();
    $("#zfit").onclick = () => fitAll();
    $$("[data-lv]").forEach(
      (b) =>
        (b.onclick = () => {
          const id = b.dataset.lv;
          if (M.lv.has(id) && M.lv.size > 1) M.lv.delete(id);
          else M.lv.add(id);
          b.setAttribute("aria-pressed", M.lv.has(id));
          draw();
        }),
    );
    $$("[data-ly]").forEach(
      (b) =>
        (b.onclick = () => {
          const k = b.dataset.ly;
          M.ly[k] = !M.ly[k];
          b.setAttribute("aria-pressed", M.ly[k]);
          if (k === "sat") setBase();
          draw();
        }),
    );
    $("#m-com").onchange = (e) => {
      M.com = e.target.value;
      fitAll();
      draw();
    };
    $("#m-q").oninput = (e) => {
      M.q = e.target.value;
      draw();
    };
    $("#m-q").onkeydown = (e) => {
      if (e.key === "Enter") {
        const a = R.filter(mvis).sort((x, y) => x.prank - y.prank)[0];
        if (a) {
          M.sel = a.id;
          focusOn(a);
          sidePanel();
        }
      }
    };
    sidePanel();
  }

  /* ---------- page « Que donner ? » ---------- */
  const AF = { id: "sante", com: "", n: 15 };
  function typicalAids(p) {
    const fake = { sc: p.centre };
    return AIDS.filter((a) => a.rule(fake)).map((a) => a.t);
  }
  function viewAider() {
    const lvRows = [
      "Plan d'action complet. Visiter d'abord, puis combiner deux ou trois aides sur les points faibles (santé, école secondaire, piste). Les urgences vitales passent en premier.",
      "Une ou deux aides ciblées sur le point faible du douar. Mutualiser avec les douars voisins de la même fraction.",
      "Suivi. N'aider que sur une note passée sous 55. Du matériel scolaire est possible si l'école est proche.",
      "Pas d'aide d'accès. Pour aider quand même, chercher sur place d'autres besoins : eau, énergie, revenus.",
    ];
    const cards = AIDS.map((a) => {
      const m = R.filter(a.rule);
      const P = m.reduce((s, r) => s + r.pop, 0);
      const c = m.filter((r) => r.lv.id === "crit").length;
      return `<article class="acard"><h3>${a.t}</h3><div class="meta"><span class="tag">${nf.format(m.length)} douars</span><span class="tag">${nf.format(P)} habitants</span>${c ? `<span class="tag lv L1">${c} critiques</span>` : ""}</div>
    <p><b style="color:var(--fg)">Quand :</b> ${a.when}</p><h4>Quoi donner</h4><p>${a.what}</p><h4>Comment faire</h4><ul>${a.how.map((h) => `<li>${h}</li>`).join("")}</ul>
    <div class="avoid"><b>À éviter.</b> ${a.avoid}</div><button class="btn sm" data-aid="${a.id}">Voir les douars concernés</button></article>`;
    }).join("");
    const profs = PROF.map((p) => {
      const aids = typicalAids(p);
      return `<article class="pcard"><h3>${esc(p.nom)}</h3><div class="meta"><span class="tag">${nf.format(p.n)} douars</span><span class="tag">${nf.format(p.pop)} habitants</span><span class="tag lv L${lvOf(Math.round(p.ir)).n}">indice moyen ${Math.round(p.ir)}</span></div>
    <div class="mini">${STATS.map((s, i) => `<div><span>${s.name}</span><span class="b"><i style="width:${p.centre[i]}%;background:var(--c${[1, 2, 3, 4][band(p.centre[i])]})"></i></span><b class="num">${p.centre[i]}</b></div>`).join("")}</div>
    <p class="sub" style="margin:0"><b style="color:var(--fg)">Aides typiques :</b> ${aids.length ? aids.join(", ") : "aucune aide d'accès"}.</p><button class="btn sm" data-prof="${p.id}">Voir ces douars</button></article>`;
    }).join("");
    return `<section class="hero2" style="padding-bottom:0"><span class="pillk">Que donner, et comment</span><h1>La bonne aide, au bon douar.</h1>
  <p class="lead">L'indice dit où aller. Cette page dit quoi apporter selon le niveau, le profil et le point faible de chaque douar, et où ne pas l'envoyer.</p></section>
  <div class="flow"><div><i>Question 1</i><b>Quel niveau ?</b><span>Lisez la couleur de la carte : critique, élevé, modéré ou faible.</span></div>
  <div><i>Question 2</i><b>Quel point faible ?</b><span>Le chiffre souligné sur la carte est la note la plus basse.</span></div>
  <div><i>Question 3</i><b>Quelle aide ?</b><span>Choisissez dans le catalogue ci-dessous. Chaque aide a sa règle.</span></div>
  <div><i>Question 4</i><b>Est-ce fiable ?</b><span>Vérifiez la fiabilité de l'indice et confirmez sur place, surtout si l'indice est estimé.</span></div></div>
  <div class="sec"><h2>Ce que le niveau change</h2><p>Plus le niveau est critique, plus l'aide doit être complète et rapide.</p></div>
  <div class="lvl-rows">${LV.map((l, i) => {
    const m = R.filter((r) => r.lv.id === l.id);
    return `<div class="lvl-row L${l.n}"><div><h3>${l.label}</h3><span class="sub">${l.n === 1 ? "0" : LV[l.n - 2].max} à ${l.max > 100 ? 99 : l.max - 1}</span></div><div class="cnt"><b class="num">${nf.format(m.length)}</b>douars · ${nf.format(m.reduce((s, r) => s + r.pop, 0))} hab.</div><p><b>${l.what}.</b> ${lvRows[i]}</p></div>`;
  }).join("")}</div>
  <div class="sec"><h2>Six profils de douars</h2><p>Une classification automatique regroupe les douars qui se ressemblent. Deux douars du même niveau peuvent avoir des besoins très différents : le profil dit lequel.</p></div>
  <div class="agrid">${profs}</div>
  <div class="sec"><h2>Le catalogue des aides</h2><p>Sept aides, chacune avec la règle qui dit où elle est utile. Les nombres changent si vous modifiez les poids dans « Comprendre l'indice ».</p></div>
  <div class="agrid">${cards}</div>
  <div class="sec" id="finder"><h2>Trouver où donner</h2><p>Choisissez une aide : la liste classe les douars où elle est utile, en commençant par ceux où elle touche le plus de monde.</p></div>
  <div class="afind" id="afind">${finderHTML()}</div>`;
  }
  function finderHTML() {
    const a = AIDS.find((x) => x.id === AF.id);
    let m = R.filter(a.rule)
      .filter((r) => AF.com === "" || r.ci === +AF.com)
      .sort((x, y) => a.imp(y) - a.imp(x));
    const tot = R.filter(a.rule).length;
    const rows = m
      .slice(0, AF.n)
      .map(
        (r, i) =>
          `<tr data-id="${r.id}" tabindex="0"><td class="sub num">${i + 1}</td><td><div class="dn ar" dir="rtl" style="text-align:left">${esc(r.nom)}</div><div class="sub">${esc(comName(r))}</div></td><td class="num c">${nf.format(r.pop)}</td><td>${aidRel(a, r)}</td><td class="c"><span class="L${r.lv.n}"><span class="ovr${r.est ? " est" : ""}">${r.ovr}</span></span></td><td class="num c">${r.prank}</td></tr>`,
      )
      .join("");
    return `<div class="apick" role="group" aria-label="Type d'aide">${AIDS.map((x) => `<button data-pick="${x.id}" aria-pressed="${x.id === AF.id}">${x.t}</button>`).join("")}</div>
  <div class="filters" style="grid-template-columns:minmax(0,260px) 1fr;margin-top:0"><label>Commune<select id="a-com">${`<option value="">Toutes</option>` + COM.map((c, i) => `<option value="${i}"${String(AF.com) === String(i) ? " selected" : ""}>${esc(c.fr)}</option>`).join("")}</select></label>
  <div style="align-self:end;color:var(--fg-2);font-size:14.5px"><b style="color:var(--fg)" class="num">${nf.format(m.length)}</b> douars où « ${a.t.toLowerCase()} » est utile${AF.com === "" ? `. Elle n'est pas utile dans les <b class="num" style="color:var(--fg)">${nf.format(R.length - tot)}</b> autres : ne pas y envoyer cette aide.` : " dans cette commune."}</div></div>
  <div class="tw" style="margin-top:12px"><table style="min-width:700px"><thead><tr><th>#</th><th>Douar</th><th class="c">Habitants</th><th>Pourquoi</th><th class="c">Indice</th><th class="c">Priorité</th></tr></thead><tbody>${rows}</tbody></table>${m.length ? "" : '<div class="empty">Aucun douar dans cette commune pour cette aide.</div>'}</div>
  <div class="bar" style="margin-bottom:0">${m.length > AF.n ? `<button class="btn" id="a-more">Afficher 15 de plus</button>` : "<span></span>"}<button class="btn" id="a-copy">Copier la liste</button></div>`;
  }
  function bindAider() {
    const rb = () => {
      $("#afind").innerHTML = finderHTML();
      bf();
    };
    const bf = () => {
      $$("[data-pick]").forEach(
        (b) =>
          (b.onclick = () => {
            AF.id = b.dataset.pick;
            AF.n = 15;
            rb();
          }),
      );
      $("#a-com").onchange = (e) => {
        AF.com = e.target.value;
        AF.n = 15;
        rb();
      };
      $$("#afind tbody tr[data-id]").forEach((t) => {
        t.onclick = () => openDetail(t.dataset.id);
        t.onkeydown = (e) => {
          if (e.key === "Enter") openDetail(t.dataset.id);
        };
      });
      const mo = $("#a-more");
      if (mo)
        mo.onclick = () => {
          AF.n += 15;
          rb();
        };
      $("#a-copy").onclick = (e) => {
        const a = AIDS.find((x) => x.id === AF.id);
        const m = R.filter(a.rule)
          .filter((r) => AF.com === "" || r.ci === +AF.com)
          .sort((x, y) => a.imp(y) - a.imp(x));
        copy(
          [
            `${a.t} : douars classés par habitants concernés`,
            ...m
              .slice(0, AF.n)
              .map(
                (r, i) =>
                  `${i + 1}. ${r.nom} (${comName(r)}) · ${nf.format(r.pop)} hab. · ${aidRel(a, r)}`,
              ),
          ].join("\n"),
          e.target,
        );
      };
    };
    bf();
    $$("button[data-aid]").forEach(
      (b) =>
        (b.onclick = () => {
          AF.id = b.dataset.aid;
          AF.n = 15;
          rb();
          $("#finder").scrollIntoView({ behavior: "smooth" });
        }),
    );
    $$("button[data-prof]").forEach(
      (b) =>
        (b.onclick = () => {
          S.prof = b.dataset.prof;
          S.lvl = "";
          S.com = "";
          S.q = "";
          S.sort = "prio";
          S.dir = -1;
          S.sort = "prio";
          S.dir = -1;
          S.shown = 60;
          go("tableau");
        }),
    );
  }

  /* =====================================================================
     page « Pluie et alertes » : risque d'isolement par la pluie
     - 30 ans de pluie CHIRPS (data/risque_pluie.js, calculé par pipeline/modele_risque_pluie.py)
     - prévisions du jour Open-Meteo (gratuit, sans clé), comparées aux seuils de chaque douar
     ===================================================================== */
  const PL = window.RURALINK_PLUIE || null;
  // d = PL.douars[code] = [point, seuil_vigilance, seuil_alerte, score, niveau, années_extrême_%, retour2, retour10, cumul, cal_extrême[12], cal_fort[12]]
  const PLUIE = { etat: "attente", maj: null, prev: {}, jours: [], erreur: null, plus: 0 };
  const PL_NIV = ["Très élevé", "Élevé", "Modéré", "Faible"];
  const PL_NIV_AR = ["مرتفع جدًا", "مرتفع", "متوسط", "ضعيف"];
  const PL_COUL = ["#A32D2D", "#D85A30", "#EF9F27", "#B4B2A9"];
  const PL_STAT = ["Normal", "Vigilance", "Alerte"];
  const PL_STAT_AR = ["عادي", "يقظة", "إنذار"];
  const PL_MOIS = ["jan", "fév", "mar", "avr", "mai", "juin", "juil", "août", "sep", "oct", "nov", "déc"];
  const PL_MOIS_AR = ["ينا", "فبر", "مار", "أبر", "ماي", "يون", "يول", "غشت", "شتن", "أكت", "نون", "دجن"];
  const plD = (id) => PL && PL.douars[id];
  const mm = (v) => f1(Math.round(v * 10) / 10) + tr(" mm", " ملم");
  // alerte : pluie prévue sur 72 h au-dessus du seuil d'alerte du douar (pluie qui revient tous les 10 ans, plafonnée à 100 mm)
  // vigilance : au-dessus du seuil de vigilance (retour 2 ans, plafonné à 60 mm), ou sols déjà gorgés d'eau (7 derniers jours)
  function plStatut(d, p72, p7) {
    if (p72 >= d[2]) return 2;
    if (p72 >= d[1] || (p7 >= d[1] && p72 >= 0.6 * d[1])) return 1;
    return 0;
  }
  async function pluieCharger(force) {
    if (!PL || PLUIE.etat === "chargement") return;
    try {
      const c = JSON.parse(sessionStorage.getItem("rl-pluie") || "null");
      if (!force && c && Date.now() - c.t < 3600e3) return pluieAppliquer(c.v, c.t); // garde 1 h
    } catch (e) {}
    PLUIE.etat = "chargement";
    pluieMaj();
    try {
      const res = [];
      for (let i = 0; i < PL.points.length; i += 40) {
        const lot = PL.points.slice(i, i + 40);
        const url =
          "https://api.open-meteo.com/v1/forecast?latitude=" + lot.map((p) => p[0]).join(",") +
          "&longitude=" + lot.map((p) => p[1]).join(",") +
          "&daily=precipitation_sum&past_days=7&forecast_days=3&timezone=Africa%2FCasablanca";
        const r = await fetchT(url, 15000);
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        (Array.isArray(j) ? j : [j]).forEach((x) => res.push(x.daily));
      }
      const v = res.map((dl) => ({ t: dl.time, p: dl.precipitation_sum.map((x) => (x == null ? 0 : x)) }));
      const t = Date.now();
      try {
        sessionStorage.setItem("rl-pluie", JSON.stringify({ t, v }));
      } catch (e) {}
      pluieAppliquer(v, t);
    } catch (e) {
      PLUIE.etat = "erreur";
      PLUIE.erreur =
        e.name === "AbortError" ? "délai dépassé" : e instanceof TypeError ? "pas de connexion" : String(e.message || e);
      pluieMaj();
    }
  }
  function pluieAppliquer(v, t) {
    PLUIE.prev = {};
    const n = v[0].p.length;
    PLUIE.jours = v[0].t.slice(n - 3);
    Object.entries(PL.douars).forEach(([id, d]) => {
      const s = v[d[0]];
      if (!s) return;
      const jours = s.p.slice(n - 3),
        p72 = jours.reduce((a, b) => a + b, 0),
        p7 = s.p.slice(0, n - 3).reduce((a, b) => a + b, 0);
      PLUIE.prev[id] = { p72, p7, jours, statut: plStatut(d, p72, p7) };
    });
    PLUIE.etat = "ok";
    PLUIE.maj = t;
    pluieMaj();
  }
  const pluieAlertes = () =>
    R.filter((r) => PLUIE.prev[r.id] && PLUIE.prev[r.id].statut > 0).sort(
      (a, b) => PLUIE.prev[b.id].statut - PLUIE.prev[a.id].statut ||
        PLUIE.prev[b.id].p72 / plD(b.id)[1] - PLUIE.prev[a.id].p72 / plD(a.id)[1],
    );
  function pluieMaj() {
    const b = $("#dr-pluie");
    if (b) {
      const n = PLUIE.etat === "ok" ? pluieAlertes().length : 0;
      b.textContent = n;
      b.hidden = !n;
    }
    if (S.tab === "pluie") {
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
    }
  }
  const plJour = (s) => {
    const d = new Date(s + "T12:00:00");
    return d.toLocaleDateString(estAr() ? "ar-MA" : "fr-FR", { weekday: "short", day: "numeric" });
  };
  // petit calendrier de 12 barres (probabilité d'un épisode extrême par mois)
  function plCalendrier(cal, hauteur = 80, valeurs = false) {
    const max = Math.max(30, ...cal);
    return `<div class="pl-cal" style="height:${hauteur}px">${cal
      .map((v, i) => `<div title="${tr(PL_MOIS[i], PL_MOIS_AR[i])} : ${v} %"><i style="height:${Math.max((v / max) * 100, 2)}%;background:${v >= 20 ? PL_COUL[0] : v >= 8 ? PL_COUL[2] : PL_COUL[3]}"></i></div>`)
      .join("")}</div><div class="pl-cal-l">${PL_MOIS.map((m, i) => `<span>${tr(m, PL_MOIS_AR[i])}${valeurs ? `<br><b>${cal[i]} %</b>` : ""}</span>`).join("")}</div>`;
  }

  /* ---------- bloc « Pluie et isolement » de la fiche du douar ---------- */
  function plFiche(r) {
    const d = plD(r.id);
    if (!d) return "";
    const pv = PLUIE.prev[r.id];
    let prev = "";
    if (PLUIE.etat === "ok" && pv) {
      const max = Math.max(d[2] * 1.2, pv.p72);
      const phrase = [
        tr("Pas de pluie dangereuse prévue sur les 3 prochains jours.", "لا أمطار خطيرة متوقعة خلال الأيام الثلاثة المقبلة."),
        tr("Vigilance : la piste risque d'être coupée. Prévoir le passage avant la pluie.", "يقظة: قد ينقطع المسلك. يجب برمجة المرور قبل الأمطار."),
        tr("Alerte : pluie exceptionnelle prévue. Le douar risque d'être isolé.", "إنذار: أمطار استثنائية متوقعة. الدوار مهدد بالعزلة."),
      ][pv.statut];
      prev = `<div class="pl-kpis"><div><span>${tr("Pluie prévue (72 h)", "الأمطار المتوقعة (72 ساعة)")}</span><b>${mm(pv.p72)}</b></div><div><span>${tr("Seuil de vigilance", "عتبة اليقظة")}</span><b>${mm(d[1])}</b></div><div><span>${tr("Seuil d'alerte", "عتبة الإنذار")}</span><b>${mm(d[2])}</b></div></div>
    <div class="pl-jauge"><i style="width:${Math.min(100, (pv.p72 / max) * 100)}%;background:${["var(--c3)", PL_COUL[2], PL_COUL[0]][pv.statut]}"></i><s style="left:${(d[1] / max) * 100}%"></s><s class="a" style="left:${(d[2] / max) * 100}%"></s></div>
    <p class="pl-phrase s${pv.statut}">${phrase} <span class="sub">${tr("Jours", "الأيام")} : ${PLUIE.jours.map((j, i) => `${plJour(j)} ${mm(pv.jours[i])}`).join(" · ")} · ${tr("7 derniers jours", "آخر 7 أيام")} : ${mm(pv.p7)}</span></p>`;
    } else
      prev = `<p class="sub" style="margin:0 0 10px">${
        PLUIE.etat === "erreur"
          ? tr("Prévisions météo indisponibles pour le moment (connexion Internet). Les données sur 30 ans restent valables.", "توقعات الطقس غير متاحة حاليًا (الاتصال بالإنترنت). معطيات 30 سنة تبقى صالحة.")
          : tr("Chargement des prévisions météo…", "جارٍ تحميل توقعات الطقس…")
      }</p>`;
    return `<section class="plb"><div class="plb-h"><h3>${tr("Pluie et isolement", "الأمطار والعزلة")}</h3><span class="tag" style="background:${PL_COUL[d[4]]}22;color:${PL_COUL[d[4]]}">${tr("Risque d'isolement", "خطر العزلة")} : ${tr(PL_NIV[d[4]], PL_NIV_AR[d[4]]).toLowerCase()}</span></div>
  ${prev}
  <p class="sub" style="margin:4px 0 6px">${tr(
    `En 30 ans, au moins une pluie extrême (100 mm ou plus en 3 jours) dans ${Math.round(d[5])} % des années. Pluie de retour 10 ans : ${mm(d[7])} en 3 jours. Chances d'un épisode extrême, mois par mois :`,
    `خلال 30 سنة، سُجّلت أمطار استثنائية (100 ملم أو أكثر في 3 أيام) في ${Math.round(d[5])} % من السنوات. أمطار فترة العودة 10 سنوات: ${mm(d[7])} في 3 أيام. احتمال حدوث تساقطات استثنائية حسب الشهر:`,
  )}</p>${plCalendrier(d[9], 70)}</section>`;
  }

  /* ---------- la page ---------- */
  function viewPluie() {
    if (!PL)
      return `<div class="sec"><h2>Pluie et alertes</h2><p>Fichier data/risque_pluie.js non chargé : vérifiez index.html.</p></div>`;
    const ids = Object.keys(PL.douars);
    const byId = new Map(R.map((r) => [r.id, r]));
    // 1) prévisions du jour
    let prev;
    if (PLUIE.etat === "ok") {
      const al = pluieAlertes();
      const nA = al.filter((r) => PLUIE.prev[r.id].statut === 2),
        nV = al.filter((r) => PLUIE.prev[r.id].statut === 1);
      const popA = al.reduce((s, r) => s + r.pop, 0);
      const top = R.filter((r) => PLUIE.prev[r.id]).sort((a, b) => PLUIE.prev[b.id].p72 - PLUIE.prev[a.id].p72)[0];
      const heure = new Date(PLUIE.maj).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
      const vis = al.slice(0, 40 + PLUIE.plus);
      prev = `<div class="et-kpis"><div><b class="num" style="color:${PL_COUL[0]}">${nA.length}</b><span>douars en alerte (pluie exceptionnelle prévue)</span></div><div><b class="num" style="color:${PL_COUL[2]}">${nV.length}</b><span>douars en vigilance</span></div><div><b class="num">${nf.format(popA)}</b><span>habitants concernés</span></div></div>
  <p class="sub" style="margin:12px 0">Prévisions Open-Meteo mises à jour à ${heure}, pour ${PLUIE.jours.map(plJour).join(", ")}. Pluie la plus forte prévue : ${mm(PLUIE.prev[top.id].p72)} en 3 jours à <span class="ar">${esc(top.nom)}</span> (${esc(comName(top))}).</p>
  <div class="et-btns" style="margin-bottom:14px">${al.length ? `<button class="btn sm pri" data-plvoir="alertes">Voir ces douars sur la carte</button>` : ""}<button class="btn sm" id="pl-maj">Actualiser les prévisions</button></div>
  ${al.length ? `<div class="tw"><table style="min-width:760px"><thead><tr><th>Douar</th><th>Commune</th><th>Niveau</th><th class="c">Prévu (72 h)</th><th class="c">Seuil vigilance</th><th class="c">Seuil alerte</th><th class="c">7 derniers jours</th><th>Risque d'isolement</th></tr></thead><tbody>${vis
    .map((r) => {
      const p = PLUIE.prev[r.id], d = plD(r.id);
      return `<tr data-id="${r.id}"><td><b class="ar">${esc(r.nom)}</b></td><td>${esc(comName(r))}</td><td><span class="tag" style="background:${p.statut === 2 ? PL_COUL[0] : PL_COUL[2]}22;color:${p.statut === 2 ? PL_COUL[0] : "#854F0B"}">${PL_STAT[p.statut]}</span></td><td class="c num"><b>${mm(p.p72)}</b></td><td class="c num">${mm(d[1])}</td><td class="c num">${mm(d[2])}</td><td class="c num">${mm(p.p7)}</td><td>${PL_NIV[d[4]]}</td></tr>`;
    })
    .join("")}</tbody></table></div>${al.length > vis.length ? `<div style="text-align:center;margin-top:12px"><button class="btn" id="pl-plus">Voir plus (${al.length - vis.length} autres)</button></div>` : ""}` : `<div class="rec"><b>Aucun douar au-dessus de ses seuils pour les 3 prochains jours</b><p>La pluie prévue reste sous le seuil de vigilance de chaque douar. La page se met à jour toute seule à chaque visite.</p></div>`}`;
    } else if (PLUIE.etat === "erreur")
      prev = `<div class="note">Prévisions météo indisponibles pour le moment (${esc(PLUIE.erreur || "")}). Il faut une connexion Internet pour joindre Open-Meteo. Les données sur 30 ans, plus bas, restent valables.</div><div class="et-btns" style="margin-top:10px"><button class="btn sm" id="pl-maj">Réessayer</button></div>`;
    else prev = `<p class="sub">Chargement des prévisions Open-Meteo…</p>`;

    // 2) risque d'isolement sur 30 ans
    const parNiv = [0, 1, 2, 3].map((k) => {
      const l = ids.filter((id) => PL.douars[id][4] === k);
      return { n: l.length, pop: l.reduce((s, id) => s + (byId.get(id) ? byId.get(id).pop : 0), 0) };
    });
    const tops = ids
      .filter((id) => byId.get(id))
      .sort((a, b) => PL.douars[b][3] - PL.douars[a][3])
      .slice(0, 12)
      .map((id) => byId.get(id));
    // 3) calendrier de la province (moyenne des douars, pondérée par les habitants)
    const popT = ids.reduce((s, id) => s + (byId.get(id) ? byId.get(id).pop : 0), 0);
    const calP = PL_MOIS.map((_, m) =>
      Math.round(ids.reduce((s, id) => s + (byId.get(id) ? byId.get(id).pop : 0) * PL.douars[id][9][m], 0) / popT),
    );
    const pires = calP.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 3).map((x) => PL_MOIS[x[1]]);
    // 4) par commune
    const coms = {};
    ids.forEach((id) => {
      const r = byId.get(id);
      if (!r) return;
      const c = (coms[r.ci] = coms[r.ci] || { ci: r.ci, n: 0, te: 0, e: 0, popE: 0, cal: Array(12).fill(0), pop: 0 });
      const d = PL.douars[id];
      c.n++;
      c.pop += r.pop;
      if (d[4] === 0) c.te++;
      if (d[4] === 1) c.e++;
      if (d[4] <= 1) c.popE += r.pop;
      d[9].forEach((v, m) => (c.cal[m] += v * r.pop));
    });
    const lc = Object.values(coms).sort((a, b) => b.popE - a.popE || b.te - a.te);

    return `<section class="hero2" style="padding-bottom:0"><span class="pillk">Pluie et isolement</span><h1>Quels douars la pluie risque-t-elle de couper ?</h1>
  <p class="lead">Dans le Rif, une forte pluie suffit à rendre une piste impraticable et à couper un douar de la route, de l'école et du centre de santé. RURALINK compare les prévisions météo des 3 prochains jours aux seuils de danger de chaque douar, calculés sur 30 ans de pluie.</p></section>

  <div class="sec"><h2>Les 3 prochains jours</h2><p>Un douar passe en vigilance quand la pluie prévue dépasse une pluie qui ne revient en moyenne qu'une fois tous les 2 ans chez lui, et en alerte au-delà d'une pluie qui ne revient qu'une fois tous les 10 ans.</p></div>
  ${prev}

  <div class="sec"><h2>Le risque d'isolement sur 30 ans</h2><p>Il combine la fréquence des pluies extrêmes (100 mm ou plus en 3 jours) entre 1995 et 2025, et la fragilité de l'accès : route goudronnée et piste éloignées, centre de santé loin, habitat dispersé.</p></div>
  <div class="pl-niv">${parNiv.map((x, k) => `<div><i style="background:${PL_COUL[k]}"></i><b class="num">${x.n}</b><span>douars · risque ${PL_NIV[k].toLowerCase()}</span><small>${nf.format(x.pop)} habitants</small></div>`).join("")}</div>
  <div class="et-btns" style="margin:14px 0"><button class="btn sm pri" data-plvoir="risque">Voir les ${parNiv[0].n + parNiv[1].n} douars les plus exposés sur la carte</button></div>
  <div class="tw"><table style="min-width:700px"><thead><tr><th>Douar</th><th>Commune</th><th class="c">Score de risque</th><th class="c">Années avec pluie extrême</th><th class="c">Pluie de retour 10 ans</th><th class="c">Route goudronnée</th><th class="c">Piste</th></tr></thead><tbody>${tops
    .map((r) => {
      const d = plD(r.id);
      return `<tr data-id="${r.id}"><td><b class="ar">${esc(r.nom)}</b></td><td>${esc(comName(r))}</td><td class="c num"><b>${Math.round(d[3])}</b> / 100</td><td class="c num">${Math.round(d[5])} %</td><td class="c num">${mm(d[7])}</td><td class="c num">${km(r.dist[4])}</td><td class="c num">${km(r.dist[5])}</td></tr>`;
    })
    .join("")}</tbody></table></div>

  <div class="sec"><h2>Les mois dangereux</h2><p>Chances, pour un habitant de la province, de connaître un épisode de pluie extrême chaque mois. Les plus risqués : ${pires.join(", ")}. C'est avant ces mois qu'il faut livrer les stocks d'hiver et remettre les pistes en état.</p></div>
  <div class="panel">${plCalendrier(calP, 120, true)}</div>

  <div class="sec"><h2>Par commune</h2><p>Habitants vivant dans un douar à risque d'isolement élevé ou très élevé. Cliquez sur une commune pour voir ses douars exposés sur la carte.</p></div>
  <div class="tw"><table style="min-width:700px"><thead><tr><th>Commune</th><th class="c">Douars</th><th class="c">Risque très élevé</th><th class="c">Risque élevé</th><th class="c">Habitants exposés</th><th>Mois le plus risqué</th></tr></thead><tbody>${lc
    .map((c) => {
      const m = c.cal.indexOf(Math.max(...c.cal));
      return `<tr data-plcom="${c.ci}"><td><b>${esc(COM[c.ci].fr)}</b><div class="sub ar">${esc(COM[c.ci].ar)}</div></td><td class="c num">${c.n}</td><td class="c num">${c.te}</td><td class="c num">${c.e}</td><td class="c num"><b>${nf.format(c.popE)}</b></td><td>${PL_MOIS[m]} (${Math.round(c.cal[m] / c.pop)} %)</td></tr>`;
    })
    .join("")}</tbody></table></div>

  <div class="panel et-meth"><h2>Comment c'est calculé</h2><ul>
   <li><b>30 ans de pluie :</b> CHIRPS v2.0 (Climate Hazards Center, université de Californie à Santa Barbara), pluie de chaque jour sur une grille d'environ 5 km, de ${PL.periode.replace("-", " à ")}. Chaque douar est relié à la case la plus proche.</li>
   <li><b>Pluie sur 3 jours :</b> CHIRPS place parfois la pluie d'une tempête sur un seul jour ; le cumul sur 3 jours est donc plus fiable. Épisode extrême : 100 mm ou plus en 3 jours.</li>
   <li><b>Seuils de chaque douar :</b> pluie qui revient tous les 2 ans et tous les 10 ans, calculée avec la loi de Gumbel des pluies extrêmes, plafonnée à 60 mm (vigilance) et 100 mm (alerte).</li>
   <li><b>Prévisions :</b> Open-Meteo, pluie prévue pour aujourd'hui et les 2 jours suivants, plus la pluie des 7 derniers jours (sols déjà gorgés d'eau). Mise à jour à chaque visite, gardée une heure.</li>
   <li><b>Test d'un modèle d'apprentissage :</b> prévoir les épisodes du mois suivant à partir de la pluie des mois passés ne fait pas mieux que la moyenne des 30 ans (test sur 2018-2026). À l'échelle du mois, le calendrier ci-dessus est donc la meilleure prévision ; à quelques jours, ce sont les prévisions météo.</li>
   <li><b>À vérifier sur le terrain :</b> le relief, l'état réel des pistes et des ponts ne sont pas dans les données. Une alerte invite à vérifier, pas à conclure.</li></ul></div>`;
  }
  function plAfficher(type, arg) {
    let ids, titre, leg, anneaux = {};
    if (type === "alertes") {
      const al = pluieAlertes();
      ids = al.map((r) => r.id);
      al.forEach((r) => (anneaux[r.id] = PLUIE.prev[r.id].statut === 2 ? PL_COUL[0] : PL_COUL[2]));
      titre = `Pluie : ${ids.length} douars en vigilance ou en alerte (3 prochains jours)`;
      leg = `<span><i class="pl-ring" style="border-color:${PL_COUL[0]}"></i>alerte</span><span><i class="pl-ring" style="border-color:${PL_COUL[2]}"></i>vigilance</span>`;
    } else {
      ids = Object.keys(PL.douars).filter((id) => PL.douars[id][4] <= 1 && (type !== "commune" || (R.find((r) => r.id === id) || {}).ci == arg));
      ids.forEach((id) => (anneaux[id] = PL_COUL[PL.douars[id][4]]));
      titre = type === "commune" ? `Douars à risque d'isolement élevé · ${COM[arg].fr}` : `Risque d'isolement par la pluie : ${ids.length} douars les plus exposés`;
      leg = `<span><i class="pl-ring" style="border-color:${PL_COUL[0]}"></i>risque très élevé</span><span><i class="pl-ring" style="border-color:${PL_COUL[1]}"></i>risque élevé</span>`;
    }
    const g = R.filter((r) => ids.includes(r.id));
    if (!g.length) return;
    M.proj = { type: "pluie", ids: new Set(ids), aretes: [], ous: [], anneaux, titre, leg };
    M.sel = g[0].id;
    go("carte");
    setTimeout(() => {
      if (!M.lf) return;
      M.lf.fitBounds(g.map((r) => [r.lat, r.lon]), { padding: [70, 70], maxZoom: 13, animate: false });
      draw();
      sidePanel();
      const mp = $("#mapbox");
      if (mp) mp.scrollIntoView({ block: "center" });
    }, 150);
  }
  function bindPluie() {
    $$("#app tr[data-id]").forEach((t) => (t.onclick = () => openDetail(t.dataset.id)));
    $$("#app [data-plvoir]").forEach((b) => (b.onclick = () => plAfficher(b.dataset.plvoir)));
    $$("#app tr[data-plcom]").forEach((t) => (t.onclick = () => plAfficher("commune", +t.dataset.plcom)));
    const m = $("#pl-maj");
    if (m) m.onclick = () => pluieCharger(true);
    const p = $("#pl-plus");
    if (p)
      p.onclick = () => {
        PLUIE.plus += 60;
        pluieMaj();
      };
  }

  /* =====================================================================
     page « Que donner ? » : onglet « État et collectivités »
     Projets publics calculés à partir des données : routes groupées, centres de santé,
     collèges / internats. Tous les seuils sont réglables dans ETAT_P.
     ===================================================================== */
  const ETAT_P = {
    lien: 4, // km en ligne droite entre deux douars voisins d'un même groupe
    detour: 1.5, // une route de montagne est ~1,5 fois plus longue que la ligne droite (circuité)
    routeLoin: 8, // km : douar loin d'une route goudronnée (note route sous 55)
    santeLoin: 12, // km : douar loin d'un centre de santé (note santé sous 55)
    collegeLoin: 13, // km : douar loin d'un collège (note collège sous 55)
    kmMin: 0.96, // MDH par km de route rurale : PNRR II, ~15 Mds DH pour 15 560 km
    kmMax: 1.64, // MDH par km : programme de 22 000 km pour 36 Mds DH
    csr1: 4.62, // MDH : centre de santé rural de niveau 1 « Souk Asstif » (Ouarzazate)
    popCsr: 3000, // seuil RURALINK : au-dessus, centre de santé rural ; en dessous, dispensaire ou unité mobile
    normeDisp: 15000, // norme HCP : un dispensaire pour 15 000 habitants
    normeCollege: 13000, // norme HCP : un collège pour 13 000 habitants
    montrer: 8, // projets affichés par type avant « Voir plus »
  };
  const ETAT = { cache: null, plus: { route: 0, sante: 0, ecole: 0 } };
  const kmVol = (a, b) => {
    const R0 = 6371,
      t = Math.PI / 180;
    const dla = (b.lat - a.lat) * t,
      dlo = (b.lon - a.lon) * t;
    const h =
      Math.sin(dla / 2) ** 2 +
      Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dlo / 2) ** 2;
    return 2 * R0 * Math.asin(Math.sqrt(h));
  };
  // regroupe les douars voisins : par la distance (positions précises) et par la fraction
  function etatGrouper(list, parFraction) {
    const p = list.map((_, i) => i);
    const f = (i) => {
      while (p[i] !== i) i = p[i] = p[p[i]];
      return i;
    };
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i],
          B = list[j];
        if (
          (A.exact && B.exact && kmVol(A, B) <= ETAT_P.lien) ||
          (parFraction && A.ci === B.ci && A.frac && A.frac === B.frac)
        )
          p[f(i)] = f(j);
      }
    const g = {};
    list.forEach((r, i) => (g[f(i)] = g[f(i)] || []).push(r));
    return Object.values(g);
  }
  // longueur de l'arbre le plus court qui relie les douars (algorithme de Prim)
  function etatArbre(pts, aretes) {
    if (pts.length < 2) return 0;
    const dans = [pts[0]],
      reste = pts.slice(1);
    let tot = 0;
    while (reste.length) {
      let best = Infinity,
        bi = 0,
        ba = null;
      reste.forEach((b, i) => {
        dans.forEach((a) => {
          const d = kmVol(a, b);
          if (d < best) {
            best = d;
            bi = i;
            ba = a;
          }
        });
      });
      tot += best;
      const nv = reste.splice(bi, 1)[0];
      if (aretes) aretes.push([ba, nv]);
      dans.push(nv);
    }
    return tot;
  }
  // douar le mieux placé pour un équipement : le plus proche de tous, pondéré par les habitants
  function etatCentre(g) {
    const ex = g.filter((r) => r.exact);
    if (!ex.length) return g.slice().sort((a, b) => b.pop - a.pop)[0];
    let best = null,
      bv = Infinity;
    ex.forEach((c) => {
      const v = ex.reduce((s, r) => s + r.pop * kmVol(c, r), 0);
      if (v < bv) {
        bv = v;
        best = c;
      }
    });
    return best;
  }
  // plusieurs établissements : partager la zone en n parties, un équipement au centre de chacune
  function etatCentres(g, n) {
    const ex = g.filter((r) => r.exact);
    if (n <= 1 || ex.length < n) return [etatCentre(g)];
    const C = [ex.slice().sort((a, b) => b.pop - a.pop)[0]];
    while (C.length < n) {
      let best = null,
        bv = -1;
      ex.forEach((r) => {
        const d = Math.min(...C.map((c) => kmVol(c, r))) * Math.sqrt(r.pop);
        if (d > bv) {
          bv = d;
          best = r;
        }
      });
      C.push(best);
    }
    for (let it = 0; it < 8; it++) {
      const parts = C.map(() => []);
      g.forEach((r) => {
        let k = 0;
        C.forEach((c, j) => {
          if (kmVol(c, r) < kmVol(C[k], r)) k = j;
        });
        parts[k].push(r);
      });
      parts.forEach((pt, j) => pt.length && (C[j] = etatCentre(pt)));
    }
    return C;
  }
  const etatProche = (r, C) => C.reduce((a, c) => (kmVol(c, r) < kmVol(a, r) ? c : a), C[0]);
  const etatPop = (g) => g.reduce((s, r) => s + r.pop, 0);
  const etatMoy = (g, i) => etatPop(g) && g.reduce((s, r) => s + r.pop * r.dist[i], 0) / etatPop(g);
  const etatComs = (g) => [...new Set(g.map(comName))].join(", ");
  const etatFracs = (g) => [...new Set(g.map((r) => r.frac).filter(Boolean))].slice(0, 3).join(", ");
  const etatCrit = (g) => g.filter((r) => r.lv.id === "crit").length;
  const mdh = (v) => (v >= 10 ? Math.round(v) : f1(v));

  function etatCalcul() {
    if (ETAT.cache && ETAT.R === R) return ETAT.cache;
    ETAT.R = R;
    // 1) routes : douars à position précise, loin d'une route goudronnée, voisins entre eux
    const loinRoute = R.filter((r) => r.dist[4] >= ETAT_P.routeLoin);
    const routes = etatGrouper(loinRoute.filter((r) => r.exact), false)
      .filter((g) => g.length >= 2)
      .map((g) => {
        const tronc = g.reduce((a, b) => (b.dist[4] < a.dist[4] ? b : a));
        const aretes = [];
        const liens = etatArbre(g, aretes) * ETAT_P.detour;
        const kmT = tronc.dist[4] + liens;
        const pop = etatPop(g);
        return {
          g,
          aretes,
          pop,
          tronc,
          kmTronc: tronc.dist[4],
          kmLiens: liens,
          km: kmT,
          avant: etatMoy(g, 4),
          parKm: pop / kmT,
          coutMin: kmT * ETAT_P.kmMin,
          coutMax: kmT * ETAT_P.kmMax,
        };
      })
      .sort((a, b) => b.pop - a.pop);
    // 2) santé : zones loin d'un centre de santé (voisins par distance ou même fraction)
    const loinSante = R.filter((r) => r.dist[0] >= ETAT_P.santeLoin);
    const sante = etatGrouper(loinSante, true)
      .map((g) => {
        const pop = etatPop(g);
        const n = Math.max(1, Math.ceil(pop / ETAT_P.normeDisp));
        const csr = pop >= ETAT_P.popCsr;
        const ous = etatCentres(g, n);
        return { g, pop, n, csr, ou: ous[0], ous, moy: etatMoy(g, 0), cout: csr ? n * ETAT_P.csr1 : null };
      })
      .filter((z) => z.pop >= 300)
      .sort((a, b) => b.pop - a.pop);
    // 3) éducation : zones loin d'un collège
    const loinCol = R.filter((r) => r.dist[2] >= ETAT_P.collegeLoin);
    const ecole = etatGrouper(loinCol, true)
      .map((g) => {
        const pop = etatPop(g);
        return { g, pop, college: pop >= ETAT_P.normeCollege, ou: etatCentre(g), moyC: etatMoy(g, 2), moyL: etatMoy(g, 3) };
      })
      .filter((z) => z.pop >= 300)
      .sort((a, b) => b.pop - a.pop);
    ETAT.cache = {
      routes,
      sante,
      ecole,
      tot: {
        route: [loinRoute.length, etatPop(loinRoute)],
        sante: [loinSante.length, etatPop(loinSante)],
        col: [loinCol.length, etatPop(loinCol)],
        kmRoutes: routes.reduce((s, x) => s + x.km, 0),
        popRoutes: routes.reduce((s, x) => s + x.pop, 0),
        approx: loinRoute.filter((r) => !r.exact).length,
      },
    };
    return ETAT.cache;
  }

  const etatChips = (g) => {
    const t = g.slice().sort((a, b) => a.ovr - b.ovr);
    const vis = t.slice(0, 10);
    return `<div class="chips">${vis.map((r) => `<button class="chip" data-open="${r.id}"><span class="ar">${esc(r.nom)}</span> · ${r.ovr}</button>`).join("")}${t.length > 10 ? `<span class="sub">+ ${t.length - 10} autres</span>` : ""}</div>`;
  };
  const etatBoutons = (g, type, i) =>
    `<div class="et-btns"><button class="btn sm" data-voir="${type}:${i}">Voir sur la carte</button><button class="btn sm" data-note="${type}:${i}">Copier la note</button></div>`;

  function etatCarteRoute(x, i) {
    return `<article class="acard et"><div class="et-n">Route n°${i + 1}</div><h3>Relier ${x.g.length} douars de ${esc(etatComs(x.g))}</h3>
    <div class="meta"><span class="tag">${nf.format(x.pop)} habitants</span><span class="tag">≈ ${f1(x.km)} km</span>${etatCrit(x.g) ? `<span class="tag lv L1">${etatCrit(x.g)} critiques</span>` : ""}</div>
    <div class="et-ab"><div><span>Aujourd'hui</span><b>${f1(x.avant)} km</b><small>distance moyenne à une route goudronnée</small></div><div><span>Après</span><b>sur la route</b><small>les ${x.g.length} douars reliés par une seule route</small></div></div>
    <p><b style="color:var(--fg)">Le projet :</b> une route de ${f1(x.kmTronc)} km depuis la route goudronnée jusqu'à ${esc(x.tronc.nom)}, puis ${f1(x.kmLiens)} km pour relier les autres douars entre eux. ${nf.format(Math.round(x.parKm))} habitants desservis par km construit.</p>
    <p class="et-cout"><b>Coût indicatif :</b> ${mdh(x.coutMin)} à ${mdh(x.coutMax)} millions de DH</p>
    ${etatChips(x.g)}${etatBoutons(x.g, "route", i)}</article>`;
  }
  function etatCarteSante(z, i) {
    return `<article class="acard et"><div class="et-n">Zone santé n°${i + 1}</div><h3>${z.csr ? (z.n > 1 ? z.n + " centres de santé ruraux" : "Un centre de santé rural") : "Un dispensaire ou une unité mobile"}</h3>
    <div class="meta"><span class="tag">${nf.format(z.pop)} habitants</span><span class="tag">${z.g.length} douars</span>${etatCrit(z.g) ? `<span class="tag lv L1">${etatCrit(z.g)} critiques</span>` : ""}</div>
    <div class="et-ab"><div><span>Aujourd'hui</span><b>${f1(z.moy)} km</b><small>distance moyenne au centre de santé</small></div><div><span>Proposé vers</span><b class="ar">${z.ous.map((o) => esc(o.nom)).join(" · ")}</b><small>${z.ous.length > 1 ? "un établissement au centre de chaque partie de la zone" : "le douar le plus central de la zone"}</small></div></div>
    <p><b style="color:var(--fg)">Pourquoi :</b> ${nf.format(z.pop)} personnes de ${esc(etatComs(z.g))}${etatFracs(z.g) ? ` (fraction ${esc(etatFracs(z.g))})` : ""} vivent en moyenne à ${f1(z.moy)} km d'un centre de santé. ${z.csr ? `Assez d'habitants pour un centre de santé rural de niveau 1${z.n > 1 ? `, et plus de ${nf.format(ETAT_P.normeDisp)} habitants : ${z.n} établissements` : ""}.` : `Trop peu d'habitants pour un centre fixe : un dispensaire ou une unité médicale mobile régulière.`} En attendant : caravanes médicales et transport sanitaire.</p>
    ${z.cout ? `<p class="et-cout"><b>Coût indicatif :</b> environ ${mdh(z.cout)} millions de DH</p>` : ""}
    ${etatChips(z.g)}${etatBoutons(z.g, "sante", i)}</article>`;
  }
  function etatCarteEcole(z, i) {
    return `<article class="acard et"><div class="et-n">Zone école n°${i + 1}</div><h3>${z.college ? "Un collège de proximité" : "Internat, Dar Taliba et transport scolaire"}</h3>
    <div class="meta"><span class="tag">${nf.format(z.pop)} habitants</span><span class="tag">${z.g.length} douars</span>${etatCrit(z.g) ? `<span class="tag lv L1">${etatCrit(z.g)} critiques</span>` : ""}</div>
    <div class="et-ab"><div><span>Collège</span><b>${f1(z.moyC)} km</b><small>distance moyenne</small></div><div><span>Lycée</span><b>${f1(z.moyL)} km</b><small>distance moyenne</small></div></div>
    <p><b style="color:var(--fg)">Pourquoi :</b> ${z.college ? `${nf.format(z.pop)} habitants : la norme d'un collège pour ${nf.format(ETAT_P.normeCollege)} habitants est atteinte. Implantation proposée vers <b class="ar">${esc(z.ou.nom)}</b>.` : `${nf.format(z.pop)} habitants, sous la norme d'un collège pour ${nf.format(ETAT_P.normeCollege)} habitants : il vaut mieux des places d'internat ou de Dar Taliba et un transport scolaire, avec un point de ramassage vers <b class="ar">${esc(z.ou.nom)}</b>.`} Les filles sont souvent les premières à quitter l'école quand la distance augmente.</p>
    ${etatChips(z.g)}${etatBoutons(z.g, "ecole", i)}</article>`;
  }
  function etatListe(type, items, carte) {
    const n = ETAT_P.montrer + ETAT.plus[type];
    return `<div class="agrid">${items.slice(0, n).map(carte).join("")}</div>${items.length > n ? `<div style="text-align:center;margin-top:14px"><button class="btn" data-plus="${type}">Voir plus (${items.length - n} autres)</button></div>` : ""}`;
  }

  function viewEtat() {
    const E = etatCalcul(),
      T = E.tot;
    return `<section class="hero2" style="padding-bottom:0"><span class="pillk">Pour l'État et les collectivités</span><h1>Les investissements publics qui changent le plus de vies.</h1>
  <p class="lead">Les associations soulagent un douar à la fois. Une route, un centre de santé ou un internat changent la vie de plusieurs douars d'un coup. Ici, RURALINK regroupe les douars voisins qui ont le même manque et propose un projet commun, classé par nombre d'habitants concernés.</p></section>
  <div class="et-kpis"><div><b class="num">${nf.format(T.route[1])}</b><span>habitants à plus de ${ETAT_P.routeLoin} km d'une route goudronnée (${T.route[0]} douars)</span></div>
  <div><b class="num">${nf.format(T.sante[1])}</b><span>habitants à plus de ${ETAT_P.santeLoin} km d'un centre de santé (${T.sante[0]} douars)</span></div>
  <div><b class="num">${nf.format(T.col[1])}</b><span>habitants à plus de ${ETAT_P.collegeLoin} km d'un collège (${T.col[0]} douars)</span></div></div>

  <div class="sec"><h2>1. Des routes qui relient plusieurs douars</h2><p>Douars voisins (moins de ${ETAT_P.lien} km entre eux), tous loin d'une route goudronnée : une seule route les relie tous. ${E.routes.length} projets, ${nf.format(T.popRoutes)} habitants, environ ${nf.format(Math.round(T.kmRoutes))} km au total.</p></div>
  ${etatListe("route", E.routes, etatCarteRoute)}

  <div class="sec"><h2>2. Où construire des centres de santé</h2><p>Zones de douars voisins (proches ou de la même fraction) à plus de ${ETAT_P.santeLoin} km d'un centre de santé. Le nombre d'établissements suit la norme d'un dispensaire pour ${nf.format(ETAT_P.normeDisp)} habitants.</p></div>
  ${etatListe("sante", E.sante, etatCarteSante)}

  <div class="sec"><h2>3. Collèges, internats et transport scolaire</h2><p>Zones à plus de ${ETAT_P.collegeLoin} km d'un collège. Un collège si la zone atteint la norme d'un collège pour ${nf.format(ETAT_P.normeCollege)} habitants, sinon internat, Dar Taliba et transport scolaire.</p></div>
  ${etatListe("ecole", E.ecole, etatCarteEcole)}

  <div class="panel et-meth"><h2>Comment c'est calculé</h2><ul>
   <li><b>Douars voisins :</b> moins de ${ETAT_P.lien} km en ligne droite entre deux douars dont la position est précise (456 douars sur 792). Pour la santé et l'école, les douars de la même fraction sont aussi regroupés, ce qui inclut les douars à position approximative.</li>
   <li><b>Longueur des routes :</b> pas à vol d'oiseau. La partie jusqu'à la route goudronnée reprend la distance du recensement (RGPH 2024). Les liaisons entre douars sont multipliées par ${String(ETAT_P.detour).replace(".", ",")} pour tenir compte des virages en montagne : une route réelle est environ 1,3 à 1,5 fois plus longue que la ligne droite. ${T.approx} douars loin d'une route ont une position approximative : ils ne sont pas dans les projets de route.</li>
   <li><b>Coûts indicatifs :</b> route rurale entre ${f1(ETAT_P.kmMin)} et ${f1(ETAT_P.kmMax)} million de DH par km (bilans des programmes nationaux de routes rurales) ; centre de santé rural de niveau 1 : environ ${f1(ETAT_P.csr1)} millions de DH (centre « Souk Asstif », Ouarzazate). Pas de coût sans source fiable : rien pour les dispensaires et les écoles.</li>
   <li><b>Normes :</b> un dispensaire pour 15 000 habitants, un collège pour 13 000 habitants (base normative marocaine des équipements, HCP). Au-dessus de ${nf.format(ETAT_P.popCsr)} habitants, RURALINK propose un centre de santé rural plutôt qu'un dispensaire (seuil du projet, réglable).</li>
   <li><b>À vérifier sur le terrain :</b> le relief, les oueds, les besoins en eau, en électricité et en revenus ne sont pas tous dans les données. Ces projets sont une base de discussion avec la commune et la province, pas un plan d'exécution.</li></ul></div>`;
  }
  function etatNote(type, i) {
    const E = etatCalcul();
    const liste = (g) => g.map((r) => `- ${r.nom} (${comName(r)}) : ${nf.format(r.pop)} hab., indice ${r.ovr}`).join("\n");
    if (type === "route") {
      const x = E.routes[i];
      return `RURALINK · Proposition de route de désenclavement\nCommune(s) : ${etatComs(x.g)}\n${x.g.length} douars, ${nf.format(x.pop)} habitants, aujourd'hui à ${f1(x.avant)} km en moyenne d'une route goudronnée.\nProjet : environ ${f1(x.km)} km (${f1(x.kmTronc)} km jusqu'à ${x.tronc.nom}, puis ${f1(x.kmLiens)} km de liaisons).\nCoût indicatif : ${mdh(x.coutMin)} à ${mdh(x.coutMax)} millions de DH.\nDouars concernés :\n${liste(x.g)}\nEstimation à vérifier sur le terrain.`;
    }
    if (type === "sante") {
      const z = E.sante[i];
      return `RURALINK · Proposition santé\nCommune(s) : ${etatComs(z.g)}\n${nf.format(z.pop)} habitants dans ${z.g.length} douars, à ${f1(z.moy)} km en moyenne d'un centre de santé.\nProposition : ${z.csr ? `${z.n} centre(s) de santé rural(aux) de niveau 1` : "un dispensaire ou une unité médicale mobile"}, vers ${z.ous.map((o) => o.nom).join(", ")}.${z.cout ? `\nCoût indicatif : environ ${mdh(z.cout)} millions de DH.` : ""}\nEn attendant : caravanes médicales et transport sanitaire.\nDouars concernés :\n${liste(z.g)}\nEstimation à vérifier sur le terrain.`;
    }
    const z = E.ecole[i];
    return `RURALINK · Proposition éducation\nCommune(s) : ${etatComs(z.g)}\n${nf.format(z.pop)} habitants dans ${z.g.length} douars. Collège à ${f1(z.moyC)} km et lycée à ${f1(z.moyL)} km en moyenne.\nProposition : ${z.college ? "un collège de proximité" : "places d'internat / Dar Taliba et transport scolaire"}, point central vers ${z.ou.nom}.\nDouars concernés :\n${liste(z.g)}\nEstimation à vérifier sur le terrain.`;
  }
  function bindEtat() {
    $$("[data-plus]").forEach(
      (b) =>
        (b.onclick = () => {
          ETAT.plus[b.dataset.plus] += 12;
          const y = window.scrollY;
          render();
          window.scrollTo(0, y);
        }),
    );
    $$("#app [data-open]").forEach((b) => (b.onclick = () => openDetail(b.dataset.open)));
    $$("[data-note]").forEach(
      (b) =>
        (b.onclick = () => {
          const [t, i] = b.dataset.note.split(":");
          copy(etatNote(t, +i), b);
        }),
    );
    $$("[data-voir]").forEach(
      (b) =>
        (b.onclick = () => {
          const [t, i] = b.dataset.voir.split(":");
          projAfficher(t, +i);
        }),
    );
  }
  /* ---------- « Voir sur la carte » : dessiner le projet sur la carte ---------- */
  function projAfficher(type, i) {
    const E = etatCalcul();
    const x = { route: E.routes, sante: E.sante, ecole: E.ecole }[type][i];
    if (!x) return;
    const titre =
      type === "route"
        ? `Route n°${i + 1} · ${x.g.length} douars · ≈ ${f1(x.km)} km`
        : type === "sante"
          ? `Zone santé n°${i + 1} · ${x.g.length} douars · ${nf.format(x.pop)} habitants`
          : `Zone école n°${i + 1} · ${x.g.length} douars · ${nf.format(x.pop)} habitants`;
    const leg =
      type === "route"
        ? `<span><i class="pl-route"></i>tracé indicatif de la route</span><span><i class="pl-arr"></i>arrivée depuis la route goudronnée (${f1(x.kmTronc)} km)</span>`
        : type === "sante"
          ? `<span><i class="pl-ring s"></i>douars de la zone</span><span><i class="pl-mk s">+</i>${x.ous.length > 1 ? x.ous.length + " centres de santé proposés" : "centre de santé proposé vers " + esc(x.ou.nom)}</span>`
          : `<span><i class="pl-ring e"></i>douars de la zone</span><span><i class="pl-mk e"></i>${x.college ? "collège" : "internat / ramassage scolaire"} proposé vers ${esc(x.ou.nom)}</span>`;
    M.proj = { type, ids: new Set(x.g.map((r) => r.id)), aretes: x.aretes || [], tronc: x.tronc, ou: x.ou, ous: x.ous || (x.ou ? [x.ou] : []), titre, leg };
    M.sel = (x.ou || x.tronc).id;
    go("carte");
    setTimeout(() => {
      if (!M.lf) return;
      M.lf.fitBounds(
        x.g.map((r) => [r.lat, r.lon]),
        { padding: [70, 70], maxZoom: 14, animate: false },
      );
      draw();
      sidePanel();
      const mp = $("#mapbox");
      if (mp) mp.scrollIntoView({ block: "center" });
    }, 150);
  }
  // bandeau au-dessus de la carte : quel projet est affiché, et bouton pour l'effacer
  function projBandeau() {
    const box = $("#mapbox");
    if (!box) return;
    let el = $("#projbar");
    if (!M.proj) {
      if (el) el.remove();
      return;
    }
    if (el && el.dataset.t === M.proj.titre) return;
    if (!el) {
      el = document.createElement("div");
      el.id = "projbar";
      el.className = "projbar";
      box.appendChild(el);
    }
    el.dataset.t = M.proj.titre;
    el.innerHTML = `<div><b>${M.proj.titre}</b><button type="button" id="proj-x">Effacer</button></div><div class="pl-leg">${M.proj.leg}</div><small>Les autres douars sont estompés. Tracé et emplacement indicatifs, à vérifier sur le terrain.</small>`;
    $("#proj-x").onclick = () => {
      M.proj = null;
      draw();
    };
  }
  // dessin du projet sur la carte (appelé par draw)
  function projDessin(c, cols, label) {
    const P = M.proj;
    const g = R.filter((r) => P.ids.has(r.id));
    const coul = P.type === "route" ? "#e8590c" : P.type === "sante" ? cols[0] : P.type === "pluie" ? "#A32D2D" : "#2f6fe4";
    c.globalAlpha = 0.6;
    c.fillStyle = isDark() ? "#0b0f13" : "#ffffff";
    c.fillRect(0, 0, M.w, M.h);
    c.globalAlpha = 1;
    c.lineCap = "round";
    const ligne = (a, b, w, dash) => {
      const [x1, y1] = px(a.lat, a.lon),
        [x2, y2] = px(b.lat, b.lon);
      c.setLineDash(dash);
      c.lineWidth = w + 3;
      c.strokeStyle = "#fff";
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
      c.lineWidth = w;
      c.strokeStyle = coul;
      c.stroke();
      c.setLineDash([]);
    };
    if (P.type === "route") P.aretes.forEach(([a, b]) => ligne(a, b, 4, []));
    else if (P.ous.length)
      g.forEach((r) => {
        const o = etatProche(r, P.ous);
        if (r !== o) ligne(r, o, 1.5, [4, 5]);
      });
    g.forEach((r) => {
      const [x, y] = px(r.lat, r.lon),
        rad = dotR(r);
      c.beginPath();
      c.arc(x, y, rad, 0, 7);
      c.fillStyle = cols[r.lv.n - 1];
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = "#fff";
      c.stroke();
      c.beginPath();
      c.arc(x, y, rad + 3.5, 0, 7);
      c.lineWidth = 2.5;
      c.strokeStyle = (P.anneaux && P.anneaux[r.id]) || coul;
      c.stroke();
    });
    c.textAlign = "center";
    c.font = "700 12px Inter,sans-serif";
    if (P.type === "route" && P.tronc) {
      const [x, y] = px(P.tronc.lat, P.tronc.lon);
      c.fillStyle = "#fff";
      c.strokeStyle = coul;
      c.lineWidth = 3;
      c.beginPath();
      c.rect(x - 11, y - 11, 22, 22);
      c.fill();
      c.stroke();
      c.fillStyle = coul;
      c.beginPath();
      c.moveTo(x - 5, y - 6);
      c.lineTo(x + 6, y);
      c.lineTo(x - 5, y + 6);
      c.closePath();
      c.fill();
      label(`Arrivée de la route (${f1(P.tronc.dist[4])} km)`, x, y - 18);
    } else
      P.ous.forEach((o) => {
      const [x, y] = px(o.lat, o.lon);
      c.fillStyle = "#fff";
      c.strokeStyle = coul;
      c.lineWidth = 3;
      c.beginPath();
      c.arc(x, y, 15, 0, 7);
      c.fill();
      c.stroke();
      c.fillStyle = coul;
      if (P.type === "sante") {
        c.fillRect(x - 2.5, y - 8, 5, 16);
        c.fillRect(x - 8, y - 2.5, 16, 5);
        label("Centre de santé proposé", x, y - 22);
      } else {
        // chapeau de diplômé : plateau, calotte et gland
        c.beginPath();
        c.moveTo(x, y - 8);
        c.lineTo(x + 10, y - 3);
        c.lineTo(x, y + 2);
        c.lineTo(x - 10, y - 3);
        c.closePath();
        c.fill();
        c.beginPath();
        c.moveTo(x - 6, y);
        c.lineTo(x - 6, y + 5);
        c.quadraticCurveTo(x, y + 9, x + 6, y + 5);
        c.lineTo(x + 6, y);
        c.lineTo(x, y + 3);
        c.closePath();
        c.fill();
        c.lineWidth = 1.5;
        c.strokeStyle = coul;
        c.beginPath();
        c.moveTo(x + 8, y - 2.5);
        c.lineTo(x + 8, y + 5);
        c.stroke();
        c.beginPath();
        c.arc(x + 8, y + 6, 1.8, 0, 7);
        c.fill();
        label("École proposée", x, y - 22);
      }
    });
  }
  // onglets de la page « Que donner ? »
  const aiderOnglets = () =>
    `<div class="et-tabs"><div class="seg" role="group" aria-label="Pour qui ?"><button type="button" data-atab="assoc" aria-pressed="${S.aideTab !== "etat"}">Associations et donateurs</button><button type="button" data-atab="etat" aria-pressed="${S.aideTab === "etat"}">État et collectivités</button></div></div>`;
  function bindOnglets() {
    $$("[data-atab]").forEach(
      (b) =>
        (b.onclick = () => {
          S.aideTab = b.dataset.atab;
          render();
          window.scrollTo(0, 0);
        }),
    );
  }

  /* ---------- page « Comprendre l'indice » ---------- */
  function eq(sc, ov, lv) {
    const ia = Math.round(iaOf(sc));
    return `<span class="bigeq">Indice renforcé ${ov}</span> <span class="tag lv L${lv.n}">${lv.label}</span><p class="sub" style="margin:6px 0 0">Moyenne simple des six notes : ${ia}. L'écart de ${ia - ov} point${ia - ov > 1 ? "s" : ""} vient du déséquilibre entre les notes : l'indice renforcé baisse quand une note est très basse.</p>`;
  }
  function fakeRec(CALC) {
    const sc = CALC.map((d, i) => score(i, d));
    const ov = ovrOf(sc);
    return {
      sc,
      ov,
      lv: lvOf(ov),
      rec: {
        ovr: ov,
        lv: lvOf(ov),
        pop: 450,
        nom: "دوار مثال",
        ci: 0,
        sc,
        est: false,
        weak: sc.indexOf(Math.min(...sc)),
      },
    };
  }
  function viewComprendre() {
    const tw = wsum();
    const f = fakeRec(CALC);
    const ex = [99, 99, 99, 10, 99, 99],
      exW = 1 / 6;
    const exIA = Math.round(ex.reduce((a, s) => a + s * exW, 0)),
      exIR = Math.round(
        Math.exp(ex.reduce((a, s) => a + exW * Math.log(s), 0)),
      );
    const nest = R.filter((r) => r.est);
    const vars = [
      [
        "Indice renforcé",
        "Moyenne géométrique pondérée des six notes. C'est l'indice affiché. Une note très basse tire l'indice vers le bas.",
      ],
      [
        "Privations",
        "Nombre de services dont la note est sous " +
          SEUIL_PRIV +
          ". Un douar est « multi-privé » quand ses privations pèsent au moins un tiers du total (méthode d'Alkire et Foster).",
      ],
      [
        "Déséquilibre",
        "Écart-type des six notes. Il distingue un douar moyennement servi partout d'un douar très bien servi sauf sur un point.",
      ],
      [
        "Profil",
        "Groupe de douars aux notes semblables, trouvé par classification automatique (k-moyennes). Il indique le type de besoin.",
      ],
      [
        "Contexte local",
        "Écart entre l'indice du douar et celui des autres douars de sa fraction. Il repère les zones entières en difficulté.",
      ],
      [
        "Priorité",
        "Score de 0 à 100 : 45 % sévérité, 25 % cumul de privations, 30 % rang de population. Il classe les douars du plus au moins prioritaire.",
      ],
      [
        "Fiabilité",
        "Mesure la confiance dans l'indice : douar mesuré ou estimé, et stabilité du niveau quand on modifie un peu les poids (2 000 tirages).",
      ],
      [
        "Taille des ménages",
        "Habitants divisés par ménages. Un contrôle de qualité : une valeur très éloignée des autres signale une erreur possible.",
      ],
    ];
    return `<div class="sec"><h2>Comprendre l'indice</h2><p>Quatre minutes pour tout comprendre. Déplacez les curseurs : la carte d'exemple se met à jour comme celle d'un vrai douar.</p></div>
  <div class="panel"><h2>1. Essayez : mesure, note, indice</h2><div class="calc"><div style="justify-self:center" id="calc-card">${card(f.rec)}</div>
  <div id="calc-rows">${STATS.map(
    (
      s,
      i,
    ) => `<div class="crow"><label for="c${i}">${s.long}</label><input type="range" id="c${i}" min="0" max="${s.max}" step="${s.max > 10 ? 0.5 : 0.1}" value="${CALC[i]}" data-c="${i}">
   <div class="out"><span id="cs${i}">${f.sc[i]}</span><small id="cd${i}">${km(CALC[i])}</small></div>
   <div class="sc"><i id="ci${i}" style="left:${(CALC[i] / s.max) * 100}%"></i><u style="left:${(s.good / s.max) * 100}%">99 à ${f1(s.good)} km</u><u style="left:${(s.bad / s.max) * 100}%">5 à ${f1(s.bad)} km</u></div></div>`,
  ).join("")}
  <div style="margin-top:14px" id="calc-eq">${eq(f.sc, f.ov, f.lv)}</div></div></div></div>
  <div class="panel"><h2>2. Comment lire une carte</h2><p>Le grand chiffre est l'indice global. Les six notes dessous disent où le douar est bien ou mal servi. La couleur résume l'urgence. Un indice bas ne veut pas dire que les habitants sont moins capables : il veut dire que les services sont loin.</p>
  <div class="lg" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">${LV.map((l) => `<div class="lgi L${l.n}"><div class="n">${l.n === 1 ? "0" : LV[l.n - 2].max} à ${l.max > 100 ? 99 : l.max - 1}</div><b>${l.label}</b><span>${l.what}. ${["Envoyer une équipe en premier.", "À programmer dans les prochains mois.", "Suivre, aider si les moyens le permettent.", "Ne pas envoyer d'aide sur ces critères."][l.n - 1]}</span></div>`).join("")}</div>
  <p style="margin-top:12px">Les seuils entre niveaux (${META.cuts.join(", ")}) ne sont pas choisis au hasard : ils viennent d'un algorithme (ruptures naturelles de Jenks) qui coupe la liste des indices là où les douars se ressemblent le moins.</p></div>
  <div class="panel"><h2>3. Pourquoi ces notes ?</h2><p>Chaque note part d'une distance. Entre la « bonne » distance et la « mauvaise », la note baisse en ligne droite de 99 à 5. La « mauvaise » distance correspond environ au 5 % de douars les plus éloignés de la province pour ce service. La « bonne » distance est celle d'un service pratiquement accessible à pied. Faire varier ces seuils de 20 % change à peine le classement (corrélation supérieure à 0,99).</p>
  <div class="tw" style="margin-top:12px"><table style="min-width:520px"><thead><tr><th>Service</th><th class="c">Note 99 jusqu'à</th><th class="c">Note 5 à partir de</th><th class="c">Poids experts</th></tr></thead><tbody>${STATS.map((s) => `<tr style="cursor:default"><td><b>${s.long}</b></td><td class="c num">${km(s.good)}</td><td class="c num">${km(s.bad)}</td><td class="c num">${s.w} %</td></tr>`).join("")}</tbody></table></div></div>
  <div class="panel"><h2>4. Pourquoi une moyenne géométrique ?</h2><p>Avec une moyenne simple, une très bonne route peut cacher l'absence de santé. Exemple : un douar a la note 99 partout sauf 10 en santé. Sa moyenne simple est ${exIA}, ce qui paraît correct. Sa moyenne géométrique est ${exIR} : elle reconnaît que le manque de santé ne se compense pas. C'est cette valeur qui est utilisée.</p></div>
  <div class="panel"><h2>5. Les variables calculées pour chaque douar</h2><p>En plus de l'indice, chaque fiche affiche des variables qui donnent une vue plus complète du douar.</p>
  <div class="gl">${vars.map((v) => `<div><b>${v[0]}</b>${v[1]}</div>`).join("")}</div></div>
  <div class="panel"><h2>6. Donnez plus de poids à votre mission</h2><p>Une ONG de santé peut augmenter le poids de la santé, une association scolaire celui des écoles. Les poids « objectifs » sont calculés automatiquement par la méthode CRITIC : ils donnent moins de poids aux notes qui répètent la même information (la santé et le collège sont souvent au même endroit). L'indice, la carte et les recommandations se recalculent aussitôt.</p>
  <div class="apick" style="margin:6px 0 14px"><button id="wp-expert">Poids experts</button><button id="wp-critic">Poids objectifs (CRITIC)</button><button id="wp-egaux">Poids égaux</button></div>
  <div class="wgrid">${STATS.map((s, i) => `<label for="w${i}"><b>${s.name}</b></label><input type="range" id="w${i}" min="0" max="60" step="0.5" value="${W[i]}" data-w="${i}"><span class="num" id="wv${i}">${Math.round((W[i] / tw) * 100)} %</span>`).join("")}</div></div>
  <div class="panel"><h2>7. Impact et priorité</h2><p>L'impact est le nombre d'habitants multiplié par le déficit d'indice (100 moins l'indice). La priorité va plus loin : elle combine la sévérité du déficit (45 %), le cumul de privations (25 %) et le rang de population du douar (30 %). Elle donne un rang de 1 à ${R.length} : utilisez-la pour choisir entre deux douars de même niveau.</p></div>
  <div class="panel"><h2>8. Que vaut l'indice quand les données manquent ?</h2><p>Pour ${nest.length} douars (${nf.format(nest.reduce((a, r) => a + r.pop, 0))} habitants) les distances manquent. Elles sont estimées avec la médiane des douars voisins (la fraction, sinon la commune) et l'indice est marqué « estimé » avec un intervalle de valeurs probables. La fiabilité de chaque douar tient compte de cette incertitude.</p></div>
  <div class="panel"><h2>Ce que l'indice ne mesure pas</h2><ul>
  <li>L'eau potable, l'électricité, les revenus et la nutrition ne sont pas dans les fichiers fournis. Un douar bien noté peut quand même avoir ces besoins.</li>
  <li>Les distances sont des moyennes par douar. Un douar éclaté ou dispersé a des écarts internes importants.</li>
  <li>Positions sur la carte : ${R.filter((r) => r.exact).length} douars ont un point issu d'OpenStreetMap, trouvé par le nom du douar. Les ${R.filter((r) => !r.exact).length} autres sont placés de façon approximative dans leur commune (cercles creux). Ne vous fiez pas à ces points pour naviguer.</li>
  <li>Les données de logement du RGPH n'existent que par commune, elles ne sont pas utilisées.</li></ul></div>
  <div class="panel"><h2>Petit lexique</h2><div class="gl"><div><b>Douar</b>Village rural, unité de base du recensement.</div><div><b>Fraction</b>Groupe de douars, subdivision d'une commune.</div><div><b>Commune</b>Collectivité rurale (27 dans la province).</div><div><b>Habitat groupé, éclaté, dispersé</b>Maisons regroupées, en plusieurs noyaux, ou éparpillées.</div><div><b>Indice estimé</b>Calculé avec les distances des douars voisins faute de mesure.</div><div><b>Multi-privé</b>Douar qui cumule plusieurs services lointains.</div></div></div>
  <div class="panel"><h2>Sources</h2><p>chefchaouen_population.csv (RGPH 2024 : population, ménages, distances), douars_rgph2024.csv (noms français des communes), villages.csv, ecoles.csv et fichiers de relief et d'hydrographie (OpenStreetMap et sources publiques) pour la carte. Le détail de tous les algorithmes est dans docs/methodologie_indexation.pdf.</p></div>`;
  }
  function bindCalc() {
    const upd = () => {
      const f = fakeRec(CALC);
      f.sc.forEach((s, j) => {
        $("#cs" + j).textContent = s;
        $("#cd" + j).textContent = km(CALC[j]);
        $("#ci" + j).style.left = (CALC[j] / STATS[j].max) * 100 + "%";
      });
      $("#calc-card").innerHTML = card(f.rec);
      $("#calc-eq").innerHTML = eq(f.sc, f.ov, f.lv);
    };
    $$("input[data-c]").forEach(
      (inp) =>
        (inp.oninput = () => {
          CALC[+inp.dataset.c] = +inp.value;
          upd();
        }),
    );
    const setW = (v) => {
      W = v.slice();
      compute();
      render();
    };
    $$("input[data-w]").forEach(
      (i) =>
        (i.oninput = () => {
          W[+i.dataset.w] = +i.value;
          compute();
          const tot = wsum();
          W.forEach((w, j) => {
            $("#wv" + j).textContent = Math.round((w / tot) * 100) + " %";
          });
          upd();
        }),
    );
    $("#wp-expert").onclick = () => setW(W0);
    $("#wp-critic").onclick = () => setW(META.weights.critic);
    $("#wp-egaux").onclick = () => setW(META.weights.egaux);
  }

  /* =====================================================================
     page « Interventions » : relier ceux qui aident aux douars qui en ont besoin
     Stockage : 1) SQLite (database/ruralink.db) via server/server.js  /api/interventions
                2) repli : ce navigateur (localStorage), si le serveur ou la base sont arrêtés
     Types, statuts et transitions : voir database/schema.sql et server/db.js
     ===================================================================== */
  const ITYPES = [
    { c: "panier_alimentaire", t: "Paniers alimentaires", u: "panier" },
    {
      c: "couvertures_chauffage",
      t: "Couvertures / bois / chauffage",
      u: "kit",
    },
    { c: "eau_potable", t: "Distribution d'eau potable", u: "litre" },
    {
      c: "caravane_medicale",
      t: "Caravane médicale / soins",
      u: "consultation",
    },
    { c: "medicaments", t: "Médicaments", u: "boîte" },
    {
      c: "fournitures_scolaires",
      t: "Fournitures / soutien scolaire",
      u: "kit",
    },
    { c: "transport_evacuation", t: "Transport / évacuation", u: "personne" },
    {
      c: "desenclavement_route",
      t: "Désenclavement / réparation de piste",
      u: "km",
    },
    { c: "vetements", t: "Vêtements", u: "kit" },
    { c: "aide_financiere", t: "Aide financière", u: "MAD" },
  ];
  const ITYPE = Object.fromEntries(ITYPES.map((x) => [x.c, x]));
  // aide conseillée selon le point faible du douar (ordre de STATS : santé, primaire, collège, lycée, route, piste)
  const ITYPE_WEAK = [
    "caravane_medicale",
    "fournitures_scolaires",
    "transport_evacuation",
    "transport_evacuation",
    "desenclavement_route",
    "desenclavement_route",
  ];
  const ISTAT = {
    planifiee: { t: "Planifiée" },
    en_cours: { t: "En cours" },
    realisee: { t: "Réalisée" },
    annulee: { t: "Annulée" },
  };
  const ITRANS = {
    planifiee: ["en_cours", "realisee", "annulee"],
    en_cours: ["realisee", "annulee"],
    realisee: [],
    annulee: [],
  };
  const ORG_TYPES = [
    ["association", "Association"],
    ["benevole", "Bénévole"],
    ["donateur", "Donateur"],
    ["equipe_terrain", "Équipe de terrain"],
    ["entreprise", "Entreprise"],
    ["autorite_locale", "Autorité locale"],
  ];
  const IV = {
    list: [],
    src: "local",
    ready: false,
    f: { st: "", com: "", ty: "", q: "" },
    dem: [], // besoins déclarés par les habitants (app.demande_aide)
    dmOpen: null, // besoin dont le formulaire « retirer » est ouvert
    pre: null, // douar pré-rempli dans le formulaire (+ besoin auquel on répond)
    open: null, // { id, mode: "fin" | "annul" } : formulaire de clôture ouvert
  };
  const IV_KEY = "ruralink.interventions.v1";
  const ivActive = (x) => x.statut === "planifiee" || x.statut === "en_cours";

  /* ----- stockage ----- */
  function ivLocalLoad() {
    try {
      const a = JSON.parse(localStorage.getItem(IV_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function ivLocalSave() {
    try {
      localStorage.setItem(IV_KEY, JSON.stringify(IV.list));
    } catch (e) {
      console.warn("RURALINK : interventions non sauvegardées", e);
    }
  }
  const ivUid = () =>
    window.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : "iv-" +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2, 8);
  function ivFetch(p, opt = {}) {
    const c = new AbortController(),
      t = setTimeout(() => c.abort(), 6000);
    const headers = { "Content-Type": "application/json" };
    if (AUTH.token) headers.Authorization = "Bearer " + AUTH.token;
    return fetch(API_BASE + p, {
      ...opt,
      signal: c.signal,
      headers,
    })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (r.status === 401 && AUTH.token) {
          // session expirée ou fermée ailleurs : retour à l'écran de connexion
          authOublier();
          AUTH.msg = "Votre session a expiré. Reconnectez-vous.";
          setTimeout(render, 0);
        }
        if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
        return j;
      })
      .finally(() => clearTimeout(t));
  }
  function ivInit() {
    IV.err = "";
    if (!AUTH.compte) {
      IV.list = [];
      IV.dem = IV.src === "local" ? dmLocalLoad() : [];
      IV.ready = true;
      return Promise.resolve();
    }
    IV.ready = false;
    const mes = ivFetch("/api/demandes/miennes")
      .then((j) => (AUTH.mes = Array.isArray(j.demandes) ? j.demandes : []))
      .catch(() => (AUTH.mes = []));
    if (estBenef()) {
      IV.list = [];
      IV.dem = [];
      return mes.finally(() => (IV.ready = true));
    }
    return Promise.all([
      ivFetch("/api/interventions"),
      ivFetch("/api/demandes"),
      mes,
    ])
      .then(([j, d]) => {
        IV.list = Array.isArray(j.interventions) ? j.interventions : [];
        IV.dem = Array.isArray(d.demandes) ? d.demandes : [];
      })
      .catch((e) => {
        IV.list = [];
        IV.dem = [];
        IV.err = e.message;
        console.warn("RURALINK : interventions indisponibles", e.message);
      })
      .finally(() => {
        IV.ready = true;
      });
  }
  async function ivCreate(o) {
    if (IV.src === "api") {
      const j = await ivFetch("/api/interventions", {
        method: "POST",
        body: JSON.stringify(o),
      });
      IV.list.unshift(j.intervention);
      if (o.demande) await dmRefresh();
      return j.intervention;
    }
    const now = new Date().toISOString();
    if (o.demande) dmLocalStatut(o.demande, "en_cours");
    const x = {
      ...o,
      id: ivUid(),
      statut: "planifiee",
      cree_le: now,
      maj_le: now,
      hist: [{ de: null, vers: "planifiee", le: now }],
    };
    IV.list.unshift(x);
    ivLocalSave();
    return x;
  }
  async function ivSetStatut(id, vers, extra = {}) {
    const i = IV.list.findIndex((x) => x.id === id);
    if (i < 0) throw new Error("Intervention introuvable.");
    const x = IV.list[i];
    if (!(ITRANS[x.statut] || []).includes(vers))
      throw new Error(
        `Passage de « ${ISTAT[x.statut].t} » à « ${ISTAT[vers].t} » impossible.`,
      );
    if (vers === "annulee" && !String(extra.motif || "").trim())
      throw new Error("Indiquez le motif de l'annulation.");
    if (IV.src === "api") {
      const j = await ivFetch(
        "/api/interventions/" + encodeURIComponent(id) + "/statut",
        { method: "PATCH", body: JSON.stringify({ statut: vers, ...extra }) },
      );
      IV.list[i] = j.intervention;
      if (x.demande) await dmRefresh();
      return j.intervention;
    }
    // même logique que les triggers de app.intervention (sql/04_app_operationnel.sql)
    const now = new Date().toISOString();
    if (vers === "en_cours" && !x.debut) x.debut = now;
    if (vers === "realisee") {
      x.debut = x.debut || now;
      x.fin = now;
    }
    if (extra.nb_benef !== undefined && extra.nb_benef !== "")
      x.nb_benef = +extra.nb_benef;
    if (extra.quantite !== undefined && extra.quantite !== "")
      x.quantite = +extra.quantite;
    if (extra.note && String(extra.note).trim())
      x.notes = (x.notes ? x.notes + "\n" : "") + String(extra.note).trim();
    if (vers === "annulee") x.motif = String(extra.motif).trim();
    x.hist = [...(x.hist || []), { de: x.statut, vers, le: now }];
    x.statut = vers;
    x.maj_le = now;
    ivLocalSave();
    // même propagation que le trigger app.trg_intervention_propagation
    if (x.demande) {
      if (vers === "realisee") dmLocalStatut(x.demande, "satisfaite");
      else if (vers === "annulee" && !IV.list.some((y) => y.demande === x.demande && ivActive(y)))
        dmLocalStatut(x.demande, "ouverte");
    }
    return x;
  }

  /* ----- besoins déclarés (côté des personnes qui ont besoin d'aide) ----- */
  const DM_KEY = "ruralink.demandes.v1";
  const DECL = [
    ["habitant", "Habitant du douar"],
    ["chef_douar", "Chef de douar / moqaddem"],
    ["association_locale", "Association locale"],
    ["enseignant_sante", "Enseignant ou agent de santé"],
    ["autorite_locale", "Autorité locale"],
  ];
  const DSTAT = {
    ouverte: { t: "En attente d'un aidant" },
    en_relation: { t: "Aidant trouvé" },
    en_cours: { t: "Pris en charge" },
    satisfaite: { t: "Satisfait" },
    annulee: { t: "Retiré" },
  };
  const URG = ["", "Faible", "Modérée", "Importante", "Urgente", "Vitale"];
  const dmAttente = (d) => d.statut === "ouverte" || d.statut === "en_relation";
  function dmLocalLoad() {
    try {
      const a = JSON.parse(localStorage.getItem(DM_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function dmLocalSave() {
    try {
      localStorage.setItem(DM_KEY, JSON.stringify(IV.dem));
    } catch (e) {
      console.warn("RURALINK : besoins non sauvegardés", e);
    }
  }
  function dmLocalStatut(id, vers, motif) {
    const d = IV.dem.find((x) => x.id === id);
    if (!d || d.statut === vers) return;
    const now = new Date().toISOString();
    d.hist = [...(d.hist || []), { de: d.statut, vers, le: now }];
    d.statut = vers;
    d.maj_le = now;
    if (vers === "satisfaite") d.satisfaite_le = now;
    if (motif) d.motif = motif;
    dmLocalSave();
  }
  async function dmRefresh() {
    if (IV.src !== "api") return;
    try {
      const j = await ivFetch("/api/demandes");
      if (Array.isArray(j.demandes)) IV.dem = j.demandes;
    } catch (e) {}
  }
  async function dmCreate(o) {
    if (IV.src === "api") {
      const j = await ivFetch("/api/demandes", {
        method: "POST",
        body: JSON.stringify(o),
      });
      if (!estBenef()) IV.dem.unshift(j.demande);
      AUTH.mes.unshift(j.demande);
      return j.demande;
    }
    const now = new Date().toISOString();
    const d = {
      ...o,
      id: ivUid(),
      statut: "ouverte",
      cree_le: now,
      maj_le: now,
      hist: [{ de: null, vers: "ouverte", le: now }],
    };
    IV.dem.unshift(d);
    dmLocalSave();
    return d;
  }
  async function dmRetirer(id, motif) {
    const d = IV.dem.find((x) => x.id === id) || AUTH.mes.find((x) => x.id === id);
    if (!d) throw new Error("Besoin introuvable.");
    if (!dmAttente(d))
      throw new Error("Ce besoin est déjà pris en charge : annulez d'abord l'intervention.");
    if (!String(motif || "").trim()) throw new Error("Indiquez pourquoi le besoin est retiré.");
    if (IV.src === "api") {
      const j = await ivFetch("/api/demandes/" + encodeURIComponent(id) + "/retirer", {
        method: "PATCH",
        body: JSON.stringify({ motif }),
      });
      const i1 = IV.dem.indexOf(d),
        i2 = AUTH.mes.findIndex((x) => x.id === id);
      if (i1 >= 0) IV.dem[i1] = j.demande;
      if (i2 >= 0) AUTH.mes[i2] = { ...AUTH.mes[i2], ...j.demande };
      return j.demande;
    }
    dmLocalStatut(id, "annulee", String(motif).trim());
    return d;
  }

  /* ----- calculs ----- */
  // état d'un douar : "actif" (planifiée / en cours) prime sur "fait" (réalisée)
  function ivEtatParDouar() {
    const m = new Map();
    IV.list.forEach((x) => {
      if (ivActive(x)) m.set(x.douar, "actif");
      else if (x.statut === "realisee" && !m.has(x.douar))
        m.set(x.douar, "fait");
    });
    IV.dem.forEach((d) => {
      if (dmAttente(d) && m.get(d.douar) !== "actif") m.set(d.douar, "besoin");
    });
    return m;
  }
  function ivStats() {
    const by = { planifiee: 0, en_cours: 0, realisee: 0, annulee: 0 };
    let benef = 0,
      cout = 0;
    const cov = new Set();
    IV.list.forEach((x) => {
      by[x.statut] = (by[x.statut] || 0) + 1;
      if (x.statut === "realisee") benef += +x.nb_benef || 0;
      if (x.statut !== "annulee") {
        cov.add(x.douar);
        cout += +x.cout || 0;
      }
    });
    const critSans = R.filter((r) => r.lv.id === "crit" && !cov.has(r.id));
    const attente = IV.dem.filter(dmAttente);
    return { by, benef, cout, cov, critSans, attente };
  }
  const fdate = (s) => {
    if (!s) return "—";
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T12:00:00" : s);
    return isNaN(d)
      ? "—"
      : d.toLocaleDateString("fr-FR", {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
  };
  const douarLabel = (r) => `${r.nom} — ${comName(r)} (${r.id})`;
  const douarFromInput = (v) => {
    const m = String(v).match(/(\d{13})\)?\s*$/);
    return m ? RI.get(m[1]) : null;
  };

  /* ----- liens avec la fiche, la carte et le panneau latéral ----- */
  function ivDouarSection(r) {
    const a = IV.list.filter((x) => x.douar === r.id);
    const dm = IV.dem.filter((d) => d.douar === r.id && (dmAttente(d) || d.statut === "en_cours"));
    const dmHTML = dm.length
      ? `<section><h3>Besoins déclarés par les habitants</h3><ul class="recs">${dm.map((d) => `<li class="rec"><div class="rh"><span class="urg u${d.urgence}">${URG[d.urgence]}</span><b>${esc(ITYPE[d.type]?.t || d.type)}</b><span class="sub">${DSTAT[d.statut].t}</span></div>${d.description ? `<p>${esc(d.description)}</p>` : ""}<div class="who">${d.nb_pers ? nf.format(d.nb_pers) + " personnes · " : ""}déclaré le ${fdate(d.cree_le)}</div></li>`).join("")}</ul></section>`
      : "";
    const rows = a
      .map(
        (x) =>
          `<li class="rec"><div class="rh"><span class="ivst st-${x.statut}">${ISTAT[x.statut].t}</span><b>${esc(x.titre || ITYPE[x.type]?.t || x.type)}</b></div><p>${esc(ITYPE[x.type]?.t || x.type)} · ${esc(x.org || "aidant non précisé")} · prévue le ${fdate(x.date_planifiee)}${x.statut === "realisee" && x.nb_benef ? ` · ${nf.format(x.nb_benef)} bénéficiaires` : ""}</p></li>`,
      )
      .join("");
    if (!AUTH.compte)
      return `<section><h3>Interventions sur ce douar</h3><p class="sub" style="margin:0 0 10px">Les interventions sont visibles dans l'espace aidants. Aide conseillée d'après le point faible : <b>${ITYPE[ITYPE_WEAK[r.weak]].t.toLowerCase()}</b>.</p><button class="btn sm pri" id="iv-plan" style="margin-top:8px">Se connecter pour planifier</button></section>`;
    return `<section><h3>Interventions sur ce douar</h3>${a.length ? `<ul class="recs">${rows}</ul>` : `<p class="sub" style="margin:0 0 10px">Aucune intervention enregistrée. Aide conseillée d'après le point faible : <b>${ITYPE[ITYPE_WEAK[r.weak]].t.toLowerCase()}</b>.</p>`}<button class="btn sm pri" id="iv-plan" style="margin-top:8px">Planifier une intervention ici</button></section>${dmHTML}`;
  }
  function ivSideLine(r) {
    const a = IV.list.filter((x) => x.douar === r.id);
    const act = a.filter(ivActive).length,
      ok = a.filter((x) => x.statut === "realisee").length;
    if (!AUTH.compte)
      return `<button class="btn" id="side-plan">Planifier une intervention</button><div class="pnote" style="margin-top:6px">Interventions visibles dans l'espace aidants.</div>`;
    const nd = IV.dem.filter((d) => d.douar === r.id && dmAttente(d)).length;
    const txt = nd
      ? `${nd} besoin${nd > 1 ? "s" : ""} déclaré${nd > 1 ? "s" : ""} en attente d'un aidant`
      : act
      ? `${act} intervention${act > 1 ? "s" : ""} en préparation ou en cours`
      : ok
        ? `${ok} intervention${ok > 1 ? "s" : ""} réalisée${ok > 1 ? "s" : ""}`
        : "Aucune intervention pour l'instant";
    return `<button class="btn" id="side-plan">Planifier une intervention</button><div class="pnote" style="margin-top:6px">${txt}.</div>`;
  }
  function ivPlanifier(id) {
    const r = RI.get(id);
    IV.pre = r ? { douar: r.id, type: ITYPE_WEAK[r.weak] } : null;
    go("interventions");
    setTimeout(() => {
      const f = $("#iv-form");
      if (f) {
        f.scrollIntoView({ behavior: "smooth", block: "start" });
        const o = $("#iv-org");
        if (o) o.focus({ preventScroll: true });
      }
    }, 60);
  }

  /* ----- vue ----- */
  function ivKpiHTML() {
    const s = ivStats();
    return `<div><b class="num">${nf.format(s.by.planifiee)}</b><span>planifiées</span></div>
  <div><b class="num">${nf.format(s.by.en_cours)}</b><span>en cours</span></div>
  <div><b class="num">${nf.format(s.by.realisee)}</b><span>réalisées · ${nf.format(s.benef)} bénéficiaires</span></div>
  <div class="hot"><b class="num">${nf.format(s.attente.length)}</b><span>besoins déclarés en attente</span></div>
  <div class="hot"><b class="num">${nf.format(s.critSans.length)}</b><span>douars critiques sans intervention</span></div>`;
  }
  function ivTodoHTML() {
    const st = ivEtatParDouar();
    const a = R.filter(
      (r) =>
        (!st.has(r.id) || st.get(r.id) === "besoin") &&
        (IV.f.com === "" || r.ci === +IV.f.com),
    )
      .sort((x, y) => x.prank - y.prank)
      .slice(0, 8);
    if (!a.length)
      return '<div class="empty">Tous les douars de cette sélection ont déjà une intervention.</div>';
    return `<ol class="ivtodo">${a
      .map(
        (r) =>
          `<li><span class="L${r.lv.n}"><span class="ovr">${r.ovr}</span></span><div><button class="lnk ar" data-open="${r.id}">${esc(r.nom)}</button><div class="sub">${esc(comName(r))} · ${nf.format(r.pop)} hab. · priorité n°${r.prank} · point faible : ${STATS[r.weak].name.toLowerCase()}</div></div><button class="btn sm" data-plan="${r.id}">Planifier</button></li>`,
      )
      .join("")}</ol>`;
  }
  function ivFiltered() {
    const q = norm(IV.f.q);
    return IV.list.filter((x) => {
      const r = RI.get(x.douar);
      if (
        IV.f.st === "actives" ? !ivActive(x) : IV.f.st && x.statut !== IV.f.st
      )
        return false;
      if (IV.f.ty && x.type !== IV.f.ty) return false;
      if (IV.f.com !== "" && (!r || r.ci !== +IV.f.com)) return false;
      if (
        q &&
        !(
          norm(x.titre || "").includes(q) ||
          norm(x.org || "").includes(q) ||
          (r && (norm(r.nom).includes(q) || norm(comName(r)).includes(q)))
        )
      )
        return false;
      return true;
    });
  }
  function ivCardHTML(x) {
    const r = RI.get(x.douar);
    const ty = ITYPE[x.type] || { t: x.type, u: "" };
    const unite = x.unite || ty.u;
    const nxt = ITRANS[x.statut] || [];
    const op = IV.open && IV.open.id === x.id ? IV.open.mode : "";
    const kv = (t, v) => `<div><dt>${t}</dt><dd>${v}</dd></div>`;
    const ot = ORG_TYPES.find((o) => o[0] === x.org_type);
    return `<article class="ivcard s-${x.statut}" data-iv="${esc(x.id)}">
  <div class="ivh"><span class="ivst st-${x.statut}">${ISTAT[x.statut].t}</span><span class="sub">${esc(ty.t)}</span></div>
  <h3>${esc(x.titre || ty.t)}</h3>
  ${x.demande ? `<div><span class="tag">En réponse à un besoin déclaré</span></div>` : ""}
  ${r ? `<button class="ivd" data-open="${r.id}"><span class="L${r.lv.n}"><span class="ovr" style="min-width:38px;height:26px;font-size:16px">${r.ovr}</span></span><span><span class="ar">${esc(r.nom)}</span><span class="sub"> · ${esc(comName(r))}</span></span></button>` : `<div class="sub">Douar ${esc(x.douar)}</div>`}
  <dl class="ivkv">
   ${kv("Qui aide", esc(x.org || "—") + (ot ? ` <span class="sub">(${ot[1].toLowerCase()})</span>` : ""))}
   ${kv("Prévue le", fdate(x.date_planifiee))}
   ${x.debut ? kv("Débutée", fdate(x.debut)) : ""}
   ${x.fin ? kv("Terminée", fdate(x.fin)) : ""}
   ${kv(x.statut === "realisee" ? "Bénéficiaires" : "Personnes visées", x.nb_benef ? nf.format(x.nb_benef) : "—")}
   ${x.quantite ? kv(x.statut === "realisee" ? "Livré" : "Quantité", `${nf.format(x.quantite)} ${esc(unite)}`) : ""}
   ${x.cout ? kv("Coût estimé", nf.format(x.cout) + " MAD") : ""}
  </dl>
  ${x.notes ? `<p class="ivnotes">${esc(x.notes)}</p>` : ""}
  ${x.statut === "annulee" && x.motif ? `<div class="note">Motif : ${esc(x.motif)}</div>` : ""}
  ${
    nxt.length
      ? `<div class="ivbtns">${nxt.includes("en_cours") ? `<button class="btn sm" data-act="en_cours">Démarrer</button>` : ""}<button class="btn sm pri" data-act="fin">Marquer réalisée</button><button class="btn sm" data-act="annul">Annuler</button></div>`
      : ""
  }
  ${
    op === "fin"
      ? `<div class="ivclose"><b>Clôturer l'intervention</b><label>Bénéficiaires réellement atteints<input type="number" min="0" id="c-nb" value="${x.nb_benef || ""}"></label><label>Quantité livrée (${esc(unite)})<input type="number" min="0" step="any" id="c-qte" value="${x.quantite || ""}"></label><label>Compte rendu (facultatif)<textarea id="c-note" rows="2" maxlength="1000" placeholder="Ce qui a été fait, difficultés, besoins restants"></textarea></label><div class="ivbtns"><button class="btn sm pri" data-ok="realisee">Confirmer</button><button class="btn sm" data-ok="">Fermer</button></div></div>`
      : op === "annul"
        ? `<div class="ivclose"><b>Annuler l'intervention</b><label>Motif (obligatoire)<input id="c-motif" maxlength="300" placeholder="ex. piste coupée par la neige"></label><div class="ivbtns"><button class="btn sm pri" data-ok="annulee">Confirmer l'annulation</button><button class="btn sm" data-ok="">Fermer</button></div></div>`
        : ""
  }
  ${x.hist && x.hist.length ? `<details class="ivhist"><summary>Historique</summary><ul>${x.hist.map((h) => `<li>${fdate(h.le)} : ${h.de ? ISTAT[h.de].t + " → " : ""}${ISTAT[h.vers] ? ISTAT[h.vers].t : esc(h.vers)}</li>`).join("")}</ul></details>` : ""}
  <div class="ivmsg sub" role="status"></div>
</article>`;
  }
  function ivListHTML() {
    const a = ivFiltered();
    return `<div class="bar"><span><b class="num">${nf.format(a.length)}</b> intervention${a.length > 1 ? "s" : ""}</span></div>
  ${a.length ? `<div class="ivgrid">${a.map(ivCardHTML).join("")}</div>` : IV.list.length ? `<div class="empty">Aucune intervention ne correspond à ces filtres.</div>` : ""}`;
  }
  const optHTML = (arr, sel) =>
    arr
      .map(
        ([v, t]) =>
          `<option value="${v}"${v === sel ? " selected" : ""}>${esc(t)}</option>`,
      )
      .join("");
  const douarList = () =>
    `<datalist id="iv-dl">${R.map((r) => `<option value="${esc(douarLabel(r))}"></option>`).join("")}</datalist>`;

  /* ----- page « Besoin d'aide » : ouverte à tous, sans compte ----- */
  function viewBesoin() {
    const opt = optHTML;
    const c = AUTH.compte;
    const monDouar = c.douar && RI.get(c.douar);
    return `<div class="ivuser"><span>Connecté(e) : <b>${esc(c.prenom)} ${esc(c.nom)}</b> <span class="sub">· ${esc(c.profil_libelle || "")}${monDouar ? " · " + esc(monDouar.nom) : ""}</span></span><button class="btn sm" id="bs-out" type="button">Se déconnecter</button></div>
  <section class="hero2" style="padding-bottom:0;padding-top:28px"><span class="pillk">Besoin d'aide</span><h1>Dites-nous ce qui manque.</h1>
  <p class="lead">Déclarez un besoin pour votre douar. Les aidants inscrits le voient et peuvent le prendre en charge. Vous suivez ensuite son avancement dans « Mes besoins ».</p></section>
  <div class="flow flow3"><div><i>1</i><b>Vous déclarez</b><span>Le douar, ce qui manque, l'urgence.</span></div>
  <div><i>2</i><b>Un aidant le prend en charge</b><span>Une association ou un bénévole planifie une intervention.</span></div>
  <div><i>3</i><b>L'aide arrive</b><span>L'intervention est suivie jusqu'à ce que le besoin soit satisfait.</span></div></div>
  ${douarList()}
  <div class="panel dmpanel"><h2>Déclarer un besoin</h2>
    <form class="ivform" id="dm-form" autocomplete="off" novalidate>
     <label class="full">Douar<input id="dm-douar" list="iv-dl" placeholder="Nom du douar (arabe), commune ou code" value="${monDouar ? esc(douarLabel(monDouar)) : ""}"></label>
     <div class="full" id="dm-dinfo">${dmDouarInfo(monDouar)}</div>
     <label>De quoi avez-vous besoin ?<select id="dm-type">${opt(
       ITYPES.map((x) => [x.c, x.t]),
       "panier_alimentaire",
     )}</select></label>
     <label>Urgence<select id="dm-urg">${opt(
       [5, 4, 3, 2, 1].map((n) => [String(n), URG[n] + (n === 5 ? " (danger pour la vie)" : "")]),
       "3",
     )}</select></label>
     <label>Personnes concernées<input type="number" min="1" id="dm-nb" placeholder="ex. 40"></label>
     ${estBenef() ? "" : `<label>Qui déclare ?<select id="dm-decl">${opt(DECL, "habitant")}</select></label>`}
     <label class="full">Description<textarea id="dm-desc" rows="3" maxlength="600" placeholder="Ce qui manque, depuis quand, comment accéder au douar"></textarea></label>
     <p class="full sub" style="margin:0">Le besoin est visible par les aidants inscrits, mais pas vos coordonnées. N'écrivez ni nom, ni numéro de téléphone, ni information médicale sur une personne.</p>
     <div class="full ivbtns"><button class="btn pri" type="submit">Déclarer le besoin</button><span class="sub" id="dm-msg" role="status"></span></div>
    </form></div>
  <div class="panel dmpanel"><h2>Mes besoins</h2><div id="mes-list">${mesHTML()}</div></div>
  <p class="sub" style="text-align:center;margin-top:18px">En cas de danger immédiat, appelez le 150 (ambulance, pompiers) ou le 19 (police).</p>`;
  }

  const MES_STAT = {
    ouverte: "En attente d'un aidant",
    en_relation: "Aidant trouvé",
    en_cours: "Pris en charge",
    satisfaite: "Aide reçue",
    annulee: "Retiré",
  };
  function mesHTML() {
    if (!AUTH.mes.length)
      return '<p class="sub" style="margin:0">Vous n\'avez encore déclaré aucun besoin.</p>';
    return `<ol class="ivtodo">${AUTH.mes
      .map((d) => {
        const r = RI.get(d.douar);
        const att = d.statut === "ouverte" || d.statut === "en_relation";
        return `<li class="dmi" data-mes="${esc(d.id)}"><span class="ivst st-${d.statut === "satisfaite" ? "realisee" : d.statut === "en_cours" ? "en_cours" : d.statut === "annulee" ? "annulee" : "planifiee"}">${MES_STAT[d.statut] || d.statut}</span><div><b>${esc(ITYPE[d.type]?.t || d.type)}</b><div class="sub">${r ? esc(r.nom) + " · " : ""}urgence ${URG[d.urgence].toLowerCase()} · déclaré le ${fdate(d.cree_le)}</div>${d.aidant && d.statut !== "annulee" ? `<div class="sub">Pris en charge par <b>${esc(d.aidant)}</b>${d.date_prevue ? `, prévu le ${fdate(d.date_prevue)}` : ""}</div>` : ""}${d.statut === "annulee" && d.motif ? `<div class="sub">Motif : ${esc(d.motif)}</div>` : ""}<div class="ivmsg sub" role="status"></div></div>
        <div class="dmb">${att ? `<button class="lnk sub" data-mesx="${esc(d.id)}" type="button">Retirer</button>` : ""}</div></li>`;
      })
      .join("")}</ol>`;
  }
  function bindMes() {
    const o = $("#bs-out");
    if (o) o.onclick = () => authDeconnexion();
    $$("#mes-list [data-mesx]").forEach(
      (b) =>
        (b.onclick = () => {
          const li = b.closest("[data-mes]");
          const motif = "Retiré par la personne qui l'a déclaré";
          dmRetirer(b.dataset.mesx, motif).then(
            () => ($("#mes-list").innerHTML = mesHTML(), bindMes()),
            (e) => ($(".ivmsg", li).textContent = e.message),
          );
        }),
    );
  }
  // listes à jour : à chaque ouverture de la page, puis toutes les minutes
  let majEnCours = false;
  async function actualiser() {
    if (!AUTH.compte || majEnCours || !IV.ready) return;
    if (S.tab !== "besoin" && S.tab !== "interventions") return;
    majEnCours = true;
    try {
      const j = await ivFetch("/api/demandes/miennes");
      AUTH.mes = Array.isArray(j.demandes) ? j.demandes : AUTH.mes;
      if (!estBenef()) {
        const [a, d] = await Promise.all([ivFetch("/api/interventions"), ivFetch("/api/demandes")]);
        if (Array.isArray(a.interventions)) IV.list = a.interventions;
        if (Array.isArray(d.demandes)) IV.dem = d.demandes;
      }
    } catch (e) {
    } finally {
      majEnCours = false;
    }
    const ml = $("#mes-list");
    if (ml) {
      ml.innerHTML = mesHTML();
      bindMes();
    }
    // la carte de clôture ouverte n'est pas écrasée pendant la saisie
    if ($("#iv-list") && !IV.open && !IV.dmOpen) ivRefresh();
  }
  setInterval(() => {
    if (document.visibilityState === "visible") actualiser();
  }, 60000);

  function viewReserve() {
    return `<section class="hero2" style="padding-bottom:0"><span class="pillk">Espace aidants</span><h1>Interventions</h1>
  <p class="lead">Cet espace est réservé aux aidants. Votre compte (${esc(AUTH.compte.profil_libelle || "")}) sert à déclarer des besoins et à suivre leur prise en charge.</p>
  <div class="cta"><button class="btn pri" id="rs-besoin" type="button">Aller à « Besoin d'aide »</button><button class="btn" id="rs-out" type="button">Se déconnecter</button></div></section>`;
  }

  /* ----- page « Interventions » : réservée aux aidants connectés ----- */
  function viewInterventions() {
    if (!IV.ready)
      return '<div class="empty">Chargement des interventions…</div>';
    const pre = IV.pre && RI.get(IV.pre.douar);
    const ptype = (IV.pre && IV.pre.type) || "panier_alimentaire";
    const opt = optHTML;
    const today = new Date().toISOString().slice(0, 10);
    const c = AUTH.compte;
    const orgt = { etudiant: "benevole", benevole: "benevole", association: "association", donateur: "donateur", sante: "equipe_terrain", enseignant: "benevole", autorite_locale: "autorite_locale", entreprise: "entreprise" }[c.profil] || "benevole";
    return `<div class="ivuser"><span>Connecté(e) : <b>${esc(c.prenom)} ${esc(c.nom)}</b> <span class="sub">· ${esc(c.profil_libelle || "")}</span></span><button class="btn sm" id="auth-out" type="button">Se déconnecter</button></div>
  <section class="hero2" style="padding-bottom:0;padding-top:28px"><span class="pillk">Espace aidants</span><h1>Interventions</h1>
  <p class="lead">Prenez en charge les besoins déclarés, planifiez vos interventions et suivez-les jusqu'au bout.</p>
  <div class="kpirow ivkpi" id="iv-kpi">${ivKpiHTML()}</div></section>
  ${IV.err ? `<div class="note" style="margin-top:12px">Chargement impossible : ${esc(IV.err)}</div>` : ""}
  ${douarList()}
  <div class="ivtop">
   <div class="ivcol">
    <div class="panel" style="margin:0"><h2>Besoins en attente d'un aidant</h2><p class="sub" style="margin-top:-4px">Déclarés dans la page « Besoin d'aide », du plus urgent au moins urgent.</p><div id="dm-list">${dmListHTML()}</div></div>
    <div class="panel" style="margin:0"><h2>À couvrir en priorité</h2><p class="sub" style="margin-top:-4px">Les douars les plus prioritaires d'après l'indice, encore sans intervention.</p><div id="iv-todo">${ivTodoHTML()}</div></div>
   </div>
   <div class="panel" style="margin:0"><h2>Planifier une intervention</h2>
    <form class="ivform" id="iv-form" autocomplete="off" novalidate>
     <div class="full" id="iv-dmlink">${ivDmLinkHTML()}</div>
     <label class="full">Douar<input id="iv-douar" list="iv-dl" placeholder="Nom du douar (arabe), commune ou code" value="${pre ? esc(douarLabel(pre)) : ""}"></label>
     <div class="full" id="iv-dinfo">${ivDouarInfo(pre)}</div>
     <label>Type d'aide<select id="iv-type">${opt(
       ITYPES.map((x) => [x.c, x.t]),
       ptype,
     )}</select></label>
     <label>Date prévue<input type="date" id="iv-date" min="${today}" value="${today}"></label>
     <label class="full">Titre (facultatif)<input id="iv-titre" maxlength="120" placeholder="ex. Caravane médicale de printemps"></label>
     <label>Qui intervient ?<input id="iv-org" maxlength="80" value="${esc(c.nom_affiche || "")}" placeholder="Nom de l'association ou pseudo"></label>
     <label>Type d'aidant<select id="iv-orgt">${opt(ORG_TYPES, orgt)}</select></label>
     <label>Personnes visées<input type="number" min="1" id="iv-nb" placeholder="${pre ? pre.pop : ""}" value="${IV.pre && IV.pre.nb ? IV.pre.nb : ""}"></label>
     <label>Quantité prévue<input type="number" min="0" step="any" id="iv-qte" placeholder="en ${esc(ITYPE[ptype].u)}"></label>
     <label>Coût estimé (MAD)<input type="number" min="0" step="any" id="iv-cout"></label>
     <label class="full">Notes<textarea id="iv-notes" rows="2" maxlength="1000" placeholder="Accès, matériel, contact sur place (sans numéro de téléphone)"></textarea></label>
     <div class="full ivbtns"><button class="btn pri" type="submit">Planifier l'intervention</button><span class="sub" id="iv-msg" role="status"></span></div>
    </form></div>
  </div>
  <div class="sec"><h2>Suivi des interventions</h2><p>Faites avancer chaque intervention : planifiée, en cours, réalisée. Une intervention réalisée ou annulée est définitive.</p></div>
  <div class="filters">
   <label>Rechercher<input id="iv-q" type="search" placeholder="Douar, commune, aidant, titre" value="${esc(IV.f.q)}"></label>
   <label>Statut<select id="iv-fst"><option value="">Tous</option>${opt([["actives", "Actives (planifiées + en cours)"], ...Object.entries(ISTAT).map(([k, v]) => [k, v.t])], IV.f.st)}</select></label>
   <label>Commune<select id="iv-fcom"><option value="">Toutes</option>${COM.map((c, i) => `<option value="${i}"${String(IV.f.com) === String(i) ? " selected" : ""}>${esc(c.fr)}</option>`).join("")}</select></label>
   <label>Type d'aide<select id="iv-fty"><option value="">Tous</option>${opt(
     ITYPES.map((x) => [x.c, x.t]),
     IV.f.ty,
   )}</select></label>
  </div>
  <div id="iv-list">${ivListHTML()}</div>`;
  }
  function ivDmLinkHTML() {
    const d = IV.pre && IV.pre.demande && IV.dem.find((x) => x.id === IV.pre.demande);
    if (!d) return "";
    return `<div class="note">Réponse au besoin déclaré le ${fdate(d.cree_le)} : <b>${esc(ITYPE[d.type]?.t || d.type).toLowerCase()}</b>, urgence ${URG[d.urgence].toLowerCase()}${d.nb_pers ? `, ${nf.format(d.nb_pers)} personnes` : ""}. <button class="lnk sub" type="button" id="iv-dmunlink">Ne pas lier</button></div>`;
  }
  function dmListHTML() {
    const a = IV.dem
      .filter((d) => dmAttente(d) && (IV.f.com === "" || (RI.get(d.douar) || {}).ci === +IV.f.com))
      .sort((x, y) => y.urgence - x.urgence || String(x.cree_le).localeCompare(String(y.cree_le)));
    if (!a.length)
      return '<div class="empty" style="padding:24px 8px">Aucun besoin en attente.</div>';
    return `<ol class="ivtodo">${a
      .map((d) => {
        const r = RI.get(d.douar);
        const dc = DECL.find((x) => x[0] === d.declarant);
        const op = IV.dmOpen === d.id;
        return `<li class="dmi" data-dm="${esc(d.id)}"><span class="urg u${d.urgence}">${URG[d.urgence]}</span><div>${r ? `<button class="lnk ar" data-open="${r.id}">${esc(r.nom)}</button>` : esc(d.douar)}<div class="sub">${r ? esc(comName(r)) + " · " : ""}${esc(ITYPE[d.type]?.t || d.type)}${d.nb_pers ? ` · ${nf.format(d.nb_pers)} pers.` : ""} · ${dc ? dc[1].toLowerCase() : "déclarant"} · ${fdate(d.cree_le)}</div>${d.description ? `<p class="ivnotes">${esc(d.description)}</p>` : ""}
        ${op ? `<div class="ivclose" style="margin-top:8px"><label>Pourquoi retirer ce besoin ?<input class="dm-motif" maxlength="300" placeholder="ex. doublon, besoin déjà couvert"></label><div class="ivbtns"><button class="btn sm pri" data-dmok="1">Retirer</button><button class="btn sm" data-dmok="">Fermer</button></div></div>` : ""}<div class="ivmsg sub" role="status"></div></div>
        <div class="dmb"><button class="btn sm pri" data-take="${esc(d.id)}">Prendre en charge</button>${op ? "" : `<button class="lnk sub" data-dmx="${esc(d.id)}">Retirer</button>`}</div></li>`;
      })
      .join("")}</ol>`;
  }
  function dmDouarInfo(r) {
    if (!r) return '<p class="sub" style="margin:0">Choisissez le douar concerné.</p>';
    const d = IV.dem.filter((x) => x.douar === r.id && (dmAttente(x) || x.statut === "en_cours"));
    const act = IV.list.filter((x) => x.douar === r.id && ivActive(x));
    return `<div class="ivdinfo"><span class="tag">${esc(comName(r))}</span><span class="tag">${nf.format(r.pop)} habitants</span></div>${d.length ? `<div class="note" style="margin-top:8px">Déjà ${d.length} besoin${d.length > 1 ? "s" : ""} déclaré${d.length > 1 ? "s" : ""} pour ce douar (${d.map((x) => esc(ITYPE[x.type]?.t || x.type).toLowerCase() + " : " + DSTAT[x.statut].t.toLowerCase()).join(" ; ")}). Évitez de déclarer deux fois le même besoin.</div>` : ""}${act.length ? `<div class="sub" style="margin-top:6px">${act.length} intervention${act.length > 1 ? "s" : ""} déjà prévue${act.length > 1 ? "s" : ""} ou en cours ici.</div>` : ""}`;
  }
  function ivPrendre(id) {
    const d = IV.dem.find((x) => x.id === id);
    const r = d && RI.get(d.douar);
    if (!r) return;
    IV.pre = { douar: r.id, type: d.type, demande: d.id, nb: d.nb_pers || null };
    render();
    setTimeout(() => {
      const f = $("#iv-form");
      if (f) {
        f.scrollIntoView({ behavior: "smooth", block: "start" });
        const o = $("#iv-org");
        if (o) o.focus({ preventScroll: true });
      }
    }, 60);
  }
  function ivDouarInfo(r) {
    if (!r)
      return '<p class="sub" style="margin:0">Choisissez un douar dans la liste qui s\'affiche en tapant.</p>';
    const a = IV.list.filter((x) => x.douar === r.id && ivActive(x));
    return `<div class="ivdinfo"><span class="tag lv L${r.lv.n}">${r.lv.label} · indice ${r.ovr}</span><span class="tag">${nf.format(r.pop)} habitants</span><span class="tag">Priorité n°${r.prank}</span><span class="tag">Point faible : ${STATS[r.weak].name.toLowerCase()}</span></div>${a.length ? `<div class="note" style="margin-top:8px">Déjà ${a.length} intervention${a.length > 1 ? "s" : ""} prévue${a.length > 1 ? "s" : ""} ou en cours ici (${a.map((x) => esc(x.org || "?") + " : " + esc(ITYPE[x.type]?.t || x.type).toLowerCase()).join(" ; ")}). Coordonnez-vous pour éviter les doublons.</div>` : ""}`;
  }
  function ivRefresh() {
    const k = $("#iv-kpi"),
      t = $("#iv-todo"),
      l = $("#iv-list");
    if (k) k.innerHTML = ivKpiHTML();
    if (t) t.innerHTML = ivTodoHTML();
    if (l) l.innerHTML = ivListHTML();
    const dl = $("#dm-list");
    if (dl) dl.innerHTML = dmListHTML();
    bindIvList();
    bindDmList();
    publishState(null);
  }
  function bindIvList() {
    $$("#iv-todo [data-plan]").forEach(
      (b) => (b.onclick = () => ivPlanifier(b.dataset.plan)),
    );
    $$("#iv-todo [data-open], #iv-list [data-open]").forEach(
      (b) => (b.onclick = () => openDetail(b.dataset.open)),
    );
    const csv = $("#iv-csv");
    if (csv) csv.onclick = ivExport;
    $$("#iv-list .ivcard").forEach((card) => {
      const id = card.dataset.iv;
      const msg = (t) => ($(".ivmsg", card).textContent = t);
      const run = (vers, extra) =>
        ivSetStatut(id, vers, extra).then(
          () => {
            IV.open = null;
            ivRefresh();
            if (M.cv) draw();
          },
          (e) => msg(e.message),
        );
      $$("[data-act]", card).forEach(
        (b) =>
          (b.onclick = () => {
            const a = b.dataset.act;
            if (a === "en_cours") return run("en_cours");
            IV.open = { id, mode: a };
            ivRefresh();
            const f = $(`.ivcard[data-iv="${CSS.escape(id)}"] .ivclose input`);
            if (f) f.focus();
          }),
      );
      $$("[data-ok]", card).forEach(
        (b) =>
          (b.onclick = () => {
            const v = b.dataset.ok;
            if (!v) {
              IV.open = null;
              return ivRefresh();
            }
            if (v === "realisee")
              run("realisee", {
                nb_benef: $("#c-nb", card).value,
                quantite: $("#c-qte", card).value,
                note: $("#c-note", card).value,
              });
            else run("annulee", { motif: $("#c-motif", card).value });
          }),
      );
    });
  }
  function bindDmList() {
    $$("#dm-list [data-open]").forEach((b) => (b.onclick = () => openDetail(b.dataset.open)));
    $$("#dm-list [data-take]").forEach((b) => (b.onclick = () => ivPrendre(b.dataset.take)));
    $$("#dm-list [data-dmx]").forEach(
      (b) =>
        (b.onclick = () => {
          IV.dmOpen = b.dataset.dmx;
          ivRefresh();
          const i = $(`#dm-list [data-dm="${CSS.escape(b.dataset.dmx)}"] .dm-motif`);
          if (i) i.focus();
        }),
    );
    $$("#dm-list [data-dmok]").forEach(
      (b) =>
        (b.onclick = () => {
          const li = b.closest("[data-dm]");
          if (!b.dataset.dmok) {
            IV.dmOpen = null;
            return ivRefresh();
          }
          dmRetirer(li.dataset.dm, $(".dm-motif", li).value).then(
            () => {
              IV.dmOpen = null;
              ivRefresh();
            },
            (e) => ($(".ivmsg", li).textContent = e.message),
          );
        }),
    );
  }
  function bindDeclarer() {
    const di = $("#dm-douar");
    const onD = () => {
      $("#dm-dinfo").innerHTML = dmDouarInfo(douarFromInput(di.value));
    };
    di.oninput = onD;
    di.onchange = onD;
    $("#dm-form").onsubmit = (e) => {
      e.preventDefault();
      const m = $("#dm-msg");
      const r = douarFromInput(di.value);
      if (!r) {
        m.textContent = "Choisissez un douar dans la liste.";
        return di.focus();
      }
      const nb = $("#dm-nb").value;
      const o = {
        douar: r.id,
        type: $("#dm-type").value,
        urgence: +$("#dm-urg").value,
        nb_pers: nb === "" ? null : Math.max(1, Math.round(+nb)),
        declarant: $("#dm-decl") ? $("#dm-decl").value : null,
        description: $("#dm-desc").value.trim() || null,
      };
      const btn = $("#dm-form button[type=submit]");
      btn.disabled = true;
      m.textContent = "Enregistrement…";
      dmCreate(o).then(
        () => {
          btn.disabled = false;
          $("#dm-form").reset();
          di.value = "";
          onD();
          m.textContent = `Merci. Le besoin pour ${r.nom} est enregistré : les aidants inscrits le voient maintenant.`;
          const ml = $("#mes-list");
          if (ml) {
            ml.innerHTML = mesHTML();
            bindMes();
          }
          const mon = AUTH.compte && AUTH.compte.douar && RI.get(AUTH.compte.douar);
          if (mon) {
            di.value = douarLabel(mon);
            onD();
          }
        },
        (err) => {
          btn.disabled = false;
          m.textContent = "Erreur : " + err.message;
        },
      );
    };
  }
  function bindInterventions() {
    $("#auth-out").onclick = () => authDeconnexion();
    bindDmList();
    const ul = () => {
      const u = $("#iv-dmunlink");
      if (u)
        u.onclick = () => {
          if (IV.pre) IV.pre.demande = null;
          $("#iv-dmlink").innerHTML = "";
        };
    };
    ul();
    const di = $("#iv-douar"),
      ty = $("#iv-type");
    const onDouar = () => {
      const r = douarFromInput(di.value);
      $("#iv-dinfo").innerHTML = ivDouarInfo(r);
      if (r) {
        $("#iv-nb").placeholder = r.pop;
        if (!IV.pre || IV.pre.douar !== r.id) {
          ty.value = ITYPE_WEAK[r.weak];
          ty.onchange();
        }
        const garde = IV.pre && IV.pre.douar === r.id ? IV.pre : {};
        IV.pre = { ...garde, douar: r.id, type: ty.value };
      } else if (IV.pre && IV.pre.demande) {
        IV.pre.demande = null;
        $("#iv-dmlink").innerHTML = "";
      }
    };
    di.oninput = onDouar;
    di.onchange = onDouar;
    ty.onchange = () => {
      $("#iv-qte").placeholder = "en " + ITYPE[ty.value].u;
    };
    $("#iv-form").onsubmit = (e) => {
      e.preventDefault();
      const m = $("#iv-msg");
      const r = douarFromInput(di.value);
      const org = $("#iv-org").value.trim();
      if (!r) {
        m.textContent = "Choisissez un douar dans la liste.";
        return di.focus();
      }
      if (!org) {
        m.textContent = "Indiquez qui intervient.";
        return $("#iv-org").focus();
      }
      const num = (id) => {
        const v = $(id).value;
        return v === "" ? null : Math.max(0, +v);
      };
      const o = {
        douar: r.id,
        type: ty.value,
        titre: $("#iv-titre").value.trim() || `${ITYPE[ty.value].t} · ${r.nom}`,
        org,
        org_type: $("#iv-orgt").value,
        date_planifiee: $("#iv-date").value || null,
        nb_benef: num("#iv-nb"),
        quantite: num("#iv-qte"),
        unite: ITYPE[ty.value].u,
        cout: num("#iv-cout"),
        notes: $("#iv-notes").value.trim() || null,
        demande:
          IV.pre && IV.pre.demande && IV.pre.douar === r.id ? IV.pre.demande : null,
      };
      const btn = $("#iv-form button[type=submit]");
      btn.disabled = true;
      m.textContent = "Enregistrement…";
      ivCreate(o).then(
        () => {
          btn.disabled = false;
          IV.pre = null;
          $("#iv-dmlink").innerHTML = "";
          $("#iv-form").reset();
          di.value = ""; // reset() remettrait le douar pré-rempli
          $("#iv-nb").placeholder = "";
          $("#iv-date").value = new Date().toISOString().slice(0, 10);
          $("#iv-dinfo").innerHTML = ivDouarInfo(null);
          ty.onchange();
          m.textContent = o.demande
            ? `Intervention planifiée sur ${r.nom} : le besoin déclaré est marqué « pris en charge ».`
            : `Intervention planifiée sur ${r.nom}.`;
          IV.f.st = "";
          $("#iv-fst").value = "";
          ivRefresh();
        },
        (err) => {
          btn.disabled = false;
          m.textContent = "Erreur : " + err.message;
        },
      );
    };
    const fm = { "iv-fst": "st", "iv-fcom": "com", "iv-fty": "ty" };
    Object.entries(fm).forEach(([id, k]) => {
      $("#" + id).onchange = (e) => {
        IV.f[k] = e.target.value;
        ivRefresh();
      };
    });
    $("#iv-q").oninput = (e) => {
      IV.f.q = e.target.value;
      const l = $("#iv-list");
      l.innerHTML = ivListHTML();
      bindIvList();
    };
    bindIvList();
  }
  function ivExport() {
    const cell = (v) => {
      const s = v == null ? "" : String(v);
      return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = [
      "id",
      "code_douar",
      "douar",
      "commune",
      "niveau",
      "type",
      "titre",
      "statut",
      "aidant",
      "type_aidant",
      "date_planifiee",
      "debut",
      "fin",
      "beneficiaires",
      "quantite",
      "unite",
      "cout_mad",
      "notes",
      "motif_annulation",
    ];
    const rows = ivFiltered().map((x) => {
      const r = RI.get(x.douar);
      return [
        x.id,
        x.douar,
        r ? r.nom : "",
        r ? comName(r) : "",
        r ? r.lv.label : "",
        ITYPE[x.type] ? ITYPE[x.type].t : x.type,
        x.titre,
        ISTAT[x.statut].t,
        x.org,
        x.org_type,
        x.date_planifiee,
        x.debut,
        x.fin,
        x.nb_benef,
        x.quantite,
        x.unite,
        x.cout,
        x.notes,
        x.motif,
      ]
        .map(cell)
        .join(";");
    });
    // BOM UTF-8 + « ; » : s'ouvre correctement dans Excel en français (noms arabes compris)
    const blob = new Blob(["﻿" + [head.join(";"), ...rows].join("\r\n")], {
      type: "text/csv;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ruralink_interventions_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 500);
  }

  /* =====================================================================
     comptes des aidants : connexion, inscription, vérification du mail,
     mot de passe oublié (serveur : server/auth.js, base : database/schema.sql)
     « Se souvenir de moi » : jeton gardé dans ce navigateur (localStorage, 30 jours).
     Sinon : jeton gardé seulement jusqu'à la fermeture de l'onglet (sessionStorage).
     ===================================================================== */
  const AUTH = {
    token: null,
    compte: null,
    dispo: false, // le serveur et la base gèrent les comptes
    mail: false, // envoi de mails configuré (SMTP)
    profils: null,
    profilsBenef: null,
    type: "aidant", // type du compte créé : aidant | beneficiaire
    mes: [], // « Mes besoins » (compte connecté)
    vue: "connexion", // connexion | inscription | code | oubli | reinit
    email: "",
    rester: false,
    msg: "",
    ok: "",
  };
  const AUTH_KEY = "ruralink.session";
  const PROFILS_BENEF_DEF = {
    habitant: ["Habitant(e) du douar"],
    chef_douar: ["Chef de douar / moqaddem"],
    association_locale: ["Association locale"],
    enseignant_sante: ["Enseignant(e) ou agent de santé"],
    autorite_locale: ["Autorité locale"],
  };
  const estBenef = () => AUTH.compte && AUTH.compte.role === "beneficiaire";
  const PROFILS_DEF = {
    etudiant: ["Étudiant(e)"],
    benevole: ["Bénévole"],
    association: ["Membre d'une association"],
    donateur: ["Donateur"],
    sante: ["Professionnel(le) de santé"],
    enseignant: ["Enseignant(e)"],
    autorite_locale: ["Autorité locale"],
    entreprise: ["Entreprise"],
    autre: ["Autre"],
  };
  function authLire() {
    try {
      return localStorage.getItem(AUTH_KEY) || sessionStorage.getItem(AUTH_KEY) || null;
    } catch (e) {
      return null;
    }
  }
  function authGarder(jeton, rester) {
    try {
      localStorage.removeItem(AUTH_KEY);
      sessionStorage.removeItem(AUTH_KEY);
      (rester ? localStorage : sessionStorage).setItem(AUTH_KEY, jeton);
    } catch (e) {}
  }
  function authOublier() {
    AUTH.token = null;
    AUTH.compte = null;
    AUTH.mes = [];
    IV.list = [];
    IV.dem = IV.src === "local" ? dmLocalLoad() : [];
    try {
      localStorage.removeItem(AUTH_KEY);
      sessionStorage.removeItem(AUTH_KEY);
    } catch (e) {}
  }
  function authPost(chemin, corps) {
    const c = new AbortController(),
      t = setTimeout(() => c.abort(), 15000);
    return fetch(API_BASE + chemin, {
      method: "POST",
      signal: c.signal,
      headers: {
        "Content-Type": "application/json",
        ...(AUTH.token ? { Authorization: "Bearer " + AUTH.token } : {}),
      },
      body: JSON.stringify(corps || {}),
    })
      .then(async (r) => ({ status: r.status, j: await r.json().catch(() => ({})) }))
      .catch(() => ({
        status: 0,
        j: { error: "Serveur injoignable. Vérifiez votre connexion." },
      }))
      .finally(() => clearTimeout(t));
  }
  // au chargement : le serveur gère-t-il les comptes ? une session est-elle gardée ?
  async function authInit() {
    try {
      const c = new AbortController(),
        t = setTimeout(() => c.abort(), 60000); // laisse le temps au serveur Render de se réveiller
      const r = await fetch(API_BASE + "/api/auth/etat", { signal: c.signal }).finally(() => clearTimeout(t));
      const j = r.ok ? await r.json() : {};
      AUTH.dispo = !!j.comptes;
      AUTH.mail = !!j.mail;
      AUTH.profils = j.profils || null;
      AUTH.profilsBenef = j.profils_benef || null;
    } catch (e) {
      AUTH.dispo = false;
    }
    IV.src = AUTH.dispo ? "api" : "local";
    const jeton = authLire();
    if (!AUTH.dispo || !jeton) return;
    AUTH.token = jeton;
    try {
      const j = await ivFetch("/api/auth/moi");
      AUTH.compte = j.compte;
    } catch (e) {
      authOublier();
      AUTH.msg = "";
    }
  }
  function authConnecte(j, rester) {
    AUTH.token = j.jeton;
    AUTH.compte = j.compte;
    AUTH.msg = "";
    AUTH.ok = "";
    authGarder(j.jeton, rester);
    IV.ready = false;
    render();
    ivInit().then(() => {
      if (S.tab === "interventions" || S.tab === "besoin") render();
      publishState(null);
    });
  }
  async function authDeconnexion() {
    await authPost("/api/auth/deconnexion");
    authOublier();
    AUTH.vue = "connexion";
    AUTH.rester = false; // ordinateur partagé : on ne garde pas ce choix
    AUTH.msg = "";
    AUTH.ok = "Vous êtes déconnecté(e).";
    menu(false);
    render();
  }

  function viewAuth(cible) {
    if (AUTH.cible !== cible) {
      // en arrivant d'une autre page : type de compte proposé selon la page
      AUTH.cible = cible;
      AUTH.type = cible === "besoin" ? "beneficiaire" : "aidant";
    }
    if (!AUTH.pret) return '<div class="empty">Chargement…</div>';
    const benef = AUTH.type === "beneficiaire";
    const P = benef ? AUTH.profilsBenef || PROFILS_BENEF_DEF : AUTH.profils || PROFILS_DEF;
    const v = AUTH.vue;
    const msg = `<p class="auth-msg${AUTH.ok ? " ok" : ""}" id="auth-msg" role="status">${esc(AUTH.msg || AUTH.ok || "")}</p>`;
    const mdpChamp = (id, lab, ac) =>
      `<label class="full">${lab}<span class="pw"><input type="password" id="${id}" autocomplete="${ac}" minlength="8" maxlength="128" required><button type="button" class="pw-voir" data-pw="${id}" aria-label="Afficher le mot de passe">Afficher</button></span></label>`;
    const rester = `<label class="full chk"><input type="checkbox" id="a-rester"${AUTH.rester ? " checked" : ""}> Se souvenir de moi sur cet appareil (30 jours)</label>`;
    const devCode = !AUTH.mail
      ? `<p class="full sub" style="margin:0">Mode développement : aucun serveur de mail n'est configuré, le code s'affiche dans la console du serveur (fenêtre où tourne <code>npm start</code>).</p>`
      : "";
    let corps;
    if (!AUTH.dispo)
      corps = `<h2>Comptes indisponibles</h2><p>La connexion nécessite le serveur RURALINK. Lancez-le (double-clic sur <code>start.bat</code>, ou <code>npm start</code> dans le dossier du projet), puis ouvrez <code>http://localhost:3000</code>.</p>`;
    else if (v === "inscription")
      corps = `<h2>Créer un compte</h2>
      <div class="seg" role="group" aria-label="Type de compte"><button type="button" data-type="beneficiaire" aria-pressed="${benef}">J'ai besoin d'aide</button><button type="button" data-type="aidant" aria-pressed="${!benef}">J'apporte de l'aide</button></div>
      <p class="sub" style="margin:10px 0 14px">${benef ? "Pour déclarer les besoins de votre douar et suivre leur prise en charge." : "Pour les associations, bénévoles, étudiants, donateurs et professionnels qui interviennent sur le terrain."}</p>
      <form class="ivform" id="auth-form" novalidate autocomplete="on">
       <label>Prénom<input id="a-prenom" autocomplete="given-name" maxlength="60" required></label>
       <label>Nom<input id="a-nom" autocomplete="family-name" maxlength="60" required></label>
       <label class="full">Adresse mail<input type="email" id="a-email" autocomplete="email" maxlength="254" value="${esc(AUTH.email)}" required></label>
       <label>Téléphone<input type="tel" id="a-tel" autocomplete="tel" placeholder="06 12 34 56 78" maxlength="20" required></label>
       <label>Profil<select id="a-profil" required><option value="">Choisir…</option>${Object.entries(P).map(([k, x]) => `<option value="${k}">${esc(x[0])}</option>`).join("")}</select></label>
       ${benef ? `<label class="full">Votre douar<input id="a-douar" list="iv-dl" placeholder="Nom du douar (arabe), commune ou code" required></label>${douarList()}` : ""}
       <label class="full">Adresse${benef ? " ou lieu-dit" : ""}<input id="a-adresse" autocomplete="street-address" maxlength="200" placeholder="${benef ? "Lieu-dit, quartier, commune" : "Rue, quartier, ville"}" required></label>
       ${benef ? "" : `<label class="full">Organisation (facultatif)<input id="a-org" autocomplete="organization" maxlength="80" placeholder="Nom de votre association, école, entreprise…"></label>`}
       ${mdpChamp("a-mdp", "Mot de passe (8 caractères minimum, avec une lettre et un chiffre)", "new-password")}
       ${mdpChamp("a-mdp2", "Confirmer le mot de passe", "new-password")}
       ${rester}
       <label class="full chk"><input type="checkbox" id="a-consent" required> J'accepte que RURALINK conserve mes coordonnées (téléphone, mail, adresse) pour coordonner l'aide. Elles ne sont visibles que par les coordinateurs, jamais par les ${benef ? "aidants" : "autres utilisateurs"}, et ne sont jamais publiées (loi 09-08).</label>
       <div class="full ivbtns"><button class="btn pri" type="submit">Créer mon compte</button></div>
       ${msg}
      </form>
      <p class="auth-alt">Déjà inscrit(e) ? <button class="lnk" data-vue="connexion" type="button">Se connecter</button></p>`;
    else if (v === "code")
      corps = `<h2>Vérifiez votre adresse mail</h2><p class="sub">Si l'adresse <b>${esc(AUTH.email)}</b> peut être utilisée, un code à 6 chiffres vient d'y être envoyé. Il est valable 15 minutes. Pensez à regarder dans les courriers indésirables.</p>
      <form class="ivform" id="auth-form" novalidate>
       <label class="full">Code reçu par mail<input id="a-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" required></label>
       ${rester}${devCode}
       <div class="full ivbtns"><button class="btn pri" type="submit">Valider</button><button class="btn" type="button" id="a-renvoyer">Renvoyer un code</button></div>
       ${msg}
      </form>
      <p class="auth-alt"><button class="lnk" data-vue="connexion" type="button">Retour à la connexion</button></p>`;
    else if (v === "oubli")
      corps = `<h2>Mot de passe oublié</h2><p class="sub">Indiquez l'adresse mail de votre compte : vous recevrez un code pour choisir un nouveau mot de passe.</p>
      <form class="ivform" id="auth-form" novalidate>
       <label class="full">Adresse mail<input type="email" id="a-email" autocomplete="email" maxlength="254" value="${esc(AUTH.email)}" required></label>
       <div class="full ivbtns"><button class="btn pri" type="submit">Recevoir un code</button></div>
       ${msg}
      </form>
      <p class="auth-alt"><button class="lnk" data-vue="connexion" type="button">Retour à la connexion</button></p>`;
    else if (v === "reinit")
      corps = `<h2>Nouveau mot de passe</h2><p class="sub">Si un compte existe pour <b>${esc(AUTH.email)}</b>, un code à 6 chiffres vient d'y être envoyé (valable 15 minutes).</p>
      <form class="ivform" id="auth-form" novalidate>
       <label class="full">Code reçu par mail<input id="a-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" required></label>
       ${mdpChamp("a-mdp", "Nouveau mot de passe (8 caractères minimum, avec une lettre et un chiffre)", "new-password")}
       ${mdpChamp("a-mdp2", "Confirmer le mot de passe", "new-password")}
       ${rester}${devCode}
       <div class="full ivbtns"><button class="btn pri" type="submit">Changer le mot de passe</button></div>
       ${msg}
      </form>
      <p class="auth-alt"><button class="lnk" data-vue="oubli" type="button">Renvoyer un code</button> · <button class="lnk" data-vue="connexion" type="button">Retour à la connexion</button></p>`;
    else
      corps = `<h2>Se connecter</h2>
      <form class="ivform" id="auth-form" novalidate autocomplete="on">
       <label class="full">Adresse mail<input type="email" id="a-email" autocomplete="username" maxlength="254" value="${esc(AUTH.email)}" required></label>
       ${mdpChamp("a-mdp", "Mot de passe", "current-password")}
       ${rester}
       <div class="full ivbtns"><button class="btn pri" type="submit">Se connecter</button><button class="lnk sub" data-vue="oubli" type="button">Mot de passe oublié ?</button></div>
       ${msg}
      </form>
      <p class="auth-alt">Pas encore de compte ? <button class="lnk" data-vue="inscription" type="button">Créer un compte</button></p>`;
    const hero =
      cible === "besoin"
        ? `<span class="pillk">Besoin d'aide</span><h1>Dites-nous ce qui manque.</h1>
  <p class="lead">Connectez-vous ou créez un compte pour déclarer un besoin et suivre sa prise en charge. Vos coordonnées ne sont jamais montrées aux aidants.</p>`
        : `<span class="pillk">Espace aidants</span><h1>Interventions</h1>
  <p class="lead">Cet espace est réservé aux aidants inscrits : associations, bénévoles, étudiants, donateurs, professionnels. Connectez-vous pour voir les besoins déclarés et planifier vos interventions.</p>`;
    const autre =
      cible === "besoin"
        ? `Vous voulez aider ? <button class="lnk" id="a-autre" type="button">Aller à l'espace aidants</button>.`
        : `Vous avez besoin d'aide ? <button class="lnk" id="a-autre" type="button">Aller à « Besoin d'aide »</button>.`;
    return `<section class="hero2" style="padding-bottom:0">${hero}</section>
  <div class="panel authbox">${corps}</div>
  <p class="sub" style="text-align:center;margin-top:14px">${autre}</p>`;
  }

  function bindAuth() {
    if (!AUTH.pret) return; // écran « Chargement… » : rien à brancher
    const msg = (t, ok) => {
      const m = $("#auth-msg");
      if (m) {
        m.textContent = t;
        m.classList.toggle("ok", !!ok);
      }
    };
    const val = (id) => ($("#" + id) ? $("#" + id).value : "");
    const coche = (id) => !!($("#" + id) && $("#" + id).checked);
    const changer = (v) => {
      AUTH.vue = v;
      AUTH.msg = "";
      AUTH.ok = "";
      render();
      const f = $("#auth-form input");
      if (f) f.focus();
    };
    $$("[data-vue]").forEach((b) => (b.onclick = () => changer(b.dataset.vue)));
    const ab = $("#a-autre");
    if (ab) ab.onclick = () => go(AUTH.cible === "besoin" ? "interventions" : "besoin");
    $$("[data-type]").forEach(
      (b) =>
        (b.onclick = () => {
          AUTH.type = b.dataset.type;
          AUTH.msg = "";
          render();
        }),
    );
    $$("[data-pw]").forEach(
      (b) =>
        (b.onclick = () => {
          const i = $("#" + b.dataset.pw);
          const voir = i.type === "password";
          i.type = voir ? "text" : "password";
          b.textContent = voir ? "Masquer" : "Afficher";
          b.setAttribute("aria-label", voir ? "Masquer le mot de passe" : "Afficher le mot de passe");
        }),
    );
    const f = $("#auth-form");
    if (!f) return;
    const occupe = (on) => $$("#auth-form button").forEach((b) => (b.disabled = on));
    const renv = $("#a-renvoyer");
    if (renv)
      renv.onclick = async () => {
        occupe(true);
        await authPost("/api/auth/renvoyer-code", { email: AUTH.email });
        occupe(false);
        msg("Si un code peut être envoyé, il arrive dans quelques instants (un par minute au plus).", true);
      };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = AUTH.vue;
      AUTH.rester = coche("a-rester");
      if (v === "connexion") {
        AUTH.email = val("a-email").trim();
        if (!AUTH.email || !val("a-mdp")) return msg("Indiquez votre mail et votre mot de passe.");
        occupe(true);
        msg("Connexion…", true);
        const { status, j } = await authPost("/api/auth/connexion", {
          email: AUTH.email,
          motdepasse: val("a-mdp"),
          rester: AUTH.rester,
        });
        occupe(false);
        if (status === 200) return authConnecte(j, AUTH.rester);
        if (j.etape === "code") {
          AUTH.vue = "code";
          AUTH.msg = j.error;
          return render();
        }
        return msg(j.error || "Connexion impossible.");
      }
      if (v === "inscription") {
        const corps = {
          prenom: val("a-prenom").trim(),
          nom: val("a-nom").trim(),
          email: val("a-email").trim(),
          telephone: val("a-tel").trim(),
          profil: val("a-profil"),
          adresse: val("a-adresse").trim(),
          organisation: val("a-org").trim(),
          type_compte: AUTH.type,
          douar: AUTH.type === "beneficiaire" ? (douarFromInput(val("a-douar")) || {}).id || "" : undefined,
          motdepasse: val("a-mdp"),
          consentement: coche("a-consent"),
        };
        const err = [];
        if (!corps.prenom || !corps.nom) err.push("Indiquez votre prénom et votre nom.");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(corps.email)) err.push("Adresse mail invalide.");
        if (!corps.profil) err.push("Choisissez votre profil.");
        if (AUTH.type === "beneficiaire" && !corps.douar) err.push("Choisissez votre douar dans la liste.");
        if (corps.motdepasse.length < 8 || !/\d/.test(corps.motdepasse) || !/[^\d\s]/.test(corps.motdepasse))
          err.push("Mot de passe : 8 caractères minimum, avec une lettre et un chiffre.");
        if (corps.motdepasse !== val("a-mdp2")) err.push("Les deux mots de passe sont différents.");
        if (!corps.consentement) err.push("Cochez la case de consentement.");
        if (err.length) return msg(err.join(" "));
        occupe(true);
        msg("Création du compte…", true);
        const { status, j } = await authPost("/api/auth/inscription", corps);
        occupe(false);
        if (status !== 200) return msg(j.error || "Inscription impossible.");
        if (j.jeton) return authConnecte(j, AUTH.rester); // pas de mail à vérifier : compte ouvert directement
        AUTH.email = corps.email;
        AUTH.vue = "code";
        AUTH.msg = "";
        return render();
      }
      if (v === "code") {
        occupe(true);
        const { status, j } = await authPost("/api/auth/verifier", {
          email: AUTH.email,
          code: val("a-code").trim(),
          rester: AUTH.rester,
        });
        occupe(false);
        if (status === 200) return authConnecte(j, AUTH.rester);
        return msg(j.error || "Code incorrect.");
      }
      if (v === "oubli") {
        AUTH.email = val("a-email").trim();
        if (!AUTH.email) return msg("Indiquez votre adresse mail.");
        occupe(true);
        const { status, j } = await authPost("/api/auth/mot-de-passe-oublie", { email: AUTH.email });
        occupe(false);
        if (status !== 200) return msg(j.error || "Envoi impossible.");
        AUTH.vue = "reinit";
        AUTH.msg = "";
        return render();
      }
      if (v === "reinit") {
        if (val("a-mdp") !== val("a-mdp2")) return msg("Les deux mots de passe sont différents.");
        occupe(true);
        const { status, j } = await authPost("/api/auth/reinitialiser", {
          email: AUTH.email,
          code: val("a-code").trim(),
          motdepasse: val("a-mdp"),
          rester: AUTH.rester,
        });
        occupe(false);
        if (status === 200) return authConnecte(j, AUTH.rester);
        return msg(j.error || "Changement impossible.");
      }
    };
  }

  /* ---------- rendu ---------- */
  function render(keepFocus) {
    $$("nav [role=tab]").forEach((b) =>
      b.setAttribute("aria-selected", b.dataset.tab === S.tab),
    );
    $("#cur-tab").textContent = TAB_LAB[S.tab] || "";
    drawerUser();
    const app = $("#app");
    const ae =
      keepFocus && document.activeElement && document.activeElement.id === "f-q"
        ? document.activeElement.selectionStart
        : null;
    if (M.ro && S.tab !== "carte") {
      M.ro.disconnect();
      M.cv = null;
      if (M.lf) {
        M.lf.remove();
        M.lf = null;
        M.tiles = null;
      }
    }
    if (S.tab === "carte") {
      if (!M.sel) M.sel = HERO.id;
      app.innerHTML = viewCarte();
      initMap();
      $("#go-map").onclick = (e) => {
        e.preventDefault();
        $("#map").scrollIntoView({ behavior: "smooth" });
      };
      $("#go-comp").onclick = () => go("comprendre");
      $("#go-comp2").onclick = () => go("comprendre");
      $("#go-aider").onclick = () => go("aider");
    } else if (S.tab === "aider") {
      app.innerHTML = aiderOnglets() + (S.aideTab === "etat" ? viewEtat() : viewAider());
      bindOnglets();
      if (S.aideTab === "etat") bindEtat();
      else bindAider();
    } else if (S.tab === "tableau") {
      app.innerHTML = viewTable();
      bindFilters();
      $$("th[data-sort]").forEach(
        (h) =>
          (h.onclick = () => {
            const k = h.dataset.sort;
            if (S.sort === k) S.dir *= -1;
            else {
              S.sort = k;
              S.dir =
                k === "nom"
                  ? 1
                  : k === "impact" || k === "pop" || k === "nb"
                    ? -1
                    : k === "prio"
                      ? -1
                      : 1;
            }
            render();
          }),
      );
      $$("tbody tr[data-id]").forEach((t) => {
        t.onclick = () => openDetail(t.dataset.id);
        t.onkeydown = (e) => {
          if (e.key === "Enter") openDetail(t.dataset.id);
        };
      });
      const mo = $("#more");
      if (mo)
        mo.onclick = () => {
          S.shown += 60;
          render();
        };
      $("#cptab").onclick = (e) => copy(tsv(filtered()), e.target);
    } else if (S.tab === "pluie") {
      app.innerHTML = viewPluie();
      bindPluie();
    } else if (S.tab === "communes") {
      app.innerHTML = viewCommunes();
      $$("tbody tr[data-com]").forEach(
        (t) =>
          (t.onclick = () => {
            M.com = t.dataset.com;
            go("carte");
            setTimeout(
              () =>
                $("#map") && $("#map").scrollIntoView({ behavior: "smooth" }),
              80,
            );
          }),
      );
    } else if (S.tab === "besoin") {
      if (!AUTH.compte) {
        app.innerHTML = viewAuth("besoin");
        bindAuth();
      } else {
        app.innerHTML = viewBesoin();
        bindDeclarer();
        bindMes();
      }
    } else if (S.tab === "interventions") {
      if (!AUTH.compte) {
        app.innerHTML = viewAuth("interventions");
        bindAuth();
      } else if (estBenef()) {
        app.innerHTML = viewReserve();
        $("#rs-besoin").onclick = () => go("besoin");
        $("#rs-out").onclick = () => authDeconnexion();
      } else {
        app.innerHTML = viewInterventions();
        if (IV.ready) bindInterventions();
      }
    } else {
      app.innerHTML = viewComprendre();
      bindCalc();
    }
    if (ae !== null) {
      const q = $("#f-q");
      if (q) {
        q.focus();
        q.setSelectionRange(ae, ae);
      }
    }
    publishState(S.tab === "carte" ? M.sel : null);
  }
  function tsv(a) {
    return [
      "Douar\tCommune\tCode\tPopulation\tMénages\tIndice\tNiveau\t" +
        STATS.map((s) => s.name).join("\t") +
        "\tPrivations\tPriorité\tProfil\tFiabilité\tEstimé",
      ...a.map((r) =>
        [
          r.nom,
          comName(r),
          r.id,
          r.pop,
          r.men,
          r.ovr,
          r.lv.label,
          ...r.sc,
          r.nb,
          r.prank,
          PROF[r.prof].nom,
          FIAB[r.fiab],
          r.est ? "oui" : "non",
        ].join("\t"),
      ),
    ].join("\n");
  }
  function go(t) {
    menu(false);
    S.tab = t;
    if (location.hash.slice(1) !== t) location.hash = t;
    render();
    actualiser();
    window.scrollTo(0, 0);
  }
  $$("nav [role=tab]").forEach((b) => {
    if (TABS.includes(b.dataset.tab)) b.onclick = () => go(b.dataset.tab);
  });
  /* ---------- menu latéral ---------- */
  let menuRetour = null;
  function menu(ouvrir) {
    const d = $("#drawer"),
      o = $("#drawer-ov"),
      b = $("#menu-btn");
    if (!d) return;
    if (ouvrir) {
      menuRetour = document.activeElement;
      o.hidden = false;
      d.inert = false;
      d.setAttribute("aria-hidden", "false");
      b.setAttribute("aria-expanded", "true");
      requestAnimationFrame(() => {
        o.classList.add("on");
        d.classList.add("on");
      });
      const cur = $(`#drawer [data-tab="${S.tab}"]`) || $("#menu-close");
      setTimeout(() => cur.focus(), 30);
    } else if (d.classList.contains("on")) {
      o.classList.remove("on");
      d.classList.remove("on");
      d.inert = true;
      d.setAttribute("aria-hidden", "true");
      b.setAttribute("aria-expanded", "false");
      setTimeout(() => (o.hidden = true), 240);
      if (menuRetour && menuRetour.focus && menuRetour.closest && !menuRetour.closest("#drawer"))
        menuRetour.focus();
    }
  }
  $("#menu-btn").onclick = () => menu(true);
  // « Assistant IA » est dans le menu : le menu se ferme quand l'assistant s'ouvre
  $("#rl-chat-top").addEventListener("click", () => menu(false));
  $("#menu-close").onclick = () => menu(false);
  $("#drawer-ov").onclick = () => menu(false);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("#drawer").classList.contains("on")) menu(false);
  });
  function drawerUser() {
    const el = $("#dr-user"),
      lk = $("#dr-lock");
    if (!el) return;
    if (lk) {
      lk.hidden = !!AUTH.compte && !estBenef();
      lk.textContent = "espace aidants";
    }
    if (AUTH.compte) {
      const c = AUTH.compte;
      el.innerHTML = `<span class="sub">Connecté(e)</span><b>${esc(c.prenom)} ${esc(c.nom)}</b><span class="sub">${esc(c.profil_libelle || "")}${c.organisation ? " · " + esc(c.organisation) : ""}</span><button class="btn sm" id="dr-out" type="button">Se déconnecter</button>`;
      $("#dr-out").onclick = () => authDeconnexion();
    } else
      el.innerHTML = `<span class="sub">Vous aidez, ou vous avez besoin d'aide ?</span><button class="btn sm pri" id="dr-in" type="button">Se connecter ou créer un compte</button>`;
    const i = $("#dr-in");
    if (i)
      i.onclick = () => {
        AUTH.vue = "connexion";
        go(S.tab === "besoin" ? "besoin" : "interventions");
      };
  }

  window.addEventListener("hashchange", () => {
    const t = location.hash.slice(1);
    if (TABS.includes(t) && t !== S.tab) {
      S.tab = t;
      render();
      actualiser();
    }
  });
  const redraw = () => {
    refreshVecTheme();
    if (M.cv) draw();
  };
  $("#theme").onclick = () => {
    const r = document.documentElement;
    const dark = r.dataset.theme
      ? r.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme:dark)").matches;
    r.dataset.theme = dark ? "light" : "dark";
    requestAnimationFrame(redraw);
  };
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change", () =>
    requestAnimationFrame(redraw),
  );
  /* ---------- assistant IA : chargé ici s'il manque dans index.html ---------- */
  // Le bouton flottant « Assistant IA » est créé par js/chatbot.js et mis en forme par css/chatbot.css.
  (function chargerAssistant() {
    const base = (document.currentScript && document.currentScript.src) || "";
    const dossier = base ? base.replace(/js\/app\.js(\?.*)?$/, "") : "";
    // styles de l'assistant (bouton flottant, fenêtre, plein écran), placés au-dessus de la carte
    if (!document.querySelector('link[href*="chatbot.css"]')) {
      const l = document.createElement("link");
      l.rel = "stylesheet";
      l.href = dossier + "css/chatbot.css";
      document.head.appendChild(l);
    }
    const brancher = () => {
      const top = document.getElementById("rl-chat-top");
      if (top && window.RURALINK_CHAT)
        top.onclick = () => window.RURALINK_CHAT.open("fullscreen");
      publishState(S.tab === "carte" ? M.sel : null);
    };
    const verifier = () => {
      if (window.RURALINK_CHAT || document.querySelector(".rl-fab"))
        return brancher();
      if (document.querySelector("script[data-rl-chat]")) return;
      const sc = document.createElement("script");
      sc.src = dossier + "js/chatbot.js";
      sc.dataset.rlChat = "1";
      sc.onload = brancher;
      sc.onerror = () =>
        console.error(
          "RURALINK : js/chatbot.js introuvable, le bouton « Assistant IA » ne peut pas s'afficher. Placez chatbot.js dans le dossier js/.",
        );
      document.body.appendChild(sc);
    };
    // index.html charge normalement chatbot.js juste après app.js : on attend la fin du chargement
    if (document.readyState === "complete") setTimeout(verifier, 0);
    else window.addEventListener("load", verifier);
  })();
  const t0 = location.hash.slice(1);
  if (TABS.includes(t0)) S.tab = t0;
  // données : data/data.js (déjà chargé par index.html, fonctionne aussi en double-clic) ou data/data.json
  // adresse du serveur (comptes, interventions, assistant IA) : réglée une seule fois dans js/serveur.js
  const URL_SERVEUR = (window.RURALINK_SERVEUR || "").replace(/\/$/, "");
  const API_BASE = (
    window.RURALINK_API_URL ||
    (location.port === "3000" || !URL_SERVEUR || location.origin === URL_SERVEUR
      ? location.protocol.startsWith("http")
        ? location.origin // le site est servi par server.js lui-même
        : "http://localhost:3000"
      : URL_SERVEUR) // double-clic, Live Server, GitHub Pages… → serveur en ligne
  ).replace(/\/$/, "");
  const fetchT = (u, ms) => {
    const c = new AbortController(),
      t = setTimeout(() => c.abort(), ms);
    return fetch(u, { signal: c.signal }).finally(() => clearTimeout(t));
  };
  const loadData = () => {
    window.RURALINK_SOURCE = "fichier";
    return window.RURALINK_DATA
      ? Promise.resolve(window.RURALINK_DATA)
      : fetch(window.RURALINK_DATA_URL || "data/data.json").then((r) => r.json());
  };
  loadData().then(
    (j) => {
      DB = j;
      try {
        prep();
        render();
        window.__ready = true;
        pluieCharger(); // prévisions Open-Meteo pour la page « Pluie et alertes » (gardées 1 h)
        // comptes puis interventions : lus après l'affichage pour ne pas retarder la carte
        authInit().then(async () => {
          AUTH.pret = true;
          await ivInit();
          if (S.tab === "interventions" || S.tab === "besoin") render();
          else drawerUser();
          if (M.cv) {
            draw();
            sidePanel();
          }
          publishState(S.tab === "carte" ? M.sel : null);
        });
      } catch (e) {
        // erreur d'affichage (pas de données) : on affiche la vraie cause
        console.error("RURALINK : erreur d'affichage", e);
        $("#app").innerHTML =
          '<div class="empty">Les données sont chargées, mais l\'affichage a échoué : ' +
          esc(e.message) +
          (typeof L === "undefined"
            ? " (la bibliothèque Leaflet n'est pas chargée : vérifiez vendor/leaflet dans index.html)"
            : "") +
          "</div>";
      }
    },
    (e) => {
      console.error("RURALINK : données introuvables", e);
      $("#app").innerHTML =
        '<div class="empty">Impossible de charger les données (' +
        esc(e.message) +
        ").</div>";
    },
  );
  window.__R = () => R;
  window.__M = M;
  window.__W = () => W;
  window.__IV = IV;
})();
