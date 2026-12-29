// Moteur de prédiction v1 : Poisson / Dixon-Coles + consensus marché dévigué.
// Toutes les fonctions sont pures (testables, sans I/O).

import { devig, expectedValue } from "@/lib/types";
import type { Prediction } from "@/lib/types";

/** Factorial via lancement (petits n). */
const FACT = (() => {
  const f = [1];
  for (let i = 1; i <= 15; i++) f[i] = f[i - 1] * i;
  return f;
})();

function poissonPmf(k: number, lambda: number): number {
  if (k < 0 || !Number.isFinite(lambda) || lambda <= 0) return 0;
  return Math.exp(-lambda) * Math.pow(lambda, k) / FACT[k];
}

/** Matrice de scores 0..MAX_GOALS. */
const MAX_GOALS = 10;

function scoreMatrix(lambdaHome: number, lambdaAway: number, rho = 0): number[][] {
  const m: number[][] = [];
  let total = 0;
  for (let h = 0; h <= MAX_GOALS; h++) {
    m[h] = [];
    for (let a = 0; a <= MAX_GOALS; a++) {
      let p = poissonPmf(h, lambdaHome) * poissonPmf(a, lambdaAway);
      // Correction Dixon-Coles pour les faibles marques (0-0, 1-0, 0-1, 1-1)
      if (rho !== 0) {
        if (h === 0 && a === 0) p *= 1 - lambdaHome * lambdaAway * rho;
        else if (h === 0 && a === 1) p *= 1 + lambdaHome * rho;
        else if (h === 1 && a === 0) p *= 1 + lambdaAway * rho;
        else if (h === 1 && a === 1) p *= 1 - rho;
      }
      p = Math.max(0, p);
      m[h][a] = p;
      total += p;
    }
  }
  // renormaliser après correction
  for (let h = 0; h <= MAX_GOALS; h++) for (let a = 0; a <= MAX_GOALS; a++) m[h][a] /= total;
  return m;
}

export interface TeamStrength {
  /** Buts attendus marqués par l'équipe à domicile. */
  attackHome: number;
  attackAway: number;
  /** Buts attendus encaissés à domicile / extérieur. */
  defenseHome: number;
  defenseAway: number;
}

export interface ModelInputs {
  home: TeamStrength;
  away: TeamStrength;
  /** Facteur de forme récente (1.0 = neutre). */
  homeFormFactor?: number;
  awayFormFactor?: number;
  /** xG par match (si disponible) pour ajuster les forces. */
  homeXg?: number;
  awayXg?: number;
  /** Forcer un rho Dixon-Coles (défaut -0.03). */
  rho?: number;
}

export interface Probabilities {
  homeWin: number;
  draw: number;
  awayWin: number;
  over: Record<string, number>; // clé "0.5" -> P(over 0.5)
  bttsYes: number;
  /** Buts attendus (affichage). */
  lambdaHome: number;
  lambdaAway: number;
  /** Matrice pour handicaps / HT-FT éventuels. */
  matrix: number[][];
}

/** Calcule toutes les probabilités du modèle à partir de lambda domicile/extérieur. */
export function poissonProbabilities(
  lambdaHome: number,
  lambdaAway: number,
  rho = -0.03,
): Probabilities {
  const m = scoreMatrix(Math.max(0.05, lambdaHome), Math.max(0.05, lambdaAway), rho);
  let homeWin = 0, draw = 0, awayWin = 0, bttsYes = 0;
  const overs: Record<string, number> = {};
  for (const line of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]) overs[String(line)] = 0;

  for (let h = 0; h <= MAX_GOALS; h++) {
    for (let a = 0; a <= MAX_GOALS; a++) {
      const p = m[h][a];
      if (h > a) homeWin += p;
      else if (h === a) draw += p;
      else awayWin += p;
      if (h > 0 && a > 0) bttsYes += p;
      const total = h + a;
      for (const line of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]) {
        if (total > line) overs[String(line)] += p;
      }
    }
  }
  return { homeWin, draw, awayWin, over: overs, bttsYes, lambdaHome, lambdaAway, matrix: m };
}

/** Attendus de buts à partir d'une force attaque/défense simple. */
export function expectedGoals(
  homeAtk: number,
  awayDef: number,
  awayAtk: number,
  homeDef: number,
  leagueAvgHome = 1.5,
  leagueAvgAway = 1.2,
): { lambdaHome: number; lambdaAway: number } {
  const lambdaHome = Math.max(0.1, homeAtk * awayDef * leagueAvgHome);
  const lambdaAway = Math.max(0.1, awayAtk * homeDef * leagueAvgAway);
  return { lambdaHome, lambdaAway };
}

/** Estime les forces (attaque/défense) depuis les buts marqués/encaissés moyens. */
export function strengthsFromAverages(
  homeGoalsFor: number,
  homeGoalsAgainst: number,
  awayGoalsFor: number,
  awayGoalsAgainst: number,
  leagueAvg = 1.35,
): { home: TeamStrength; away: TeamStrength } {
  return {
    home: {
      attackHome: homeGoalsFor / leagueAvg,
      attackAway: homeGoalsFor / leagueAvg,
      defenseHome: homeGoalsAgainst / leagueAvg,
      defenseAway: homeGoalsAgainst / leagueAvg,
    },
    away: {
      attackHome: awayGoalsFor / leagueAvg,
      attackAway: awayGoalsFor / leagueAvg,
      defenseHome: awayGoalsAgainst / leagueAvg,
      defenseAway: awayGoalsAgainst / leagueAvg,
    },
  };
}

// ───── Déviguer et consensus marché ─────

export interface MarketQuote {
  source: string;
  odd: number;
  /** Fiabilité de la source (0..1). */
  weight: number;
}

