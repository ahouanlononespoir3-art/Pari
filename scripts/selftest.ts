// Auto-test du moteur, sans DB ni réseau. Exécution : npm run selftest
// (utilise Node avec --experimental-strip-types, pas besoin de tsx.)
import { poissonProbabilities, combinePrediction } from "../src/lib/engine/predict";
import { predictEvent } from "../src/lib/engine/service";
import { devig } from "../src/lib/types";
import type { NormalizedEvent } from "../src/lib/types";

const p = poissonProbabilities(1.6, 1.1);
console.log("1X2:", (p.homeWin * 100).toFixed(1), (p.draw * 100).toFixed(1), (p.awayWin * 100).toFixed(1), "sum", (p.homeWin + p.draw + p.awayWin).toFixed(4));
console.log("O2.5:", (p.over["2.5"] * 100).toFixed(1), "BTTS:", (p.bttsYes * 100).toFixed(1));

const fair = devig([2.1, 3.4, 3.6]);
console.log("devig:", fair.map((x) => x.toFixed(3)).join(", "), "sum", fair.reduce((a, b) => a + b, 0).toFixed(3));

const now = new Date();
const ev: NormalizedEvent = {
  fixtureId: 1,
  league: { id: 39, name: "PL" },
  kickoff: now,
  status: "NS",
  home: { id: 10, name: "Home" },
  away: { id: 20, name: "Away" },
  odds: [
    { marketKey: "1x2", selectionKey: "1", odd: 2.1, source: "1xbet", capturedAt: now },
    { marketKey: "1x2", selectionKey: "X", odd: 3.4, source: "1xbet", capturedAt: now },
    { marketKey: "1x2", selectionKey: "2", odd: 3.6, source: "1xbet", capturedAt: now },
    { marketKey: "1x2", selectionKey: "1", odd: 2.05, source: "oddspedia", capturedAt: now },
    { marketKey: "1x2", selectionKey: "X", odd: 3.5, source: "oddspedia", capturedAt: now },
    { marketKey: "1x2", selectionKey: "2", odd: 3.7, source: "oddspedia", capturedAt: now },
    { marketKey: "ou_2.5", selectionKey: "over", odd: 1.95, source: "oddspedia", capturedAt: now },
    { marketKey: "ou_2.5", selectionKey: "under", odd: 1.9, source: "oddspedia", capturedAt: now },
  ],
  stats: { xgHome: 1.4, xgAway: 1.1 },
};
const preds = predictEvent(ev, {
  home: { goalsFor: 16, goalsAgainst: 10, matches: 10, elo: 1550 },
  away: { goalsFor: 11, goalsAgainst: 12, matches: 10, elo: 1480 },
});
const one = preds.filter((x) => x.marketKey === "1x2");
console.log(
  "1x2 preds:",
  one.map((x) => `${x.selectionKey}=${(x.probFinal * 100).toFixed(0)}% conf=${x.confidence.toFixed(2)} value=${x.isValue}`).join(" | "),
);
console.log("total markets:", new Set(preds.map((x) => x.marketKey)).size, "predictions:", preds.length);

const c = combinePrediction({
  fixtureId: 1,
  marketKey: "1x2",
  selectionKey: "1",
  probModel: 0.55,
  marketSources: [{ source: "a", prob: 0.5, weight: 0.95 }],
  refOdd: 2.2,
});
console.log("combine:", c.probFinal.toFixed(3), "conf", c.confidence.toFixed(3), "value", c.value?.toFixed(3), "isValue", c.isValue);
