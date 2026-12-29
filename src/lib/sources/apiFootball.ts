import type { SourceAdapter, SourceFilters, CacheStore, SourceMetadata } from "./types";
import { SourceError } from "./types";
import { createDbCache } from "@/lib/db/cache";
import { env } from "@/lib/env";
import type { NormalizedEvent, NormalizedOdd, MarketKey } from "@/lib/types";

/**
 * Client API-Football (https://v3.football.api-sports.io).
 *
 * - Header d'auth : `x-apisports-key`.
 * - Récupère fixtures, cotes (odds), stats, classements.
 * - Cache les réponses dans raw_snapshots (TTL court pour fixtures, long pour référentiels).
 * - Gère les 429 / erreurs 4xx et transforme tout en SourceError.
 * - Batching : par lot d'IDs (fixtures) pour économiser le quota.
 *
 * Quota free = 100 requêtes/jour : chaque appel distingue par fixture vault
 * par API (déjà en DB) grâce à `profitCache`, basé sur l'heure de capture.
 */

const BASE = "https://v3.football.api-sports.io";

type ApiResp<T> = {
  get: string;
  parameters: Record<string, unknown>;
  errors: string[] | Record<string, string>;
  results: number;
  paging?: { current: number; total: number };
  response: T;
};

interface ApiOddSelection {
  id: string;
  name: string;
  value: string; // pour les over/under, ex "2.5"
  odd: string;
}

interface ApiBookmaker {
  id: number;
  name: string;
  bets: {
    id: number;
    name: string;
    values: ApiOddSelection[];
  }[];
}

interface ApiFixture {
  fixture: {
    id: number;
    referee?: string | null;
    timezone: string;
    date: string;
    timestamp: number;
    status: { long: string; short: string; elapsed: number | null };
    venue?: { name?: string; city?: string } | null;
  };
  league: {
    id: number;
    name: string;
    country: string;
    season: number;
    round?: string;
  };
  teams: {
    home: { id: number; name: string; logo?: string; winner?: boolean | null };
    away: { id: number; name: string; logo?: string; winner?: boolean | null };
  };
  goals?: { home: number | null; away: number | null };
  score?: {
    halftime?: { home: number | null; away: number | null };
    fulltime?: { home: number | null; away: number | null };
  };
}

const FIXTURES_TTL = 60 * 12; // 12 min
const ODDS_TTL = 60 * 20; // 20 min

/** Normalise le nom de marché bet ID API-Football → MarketKey canonique. */
function mapBetName(name: string, value: string): { marketKey: MarketKey; selectionKey: string } | null {
  const n = name.toLowerCase();
  const v = value.toLowerCase();
  const u = v.startsWith("over ");
  const h = v.startsWith("home ");

  if (n === "match winner") {
    if (v === "home") return { marketKey: "1x2", selectionKey: "1" };
    if (v === "draw") return { marketKey: "1x2", selectionKey: "X" };
    if (v === "away") return { marketKey: "1x2", selectionKey: "2" };
  }
  if (n === "double chance") {
    if (v === "1x") return { marketKey: "dc", selectionKey: "1X" };
    if (v === "12") return { marketKey: "dc", selectionKey: "12" };
    if (v === "x2") return { marketKey: "dc", selectionKey: "X2" };
  }
  const m = n.match(/^goals over\/under$/);
  if (m) {
    const line = value.trim();
    const key = `ou_${line}` as MarketKey;
    if (u) return { marketKey: key, selectionKey: "over" };
    if (v.startsWith("under ")) return { marketKey: key, selectionKey: "under" };
  }
  if (n === "both teams score") {
    if (v === "yes") return { marketKey: "btts", selectionKey: "yes" };
    if (v === "no") return { marketKey: "btts", selectionKey: "no" };
  }
  if (n === "asian handicap" || n === "asian handicap (full time)") {
    const m2 = value.match(/^([+-]?\d+(?:\.\d+)?)$/);
    if (m2 && m2[1]) {
      const line = m2[1];
      if (h) return { marketKey: `ah_home_${line}` as MarketKey, selectionKey: "home" };
      if (v.startsWith("away ")) return { marketKey: `ah_away_${line}` as MarketKey, selectionKey: "away" };
    }
  }
  return null;
}