/** Consensus pondéré des probabilités déviguées par source, pour un marché. */
export function consensusMarket(
  quotesBySource: Record<string, MarketQuote[]>,
): { fairBySelection: Record<string, number>; sources: { source: string; prob: number; weight: number }[] } {
  // Chaque source fournit ses cotes pour les sélections d'un même marché.
  // On dévigue par source puis on prend la moyenne pondérée.
  const acc: Record<string, { weighted: number; totalW: number }> = {};
  const srcSummary: { source: string; prob: number; weight: number }[] = [];

  for (const [source, quotes] of Object.entries(quotesBySource)) {
    if (quotes.length === 0) continue;
    const odds = quotes.map((q) => q.odd);
    const fair = devig(odds);
    const avgWeight = quotes.reduce((s, q) => s + q.weight, 0) / quotes.length;
    quotes.forEach((q, i) => {
      const sel = `${q.source}:${i}`; // clé locale
      const cur = acc[sel] ?? { weighted: 0, totalW: 0 };
      cur.weighted += fair[i]! * avgWeight;
      cur.totalW += avgWeight;
      acc[sel] = cur;
    });
    srcSummary.push({ source, prob: fair[0] ?? 0, weight: avgWeight });
  }

  // Ici on simplifie : le caller regroupe déjà les sélections sous la même clé.
  // La probabilité par sélection est passée au caller via l'ordre.
  return {
    fairBySelection: Object.fromEntries(
      Object.entries(acc).map(([k, v]) => [k, v.totalW > 0 ? v.weighted / v.totalW : 0]),
    ),
    sources: srcSummary,
  };
}

// ───── Fusion modèle + marché → Prediction ─────

export interface CombineInput {
  fixtureId: number;
  marketKey: string;
  selectionKey: string;
  probModel: number;
  /** Probabilités marché par source (moyennes déviguées) avec poids. */
  marketSources: { source: string; prob: number; weight: number }[];
  /** Cote de référence (cote déviguée inverse) si disponible. */
  refOdd?: number;
  /** Poids du modèle vs marché (défaut 0.45 modèle / 0.55 marché). */
  modelWeight?: number;
}

export function combinePrediction(input: CombineInput): Prediction {
  const mktSources = input.marketSources.filter((s) => s.weight > 0);
  const totalMarketW = mktSources.reduce((s, x) => s + x.weight, 0);
  const probMarket = totalMarketW > 0
    ? mktSources.reduce((s, x) => s + x.prob * x.weight, 0) / totalMarketW
    : null;

  const mw = input.modelWeight ?? 0.45;
  const probFinal =
    probMarket !== null
      ? mw * input.probModel + (1 - mw) * probMarket
      : input.probModel;

  // Confiance : accord entre sources + poids total + écart au hasard
  const agreement =
    probMarket !== null && input.probModel > 0
      ? 1 - Math.min(1, Math.abs(input.probModel - probMarket) / Math.max(0.05, probMarket))
      : 0.5;
  const weightConf = Math.min(1, totalMarketW);
  const confidence = Math.max(0, Math.min(1, 0.4 * agreement + 0.3 * weightConf + 0.3 * probFinal));

  const refOdd = input.refOdd ?? (probMarket && probMarket > 0 ? 1 / probMarket : undefined) ?? null;
  const value = refOdd ? expectedValue(probFinal, refOdd) : null;

  return {
    fixtureId: input.fixtureId,
    marketKey: input.marketKey,
    selectionKey: input.selectionKey,
    probModel: input.probModel,
    probMarket,
    probFinal,
    confidence,
    refOdd,
    value,
    isValue: value !== null && value > 0.03, // seuil EV > 3%
    breakdown: {
      sources: mktSources,
      modelFactors: [],
    },
  };
}

/**
 * Prédictions d'un match complet (1X2, DC, O/U 0.5–5.5, BTTS) à partir
 * des lambdas et des cotes marché disponibles.
 */
export function predictAllMarkets(
  fixtureId: number,
  probabilities: Probabilities,
  marketFair: Record<string, number>, // clé "market:selection" → prob marché
  marketSources: { marketKey: string; selectionKey: string; source: string; prob: number; weight: number }[],
  refOdds: Record<string, number>,
): Prediction[] {
  const out: Prediction[] = [];
  const add = (marketKey: string, selectionKeys: string[], modelProbs: number[]) => {
    selectionKeys.forEach((sel, i) => {
      const key = `${marketKey}:${sel}`;
      const src = marketSources
        .filter((s) => s.marketKey === marketKey && s.selectionKey === sel)
        .map((s) => ({ source: s.source, prob: s.prob, weight: s.weight }));
      const refOdd = refOdds[key];
      out.push(
        combinePrediction({
          fixtureId,
          marketKey,
          selectionKey: sel,
          probModel: modelProbs[i]!,
          marketSources: src.length > 0 ? src : marketFair[key] ? [{ source: "market-consensus", prob: marketFair[key]!, weight: 0.6 }] : [],
          refOdd,
        }),
      );
    });
  };

  add("1x2", ["1", "X", "2"], [probabilities.homeWin, probabilities.draw, probabilities.awayWin]);
  add(
    "dc",
    ["1X", "12", "X2"],
    [
      probabilities.homeWin + probabilities.draw,
      probabilities.homeWin + probabilities.awayWin,
      probabilities.draw + probabilities.awayWin,
    ],
  );
  for (const line of ["0.5", "1.5", "2.5", "3.5", "4.5", "5.5"]) {
    const over = probabilities.over[line] ?? 0;
    add(`ou_${line}`, ["over", "under"], [over, 1 - over]);
  }
  add("btts", ["yes", "no"], [probabilities.bttsYes, 1 - probabilities.bttsYes]);

  return out;
}
