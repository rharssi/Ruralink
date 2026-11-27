# Assistant IA RURALINK (Gemini 2.5 Flash)

Assistant **Gemini général** (comme un chat Studio) + connaissances RURALINK + **Google Maps grounding** + **GPS navigateur**.

Navigateur → `server.js` (Node) → API Gemini (`gemini-2.5-flash`).  
La clé reste côté serveur.

## Capacités

| Fonction | Comment |
|----------|---------|
| Chat libre (LLM) | Gemini Flash — pas limité aux seules données RURALINK |
| Douars / indice | Base RURALINK injectée quand la question est locale |
| Position | Bouton **Activer GPS** (API Géolocalisation du navigateur) |
| Guidage route / piste | Moyen de déplacement + outil **Google Maps** côté API |
| Contexte page | Onglet / filtres / douar ouvert dans l'app |

## Lancer

1. `cd chatbot`
2. `cp .env.example .env` → coller `GEMINI_API_KEY` (https://aistudio.google.com/apikey)
3. `npm install && npm start` → http://localhost:3000/api/health
4. Ouvrir le site (Live Server ou `python -m http.server`)

Pour le grounding Maps, la clé / le projet Google AI doit autoriser l'outil Maps.  
Si Maps est refusé, le serveur **retombe automatiquement** sur Gemini sans outil Maps (toujours avec lat/lng dans le prompt).

## Production

```html
<script>window.RURALINK_CHAT_URL="https://ton-backend"</script>
```

et `ALLOWED_ORIGINS` dans `.env`.

## Modes UI

- **Widget** : FAB bas-droite  
- **Plein écran** : bouton navbar « Assistant IA » ou « Agrandir »  
- Historique partagé · Markdown · reset · Échap pour fermer  
