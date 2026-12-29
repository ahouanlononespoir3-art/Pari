import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cronAuth";
import { getSql } from "@/lib/db";
import { predictEvent, type FixtureContext } from "@/lib/engine/service";
import { upsertPredictions, logPipelineRun } from "@/lib/db/repo";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Cron recalcul des prédictions : relit les fixtures à venir avec leurs cotes
 * en DB (aucun appel API-Football, zéro quota) et recalcule le modèle.
 */
export async function GET(req: Request) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  const started = Date.now();

  try {
    const sql = getSql();
    const fixtures = await sql`
      SELECT id, league_id, season, kickoff, status_short, home_id, away_id, home_name, away_name
      FROM fixtures
      WHERE status_short = 'NS' AND kickoff > now()
      ORDER BY kickoff ASC LIMIT 60
    `;
    const stats: Record<string, number> = { fixtures: fixtures.length, predicted: 0 };
    let updated = 0;

    for (const f of fixtures) {
      const fixtureId = f.id as number;
      const oddsRows = await sql`SELECT source, bookmaker, market_key, selection_key, odd, captured_at FROM odds_snapshots WHERE fixture_id = ${fixtureId}`;
      if (oddsRows.length === 0) continue;

      const odds: NormalizedOdd[] = oddsRows.map((o) => ({
        marketKey: o.market_key as string,
        selectionKey: o.selection_key as string,
        odd: o.odd as number,
        source: o.source as string,
        bookmaker: (o.bookmaker as string | null) ?? undefined,
        capturedAt: new Date(o.captured_at as string),
      }));

      const ctx = await contextForTeams(sql, fixtureId, f.home_name as string, f.away_name as string);

      const event: NormalizedEvent = {
        fixtureId,
        league: { id: (f.league_id as number) ?? 0, name: "Ligue", season: (f.season as number) ?? undefined },
        kickoff: new Date(f.kickoff as string),
        status: f.status_short as string,
        home: { id: f.home_id as number, name: f.home_name as string },
        away: { id: f.away_id as number, name: f.away_name as string },
        odds,
      };

      try {
        const preds = predictEvent(event, ctx);
        await upsertPredictions(preds);
        stats.predicted += preds.length;
        updated++;
      } catch (e) {
        console.warn(`[predict] fixture ${fixtureId}: ${(e as Error).message}`);
      }
    }
    stats.fixturesUpdated = updated;
    await logPipelineRun("predict", "ok", stats).catch(() => {});
    return NextResponse.json({ ok: true, ms: Date.now() - started, stats });
  } catch (e) {
    await logPipelineRun("predict", "error", { error: (e as Error).message }).catch(() => {});
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

/** Forme récente (N derniers matchs terminés) + Elo simple, par NOM d'équipe
 *  (1xBet ne fournit pas d'ID d'équipe : home_id/away_id valent 0).
 *  Sans données en DB, retourne la moyenne de ligue (1.35) → modèle neutre. */
async function contextForTeams(sql: ReturnType<typeof getSql>, fixtureId: number, homeName: string, awayName: string): Promise<FixtureContext> {
  const get = async (teamName: string) => {
    const rows = await sql`
      SELECT home_name, away_name, home_goals, away_goals FROM fixtures
      WHERE status_short IN ('FT', 'AET', 'PEN') AND (home_name = ${teamName} OR away_name = ${teamName})
        AND id <> ${fixtureId} AND home_goals IS NOT NULL AND away_goals IS NOT NULL
      ORDER BY kickoff DESC LIMIT 10
    `;
    let gf = 0, ga = 0, n = 0;
    for (const r of rows) {
      const isHome = (r.home_name as string) === teamName;
      gf += isHome ? (r.home_goals as number) : (r.away_goals as number);
      ga += isHome ? (r.away_goals as number) : (r.home_goals as number);
      n++;
    }
    const elo = n > 0 ? 1500 + Math.max(-150, Math.min(150, (gf - ga) * 12)) : 1500;
    return { goalsFor: n > 0 ? gf : 0, goalsAgainst: n > 0 ? ga : 0, matches: n, elo };
  };
  const [home, away] = await Promise.all([get(homeName), get(awayName)]);
  return { home, away, leagueAvgGoals: 1.35 };
}
