import type { SourceAdapter } from "./types";
import { apiFootball } from "./apiFootball";
import { OneXBetAdapter } from "./oneXBet";
import { OddspediaAdapter } from "./oddspedia";
import { SportyTraderAdapter } from "./sportyTrader";
import { SportsiqoAdapter } from "./sportsiqo";
import { UnderstatAdapter, FBrefAdapter } from "./understat";

/**
 * Sources du pipeline LIVE (matchs à venir + cotes).
 * 1xBet est la source principale : fixtures + cotes multi-marchés en un appel.
 * API-Football n'est PAS dans cette liste : c'est la source d'historique/backtest
 * (voir src/lib/backtest/fetchHistory.ts). On l'exporte quand même par id pour
 * les scripts de backtest.
 */
export function getLiveSources(): SourceAdapter[] {
  return [
    new OneXBetAdapter(),
    new OddspediaAdapter(),
    new SportyTraderAdapter(),
    new SportsiqoAdapter(),
    new UnderstatAdapter(),
    new FBrefAdapter(),
  ];
}

/** Toutes les sources connues (live + backtest). */
export function getAllSources(): SourceAdapter[] {
  return [apiFootball, ...getLiveSources()];
}

export function getSource(id: string): SourceAdapter | undefined {
  return getAllSources().find((s) => s.id === id);
}

export { apiFootball };