export class ApiFootballAdapter implements SourceAdapter {
  readonly id = "api-football";
  readonly metadata: SourceMetadata = {
    name: "API-Football",
    kind: "api",
    reliability: 0.95,
    baseUrl: BASE,
  };
  private cache: CacheStore;

  constructor() {
    if (!env.apiFootballKey) {
      console.error("[api-football] API_FOOTBALL_KEY manquante (source inactive).");
    }
    // Cache DB (stocke aussi la réponse brute). Redis peut être branché plus tard.
    this.cache = createDbCache(this.id);
  }

  private get headers() {
    return {
      "x-apisports-key": env.apiFootballKey ?? "",
      "content-type": "application/json",
    };
  }

  private async request<T>(path: string, key: string, cacheTtl: number): Promise<T> {
    // 1) cache
    const cached = await this.cache.get<ApiResp<T>>(key);
    if (cached) return cached.response as T;

    if (!env.apiFootballKey) {
      throw new SourceError(this.id, "API_FOOTBALL_KEY non configurée");
    }
    // 2) fetch
    let res: Response;
    try {
      res = await fetch(BASE + path, { headers: this.headers, next: { revalidate: cacheTtl } });
    } catch (e) {
      throw new SourceError(this.id, `fetch failed: ${(e as Error).message}`);
    }
    // 3) erreurs / 429
    if (res.status === 429) {
      throw new SourceError(this.id, "rate limit atteint (429)", 429, true);
    }
    if (!res.ok) {
      throw new SourceError(this.id, `HTTP ${res.status}`, res.status);
    }
    const json = (await res.json()) as ApiResp<T>;
    if (json.errors && Object.keys(json.errors).length > 0) {
      const msg = typeof json.errors === "string" ? json.errors : JSON.stringify(json.errors);
      // 429 est parfois retourné en body au lieu du statut
      if (/limit|quota|too many/i.test(msg)) {
        throw new SourceError(this.id, "rate limit", 429, true);
      }
      throw new SourceError(this.id, `api error: ${msg}`);
    }
    // 4) cache la réponse brute
    await this.cache.set(key, json, cacheTtl);
    return json.response as T;
  }

  /** Fixtures (statut + équipes + buts) avec support des ids multiples (batching). */
  async fetchFixtures(filters: SourceFilters): Promise<NormalizedEvent[]> {
    const params = new URLSearchParams();
    if (filters.leagueId) params.set("league", String(filters.leagueId));
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
    if (filters.status) params.set("status", filters.status);
    if (filters.season) params.set("season", String(filters.season));
    if (filters.ids) params.set("ids", filters.ids);
    if (!filters.season && !filters.ids && !filters.from) {
      // défaut : saison courante, 2025/26
      params.set("season", String(new Date().getFullYear() - (new Date().getMonth() < 6 ? 1 : 0)));
    }

    // une seule query par défaut : "timezone" explicit pour être déterministe
    params.set("timezone", "Europe/Paris");

    const key = `fixtures:${params.toString()}`;
    const fixtures = await this.request<ApiFixture[]>(`/fixtures?${params.toString()}`, key, FIXTURES_TTL);
    return this.normalizeFixtures(fixtures);
  }

  /** Cotes (bets) pour une liste de fixture ids (batch: jusqu'à 20 par appel). */
  async fetchOdds(filters: SourceFilters): Promise<NormalizedEvent[]> {
    const params = new URLSearchParams();
    // bookmaker id 2 = Bet365 (source fiable), sinon on prend tout
    if (filters.ids) params.set("fixture", filters.ids);

    const key = `odds:${params.toString()}`;
    const odds = await this.request<ApiFixture[]>(`/odds?${params.toString()}`, key, ODDS_TTL);
    return this.normalizeFixtures(odds);
  }

