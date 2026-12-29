import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cronAuth";
import { getLiveSources } from "@/lib/sources/registry";
import { mergeEvents, type MergedEvent } from "@/lib/sources/pipeline";
import { upsertEvent, upsertPredictions, logPipelineRun } from "@/lib/db/repo";
import { getSql } from "@/lib/db";
import { predictEvent, type FixtureContext } from "@/lib/engine/service";
import type { NormalizedEvent } from "@/lib/types";
import { SourceError } from "@/lib/sources/types";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Cron refresh (LIVE) :
 *  - 1xBet est la source principale : fixtures + cotes multi-marchés.
 *  - Les autres sources live (oddspedia, sportytrader, sportsiqo, understat,
 *    fbref) complètent par ce qu'elles fournissent (cotes, xG, ...). Chacune
 *    peut échouer sans arrêter le pipeline.
 *  - API-Football n'est PAS appelée ici : elle est réservée au backtest.
 * Tout est borné pour tenir dans maxDuration = 30 s.
 */
export async function GET(req: Request) {
  const denied = requireCronAuth(req);
  if (denied) return denied;

  const started = Date.now();
  const sources = getLiveSources();
  const stats: Record<string, number | string | boolean> = {};

  try {
    const bySource: Record<string, NormalizedEvent[]> = {};

    for (const src of sources) {
      try {
        const evs = await src.fetchEvents({ limit: 40 });
        if (evs.length > 0) bySource[src.id] = evs;
        stats[src.id] = evs.length;
      } catch (e) {
        const se = e as SourceError;
        stats[src.id] = `err:${se.message.slice(0, 80)}`;
        console.warn(`[refresh] source ${src.id} échoue: ${se.message}`);
      }
    }

    const merged = mergeEvents(bySource);
    stats.merged = merged.length;

    // Persistance + prédictions
    let persisted = 0;
    let predicted = 0;
    for (const ev of merged.slice(0, 60)) {
      if (ev.fixtureId <= 0) continue;
      try {
        await upsertEvent(ev);
        persisted++;
        const ctx = await contextFromEvent(ev);
        const preds = predictEvent(ev, ctx);
        await upsertPredictions(preds);
        predicted += preds.length;
      } catch (e) {
        console.warn(`[refresh] persistance fixture ${ev.fixtureId} échouée: ${(e as Error).message}`);
      }
    }
    stats.persisted = persisted;
    stats.predicted = predicted;

    await logPipelineRun("refresh", "ok", stats).catch(() => {});
    return NextResponse.json({ ok: true, ms: Date.now() - started, stats });
  } catch (e) {
    await logPipelineRun("refresh", "error", { error: (e as Error).message }).catch(() => {});
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

/** Contexte : forme récente (10 derniers matchs terminés en DB) + Elo simple. */
async function contextFromEvent(ev: MergedEvent | NormalizedEvent): Promise<FixtureContext> {
  const neutral: FixtureContext = {
    home: { goalsFor: 1.5, goalsAgainst: 1.2, matches: 0, elo: 1500 },
    away: { goalsFor: 1.2, goalsAgainst: 1.4, matches: 0, elo: 1500 },
  };
  if (!process.env.DATABASE_URL) return neutral;
  try {
    const sql = getSql();
    const form = async (teamName: string) => {
      const rows = await sql`
        SELECT home_name, away_name, home_goals, away_goals FROM fixtures
        WHERE status_short IN ('FT', 'AET', 'PEN')
          AND (home_name = ${teamName} OR away_name = ${teamName})
          AND home_goals IS NOT NULL AND away_goals IS NOT NULL
        ORDER BY kickoff DESC LIMIT 10
      `;
      let gf = 0, ga = 0, n = 0;
      for (const r of rows) {
        const isHome = (r.home_name as string) === teamName;
        gf += isHome ? (r.home_goals as number) : (r.away_goals as number);
        ga += isHome ? (r.away_goals as number) : (r.home_goals as number);
        n++;
      }
      return {
        goalsFor: n > 0 ? gf : 0,
        goalsAgainst: n > 0 ? ga : 0,
        matches: n,
        elo: n > 0 ? 1500 + Math.max(-150, Math.min(150, (gf - ga) * 12)) : 1500,
      };
    };
    const [home, away] = await Promise.all([form(ev.home.name), form(ev.away.name)]);
    return { home, away, leagueAvgGoals: 1.35 };
  } catch {
    return neutral;
  }
}
