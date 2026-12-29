import { getSql } from "@/lib/db";
import type { NormalizedEvent, NormalizedOdd, Prediction } from "@/lib/types";

/** Upsert un événement fusionné + ses cotes + les équipes/ligues référencées. */
export async function upsertEvent(event: NormalizedEvent): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO leagues (id, name, country, season, updated_at)
    VALUES (${event.league.id}, ${event.league.name}, ${event.league.country ?? null}, ${event.league.season ?? null}, now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, country = EXCLUDED.country, updated_at = now()
  `;
  for (const t of [event.home, event.away]) {
    if (t.id > 0) {
      await sql`
        INSERT INTO teams (id, name, updated_at) VALUES (${t.id}, ${t.name}, now())
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
      `;
    }
  }
  await sql`
    INSERT INTO fixtures (id, league_id, season, kickoff, status_short, home_id, away_id, home_name, away_name, home_goals, away_goals, updated_at)
    VALUES (
      ${event.fixtureId}, ${event.league.id || null}, ${event.league.season ?? null}, ${event.kickoff.toISOString()},
      ${event.status}, ${event.home.id}, ${event.away.id}, ${event.home.name}, ${event.away.name},
      ${event.score?.home ?? null}, ${event.score?.away ?? null}, now()
    )
    ON CONFLICT (id) DO UPDATE SET
      kickoff = EXCLUDED.kickoff, status_short = EXCLUDED.status_short,
      home_goals = EXCLUDED.home_goals, away_goals = EXCLUDED.away_goals,
      home_name = EXCLUDED.home_name, away_name = EXCLUDED.away_name, updated_at = now()
  `;
  if (event.odds.length > 0) await upsertOdds(event.fixtureId, event.odds);
}

export async function upsertOdds(fixtureId: number, odds: NormalizedOdd[]): Promise<void> {
  const sql = getSql();
  for (const o of odds) {
    const implied = 1 / o.odd;
    await sql`
      INSERT INTO odds_snapshots (fixture_id, source, bookmaker, market_key, selection_key, odd, implied, fair, captured_at)
      VALUES (${fixtureId}, ${o.source}, ${o.bookmaker ?? null}, ${o.marketKey}, ${o.selectionKey}, ${o.odd}, ${implied}, ${implied}, ${o.capturedAt.toISOString()})
      ON CONFLICT (fixture_id, source, bookmaker, market_key, selection_key)
      DO UPDATE SET odd = EXCLUDED.odd, implied = EXCLUDED.implied, fair = EXCLUDED.fair, captured_at = EXCLUDED.captured_at
    `;
  }
}

export async function upsertPredictions(predictions: Prediction[]): Promise<void> {
  const sql = getSql();
  for (const p of predictions) {
    await sql`
      INSERT INTO predictions (fixture_id, market_key, selection_key, prob_model, prob_market, prob_final, confidence, ref_odd, value, is_value, breakdown, computed_at)
      VALUES (${p.fixtureId}, ${p.marketKey}, ${p.selectionKey}, ${p.probModel}, ${p.probMarket}, ${p.probFinal}, ${p.confidence}, ${p.refOdd}, ${p.value}, ${p.isValue}, ${JSON.stringify(p.breakdown)}, now())
      ON CONFLICT (fixture_id, market_key, selection_key) DO UPDATE SET
        prob_model = EXCLUDED.prob_model, prob_market = EXCLUDED.prob_market, prob_final = EXCLUDED.prob_final,
        confidence = EXCLUDED.confidence, ref_odd = EXCLUDED.ref_odd, value = EXCLUDED.value, is_value = EXCLUDED.is_value,
        breakdown = EXCLUDED.breakdown, computed_at = now()
    `;
  }
}

export async function upsertResults(fixtureId: number, homeGoals: number, awayGoals: number, status: string): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE fixtures SET home_goals = ${homeGoals}, away_goals = ${awayGoals}, status_short = ${status}, updated_at = now()
    WHERE id = ${fixtureId}
  `;
}

export async function logPipelineRun(job: string, status: string, details: Record<string, unknown>): Promise<void> {
  const sql = getSql();
  await sql`INSERT INTO pipeline_runs (job, status, details, finished_at) VALUES (${job}, ${status}, ${JSON.stringify(details)}, now())`;
}

export async function getPredictionsForFixture(fixtureId: number): Promise<Prediction[]> {
  const sql = getSql();
  const rows = await sql`SELECT * FROM predictions WHERE fixture_id = ${fixtureId} ORDER BY market_key, selection_key`;
  return rows.map((r) => ({
    fixtureId: r.fixture_id as number,
    marketKey: r.market_key as string,
    selectionKey: r.selection_key as string,
    probModel: r.prob_model as number,
    probMarket: r.prob_market as number | null,
    probFinal: r.prob_final as number,
    confidence: r.confidence as number,
    refOdd: r.ref_odd as number | null,
    value: r.value as number | null,
    isValue: r.is_value as boolean,
    breakdown: r.breakdown as Prediction["breakdown"],
  }));
}

export interface FixtureRow {
  id: number;
  league_id: number | null;
  league_name?: string;
  kickoff: string;
  status_short: string;
  home_id: number;
  away_id: number;
  home_name: string;
  away_name: string;
  home_goals: number | null;
  away_goals: number | null;
}

export async function listUpcomingFixtures(limit = 50): Promise<FixtureRow[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT f.id, f.league_id, l.name AS league_name, f.kickoff, f.status_short,
           f.home_id, f.away_id, f.home_name, f.away_name, f.home_goals, f.away_goals
    FROM fixtures f LEFT JOIN leagues l ON l.id = f.league_id
    WHERE f.status_short IN ('NS', '1H', '2H', 'HT') AND f.kickoff > now() - interval '3 hours'
    ORDER BY f.kickoff ASC LIMIT ${limit}
  `;
  return rows as unknown as FixtureRow[];
}

export async function listTopValuePredictions(limit = 20): Promise<Prediction[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM predictions WHERE is_value = true ORDER BY confidence DESC LIMIT ${limit}
  `;
  return rows.map((r) => ({
    fixtureId: r.fixture_id as number,
    marketKey: r.market_key as string,
    selectionKey: r.selection_key as string,
    probModel: r.prob_model as number,
    probMarket: r.prob_market as number | null,
    probFinal: r.prob_final as number,
    confidence: r.confidence as number,
    refOdd: r.ref_odd as number | null,
    value: r.value as number | null,
    isValue: r.is_value as boolean,
    breakdown: r.breakdown as Prediction["breakdown"],
  }));
}
