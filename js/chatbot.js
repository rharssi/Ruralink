/* Assistant IA RURALINK — dual mode (widget flottant + plein écran)
   Backend : server/server.js (modèle Gemini défini par GEMINI_MODEL dans .env) sur http://localhost:3000
   Production : définir window.RURALINK_CHAT_URL avant ce script.
*/
(function () {
  "use strict";

  // adresse du serveur : réglée une seule fois dans js/serveur.js
  const URL_SERVEUR = (window.RURALINK_SERVEUR || "").replace(/\/$/, "");
  const API_BASE =
    window.RURALINK_CHAT_URL ||
    (location.port === "3000" || !URL_SERVEUR || location.origin === URL_SERVEUR
      ? location.protocol.startsWith("http")
        ? location.origin
        : "http://localhost:3000"
      : URL_SERVEUR);
  const API = API_BASE.replace(/\/$/, "") + "/api/chat";

  const GREETING =
    "Bonjour ! Je suis l'assistant Gemini de RURALINK. Je peux vous aider sur les douars et l'indice, mais aussi vous orienter sur la route ou la piste si vous activez la localisation. Posez votre question librement.";

  const SUGGESTIONS = [
    "Où suis-je et quelle est la localité la plus proche ?",
    "Guide-moi vers Chefchaouen (voiture / piste)",
    "Quels sont les 5 douars prioritaires ?",
    "Comment fonctionne l'indice d'accès ?",
  ];

  // ——— State partagé (équivalent ChatbotContext) ———
  const state = {
    mode: "closed", // 'closed' | 'widget' | 'fullscreen'
    messages: [{ role: "assistant", content: GREETING }],
    loading: false,
    pageContext: "",
    location: null, // { lat, lng, accuracy }
    travelMode: "voiture",
    geoStatus: "idle", // idle | pending | ok | denied | error
  };

  const history = () =>
    state.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: m.content }));

  // ——— Helpers DOM ———
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  };

  function requestLocation() {
    if (!navigator.geolocation) {
      state.geoStatus = "error";
      syncUI();
      return;
    }
    state.geoStatus = "pending";
    syncUI();
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        state.location = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        state.geoStatus = "ok";
        syncUI();
      },
      function (err) {
        state.location = null;
        state.geoStatus = err && err.code === 1 ? "denied" : "error";
        syncUI();
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }

  function geoLabel() {
    if (state.geoStatus === "ok" && state.location)
      return "GPS OK (±" + Math.round(state.location.accuracy || 0) + " m)";
    if (state.geoStatus === "pending") return "GPS…";
    if (state.geoStatus === "denied") return "GPS refusé";
    if (state.geoStatus === "error") return "GPS indisponible";
    return "Activer GPS";
  }

  // Markdown très simple (listes, gras, code, titres, liens)
  function renderMarkdown(text) {
    if (!text) return "";
    let html = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    // code blocks
    html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, function (_, lang, code) {
      return '<pre class="rl-code"><code>' + code.trim() + "</code></pre>";
    });
    // inline code
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    // bold
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    // italic
    html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    // headers
    html = html.replace(/^### (.+)$/gm, "<h4>$1</h4>");
    html = html.replace(/^## (.+)$/gm, "<h3>$1</h3>");
    html = html.replace(/^# (.+)$/gm, "<h3>$1</h3>");
    // unordered lists
    html = html.replace(/^(?:- |\* )(.+)$/gm, "<li>$1</li>");
    html = html.replace(/(<li>.*<\/li>\n?)+/g, function (m) {
      return "<ul>" + m + "</ul>";
    });
    // ordered lists (simple)
    html = html.replace(/^\d+\. (.+)$/gm, "<li>$1</li>");
    // links
    html = html.replace(
      /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener">$1</a>',
    );
    // liens bruts (https://...) rendus cliquables ; libellé court pour les itinéraires Google Maps
    html = html.replace(
      /(^|[\s(:])(https?:\/\/[^\s<)"]+)/g,
      function (_, avant, url) {
        var propre = url.replace(/[.,;!?]+$/, "");
        var reste = url.slice(propre.length);
        var label = /google\.[a-z.]+\/maps\/dir/.test(propre)
          ? "🧭 Ouvrir l'itinéraire dans Google Maps"
          : /google\.[a-z.]+\/maps/.test(propre)
            ? "🗺️ Ouvrir dans Google Maps"
            : propre;
        return (
          avant +
          '<a href="' +
          propre +
          '" target="_blank" rel="noopener">' +
          label +
          "</a>" +
          reste
        );
      },
    );
    // paragraphs / line breaks
    html = html
      .split(/\n{2,}/)
      .map(function (p) {
        p = p.trim();
        if (!p) return "";
        if (p.startsWith("<ul>") || p.startsWith("<pre") || p.startsWith("<h"))
          return p;
        return "<p>" + p.replace(/\n/g, "<br>") + "</p>";
      })
      .join("");

    return html;
  }

  const TAB_LABELS = {
    carte: "Carte interactive des douars",
    aider: "Que donner ? (types d'aide)",
    tableau: "Tableau des douars (filtres / tri)",
    communes: "Vue par communes",
    comprendre: "Comprendre l'indice (méthodologie)",
  };

  function currentPageContext() {
    // État exposé par app.js si disponible
    const st = window.__RURALINK_STATE || null;
    const active = document.querySelector(
      'nav [role="tab"][aria-selected="true"], nav button[data-tab][aria-selected="true"]',
    );
    const tab =
      (st && st.tab) || (active && active.dataset && active.dataset.tab) || "";
    const label = TAB_LABELS[tab] || tab || "accueil";
    const parts = ["Section active : " + label + (tab ? " (" + tab + ")" : "")];

    if (st) {
      if (st.commune) parts.push("Filtre commune : " + st.commune);
      if (st.niveau) parts.push("Filtre niveau : " + st.niveau);
      if (st.query) parts.push("Recherche : « " + st.query + " »");
      if (st.selectedDouar) {
        const d = st.selectedDouar;
        parts.push(
          "Douar sélectionné : " +
            d.nom +
            " (commune " +
            (d.commune || "?") +
            ", indice " +
            (d.ovr != null ? d.ovr : "?") +
            ", niveau " +
            (d.niveau || "?") +
            (d.estime ? ", indice estimé" : "") +
            ")",
        );
      }
    }

    parts.push(
      "Application : RURALINK Indice Douars — province de Chefchaouen (792 douars, 27 communes).",
    );
    return parts.join(" | ");
  }

  // ——— FAB (bouton flottant) ———
  const fab = el("button", "rl-fab");
  fab.type = "button";
  fab.setAttribute("aria-label", "Ouvrir l'assistant IA");
  fab.innerHTML =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3z"/><path d="M5 19l1-3 3-1-3-1-1-3-1 3-3 1 3 1 1 3z"/></svg><span>Assistant IA</span>';

  // ——— Widget panel ———
  const panel = el("div", "rl-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Assistant RURALINK");

  const head = el("div", "rl-head");
  const headTitle = el("div");
  headTitle.innerHTML = "<b>Assistant RURALINK</b><span>Gemini</span>";
  // Affiche le vrai modèle configuré dans .env (GEMINI_MODEL), lu sur /api/health
  if (!(window.RURALINK_DIRECT && window.RURALINK_DIRECT.disponible()))
  fetch(API.replace(/\/api\/chat$/, "/api/health"))
    .then(function (r) {
      return r.json();
    })
    .then(function (h) {
      if (!h || !h.model) return;
      var label = String(h.model)
        .replace(/^gemini-/i, "Gemini ")
        .replace(/-/g, " ")
        .replace(/\b(flash|pro|lite)\b/gi, function (w) {
          return w[0].toUpperCase() + w.slice(1).toLowerCase();
        });
      var sp = headTitle.querySelector("span");
      if (sp) sp.textContent = label;
    })
    .catch(function () {});
  const hb = el("div", "rl-hbtns");
  const expandBtn = el("button", "rl-hbtn", "Agrandir");
  expandBtn.type = "button";
  expandBtn.title = "Passer en plein écran";
  const resetBtnW = el("button", "rl-hbtn", "Réinit.");
  resetBtnW.type = "button";
  resetBtnW.title = "Réinitialiser la conversation";
  const closeBtn = el("button", "rl-hbtn", "✕");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Fermer");
  hb.append(expandBtn, resetBtnW, closeBtn);
  head.append(headTitle, hb);

  const msgs = el("div", "rl-msgs");
  msgs.setAttribute("aria-live", "polite");

  const form = el("form", "rl-form");
  const input = el("input", "rl-input");
  input.placeholder = "Posez votre question sur les douars…";
  input.maxLength = 1500;
  input.autocomplete = "off";
  const send = el("button", "rl-send", "Envoyer");
  send.type = "submit";
  form.append(input, send);

  const tools = el("div", "rl-tools");
  const geoBtn = el("button", "rl-toolbtn");
  geoBtn.type = "button";
  geoBtn.id = "rl-geo-btn";
  geoBtn.textContent = "Activer GPS";
  const modeSel = document.createElement("select");
  modeSel.className = "rl-modeselect";
  modeSel.setAttribute("aria-label", "Moyen de déplacement");
  [
    ["voiture", "Voiture"],
    ["pied", "À pied"],
    ["moto", "Moto"],
    ["taxi", "Taxi"],
    ["autre", "Autre / mixte"],
  ].forEach(function (pair) {
    const o = document.createElement("option");
    o.value = pair[0];
    o.textContent = pair[1];
    modeSel.appendChild(o);
  });
  modeSel.value = state.travelMode;
  const SITE_HEBERGE =
    !!window.RURALINK_SERVEUR ||
    location.port === "3000" ||
    (/^https?:$/.test(location.protocol) && !/^(localhost|127\.|\[::1\])/.test(location.hostname));
  const keyBtn = el("button", "rl-toolbtn", "🔑 Clé API");
  keyBtn.type = "button";
  keyBtn.title = "Saisir ou changer votre clé Gemini";
  keyBtn.hidden = SITE_HEBERGE; // sur un site hébergé, l'utilisateur n'a aucune clé à gérer
  tools.append(geoBtn, modeSel, keyBtn);
  panel.append(head, msgs, tools, form);

  // ——— Fullscreen overlay ———
  const full = el("div", "rl-full");
  full.setAttribute("role", "dialog");
  full.setAttribute("aria-modal", "true");
  full.setAttribute("aria-label", "Assistant IA — plein écran");
  full.hidden = true;

  const fullInner = el("div", "rl-full-inner");
  const fullSide = el("aside", "rl-full-side");
  fullSide.innerHTML =
    '<div class="rl-full-brand">' +
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3z"/></svg>' +
    "<b>Assistant IA</b></div>" +
    '<p class="rl-full-hint">Suggestions</p>' +
    '<div class="rl-sugs"></div>' +
    '<div class="rl-full-foot">' +
    '<button type="button" class="rl-hbtn rl-reset-full">Réinitialiser</button>' +
    '<button type="button" class="rl-hbtn rl-reduce">Réduire en widget</button>' +
    "</div>";
  const sugsEl = fullSide.querySelector(".rl-sugs");
  SUGGESTIONS.forEach(function (s) {
    const b = el("button", "rl-sug", s);
    b.type = "button";
    sugsEl.append(b);
  });

  const fullMain = el("div", "rl-full-main");
  const fullHead = el("div", "rl-full-head");
  fullHead.innerHTML =
    '<div><b>Conversation</b><span class="rl-ctx"></span></div>' +
    '<div class="rl-hbtns"><button type="button" class="rl-hbtn rl-close-full" aria-label="Fermer">✕</button></div>';
  const fullMsgs = el("div", "rl-full-msgs");
  fullMsgs.setAttribute("aria-live", "polite");
  const fullForm = el("form", "rl-form rl-full-form");
  const fullInput = el("input", "rl-input");
  fullInput.placeholder =
    "Posez votre question sur les douars, l'indice, les priorités…";
  fullInput.maxLength = 1500;
  fullInput.autocomplete = "off";
  const fullSend = el("button", "rl-send", "Envoyer");
  fullSend.type = "submit";
  fullForm.append(fullInput, fullSend);

  const fullTools = el("div", "rl-tools rl-full-tools");
  const geoBtnFull = el("button", "rl-toolbtn");
  geoBtnFull.type = "button";
  geoBtnFull.textContent = "Activer GPS";
  const modeSelFull = document.createElement("select");
  modeSelFull.className = "rl-modeselect";
  modeSelFull.setAttribute("aria-label", "Moyen de déplacement");
  [
    ["voiture", "Voiture"],
    ["pied", "À pied"],
    ["moto", "Moto"],
    ["taxi", "Taxi"],
    ["autre", "Autre / mixte"],
  ].forEach(function (pair) {
    const o = document.createElement("option");
    o.value = pair[0];
    o.textContent = pair[1];
    modeSelFull.appendChild(o);
  });
  modeSelFull.value = state.travelMode;
  const keyBtnFull = el("button", "rl-toolbtn", "🔑 Clé API");
  keyBtnFull.type = "button";
  keyBtnFull.title = "Saisir ou changer votre clé Gemini";
  keyBtnFull.hidden = SITE_HEBERGE;
  fullTools.append(geoBtnFull, modeSelFull, keyBtnFull);
  fullMain.append(fullHead, fullMsgs, fullTools, fullForm);

  fullInner.append(fullSide, fullMain);
  full.append(fullInner);

  document.body.append(fab, panel, full);

  // ——— Render messages ———
  function renderMessages(container) {
    container.innerHTML = "";
    state.messages.forEach(function (m) {
      const div = el("div", "rl-msg " + m.role);
      if (m.role === "assistant" || m.role === "error") {
        div.innerHTML = renderMarkdown(m.content);
      } else {
        div.textContent = m.content;
      }
      if (m.role === "error") div.classList.add("error");
      container.append(div);
    });
    if (state.loading) {
      const wait = el("div", "rl-msg assistant rl-typing");
      wait.innerHTML = '<span class="rl-dots"><i></i><i></i><i></i></span>';
      container.append(wait);
    }
    container.scrollTop = container.scrollHeight;
  }

  function syncUI() {
    const isWidget = state.mode === "widget";
    const isFull = state.mode === "fullscreen";
    panel.classList.toggle("open", isWidget);
    fab.hidden = isFull || isWidget;
    full.hidden = !isFull;
    document.body.classList.toggle("rl-full-open", isFull);

    const ctx = currentPageContext();
    state.pageContext = ctx;
    const ctxEl = full.querySelector(".rl-ctx");
    if (ctxEl) ctxEl.textContent = ctx;

    renderMessages(msgs);
    renderMessages(fullMsgs);
    const label = geoLabel();
    if (typeof geoBtn !== "undefined") geoBtn.textContent = label;
    if (typeof geoBtnFull !== "undefined") geoBtnFull.textContent = label;
    if (typeof modeSel !== "undefined") modeSel.value = state.travelMode;
    if (typeof modeSelFull !== "undefined")
      modeSelFull.value = state.travelMode;
  }

  function setMode(mode) {
    state.mode = mode;
    syncUI();
    if (mode === "widget")
      setTimeout(function () {
        input.focus();
      }, 50);
    if (mode === "fullscreen")
      setTimeout(function () {
        fullInput.focus();
      }, 50);
  }

  function resetConversation() {
    state.messages = [{ role: "assistant", content: GREETING }];
    state.loading = false;
    syncUI();
  }

  // ——— Clé Gemini : chaque utilisateur colle la sienne (gratuite), mémorisée dans son navigateur ———
  function askKey(force) {
    const D = window.RURALINK_DIRECT;
    if (!D) return false;
    const actuelle = D.getKey();
    if (actuelle && !force) return true;
    const k = window.prompt(
      "Pour utiliser l'assistant IA, collez votre clé Gemini (gratuite).\n" +
        "Créez-la en 1 minute sur : https://aistudio.google.com/apikey\n" +
        "Elle reste uniquement dans votre navigateur.",
      "",
    );
    if (k && k.trim().length > 15) {
      D.setKey(k.trim());
      return true;
    }
    return !!D.getKey();
  }

  // ——— API call ———
  async function sendMessage(text, fromFull) {
    text = (text || "").trim();
    if (!text || state.loading) return;

    state.messages.push({ role: "user", content: text });
    state.loading = true;
    syncUI();

    const payload = {
      messages: history(),
      context: state.pageContext || currentPageContext(),
      travelMode: state.travelMode,
      location: state.location
        ? {
            lat: state.location.lat,
            lng: state.location.lng,
            accuracy: state.location.accuracy,
          }
        : null,
    };

    try {
      const D = window.RURALINK_DIRECT;
      // Site hébergé (ou serveur configuré) : le serveur détient la clé, l'utilisateur n'a rien à faire.
      const heberge =
        !!window.RURALINK_SERVEUR ||
        location.port === "3000" ||
        (/^https?:$/.test(location.protocol) && !/^(localhost|127\.|\[::1\])/.test(location.hostname));
      let reponse = null;
      if (heberge) {
        try {
          const r = await fetch(API, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await r.json().catch(function () {
            return {};
          });
          if (r.ok) reponse = data.reply || "…";
          else if (r.status !== 503) throw new Error(data.error || "Erreur " + r.status);
        } catch (e) {
          if (!(e instanceof TypeError)) throw e; // vraie erreur du serveur : on l'affiche
        }
      }
      if (reponse === null) {
        // Repli : ouverture directe du dossier (index.html) ou serveur indisponible → clé du navigateur / config.js
        if (D && !D.disponible()) askKey(false);
        if (!D || !D.disponible()) throw new Error("L'assistant IA n'est pas disponible pour le moment.");
        reponse = await D.chat(payload);
      }
      state.messages.push({ role: "assistant", content: reponse });
    } catch (err) {
      const msg =
        err instanceof TypeError
          ? "Connexion impossible : vérifiez votre connexion Internet puis réessayez."
          : err.message || "Erreur inconnue";
      state.messages.push({ role: "error", content: msg });
    } finally {
      state.loading = false;
      syncUI();
      if (fromFull) fullInput.focus();
      else input.focus();
    }
  }

  // ——— Events ———
  keyBtn.addEventListener("click", function () {
    askKey(true);
  });
  keyBtnFull.addEventListener("click", function () {
    askKey(true);
  });
  geoBtn.addEventListener("click", requestLocation);
  geoBtnFull.addEventListener("click", requestLocation);
  modeSel.addEventListener("change", function () {
    state.travelMode = modeSel.value;
    modeSelFull.value = state.travelMode;
  });
  modeSelFull.addEventListener("change", function () {
    state.travelMode = modeSelFull.value;
    modeSel.value = state.travelMode;
  });

  fab.addEventListener("click", function () {
    setMode("widget");
  });
  closeBtn.addEventListener("click", function () {
    setMode("closed");
  });
  expandBtn.addEventListener("click", function () {
    setMode("fullscreen");
  });
  resetBtnW.addEventListener("click", resetConversation);

  full.querySelector(".rl-close-full").addEventListener("click", function () {
    setMode("closed");
  });
  full.querySelector(".rl-reduce").addEventListener("click", function () {
    setMode("widget");
  });
  full
    .querySelector(".rl-reset-full")
    .addEventListener("click", resetConversation);

  sugsEl.addEventListener("click", function (e) {
    const btn = e.target.closest(".rl-sug");
    if (btn) sendMessage(btn.textContent, true);
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    const t = input.value;
    input.value = "";
    sendMessage(t, false);
  });
  fullForm.addEventListener("submit", function (e) {
    e.preventDefault();
    const t = fullInput.value;
    fullInput.value = "";
    sendMessage(t, true);
  });

  // Header button
  const topBtn = document.getElementById("rl-chat-top");
  if (topBtn) {
    topBtn.addEventListener("click", function () {
      setMode("fullscreen");
    });
  }

  // Esc to close
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state.mode !== "closed") setMode("closed");
  });

  // Expose for app.js if needed
  window.RURALINK_CHAT = {
    open: function (mode) {
      setMode(mode || "widget");
    },
    close: function () {
      setMode("closed");
    },
    setContext: function (ctx) {
      state.pageContext = ctx;
      syncUI();
    },
    reset: resetConversation,
  };

  syncUI();
})();
