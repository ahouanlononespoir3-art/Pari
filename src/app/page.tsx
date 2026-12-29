import Link from "next/link";
import { listUpcomingFixtures, getPredictionsForFixture } from "@/lib/db/repo";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function HomePage() {
  let fixtures: Awaited<ReturnType<typeof listUpcomingFixtures>> = [];
  let dbError: string | null = null;
  try {
    fixtures = await listUpcomingFixtures(40);
  } catch (e) {
    dbError = (e as Error).message;
  }

  // Prédiction principale (meilleure confiance) par match
  const topByFixture = new Map<number, { marketKey: string; selectionKey: string; confidence: number; isValue: boolean; probFinal: number }>();
  for (const f of fixtures) {
    try {
      const preds = await getPredictionsForFixture(f.id);
      if (preds.length === 0) continue;
      const best = [...preds].sort((a, b) => b.confidence - a.confidence)[0]!;
      topByFixture.set(f.id, {
        marketKey: best.marketKey,
        selectionKey: best.selectionKey,
        confidence: best.confidence,
        isValue: best.isValue,
        probFinal: best.probFinal,
      });
    } catch {
      // pas de prédictions : on affiche quand même le match
    }
  }

  return (
    <div>
      <h1>Matchs à venir</h1>
      <p className="muted">
        Prédictions multi-marchés : consensus des cotes (déviguées) croisé avec un modèle Poisson/Dixon-Coles.
      </p>

      {dbError ? (
        <div className="card">
          <strong>Base de données non initialisée.</strong>
          <p className="small muted">
            Configurez <code>DATABASE_URL</code>, appliquez <code>db/schema.sql</code>, puis déclenchez
            <code> /api/cron/refresh</code> (voir README). Détail : {dbError}
          </p>
        </div>
      ) : fixtures.length === 0 ? (
        <div className="empty">
          Aucun match à venir en base. Lancez le cron <code>/api/cron/refresh</code> pour peupler.
        </div>
      ) : (
        fixtures.map((f) => {
          const top = topByFixture.get(f.id);
          return (
            <div key={f.id} className="card fixture-row">
              <div>
                <div className="teams">
                  {f.home_name} <span className="muted">vs</span> {f.away_name}
                </div>
                <div className="meta">
                  {f.league_name ?? "Ligue"} · {new Date(f.kickoff).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })}
                  {f.status_short !== "NS" ? ` · ${f.status_short}` : ""}
                </div>
              </div>
              <div className="picks">
                {top ? (
                  <>
                    <span className={`badge ${top.isValue ? "value" : ""}`}>
                      {labelMarket(top.marketKey, top.selectionKey)} · {Math.round(top.probFinal * 100)}%
                    </span>
                    <span className={`badge high`}>conf. {Math.round(top.confidence * 100)}%</span>
                  </>
                ) : (
                  <span className="badge">Pas de prédiction</span>
                )}
                <Link href={`/match/${f.id}`}>Fiche match →</Link>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function labelMarket(marketKey: string, selectionKey: string): string {
  if (marketKey === "1x2") return selectionKey === "1" ? "1" : selectionKey === "X" ? "Nul" : "2";
  if (marketKey === "dc") return selectionKey;
  if (marketKey === "btts") return selectionKey === "yes" ? "BTTS Oui" : "BTTS Non";
  if (marketKey.startsWith("ou_")) return `${selectionKey === "over" ? "Over" : "Under"} ${marketKey.slice(3)}`;
  if (marketKey.startsWith("ah_")) return `Handicap ${marketKey.replace("ah_", "").replace("_", " ")}`;
  return `${marketKey} ${selectionKey}`;
}
