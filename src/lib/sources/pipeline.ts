// Pipeline de normalisation : fusion multi-sources autour de l'ID API-Football.

import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { canonTeam } from "@/lib/sources/scraperUtils";

/** Clé de matching entre sources (équipes normalisées + jour). */
export function matchKey(e: Pick<NormalizedEvent, "home" | "away" | "kickoff">): string {
  const day = e.kickoff.toISOString().slice(0, 10);
  return `${canonTeam(e.home.name)}|${canonTeam(e.away.name)}|${day}`;
}

export function fixtureKey(id: number): string {
  return `fixture:${id}`;
}

export interface MergedEvent extends NormalizedEvent {
  /** IDs des sources ayant contribué. */
  sources: string[];
}

/**
 * Fusionne les événements de plusieurs sources.
 * - L'événement API-Football (id > 0 et source "api-football") est l'ancre.
 * - Les autres sources sont rattachées par fixtureId si présent, sinon par
 *   matchKey normalisée.
 * - Les cotes sont conservées par source (pas de dédoublonnage des cotes).
 */
export function mergeEvents(eventsBySource: Record<string, NormalizedEvent[]>): MergedEvent[] {
  const byFixture = new Map<number, MergedEvent>();
  const byMatchKey = new Map<string, MergedEvent>();
  const orphans: MergedEvent[] = [];

  const anchorFirst: NormalizedEvent[] = [];
  const others: NormalizedEvent[] = [];
  for (const evs of Object.values(eventsBySource)) {
    for (const ev of evs) {
      if (ev.fixtureId > 0) anchorFirst.push(ev);
      else others.push(ev);
    }
  }

  const upsert = (ev: NormalizedEvent, sourceId: string) => {
    const existing =
      (ev.fixtureId > 0 ? byFixture.get(ev.fixtureId) : undefined) ??
      byMatchKey.get(matchKey(ev));
    if (existing) {
      existing.odds = mergeOdds(existing.odds, ev.odds);
      existing.sources = [...new Set([...existing.sources, sourceId])];
      if (ev.stats) existing.stats = { ...existing.stats, ...ev.stats };
      return existing;
    }
    const merged: MergedEvent = { ...ev, sources: [sourceId] };
    if (ev.fixtureId > 0) byFixture.set(ev.fixtureId, merged);
    byMatchKey.set(matchKey(ev), merged);
    return merged;
  };

  for (const ev of anchorFirst) {
    if (!ev.fixtureId) continue;
    if (!byFixture.has(ev.fixtureId)) upsert(ev, ev.odds[0]?.source ?? inferSource(ev));
    else upsert(ev, ev.odds[0]?.source ?? inferSource(ev));
  }
  for (const ev of others) {
    const matched = byMatchKey.get(matchKey(ev));
    if (matched) {
      matched.odds = mergeOdds(matched.odds, ev.odds);
      matched.sources = [...new Set([...matched.sources, inferSource(ev)])];
    } else {
      const m = upsert(ev, inferSource(ev));
      orphans.push(m);
    }
  }

  const result = new Set<MergedEvent>([...byFixture.values(), ...orphans]);
  for (const m of byMatchKey.values()) result.add(m);
  return [...result];
}

function inferSource(ev: NormalizedEvent): string {
  return ev.odds[0]?.source ?? "unknown";
}

/** Fusionne deux listes de cotes : garde la plus récente par (source, marché, sélection). */
export function mergeOdds(a: NormalizedOdd[], b: NormalizedOdd[]): NormalizedOdd[] {
  const map = new Map<string, NormalizedOdd>();
  for (const o of [...a, ...b]) {
    const k = `${o.source}|${o.bookmaker ?? ""}|${o.marketKey}|${o.selectionKey}`;
    const prev = map.get(k);
    if (!prev || o.capturedAt.getTime() >= prev.capturedAt.getTime()) map.set(k, o);
  }
  return [...map.values()];
}

/** Regroupe les cotes d'un match par (marché, sélection) avec leurs sources. */
export function groupOddsByMarket(
  odds: NormalizedOdd[],
): { marketKey: string; selectionKey: string; quotes: { source: string; bookmaker?: string; odd: number }[] }[] {
  const map = new Map<string, { marketKey: string; selectionKey: string; quotes: { source: string; bookmaker?: string; odd: number }[] }>();
  for (const o of odds) {
    const k = `${o.marketKey}::${o.selectionKey}`;
    let e = map.get(k);
    if (!e) {
      e = { marketKey: o.marketKey, selectionKey: o.selectionKey, quotes: [] };
      map.set(k, e);
    }
    // Une cote par source (on prend la dernière)
    const idx = e.quotes.findIndex((q) => q.source === o.source && q.bookmaker === o.bookmaker);
    const q = { source: o.source, bookmaker: o.bookmaker, odd: o.odd };
    if (idx >= 0) e.quotes.splice(idx, 1);
    e.quotes.push(q);
  }
  return [...map.values()];
}
