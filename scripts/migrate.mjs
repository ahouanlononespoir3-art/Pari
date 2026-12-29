import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

// Applique db/schema.sql (idempotent) sur DATABASE_URL.
// Usage : node --env-file=.env.local scripts/migrate.mjs

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquante (voir .env.example).");
  process.exit(1);
}

const sql = postgres(url, { max: 1, prepare: false });
const schema = fs.readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8");

try {
  await sql.unsafe(schema);
  console.log("✓ Schéma appliqué (db/schema.sql).");
} catch (e) {
  console.error("✗ Migration échouée :", e.message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
