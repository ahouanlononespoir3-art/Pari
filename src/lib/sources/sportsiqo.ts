import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import { SourceError } from "./types";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { httpGetJson } from "./scraperUtils";

/**
 * Adaptateur Sportsiqo (cotes agrégées). JSON public, parsing défensif.
 */
export class SportsiqoAdapter implements SourceAdapter {
  readonly id = "sportsiqo";
  readonly metadata: SourceMetadata = {
    name: "Sportsiqo",
    kind: "scraper",
    reliability: 0.8,
    baseUrl: "https://sportsiqo.com",
  };

  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    const url = "https://sportsiqo.com/api/matches?status=upcoming&sport=football";
    const data = await httpGetJson<Record<string, unknown>>(this.id, url, { timeoutMs: 8000 });

    const list = (Array.isArray(data) ? data : (data.matches ?? data.events ?? data.data ?? [])) as unknown[];
    const events: NormalizedEvent[] = [];
    for (const raw of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
      const home = raw.home ?? raw.home_team ?? raw.homeTeam;
      const away = raw.away ?? raw.away_team ?? raw.awayTeam;
      if (!home || !away) continue;
      const fixtureId = Number(raw.id ?? raw.match_id ?? 0);
      if (!fixtureId) continue;
      const odds: NormalizedOdd[] = [];
      const o = (raw.odds ?? {}) as Record<string, unknown>;
      const push = (sel: string, v: unknown) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 1)
          odds.push({ marketKey: "1x2", selectionKey: sel, odd: n, source: this.id, bookmaker: "sportsiqo", capturedAt: new Date() });
      };
      push("1", o.home ?? o["1"]);
      push("X", o.draw ?? o["X"]);
      push("2", o.away ?? o["2"]);
      events.push({
        fixtureId,
        league: { id: Number(raw.league_id ?? 0), name: String(raw.league ?? "Sportsiqo") },
        kickoff: raw.kickoff ? new Date(String(raw.kickoff)) : new Date(),
        status: "NS",
        home: { id: 0, name: String(home) },
        away: { id: 0, name: String(away) },
        odds,
      });
    }
    if (events.length === 0) throw new SourceError(this.id, "aucun match exploitable (sportsiqo)");
    return filters.limit ? events.slice(0, filters.limit) : events;
  }
}
