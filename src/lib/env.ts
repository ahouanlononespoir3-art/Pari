/** Accès centralisé et typé aux variables d'environnement. */
export function getEnv(name: string): string | undefined {
  const v = process.env[name];
  return v && v.length > 0 ? v : undefined;
}

export const env = {
  get apiFootballKey() {
    return getEnv("API_FOOTBALL_KEY");
  },
  get databaseUrl() {
    return getEnv("DATABASE_URL");
  },
  get upstashRedisRestUrl() {
    return getEnv("UPSTASH_REDIS_REST_URL");
  },
  get upstashRedisRestToken() {
    return getEnv("UPSTASH_REDIS_REST_TOKEN");
  },
  get cronSecret() {
    return getEnv("CRON_SECRET");
  },
  /** Intervalle min entre 2 appels API-Football en ms. */
  get apiFootballMinIntervalMs() {
    const v = getEnv("API_FOOTBALL_MIN_INTERVAL_MS");
    return v ? parseInt(v, 10) : 1200;
  },
};
