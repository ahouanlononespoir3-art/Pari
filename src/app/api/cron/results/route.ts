import { NextResponse } from "next/server";
import { requireCronAuth } from "@/lib/cronAuth";
import { getSql } from "@/lib/db";
import { logPipelineRun } from "@/lib/db/repo";
import { httpGetJson } from "@/lib/sources/scraperUtils";
import { canonTeam } from "@/lib/sources/scraperUtils";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * Cron résultats : lit le flux de résultats 1xBet (source principale) et met à
 * jour le score réel des fixtures terminées en DB (match par équipes normalisées
 * + jour). Aucun appel API-Football ici (réservée au backtest).
 * Si le flux 1xBet est indisponible, on journalise et on sort sans erreur :
 * le cron réessaiera au prochain passage.
 */
const MIRRORS = ["https://1xbet.bj", "https://1xbet54.com"];

interface XbResult {
  O1?: string;
  O2?: string;
  SC?: { FS?: { S1?: number; S2?: number } };
  S?: number; // timestamp
  sport?: string;
}

export async function GET(req: Request) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  const started = Date.now();
  const stats: Record<string, number | string> = {};

  try {
    const sql = getSql();
    // fixtures à rafraîchir (kickoff passé, pas encore marquées terminées)
    const rows = await sql`
      SELECT id, home_name, away_name, kickoff FROM fixtures
      WHERE kickoff < now() AND kickoff > now() - interval '2 days'
        AND status_short NOT IN ('FT', 'AET', 'PEN', 'PST', 'CANC', 'ABD', 'AWD', 'WO')
      ORDER BY kickoff ASC LIMIT 80
    `;
    stats.candidates = rows.length;
    if (rows.length === 0) {
      await logPipelineRun("results", "ok", stats).catch(() => {});
      return NextResponse.json({ ok: true, ms: Date.now() - started, stats });
    }

    // récupère le flux résultats (jour courant)
    let results: XbResult[] = [];
    for (const base of MIRRORS) {
      try {
        const data = await httpGetJson<{ Value?: XbResult[] } | XbResult[]>(
          "1xbet-results",
          `${base}/service-api/LineFeed/GetResults?count=200&lng=en&sports=1&mode=1`,
          { timeoutMs: 8000 },
        );
        results = Array.isArray(data) ? data : (data.Value ?? []);
        if (results.length > 0) break;
      } catch {
        // miroir indisponible, on essaie le suivant
      }
    }
    stats.resultsFetched = results.length;

    const byMatch = new Map<string, XbResult>();
    for (const r of results) {
      const k = `${canonTeam(r.O1 ?? "")}|${canonTeam(r.O2 ?? "")}`;
      if (k !== "|") byMatch.set(k, r);
    }

    let updated = 0;
    for (const f of rows) {
      const key = `${canonTeam(f.home_name as string)}|${canonTeam(f.away_name as string)}`;
      const r = byMatch.get(key);
      const fs = r?.SC?.FS;
      if (!r || !fs || typeof fs.S1 !== "number" || typeof fs.S2 !== "number") continue;
      await sql`
        UPDATE fixtures SET home_goals = ${fs.S1}, away_goals = ${fs.S2}, status_short = 'FT', updated_at = now()
        WHERE id = ${f.id as number}
      `;
      updated++;
    }
    stats.updated = updated;
    await logPipelineRun("results", "ok", stats).catch(() => {});
    return NextResponse.json({ ok: true, ms: Date.now() - started, stats });
  } catch (e) {
    await logPipelineRun("results", "error", { error: (e as Error).message }).catch(() => {});
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
