/* RURALINK — bouton de langue FR / العربية
   La traduction en arabe est faite par Google Traduction (script chargé seulement si on choisit l'arabe).
   Le choix est gardé dans le navigateur (localStorage). */
(function () {
  "use strict";
  const CLE = "rl-langue";
  const lire = () => {
    try {
      return localStorage.getItem(CLE) || "fr";
    } catch (e) {
      return "fr";
    }
  };
  const ecrire = (v) => {
    try {
      localStorage.setItem(CLE, v);
    } catch (e) {}
  };
  // cookie utilisé par Google Traduction pour se souvenir de la langue
  function cookie(langue) {
    const val = langue === "ar" ? "/fr/ar" : "";
    const fin = langue === "ar" ? "" : ";expires=Thu, 01 Jan 1970 00:00:00 GMT";
    document.cookie = "googtrans=" + val + ";path=/" + fin;
    const h = location.hostname;
    if (h && h.includes("."))
      document.cookie = "googtrans=" + val + ";path=/;domain=." + h + fin;
  }

  /* ---------- corrections : mots courts que Google traduit mal ----------
     Clé = texte français exact affiché à l'écran, valeur = arabe voulu.
     Pour corriger un autre mot : ajoutez simplement une ligne ici. */
  const DICO = {
    // menu
    "Explorer": "استكشاف",
    "Carte": "الخريطة",
    "Tableau": "الجدول",
    "Communes": "الجماعات",
    "Pluie et alertes": "الأمطار والتنبيهات",
    "Comprendre l'indice": "فهم المؤشر",
    "Agir": "العمل",
    "Que donner ?": "ماذا نقدّم؟",
    "Besoin d'aide": "طلب المساعدة",
    "Interventions": "التدخلات",
    "espace aidants": "فضاء المساعدين",
    "Aide": "مساعدة",
    "Assistant IA": "المساعد الذكي",
    "Thème": "المظهر",
    // les six services (carte du douar, tableau, fiche)
    "Santé": "الصحة",
    "Primaire": "ابتدائي",
    "Collège": "إعدادي",
    "Lycée": "ثانوي",
    "Route": "طريق معبدة",
    "Piste": "مسلك",
    // carte du douar
    "Indice": "المؤشر",
    "habitants": "نسمة",
    "Indice estimé": "مؤشر تقديري",
    // niveaux de besoin
    "Critique": "حرج",
    "Élevé": "مرتفع",
    "Modéré": "متوسط",
    "Faible": "ضعيف",
    // type d'habitat
    "Groupé": "مجمّع",
    "Éclaté": "متفرّق",
    "Dispersé": "مشتّت",
    // en-têtes et filtres du tableau
    "Douar": "الدوار",
    "Habitants": "السكان",
    "Commune": "الجماعة",
    "Cercle": "الدائرة",
    "Priorité": "الأولوية",
    "Privations": "الحرمان",
    "Niveau": "المستوى",
    "Profil": "الصنف",
    "Habitat": "السكن",
    "Besoin": "الحاجة",
    "Données": "البيانات",
    "Rechercher": "بحث",
    "Tous": "الكل",
    "Toutes": "الكل",
  };
  const IGNORER = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "NOSCRIPT"]);
  function corrigerNoeud(n) {
    const p = n.parentNode;
    if (!p || IGNORER.has(p.nodeName) || (p.closest && p.closest(".notranslate, #gt"))) return;
    const brut = n.nodeValue,
      t = brut.trim();
    const ar = DICO[t];
    if (!ar) return;
    if (p.childNodes.length === 1) {
      n.nodeValue = brut.replace(t, ar);
      p.classList.add("notranslate"); // Google ne retouche plus ce mot
    } else {
      const s = document.createElement("span");
      s.className = "notranslate";
      s.textContent = brut.replace(t, ar);
      p.replaceChild(s, n);
    }
  }
  function corrigerZone(racine) {
    if (racine.nodeType === 3) return corrigerNoeud(racine);
    if (racine.nodeType !== 1) return;
    const w = document.createTreeWalker(racine, NodeFilter.SHOW_TEXT);
    const liste = [];
    while (w.nextNode()) liste.push(w.currentNode);
    liste.forEach(corrigerNoeud);
  }
  // une fenêtre cachée qui s'ouvre (fiche du douar…) : on redemande la traduction à Google
  let relance = null;
  function relancerGoogle() {
    clearTimeout(relance);
    relance = setTimeout(() => {
      const sel = document.querySelector("#gt select.goog-te-combo");
      if (sel && lire() === "ar") {
        sel.value = "ar";
        sel.dispatchEvent(new Event("change"));
      }
    }, 600);
  }
  // Google ne traduit pas le texte d'une fenêtre qui était cachée (fiche du douar…).
  // Quand elle s'affiche, on la retire et on la remet à la même place : Google la voit
  // alors comme un nouveau contenu et la traduit. Les boutons gardent leurs actions.
  function reveler(el) {
    setTimeout(() => {
      if (el.hidden || !el.parentNode || lire() !== "ar") return;
      const focus = document.activeElement;
      const haut = el.scrollTop;
      el.parentNode.insertBefore(el, el.nextSibling);
      el.scrollTop = haut;
      if (focus && el.contains(focus) && focus.focus) focus.focus();
      relancerGoogle();
    }, 60);
  }
  let obs = null;
  function corrigerArabe() {
    corrigerZone(document.body);
    if (obs) return;
    // l'application redessine ses pages : on corrige aussi le nouveau texte, avant Google
    obs = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "characterData") corrigerNoeud(m.target);
        else if (m.type === "attributes") {
          if (!m.target.hidden) reveler(m.target);
        }
        else m.addedNodes.forEach(corrigerZone);
      }
    });
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }
  function majBoutons(langue) {
    document.querySelectorAll("#lang [data-l]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.l === langue)),
    );
    const r = document.documentElement;
    r.lang = langue;
    r.dir = langue === "ar" ? "rtl" : "ltr";
  }
  // charge Google Traduction puis choisit l'arabe dans sa liste cachée
  function traduireEnArabe() {
    corrigerArabe(); // nos traductions d'abord, Google ensuite pour le reste
    const choisir = () => {
      const sel = document.querySelector("#gt select.goog-te-combo");
      if (!sel || !sel.options.length) return false;
      sel.value = "ar";
      sel.dispatchEvent(new Event("change"));
      return true;
    };
    if (choisir()) return;
    if (!window.rlTraductionPrete) {
      window.rlTraductionPrete = function () {
        new google.translate.TranslateElement(
          { pageLanguage: "fr", includedLanguages: "ar", autoDisplay: false },
          "gt",
        );
      };
      const s = document.createElement("script");
      s.src =
        "https://translate.google.com/translate_a/element.js?cb=rlTraductionPrete";
      s.onerror = () => {
        ecrire("fr");
        cookie("fr");
        alert("Traduction indisponible : vérifiez la connexion Internet.");
        location.reload();
      };
      document.body.appendChild(s);
    }
    let essais = 0;
    const t = setInterval(() => {
      if (choisir() || ++essais > 50) clearInterval(t);
    }, 200);
  }
  function changer(langue) {
    if (langue === lire() && langue === "fr") return;
    ecrire(langue);
    cookie(langue);
    if (langue === "ar") {
      majBoutons("ar");
      traduireEnArabe();
    } else {
      location.reload(); // retour au texte français d'origine
    }
  }
  document.querySelectorAll("#lang [data-l]").forEach((b) =>
    b.addEventListener("click", () => changer(b.dataset.l)),
  );
  const depart = lire();
  if (depart === "ar") {
    majBoutons("ar");
    cookie("ar");
    traduireEnArabe();
  } else {
    cookie("fr");
    majBoutons("fr");
  }
})();
