import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import { SourceError } from "./types";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { httpGetJson } from "./scraperUtils";

/**
 * Adaptateur 1xBet : SOURCE PRINCIPALE (fixtures + cotes live/multi-marchés).
 * Endpoint JSON public : /service-api/main-line-feed/v3/games1x2
 *   ?cfView=3&count=40&gr=662&grMode=4&lng=fr&ref=242
 *
 * Marchés reconnus (groupId 1xBet) :
 *   grp 1  -> 1X2                   types 1=domicile, 2=nul, 3=extérieur
 *   grp 8  -> double chance         types 4,5,6 (orientés par cohérence 1X2)
 *   grp 17 -> total buts O/U        types 9=over, 10=under, parameter=la ligne
 *   grp 2  -> handicap asiatique    types 7=domicile, 8=extérieur, parameter=ligne
 *   grp 19 -> les deux marquent     types 180=oui, 181=non
 * Les groupes 11581 / 99 / 2854 (1X2 bis, total asiatique, AH quart) sont
 * ignorés : orientation ambiguë, on ne devine jamais un marché.
 */

const MIRRORS = ["https://1xbet.bj", "https://1xbet54.com", "https://1xbet.com"];

interface XbGame {
  sport?: { id?: number; nameEng?: string };
  liga?: { id?: number; nameEng?: string; name?: string; countryName?: string };
  opponent1?: { fullNameEng?: string; fullName?: string };
  opponent2?: { fullNameEng?: string; fullName?: string };
  eventGroups?: XbGroup[];
  centralBlockEventGroups?: XbGroup[];
  id?: number;
  startTs?: number;
}

interface XbGroup {
  groupId?: number;
  events?: XbEvent[][];
}

interface XbEvent {
  type?: number;
  parameter?: number | null;
  cf?: number;
  isCenter?: boolean;
}

/**
 * Adaptateur 1xBet. Implémente SourceAdapter (fetchEvents) + expose
 * `fetchWithCotes` qui retourne les événements avec cotes.
 */
export class OneXBetAdapter implements SourceAdapter {
  readonly id = "1xbet";
  readonly metadata: SourceMetadata = {
    name: "1xBet",
    kind: "scraper",
    reliability: 0.92,
    baseUrl: MIRRORS[0],
  };

  private baseUrl: string;
  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl ?? MIRRORS[0];
  }

  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    const count = filters.limit ?? 40;
    const params = new URLSearchParams({
      cfView: "3",
      count: String(count),
      fcountry: String(filters.fcountry ?? 77), // 77 = toutes les ligues de football (obligatoire)
      gr: "662",
      grMode: "4",
      lng: "fr",
      ref: "242",
    });

    let lastError: unknown;
    for (const base of [this.baseUrl, ...MIRRORS.filter((b) => b !== this.baseUrl)]) {
      try {
        const data = await httpGetJson<XbGame[]>(this.id, `${base}/service-api/main-line-feed/v3/games1x2?${params}`, {
          timeoutMs: 8000,
        });
        if (!Array.isArray(data)) throw new SourceError(this.id, "réponse 1xbet non exploitable");
        const events = this.normalizeGames(data);
        if (events.length === 0) throw new SourceError(this.id, "aucun match football dans la réponse 1xbet");
        return events;
      } catch (e) {
        lastError = e;
      }
    }
    throw new SourceError(this.id, `tous les miroirs 1xBet indisponibles: ${(lastError as Error)?.message ?? "?"}`);
  }

  normalizeGames(games: XbGame[]): NormalizedEvent[] {
    const now = new Date();
    const events: NormalizedEvent[] = [];

    for (const g of games) {
      if (!g || g.sport?.id !== 1) continue; // football uniquement
      const home = g.opponent1?.fullNameEng ?? g.opponent1?.fullName;
      const away = g.opponent2?.fullNameEng ?? g.opponent2?.fullName;
      if (!home || !away) continue;
      const kickoff = g.startTs ? new Date(g.startTs * 1000) : now;

      const odds: NormalizedOdd[] = [];
      const push = (marketKey: string, selectionKey: string, odd: number | undefined) => {
        if (typeof odd !== "number" || !Number.isFinite(odd) || odd <= 1) return;
        odds.push({ marketKey, selectionKey, odd, source: this.id, bookmaker: "1xbet", capturedAt: now });
      };

      for (const grp of g.eventGroups ?? []) {
        switch (grp.groupId) {
          case 1: {
            // 1X2
            for (const col of grp.events ?? []) {
              const e = col[0];
              if (!e || e.cf === undefined) continue;
              if (e.type === 1) push("1x2", "1", e.cf);
              else if (e.type === 2) push("1x2", "X", e.cf);
              else if (e.type === 3) push("1x2", "2", e.cf);
            }
            break;
          }
          case 8: {
            // double chance brute (orientée à la fin avec 1X2)
            for (const col of grp.events ?? []) {
              const e = col[0];
              if (!e || e.cf === undefined) continue;
              push("dc_raw", String(e.type ?? ""), e.cf);
            }
            break;
          }
          case 17: {
            // total buts over/under (ligne centrale + toutes les lignes du bloc central)
            for (const e of flatten(grp.events)) {
              if (e.type === 9) push(`ou_${line(e)}`, "over", e.cf);
              else if (e.type === 10) push(`ou_${line(e)}`, "under", e.cf);
            }
            for (const c of g.centralBlockEventGroups ?? []) {
              if (c.groupId !== 17) continue;
              for (const e of flatten(c.events)) {
                if (e.type === 9) push(`ou_${line(e)}`, "over", e.cf);
                else if (e.type === 10) push(`ou_${line(e)}`, "under", e.cf);
              }
            }
            break;
          }
          case 2: {
            // handicap asiatique (domicile type 7, extérieur type 8)
            for (const e of flatten(grp.events)) {
              if (e.type === 7) push(`ah_home_${line(e)}`, "home", e.cf);
              // côté extérieur : 1xbet donne le handicap de l'extérieur => équivalent domicile = -ligne
              else if (e.type === 8) push(`ah_away_${-line(e)}`, "away", e.cf);
            }
            for (const c of g.centralBlockEventGroups ?? []) {
              if (c.groupId !== 2) continue;
              for (const e of flatten(c.events)) {
                if (e.type === 7) push(`ah_home_${line(e)}`, "home", e.cf);
                else if (e.type === 8) push(`ah_away_${-line(e)}`, "away", e.cf);
              }
            }
            break;
          }
          case 19: {
            // les deux équipes marquent
            for (const e of flatten(grp.events)) {
              if (e.type === 180) push("btts", "yes", e.cf);
              else if (e.type === 181) push("btts", "no", e.cf);
            }
            break;
          }
          case 15: {
            // total buts équipe domicile (11=over, 12=under)
            for (const e of flatten(grp.events)) {
              if (e.type === 11) push(`home_ou_${line(e)}`, "over", e.cf);
              else if (e.type === 12) push(`home_ou_${line(e)}`, "under", e.cf);
            }
            break;
          }
          case 62: {
            // total buts équipe extérieur (13=over, 14=under)
            for (const e of flatten(grp.events)) {
              if (e.type === 13) push(`away_ou_${line(e)}`, "over", e.cf);
              else if (e.type === 14) push(`away_ou_${line(e)}`, "under", e.cf);
            }
            break;
          }
          case 99: {
            // total asiatique over/under (3827=over, 3828=under)
            for (const e of flatten(grp.events)) {
              if (e.type === 3827) push(`ou_asia_${line(e)}`, "over", e.cf);
              else if (e.type === 3828) push(`ou_asia_${line(e)}`, "under", e.cf);
            }
            break;
          }
          case 2854: {
            // handicap asiatique quart : 3829 = domicile, 3830 = extérieur (même règle de signe)
            for (const e of flatten(grp.events)) {
              if (e.type === 3829) push(`ah_home_${line(e)}`, "home", e.cf);
              else if (e.type === 3830) push(`ah_away_${-line(e)}`, "away", e.cf);
            }
            break;
          }
          default:
            break; // 11581 (1X2 bis) ignoré : ambigu
        }
      }

      dedupeOdds(odds);
      orientDoubleChance(odds);

      events.push({
        fixtureId: g.id && g.id > 0 ? g.id : 0,
        league: { id: g.liga?.id ?? 0, name: g.liga?.nameEng ?? g.liga?.name ?? "1xBet", country: g.liga?.countryName },
        kickoff,
        status: "NS",
        home: { id: 0, name: home },
        away: { id: 0, name: away },
        odds,
      });
    }
    return events;
  }
}

