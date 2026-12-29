import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import { SourceError } from "./types";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { httpGetJson } from "./scraperUtils";

/**
 * Adaptateur Sportytrader (comparateur de cotes). JSON public de leur widget.
 */
export class SportyTraderAdapter implements SourceAdapter {
  readonly id = "sportytrader";
  readonly metadata: SourceMetadata = {
    name: "Sportytrader",
    kind: "scraper",
    reliability: 0.85,
    baseUrl: "https://www.sportytrader.com",
  };

  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    const url = "https://www.sportytrader.com/fr/cotes-match/football/";
    const data = await httpGetJson<Record<string, unknown>>(this.id, url, { timeoutMs: 8000 }).catch(
      () => null,
    );
    // Si la page n'est pas JSON (HTML), l'adaptateur échoue proprement.
    if (!data) throw new SourceError(this.id, "sportytrader ne renvoie pas de JSON exploitable en serverless");

    const list =
      (Array.isArray(data) ? data : (data.matches ?? data.events ?? data.data ?? [])) as unknown[];
    const events: NormalizedEvent[] = [];
    for (const raw of (Array.isArray(list) ? list : []) as Record<string, unknown>[]) {
      const home = raw.home ?? raw.homeName;
      const away = raw.away ?? raw.awayName;
      if (!home || !away) continue;
      const fixtureId = Number(raw.id ?? raw.match_id ?? 0);
      if (!fixtureId) continue;
      const odds: NormalizedOdd[] = [];
      const push = (sel: string, v: unknown) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 1)
          odds.push({ marketKey: "1x2", selectionKey: sel, odd: n, source: this.id, bookmaker: "sportytrader-best", capturedAt: new Date() });
      };
      push("1", raw.home_odd ?? raw.odd1 ?? raw.homeOdds);
      push("X", raw.draw_odd ?? raw.oddX ?? raw.drawOdds);
      push("2", raw.away_odd ?? raw.odd2 ?? raw.awayOdds);
      events.push({
        fixtureId,
        league: { id: Number(raw.competition_id ?? 0), name: String(raw.competition ?? "Sportytrader") },
        kickoff: raw.date ? new Date(String(raw.date)) : new Date(),
        status: "NS",
        home: { id: 0, name: String(home) },
        away: { id: 0, name: String(away) },
        odds,
      });
    }
    if (events.length === 0) throw new SourceError(this.id, "aucun match exploitable (sportytrader)");
    return filters.limit ? events.slice(0, filters.limit) : events;
  }
}
