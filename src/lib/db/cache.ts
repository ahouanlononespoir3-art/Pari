import type { CacheStore } from "@/lib/sources/types";
import { getSql } from "@/lib/db";

/**
 * Cache par défaut, adossé à la table raw_snapshots, pour économiser le quota
 * API-Football et garder les réponses brutes (audit + rejeu).
 *
 * Si Upstash Redis est configuré, on l'utilise en cache L1 et la DB fait L2
 * (l'écriture reste systématique pour l'audit).
 */
export function createDbCache(source: string, fallbackL1?: CacheStore): CacheStore {
  const sql = () => (process.env.DATABASE_URL ? getSql() : null);
  return {
    async get<T>(key: string): Promise<T | null> {
      if (fallbackL1) {
        const hit = await fallbackL1.get<T>(key);
        if (hit !== null) return hit;
      }
      const db = sql();
      if (!db) return null;
      const rows = await db`
        SELECT payload FROM raw_snapshots
        WHERE source = ${source} AND cache_key = ${key} AND expires_at > now()
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      return rows[0].payload as T;
    },
    async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
      if (fallbackL1) await fallbackL1.set(key, value, ttlSeconds);
      const db = sql();
      if (!db) return;
      await db`
        INSERT INTO raw_snapshots (source, cache_key, payload, expires_at)
        VALUES (${source}, ${key}, ${JSON.stringify(value)}, now() + make_interval(secs => ${ttlSeconds}))
        ON CONFLICT (source, cache_key)
        DO UPDATE SET payload = EXCLUDED.payload, fetched_at = now(), expires_at = EXCLUDED.expires_at
      `;
    },
    async delete(key: string): Promise<void> {
      if (fallbackL1) await fallbackL1.delete(key);
      const db = sql();
      if (!db) return;
      await db`DELETE FROM raw_snapshots WHERE source = ${source} AND cache_key = ${key}`;
    },
  };
}
