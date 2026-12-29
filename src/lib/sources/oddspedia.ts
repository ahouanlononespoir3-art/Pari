import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import { SourceError } from "./types";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { httpGetJson } from "./scraperUtils";

/**
 * Adaptateur Oddspedia (agrégateur de cotes multi-bookmakers).
 * Endpoint JSON public de la page match/odds. Structure susceptible de changer :
 * parsing défensif + SourceError pour laisser le pipeline continuer.
 */
export class OddspediaAdapter implements SourceAdapter {
  readonly id = "oddspedia";
  readonly metadata: SourceMetadata = {
    name: "Oddspedia",
    kind: "scraper",
    reliability: 0.9,
    baseUrl: "https://oddspedia.com",
  };

  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    // Endpoint JSON interne utilisé par le front d'oddspedia pour les matchs à venir.
    const url = "https://oddspedia.com/api/v1/sports-odds?geo=FR&language=fr";
    const data = await httpGetJson<Record<string, unknown>>(this.id, url, { timeoutMs: 8000 });

    // La réponse peut être { success, data: { matches } } ou { matches } ou un tableau.
    const list = Array.isArray(data)
      ? data
      : ((data.data as Record<string, unknown> | undefined)?.matches ??
          (data.data as Record<string, unknown> | undefined)?.events ??
          data.matches ??
          data.events ??
          []);
    const events: NormalizedEvent[] = [];
    for (const raw of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
      const home = raw.home_team_name ?? raw.homeTeam ?? (raw.teams as Record<string, unknown> | undefined)?.home;
      const away = raw.away_team_name ?? raw.awayTeam ?? (raw.teams as Record<string, unknown> | undefined)?.away;
      if (!home || !away) continue;
      const fixtureId = Number(raw.id ?? raw.match_id ?? raw.event_id ?? 0);
      if (!fixtureId) continue;
      const odds: NormalizedOdd[] = [];
      // cotes structurées : { home, draw, away } ou tableau markets
      const o = (raw.odds ?? raw.best_odds ?? {}) as Record<string, unknown>;
      const push = (sel: string, v: unknown) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 1)
          odds.push({ marketKey: "1x2", selectionKey: sel, odd: n, source: this.id, bookmaker: "consensus", capturedAt: new Date() });
      };
      push("1", o.home ?? o["1"] ?? o.home_odd);
      push("X", o.draw ?? o["X"] ?? o.draw_odd);
      push("2", o.away ?? o["2"] ?? o.away_odd);

      events.push({
        fixtureId,
        league: { id: Number(raw.league_id ?? 0), name: String(raw.league_name ?? raw.league ?? "Oddspedia") },
        kickoff: raw.start_time ? new Date(String(raw.start_time)) : new Date(),
        status: "NS",
        home: { id: 0, name: String(home) },
        away: { id: 0, name: String(away) },
        odds,
      });
    }
    if (events.length === 0) throw new SourceError(this.id, "aucun match exploitable dans la réponse oddspedia");
    return filters.limit ? events.slice(0, filters.limit) : events;
  }
}
