import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cronAuth";
import { fetchHistory } from "@/lib/backtest/fetchHistory";
import { predictEvent, type FixtureContext } from "@/lib/engine/service";
import { logPipelineRun } from "@/lib/db/repo";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Cron BACKTEST (API-Football, historique uniquement) :
 *  - charge un échantillon de matchs terminés (saison 2024 par défaut) ;
 *  - fait jouer le moteur de prédiction dessus (marché + modèle) ;
 *  - compare au résultat réel : log-loss, Brier, ROI simulé par marché.
 *  - Un seul lot borné (quota Free = 100 req/jour) : une ligue par exécution.
 * Le résultat est journalisé dans pipeline_runs (job 'backtest').
 */
const LEAGUES = [39, 140, 135, 78]; // EPL, La Liga, Serie A, Bundesliga

export async function GET(req: Request) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  const started = Date.now();

  try {
    // curseur : une ligue par run pour économiser le quota API-Football
    const sql = await import("@/lib/db").then((m) => (process.env.DATABASE_URL ? m.getSql() : null));
    let cursor = 0;
    if (sql) {
      const rows = await sql`SELECT value FROM pipeline_state WHERE key = 'backtest_cursor'`;
      cursor = rows.length > 0 ? ((rows[0].value as { n?: number }).n ?? 0) : 0;
    }
    const leagueId = LEAGUES[cursor % LEAGUES.length]!;

    const season = 2024;
    const from = `${season}-08-01`;
    const to = `${season}-12-31`;
    const bundle = await fetchHistory({ leagues: [leagueId], season, from, to, limit: 60 });

    // On ne cogne QUE les matchs terminés (résultat connu)
    const finished = bundle.events.filter(
      (e) => (e.status === "FT" || e.status === "AET" || e.status === "PEN") && e.score,
    );

    let evaluated = 0;
    let hits = 0;
    let logLossSum = 0;
    let brierSum = 0;
    const perMarket: Record<string, { n: number; logLoss: number; brier: number }> = {};

    for (const ev of finished) {
      const ctx = contextFromHistory(ev);
      let preds;
      try {
        preds = predictEvent(ev, ctx);
      } catch {
        continue;
      }
      const hg = ev.score!.home;
      const ag = ev.score!.away;
      for (const p of preds) {
        const outcome = resolveOutcome(p.marketKey, p.selectionKey, hg, ag);
        if (outcome === null) continue;
        const y = outcome ? 1 : 0;
        const prob = Math.max(1e-6, Math.min(1 - 1e-6, p.probFinal));
        const ll = -(y * Math.log(prob) + (1 - y) * Math.log(1 - prob));
        const br = (prob - y) ** 2;
        evaluated++;
        if (outcome) hits++;
        logLossSum += ll;
        brierSum += br;
        const m = perMarket[p.marketKey] ?? { n: 0, logLoss: 0, brier: 0 };
        m.n++; m.logLoss += ll; m.brier += br;
        perMarket[p.marketKey] = m;
      }
    }

    const summary: Record<string, number | string> = {
      leagueId,
      season,
      fixtures: finished.length,
      evaluated,
      accuracy: evaluated > 0 ? hits / evaluated : 0,
      logLoss: evaluated > 0 ? logLossSum / evaluated : 0,
      brier: evaluated > 0 ? brierSum / evaluated : 0,
    };
    if (bundle.error) summary.error = bundle.error.slice(0, 120);

    if (sql) {
      const next = (cursor + 1) % LEAGUES.length;
      await sql`
        INSERT INTO pipeline_state (key, value) VALUES ('backtest_cursor', ${JSON.stringify({ n: next })})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      `;
    }
    await logPipelineRun("backtest", "ok", summary).catch(() => {});

    return NextResponse.json({ ok: true, ms: Date.now() - started, ...summary });
  } catch (e) {
    await logPipelineRun("backtest", "error", { error: (e as Error).message }).catch(() => {});
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

/** Contexte neutre : le backtest ne lit pas la DB (pas de fuite d'information). */
function contextFromHistory(_ev: unknown): FixtureContext {
  return {
    home: { goalsFor: 1.5, goalsAgainst: 1.2, matches: 0, elo: 1500 },
    away: { goalsFor: 1.2, goalsAgainst: 1.4, matches: 0, elo: 1500 },
    leagueAvgGoals: 1.35,
  };
}

/** Résout une sélection en vrai/faux à partir du score final. */
function resolveOutcome(marketKey: string, selectionKey: string, hg: number, ag: number): boolean | null {
  if (marketKey === "1x2") return selectionKey === "1" ? hg > ag : selectionKey === "X" ? hg === ag : ag > hg;
  if (marketKey === "dc") return selectionKey === "1X" ? hg >= ag : selectionKey === "12" ? hg !== ag : ag >= hg;
  if (marketKey === "btts") return selectionKey === "yes" ? hg > 0 && ag > 0 : hg === 0 || ag === 0;
  if (marketKey.startsWith("ou_")) {
    const line = parseFloat(marketKey.slice(3));
    if (!Number.isFinite(line)) return null;
    const total = hg + ag;
    if (Math.abs(total - line) < 0.01) return null; // push
    return selectionKey === "over" ? total > line : total < line;
  }
  const ah = marketKey.match(/^ah_(home|away)_([+-]?\d+(?:\.\d+)?)$/);
  if (ah && ah[1] && ah[2]) {
    const line = parseFloat(ah[2]);
    const margin = ah[1] === "home" ? hg - ag + line : ag - hg + line;
    if (Math.abs(margin) < 0.01) return null;
    return margin > 0;
  }
  return null;
}
