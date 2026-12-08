
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js n'est pas installé : https://nodejs.org"; exit 1; }
[ -d node_modules ] || { echo "Installation des dépendances (une seule fois)..."; npm install || exit 1; }
[ -f .env ] || cp .env.example .env
if ! grep -qE '^GEMINI_API_KEY=.+' .env; then
  echo; echo "Clé Gemini pour l'assistant IA (gratuite : https://aistudio.google.com/apikey)"
  read -r -p "Collez votre clé puis Entrée (ou Entrée seul pour passer) : " KEY
  [ -n "$KEY" ] && { sed -i.bak "s|^GEMINI_API_KEY=.*|GEMINI_API_KEY=${KEY}|" .env && rm -f .env.bak; }
fi
( sleep 2; (xdg-open http://localhost:3000 || open http://localhost:3000) >/dev/null 2>&1 ) &
npm start
