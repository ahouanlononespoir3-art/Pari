// Service de prédiction : combine modèle (Dixon-Coles) + consensus marché.

import type { NormalizedEvent, Prediction } from "@/lib/types";
import { poissonProbabilities, combinePrediction, type Probabilities } from "./predict";
import { deriveMarketLines, consensusProbabilities, referenceOdds } from "./market";

export interface TeamForm {
  goalsFor: number;
  goalsAgainst: number;
  matches: number;
  elo?: number;
}

export interface FixtureContext {
  home: TeamForm;
  away: TeamForm;
  leagueAvgGoals?: number;
}

const DEFAULT_AVG = 1.35;

export function lambdasFromContext(ctx: FixtureContext): { lambdaHome: number; lambdaAway: number } {
  const avg = ctx.leagueAvgGoals ?? DEFAULT_AVG;
  const safe = (v: number) => (Number.isFinite(v) && v > 0.1 ? v : avg);
  const homeAtk = ctx.home.matches > 0 ? safe(ctx.home.goalsFor / ctx.home.matches) : avg;
  const homeDef = ctx.home.matches > 0 ? safe(ctx.home.goalsAgainst / ctx.home.matches) : avg;
  const awayAtk = ctx.away.matches > 0 ? safe(ctx.away.goalsFor / ctx.away.matches) : avg;
  const awayDef = ctx.away.matches > 0 ? safe(ctx.away.goalsAgainst / ctx.away.matches) : avg;

  let lh = (homeAtk * awayDef) / avg;
  let la = (awayAtk * homeDef) / avg;
  const eloHome = ctx.home.elo ?? 1500;
  const eloAway = ctx.away.elo ?? 1500;
  const eloFactor = Math.max(0.75, Math.min(1.35, Math.exp(((eloHome - eloAway) / 400) * 0.25)));
  lh *= eloFactor;
  la /= eloFactor;
  return {
    lambdaHome: Math.max(0.2, Math.min(4.5, lh)),
    lambdaAway: Math.max(0.15, Math.min(4.5, la)),
  };
}

export function probabilitiesFromContext(ctx: FixtureContext): Probabilities {
  const { lambdaHome, lambdaAway } = lambdasFromContext(ctx);
  return poissonProbabilities(lambdaHome, lambdaAway);
}

/** Prédictions dérivées du modèle Poisson (marchés buts). */
function modelMarketKeys(): string[] {
  return ["1x2", "dc", "btts", ...["0.5", "1.5", "2.5", "3.5", "4.5", "5.5"].map((l) => `ou_${l}`)];
}

/**
 * Calcule toutes les prédictions d'un événement.
 * - 1X2, DC, O/U 0.5..5.5, BTTS : modèle Poisson + consensus marché.
 * - Handicap asiatique : probabilités issues de la matrice de scores (lignes
 *   réellement présentes dans les cotes).
 * - Marchés non modélisés (corners, cartons, HT/FT, buteur) : consensus marché
 *   avec contraction vers 0.5.
 */
export function predictEvent(
  event: NormalizedEvent,
  ctx: FixtureContext,
  weights?: Record<string, number>,
): Prediction[] {
  const probs = probabilitiesFromContext(ctx);
  const lines = deriveMarketLines(event, weights);
  const consensus = consensusProbabilities(lines);
  const refOdds = referenceOdds(event);
  const out: Prediction[] = [];

  const add = (marketKey: string, selectionKey: string, probModel: number, modelWeight?: number) => {
    const key = `${marketKey}:${selectionKey}`;
    const c = consensus[key];
    out.push(
      combinePrediction({
        fixtureId: event.fixtureId,
        marketKey,
        selectionKey,
        probModel,
        marketSources: c?.sources ?? [],
        refOdd: refOdds[key],
        modelWeight,
      }),
    );
  };

  add("1x2", "1", probs.homeWin);
  add("1x2", "X", probs.draw);
  add("1x2", "2", probs.awayWin);
  add("dc", "1X", probs.homeWin + probs.draw);
  add("dc", "12", probs.homeWin + probs.awayWin);
  add("dc", "X2", probs.draw + probs.awayWin);
  for (const line of ["0.5", "1.5", "2.5", "3.5", "4.5", "5.5"]) {
    const over = probs.over[line] ?? 0;
    add(`ou_${line}`, "over", over);
    add(`ou_${line}`, "under", 1 - over);
  }
  add("btts", "yes", probs.bttsYes);
  add("btts", "no", 1 - probs.bttsYes);

  // Handicap asiatique : uniquement les lignes réellement présentes dans les cotes.
  const ahLines = new Set<number>();
  for (const o of event.odds) {
    const m = o.marketKey.match(/^ah_(?:home|away)_([+-]?\d+(?:\.\d+)?)$/);
    if (m && m[1]) ahLines.add(parseFloat(m[1]));
  }
  for (const line of ahLines) {
    // side "home" avec ligne L => handicap L pour domicile ; "away" symétrique.
    const homeProb = ahProbability(probs.matrix, line);
    add(`ah_home_${line}`, "home", homeProb);
    add(`ah_away_${line}`, "away", 1 - homeProb);
  }

  // Marchés non modélisés : présents dans les cotes uniquement.
  const modelled = new Set(modelMarketKeys());
  for (const [key, c] of Object.entries(consensus)) {
    const sep = key.indexOf(":");
    const marketKey = key.slice(0, sep);
    const selectionKey = key.slice(sep + 1);
    if (!marketKey || !selectionKey) continue;
    if (modelled.has(marketKey) || ahLines.has(parseFloat(marketKey.replace(/^ah_(home|away)_/, "")))) continue;
    const probModel = 0.9 * c.prob + 0.1 * 0.5;
    add(marketKey, selectionKey, probModel, 0.2);
  }

  return out;
}

function ahProbability(matrix: number[][], line: number): number {
  let p = 0;
  for (let h = 0; h < matrix.length; h++) {
    for (let a = 0; a < (matrix[h]?.length ?? 0); a++) {
      if (h - a + line > 0.01) p += matrix[h]![a]!;
    }
  }
  return p;
}
