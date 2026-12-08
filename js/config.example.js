/* RURALINK — configuration FACULTATIVE (aucune modification nécessaire).
   Chaque utilisateur colle sa propre clé Gemini dans l'assistant (bouton « 🔑 Clé API »),
   elle est mémorisée dans son navigateur. Rien à éditer ici. */
window.RL_CONFIG = Object.assign(window.RL_CONFIG || {}, {
  GEMINI_API_KEY: "",   // facultatif : clé par défaut (déconseillé si vous partagez le dossier)
  GEMINI_MODEL: "gemini-2.5-flash",
  GEMINI_FALLBACK_MODEL: "gemini-2.5-flash-lite",
  // GOOGLE_MAPS_KEY: "",   // facultatif : fond satellite Google
});
