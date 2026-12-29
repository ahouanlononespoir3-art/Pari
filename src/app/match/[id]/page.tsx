import { notFound } from "next/navigation";
import { getSql } from "@/lib/db";
import { getPredictionsForFixture } from "@/lib/db/repo";
import type { Prediction } from "@/lib/types";

export const dynamic = "force-dynamic";

interface Params { params: Promise<{ id: string }> }

export default async function MatchPage({ params }: Params) {
  const { id } = await params;
  const fixtureId = Number(id);
  if (!Number.isFinite(fixtureId) || fixtureId <= 0) notFound();

  const sql = getSql();
  const fixture = (await sql`SELECT * FROM fixtures WHERE id = ${fixtureId}`)[0];
  if (!fixture) notFound();

  const odds = await sql`
    SELECT source, bookmaker, market_key, selection_key, odd, implied FROM odds_snapshots WHERE fixture_id = ${fixtureId}
  `;
  const preds = await getPredictionsForFixture(fixtureId);

  // Regrouper les marchés pour l'affichage
  const byMarket = new Map<string, Prediction[]>();
  for (const p of preds) {
    const arr = byMarket.get(p.marketKey) ?? [];
    arr.push(p);
    byMarket.set(p.marketKey, arr);
  }
  // Top prédiction (meilleure confiance)
  const top = preds.length > 0 ? [...preds].sort((a, b) => b.confidence - a.confidence)[0] : null;

  // Comparatif sources sur le marché 1x2 (le plus commun)
  const odds1x2 = odds
    .filter((o) => o.market_key === "1x2")
    .map((o) => ({ source: String(o.source), bookmaker: o.bookmaker as string | null, selection_key: String(o.selection_key), odd: Number(o.odd) }));

  return (
    <div>
      <a href="/">← Retour</a>
      <h1>{fixture.home_name} vs {fixture.away_name}</h1>
      <p className="muted">
        {fixture.league_id ? `Ligue #${fixture.league_id} · ` : ""}
        {new Date(fixture.kickoff).toLocaleString("fr-FR", { dateStyle: "full", timeStyle: "short" })}
        {fixture.status_short !== "NS" ? ` · Statut : ${fixture.status_short}` : ""}
      </p>

      {top && (
        <div className="verdict">
          <div className="label">Verdict (prédiction principale)</div>
          <div className="pick">
            {labelMarket(top.marketKey, top.selectionKey)}{" "}
            <span className="muted">· {Math.round(top.probFinal * 100)}%</span>
          </div>
          <div className="small muted">
            Confiance {Math.round(top.confidence * 100)}% · Cote ref.{" "}
            {top.refOdd ? top.refOdd.toFixed(2) : "n/a"}
            {top.isValue ? " · ⭐ Value bet (EV > 3%)" : ""}
          </div>
        </div>
      )}

      {odds1x2.length > 0 && (
        <>
          <h2>Comparatif sources · 1X2</h2>
          <div className="card">
            <MarketCompare odds1x2={odds1x2} />
          </div>
        </>
      )}

      <h2>Prédictions par marché</h2>
      {preds.length === 0 ? (
        <div className="empty">Aucune prédiction. Lancez /api/cron/predict.</div>
      ) : (
        [...byMarket.entries()].map(([marketKey, list]) => (
          <div key={marketKey} className="card">
            <h3 className="muted small" style={{ margin: 0 }}>{marketTitle(marketKey)}</h3>
            <table>
              <tbody>
                {[...list].sort((a, b) => b.probFinal - a.probFinal).map((p) => (
                  <tr key={p.selectionKey} className={top?.marketKey === p.marketKey && top?.selectionKey === p.selectionKey ? "is-pick" : ""}>
                    <td>{labelMarket(p.marketKey, p.selectionKey)}</td>
                    <td>
                      <span className={`conf ${p.confidence > 0.6 ? "hi" : ""}`}><i style={{ width: `${Math.round(p.confidence * 100)}%` }} /></span>
                      <span className="small muted"> {Math.round(p.confidence * 100)}%</span>
                    </td>
                    <td className="num">Modèle {(p.probModel * 100).toFixed(0)}%</td>
                    <td className="num">Marché {p.probMarket ? `${(p.probMarket * 100).toFixed(0)}%` : "n/a"}</td>
                    <td className="num">Final {(p.probFinal * 100).toFixed(0)}%</td>
                    <td className="num">Cote {p.refOdd ? p.refOdd.toFixed(2) : "n/a"}</td>
                    <td className={`num ${p.isValue ? "value" : ""}`}>{p.isValue ? "⭐ Value" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}

      {odds.length > 0 && (
        <>
          <h2>Cotes brutes par source</h2>
          <div className="card">
            <table>
              <thead>
                <tr>
                  <th>Marché</th><th>Sélection</th><th>Source</th><th className="num">Cote</th>
                </tr>
              </thead>
              <tbody>
                {odds.slice(0, 150).map((o, i) => (
                  <tr key={i}>
                    <td>{o.market_key}</td><td>{o.selection_key}</td>
                    <td>{o.source}{o.bookmaker ? ` (${o.bookmaker})` : ""}</td>
                    <td className="num">{Number(o.odd).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function MarketCompare({ odds1x2 }: { odds1x2: { source: string; bookmaker: string | null; selection_key: string; odd: number }[] }) {
  const rows = new Map<string, { src: string; bk: string; one: string; x: string; two: string }>();
  for (const o of odds1x2) {
    const key = `${o.source}|${o.bookmaker ?? ""}`;
    const r = rows.get(key) ?? { src: o.source, bk: o.bookmaker ?? "", one: "-", x: "-", two: "-" };
    if (o.selection_key === "1") r.one = Number(o.odd).toFixed(2);
    else if (o.selection_key === "X") r.x = Number(o.odd).toFixed(2);
    else if (o.selection_key === "2") r.two = Number(o.odd).toFixed(2);
    rows.set(key, r);
  }
  return (
    <table>
      <thead>
        <tr><th>Source</th><th className="num">1</th><th className="num">N</th><th className="num">2</th></tr>
      </thead>
      <tbody>
        {[...rows.values()].map((r, i) => (
          <tr key={i}>
            <td>{r.src}{r.bk ? ` (${r.bk})` : ""}</td>
            <td className="num">{r.one}</td><td className="num">{r.x}</td><td className="num">{r.two}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function labelMarket(marketKey: string, selectionKey: string): string {
  if (marketKey === "1x2") return selectionKey === "1" ? "Victoire domicile" : selectionKey === "X" ? "Match nul" : "Victoire extérieur";
  if (marketKey === "dc") return `Double chance ${selectionKey}`;
  if (marketKey === "btts") return selectionKey === "yes" ? "Les deux marquent" : "Un seul marque (ou aucun)";
  if (marketKey.startsWith("ou_")) return `${selectionKey === "over" ? "Over" : "Under"} ${marketKey.slice(3)} buts`;
  if (marketKey.startsWith("ah_")) return `Handicap ${marketKey.replace("ah_", "")}`;
  return `${marketKey} ${selectionKey}`;
}

function marketTitle(marketKey: string): string {
  if (marketKey === "1x2") return "1X2";
  if (marketKey === "dc") return "Double chance";
  if (marketKey === "btts") return "Les deux équipes marquent";
  if (marketKey.startsWith("ou_")) return `Over / Under ${marketKey.slice(3)} buts`;
  if (marketKey.startsWith("ah_")) return marketKey.includes("home") ? "Handicap asiatique (domicile)" : "Handicap asiatique (extérieur)";
  return marketKey;
}
