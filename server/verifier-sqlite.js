/* Lancé automatiquement par « npm start » (script prestart).
   Vérifie que SQLite est utilisable. Node 22.13+ l'a déjà (aucune installation).
   Avec un Node plus ancien (18, 20…), installe une seule fois le paquet « better-sqlite3 ».
   Ne bloque jamais le démarrage : sans SQLite, le site et l'IA marchent, seuls les comptes sont désactivés. */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const emit = process.emitWarning;
process.emitWarning = () => {};
let ok = false;
try {
  require("node:sqlite");
  ok = true;
} catch {
  /* pas de SQLite intégré */
}
process.emitWarning = emit;
if (!ok)
  try {
    require("better-sqlite3");
    ok = true;
  } catch {
    /* pas encore installé */
  }

if (!ok) {
  console.log(`\nNode ${process.versions.node} n'a pas SQLite intégré : installation automatique de better-sqlite3 (une seule fois)…\n`);
  const r = spawnSync("npm", ["install", "better-sqlite3", "--no-save", "--no-audit", "--no-fund"], { stdio: "inherit", shell: true });
  if (r.status !== 0)
    console.log(
      "\n*** Installation impossible. Solution simple : installer Node.js 22 LTS ou plus récent (https://nodejs.org),\n" +
        "*** puis relancer. En attendant, le site et l'assistant IA fonctionnent, mais pas les comptes.\n",
    );
}