function flatten(events: XbEvent[][] | undefined): XbEvent[] {
  return (events ?? []).flat();
}

function line(e: XbEvent): number {
  return e.parameter ?? 0;
}

/**
 * Dédoublonne les cotes : garde la première occurrence par (marketKey, selectionKey).
 * (le flux 1xbet répète parfois la ligne centrale dans centralBlockEventGroups)
 */
function dedupeOdds(odds: NormalizedOdd[]): void {
  const seen = new Set<string>();
  const out: NormalizedOdd[] = [];
  for (const o of odds) {
    const k = `${o.marketKey}|${o.selectionKey}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(o);
  }
  odds.length = 0;
  odds.push(...out);
}

/**
 * Oriente la double chance 1xBet (types 4/5/6) en 1X/12/X2 :
 * on calcule les probas brutes 1X2 puis on associe chaque cote DC à la
 * combinaison dont la proba implicite est la plus proche.
 */
function orientDoubleChance(odds: NormalizedOdd[]): void {
  const p1 = odds.find((o) => o.marketKey === "1x2" && o.selectionKey === "1");
  const pX = odds.find((o) => o.marketKey === "1x2" && o.selectionKey === "X");
  const p2 = odds.find((o) => o.marketKey === "1x2" && o.selectionKey === "2");
  const raw = odds.filter((o) => o.marketKey === "dc_raw");
  if (!p1 || !pX || !p2 || raw.length === 0) {
    // sans 1X2, on ne peut pas orienter : on retire les cotes DC
    const kept = odds.filter((o) => o.marketKey !== "dc_raw");
    odds.length = 0;
    odds.push(...kept);
    return;
  }

  const targets: { sel: string; prob: number }[] = [
    { sel: "1X", prob: 1 / p1.odd + 1 / pX.odd },
    { sel: "12", prob: 1 / p1.odd + 1 / p2.odd },
    { sel: "X2", prob: 1 / pX.odd + 1 / p2.odd },
  ];
  // On associe les cotes "dc_raw" aux combinaisons par ordre de plus proche distance
  const remaining = [...raw];
  const mapped: NormalizedOdd[] = [];
  const usedSel = new Set<string>();
  for (const t of targets) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const r = remaining[i]!;
      const d = Math.abs(1 / r.odd - t.prob);
      if (d < bestDist && !usedSel.has(t.sel)) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const r = remaining[bestIdx]!;
      usedSel.add(t.sel);
      mapped.push({ ...r, marketKey: "dc", selectionKey: t.sel });
      remaining.splice(bestIdx, 1);
    }
  }
  const kept = odds.filter((o) => o.marketKey !== "dc_raw");
  odds.length = 0;
  odds.push(...kept, ...mapped);
}
