import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cronAuth";
import { getSql } from "@/lib/db";
import { logPipelineRun } from "@/lib/db/repo";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Cron recalibrage : évalue les prédictions passées contre les résultats réels
 * terminés et ajuste les poids de sources (source_weights).
 * - Calcule log-loss et Brier par source.
 * - Met à jour weight = clamp(0.5 + (0.25 - logloss) * 1.5, 0.2, 1.0).
 */
export async function GET(req: Request) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  const started = Date.now();
  try {
    const sql = getSql();
    // Matchs terminés avec prédictions et résultat
    const rows = await sql`
      SELECT p.fixture_id, p.market_key, p.selection_key, p.prob_final, p.breakdown,
             f.home_goals, f.away_goals
      FROM predictions p JOIN fixtures f ON f.id = p.fixture_id
      WHERE f.status_short IN ('FT', 'AET', 'PEN') AND f.home_goals IS NOT NULL AND f.away_goals IS NOT NULL
      ORDER BY f.kickoff DESC LIMIT 500
    `;

    type Agg = { n: number; logLoss: number; brier: number };
    const bySource: Record<string, Agg> = {};
    const agg = (src: string, loss: number, brier: number) => {
      const a = bySource[src] ?? { n: 0, logLoss: 0, brier: 0 };
      a.n++; a.logLoss += loss; a.brier += brier;
      bySource[src] = a;
    };

    let evaluated = 0;
    for (const r of rows) {
      const hg = r.home_goals as number;
      const ag = r.away_goals as number;
      const outcome = evaluateOutcome(r.market_key as string, r.selection_key as string, hg, ag);
      if (outcome === null) continue;
      const y = outcome ? 1 : 0;
      evaluated++;
      const p = Math.max(1e-6, Math.min(1 - 1e-6, r.prob_final as number));
      const loss = -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
      const brier = (p - y) ** 2;
      for (const s of ((r.breakdown as { sources?: { source: string; prob: number }[] })?.sources ?? [])) {
        if (s.source === "market-consensus") continue;
        agg(s.source, loss, brier);
      }
    }

    const updated: Record<string, number> = {};
    for (const [source, a] of Object.entries(bySource)) {
      if (a.n < 10) continue; // pas assez d'échantillon
      const logloss = a.logLoss / a.n;
      const weight = Math.max(0.2, Math.min(1.0, 0.5 + (0.69 - logloss) * 1.2));
      await sql`
        INSERT INTO source_weights (source, kind, weight, reliability, updated_at)
        VALUES (${source}, 'market', ${weight}, ${weight}, now())
        ON CONFLICT (source, kind) DO UPDATE SET weight = EXCLUDED.weight, reliability = EXCLUDED.reliability, updated_at = now()
      `;
      updated[source] = Number(weight.toFixed(3));
    }

    await logPipelineRun("recalibrate", "ok", { evaluated, sources: Object.keys(updated).length }).catch(() => {});
    return NextResponse.json({ ok: true, ms: Date.now() - started, evaluated, weights: updated });
  } catch (e) {
    await logPipelineRun("recalibrate", "error", { error: (e as Error).message }).catch(() => {});
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

/** Résout une sélection binaire à partir du score final. */
function evaluateOutcome(marketKey: string, selectionKey: string, hg: number, ag: number): boolean | null {
  if (marketKey === "1x2") return selectionKey === "1" ? hg > ag : selectionKey === "X" ? hg === ag : ag > hg;
  if (marketKey === "dc") return selectionKey === "1X" ? hg >= ag : selectionKey === "12" ? hg !== ag : ag >= hg;
  if (marketKey === "btts") return selectionKey === "yes" ? hg > 0 && ag > 0 : hg === 0 || ag === 0;
  if (marketKey.startsWith("ou_")) {
    const line = parseFloat(marketKey.slice(3));
    const total = hg + ag;
    return selectionKey === "over" ? total > line : total < line;
  }
  const ah = marketKey.match(/^ah_(home|away)_([+-]?\d+(?:\.\d+)?)$/);
  if (ah && ah[1] && ah[2]) {
    const line = parseFloat(ah[2]);
    const margin = ah[1] === "home" ? hg - ag + line : ag - hg + line;
    if (Math.abs(margin) < 0.01) return null; // push
    return margin > 0;
  }
  return null; // marché non résolu par score simple
}
