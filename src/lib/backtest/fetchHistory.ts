import type { NormalizedEvent } from "@/lib/types";

export interface FetchHistoryOptions {
  /** Ligues API-Football (ex. [39, 140]). */
  leagues?: number[];
  /** Saison (plan Free : 2022, 2023 ou 2024). */
  season?: number;
  /** Date de début de l'échantillon ISO. */
  from?: string;
  /** Date de fin ISO. */
  to?: string;
  /** Limite d'événements par ligue. */
  limit?: number;
}

export interface HistoryBundle {
  events: NormalizedEvent[];
  /** Renseigné si un appel a échoué (quota, plan Free restreint, ...). */
  error?: string;
  plan?: string;
}

/**
 * Charge l'historique depuis API-Football. UNIQUE USAGE : backtest / calibrage.
 * Le pipeline live (refresh/predict) ne passe JAMAIS par ici.
 *
 * En cas d'échec, renvoie un bundle avec `error` au lieu de jeter : le backtest
 * continue avec ce qui a pu être chargé.
 */
export async function fetchHistory(opts: FetchHistoryOptions): Promise<HistoryBundle> {
  const { apiFootball } = await import("@/lib/sources/apiFootball");
  const plan = await apiFootball.getPlan();
  const leagues = opts.leagues ?? [39, 140, 135, 78];
  const season = opts.season ?? 2024;
  const events: NormalizedEvent[] = [];
  let error: string | undefined;

  for (const leagueId of leagues) {
    try {
      const evs = await apiFootball.fetchFixtures({
        leagueId,
        season,
        from: opts.from,
        to: opts.to,
      });
      events.push(...evs.slice(0, opts.limit ?? 100));
    } catch (e) {
      error = (e as Error).message;
      console.warn(`[backtest] ligue ${leagueId} échouée: ${error}`);
    }
  }

  return { events, error, plan };
}