  /** Plan d'abonnement (Free = pas d'accès aux cotes ni aux saisons futures). */
  async getPlan(): Promise<string> {
    try {
      const r = await this.request<{ subscription?: { plan?: string } }[]>("/status", "status:plan", 60 * 60 * 6);
      return r[0]?.subscription?.plan ?? "unknown";
    } catch {
      return "unknown";
    }
  }

  /** Récupère les fixtures ET leurs cotes (si le plan le permet). */
  async fetchEvents(filters: SourceFilters): Promise<NormalizedEvent[]> {
    const fixtures = await this.fetchFixtures(filters);
    if (fixtures.length === 0) return [];

    // Le plan Free n'a pas accès à /odds : on évite de gaspiller le quota.
    const plan = await this.getPlan();
    if (plan.toLowerCase() === "free") {
      return fixtures.map((f) => ({ ...f, odds: [] }));
    }

    // Batching des ids (API accepte plusieurs ids séparés par "-")
    const idBatches: string[] = [];
    for (let i = 0; i < fixtures.length; i += 20) {
      idBatches.push(fixtures.slice(i, i + 20).map((f) => f.fixtureId).join("-"));
    }
    const events: NormalizedEvent[][] = [];
    for (const batch of idBatches) {
      try {
        events.push(await this.fetchOdds({ ids: batch }));
      } catch (e) {
        const se = e as SourceError;
        if (se.isRateLimit) {
          console.warn("[api-football] rate limit pendant fetchOdds, on continue sans cotes.");
          break;
        }
        console.warn(`[api-football] fetchOdds échoué: ${se.message}`);
      }
    }
    const oddsByFixture = new Map<number, NormalizedEvent>();
    for (const ev of events.flat()) oddsByFixture.set(ev.fixtureId, ev);

    return fixtures.map((f) => {
      const o = oddsByFixture.get(f.fixtureId);
      return { ...f, odds: o?.odds ?? [] };
    });
  }

  // ───── Normalisation ─────

  normalizeFixtures(fixtures: ApiFixture[]): NormalizedEvent[] {
    return fixtures.map((f) => {
      const odds: NormalizedOdd[] = [];
      const bm = (f as unknown as { bookmakers?: ApiBookmaker[] }).bookmakers;
      if (bm) {
        for (const book of bm) {
          for (const bet of book.bets) {
            for (const val of bet.values) {
              const mapped = mapBetName(bet.name, val.name);
              if (!mapped) continue;
              const o = parseFloat(val.odd);
              if (!Number.isFinite(o) || o <= 1) continue;
              odds.push({
                marketKey: mapped.marketKey,
                selectionKey: mapped.selectionKey,
                odd: o,
                source: this.id,
                bookmaker: book.name,
                capturedAt: new Date(),
              });
            }
          }
        }
      }
      return {
        fixtureId: f.fixture.id,
        league: {
          id: f.league.id,
          name: f.league.name,
          country: f.league.country,
          season: f.league.season,
        },
        kickoff: new Date(f.fixture.date),
        status: f.fixture.status.short,
        home: { id: f.teams.home.id, name: f.teams.home.name },
        away: { id: f.teams.away.id, name: f.teams.away.name },
        score:
          f.goals && f.goals.home !== null && f.goals.away !== null
            ? {
                home: f.goals.home ?? 0,
                away: f.goals.away ?? 0,
                htHome: f.score?.halftime?.home ?? undefined,
                htAway: f.score?.halftime?.away ?? undefined,
              }
            : undefined,
        odds,
      };
    });
  }

  /** Vérifie que la clé est valide (endpoint status). */
  async healthCheck(): Promise<boolean> {
    try {
      const r = await this.request<{ account: { firstname: string } }[]>("/status", "status", 60);
      return r.length > 0;
    } catch {
      return false;
    }
  }
}

/** Client par défaut, singleton. */
export const apiFootball = new ApiFootballAdapter();
