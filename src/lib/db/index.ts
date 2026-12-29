import postgres from "postgres";

// Singleton : un seul pool par worker serverless. Postgres (Neon/Vercel) gère
// les requêtes HTTP. On cache le client pour éviter de rouvrir la connexion
// à chaque invocation.

const globalForDb = globalThis as unknown as { _pariSql?: ReturnType<typeof postgres> };

export function getSql() {
  if (!globalForDb._pariSql) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("DATABASE_URL manquante. Voir .env.example et les variables Vercel.");
    }
    globalForDb._pariSql = postgres(url, {
      max: 1, // serverless : une connexion suffit
      idle_timeout: 20,
      connect_timeout: 10,
      prepare: false,
    });
  }
  return globalForDb._pariSql;
}

export type Sql = ReturnType<typeof postgres>;
