import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { devig } from "@/lib/types";
import { groupOddsByMarket } from "@/lib/sources/pipeline";

export interface MarketLine {
  marketKey: string;
  selectionKey: string;
  /** Probabilités fair par source (déviguées sur le marché complet). */
  bySource: { source: string; prob: number; weight: number }[];
}

/** Poids marché par fiabilité (fallback si source_weights absent). */
const DEFAULT_WEIGHTS: Record<string, number> = {
  "1xbet": 0.95, // source principale live
  oddspedia: 0.9,
  sportytrader: 0.85,
  sportsiqo: 0.8,
  "api-football": 0.9, // backtest uniquement
};

export function sourceWeight(source: string, override?: Record<string, number>): number {
  if (override && override[source] !== undefined) return override[source]!;
  return DEFAULT_WEIGHTS[source] ?? 0.6;
}

/**
 * Dérive les lignes de marché d'un événement fusionné : pour chaque marché
 * (regroupé par marketKey), dévigue les cotes de chaque source et retourne
 * les probabilités fair par source.
 * Les marchés ne sont PAS codés en dur : ils proviennent des clés présentes.
 */
export function deriveMarketLines(
  event: NormalizedEvent,
  weights?: Record<string, number>,
): MarketLine[] {
  const groups = groupOddsByMarket(event.odds);
  // Regrouper par marché
  const byMarket = new Map<string, NormalizedOdd[]>();
  for (const o of event.odds) {
    const arr = byMarket.get(o.marketKey) ?? [];
    arr.push(o);
    byMarket.set(o.marketKey, arr);
  }

  const lines: MarketLine[] = [];
  for (const [marketKey, odds] of byMarket.entries()) {
    // Par marché, regrouper par source → set de sélections cohérent (au moins 2)
    const bySource = new Map<string, NormalizedOdd[]>();
    for (const o of odds) {
      const arr = bySource.get(o.source) ?? [];
      arr.push(o);
      bySource.set(o.source, arr);
    }
    const marketLines = new Map<string, { source: string; prob: number; weight: number }[]>();
    for (const [source, oddsOfSource] of bySource.entries()) {
      // Ne dévigue que les sources qui couvrent >= 2 sélections du même marché
      if (oddsOfSource.length < 2) continue;
      const fair = devig(oddsOfSource.map((o) => o.odd));
      oddsOfSource.forEach((o, i) => {
        const arr = marketLines.get(o.selectionKey) ?? [];
        arr.push({ source, prob: fair[i]!, weight: sourceWeight(source, weights) });
        marketLines.set(o.selectionKey, arr);
      });
    }
    for (const [selectionKey, bySourceArr] of marketLines.entries()) {
      lines.push({ marketKey, selectionKey, bySource: bySourceArr });
    }
  }
  // fallback: si aucun marché dévigué détecté, rien
  void groups;
  return lines;
}

/** Cote de référence par (marché, sélection) : la meilleure cote disponible parmi les sources. */
export function referenceOdds(event: NormalizedEvent): Record<string, number> {
  const out: Record<string, number> = {};
  for (const o of event.odds) {
    const k = `${o.marketKey}:${o.selectionKey}`;
    if (!out[k] || o.odd > out[k]!) out[k] = o.odd;
  }
  return out;
}

/**
 * Probabilité consensuelle marché par (marché, sélection) à partir des lignes déviguées.
 * Renvoie également les poids par source pour la confiance.
 */
export function consensusProbabilities(
  lines: MarketLine[],
): Record<string, { prob: number; sources: { source: string; prob: number; weight: number }[] }> {
  const out: Record<string, { prob: number; sources: { source: string; prob: number; weight: number }[] }> = {};
  for (const line of lines) {
    const totalW = line.bySource.reduce((s, x) => s + x.weight, 0);
    const prob = totalW > 0 ? line.bySource.reduce((s, x) => s + x.prob * x.weight, 0) / totalW : 0;
    out[`${line.marketKey}:${line.selectionKey}`] = { prob, sources: line.bySource };
  }
  return out;
}
