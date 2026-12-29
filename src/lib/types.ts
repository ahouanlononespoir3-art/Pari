// Types partagés entre adaptateurs, moteur et frontend.

/** Marché canonique : ex. "1x2", "dc", "ou_2.5", "btts", "ah_home_-1.5", "htft", "corners_9.5", "cards_3.5", "scorer". */
export type MarketKey = string;

/** Sélection canonique : "1" | "X" | "2" | "1X" | "X2" | "12" | "over" | "under" | "yes" | "no" | "1/1" … */
export type SelectionKey = string;

export interface NormalizedOdd {
  marketKey: MarketKey;
  selectionKey: SelectionKey;
  odd: number;
  source: string;
  bookmaker?: string;
  capturedAt: Date;
}

export interface NormalizedEvent {
  /** Ancrage : fixture id API-Football (0 si la source ne le fournit pas). */
  fixtureId: number;
  league: { id: number; name: string; country?: string; season?: number };
  kickoff: Date;
  status: string;
  home: { id: number; name: string };
  away: { id: number; name: string };
  score?: { home: number; away: number; htHome?: number; htAway?: number };
  odds: NormalizedOdd[];
  stats?: {
    xgHome?: number;
    xgAway?: number;
    cornersHome?: number;
    cornersAway?: number;
    cardsHome?: number;
    cardsAway?: number;
  };
}

/** Probabilité déviguée pour une sélection. */
export interface MarketSelection {
  marketKey: MarketKey;
  selectionKey: SelectionKey;
  odd: number;
  implied: number; // probabilité brute 1/odd
  fair: number;    // probabilité déviguée
}

export interface Prediction {
  fixtureId: number;
  marketKey: MarketKey;
  selectionKey: SelectionKey;
  probModel: number;
  probMarket: number | null;
  probFinal: number;
  confidence: number; // 0..1
  refOdd: number | null;
  value: number | null; // EV si cote disponible
  isValue: boolean;
  breakdown: {
    sources: { source: string; prob: number; weight: number }[];
    modelFactors: string[];
  };
}

/** Dévigorisation par méthode proportionnelle (simple et robuste). */
export function devig(odds: number[]): number[] {
  const sum = odds.reduce((s, o) => s + (o > 1 ? 1 / o : 0), 0);
  if (sum <= 0) return odds.map(() => 0);
  return odds.map((o) => (o > 1 ? 1 / o / sum : 0));
}

/** Expected value d'une mise de 1 unité. */
export function expectedValue(prob: number, odd: number): number {
  return prob * odd - 1;
}
