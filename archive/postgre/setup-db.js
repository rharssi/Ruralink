// Crée toutes les tables RURALINK dans PostgreSQL : node setup-db.js   (DATABASE_URL dans .env ou en variable)
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
const dir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(dir, ".env") });
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL manquante."); process.exit(1); }
const sqlDir = path.join(dir, "..", "data", "sql");
const files = fs.readdirSync(sqlDir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort();
const client = new pg.Client({ connectionString: url, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : { rejectUnauthorized: false } });
await client.connect();
for (const f of files) {
  process.stdout.write(`${f} … `);
  try { await client.query(fs.readFileSync(path.join(sqlDir, f), "utf8")); console.log("ok"); }
  catch (e) { console.log("ERREUR\n  " + e.message); await client.end(); process.exit(1); }
}
await client.end();
console.log("\nBase créée. Chargez ensuite les données : python pipeline/charger_csv_dwh.py");
