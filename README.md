# Pari : prédictions football multi-marchés (Next.js 15 · Vercel)

Site web de prédiction football **multi-marchés** (pas seulement 1X2) : agrège plusieurs sources de cotes et de stats, croise les signaux (marché dévigué + modèle Poisson/Dixon-Coles) et produit une prédiction unique par match avec confiance et value bets.

> **18+ · Jeu responsable.** Outil statistique d'information, pas un conseil de pari. Aucune donnée personnelle collectée.

## Architecture (pensée pour Vercel serverless)

- **Next.js App Router + TypeScript**, un seul projet, Server Components + Route Handlers.
- **Aucun worker long-running** : tout passe par des crons Vercel (`vercel.json`), bornés (`maxDuration = 30`), avec batching.
- **Postgres** (Vercel Postgres ou Neon, driver `postgres`) pour les fixtures, cotes, prédictions, scores et `raw_snapshots`.
- **Upstash Redis** optionnel pour le cache L1 / rate limiting ; le cache DB reste la source de vérité (quota API-Football).
- **Sources** : interface commune `SourceAdapter` dans `src/lib/sources/`. Un fichier par source. Échec d'une source = log + le pipeline continue.
- **Moteur** : `src/lib/engine/` (Poisson/Dixon-Coles, déviguée proportionnelle, consensus pondéré, value bets).

### Crons (`vercel.json`, exécution quotidienne compatible avec le forfait Hobby)

| Route | Cadence (UTC) | Rôle |
|---|---|---|
| `/api/cron/refresh` | `0 0 * * *` (00:00) | live : 1xBet (fixtures + cotes) + sources secondaires → DB + prédictions |
| `/api/cron/results` | `0 1 * * *` (01:00) | résultats réels (flux 1xBet) des matchs terminés |
| `/api/cron/predict` | `0 2 * * *` (02:00) | recalcul des prédictions depuis les cotes en DB (0 appel réseau) |
| `/api/cron/backtest` | `0 4 * * *` (04:00 UTC) | backtest modèle sur l'historique API-Football (log-loss, Brier, accuracy) |
| `/api/cron/recalibrate` | `0 3 * * *` (03:00 UTC) | log-loss / Brier par source → poids `source_weights` |

Toutes les routes cron vérifient `Authorization: Bearer <CRON_SECRET>`.

Sur le forfait Hobby, ces tâches s'exécutent une fois par jour ; les données et prédictions peuvent donc dater de plusieurs heures.

### Sources

| Source | Fichier | Type | Rôle |
|---|---|---|---|
| **1xBet** | `src/lib/sources/oneXBet.ts` | scraper JSON | **principale (live)** : fixtures + cotes multi-marchés (`games1x2`) |
| Oddspedia | `oddspedia.ts` | scraper JSON | complément cotes 1X2 |
| Sportytrader | `sportyTrader.ts` | scraper JSON | complément cotes 1X2 |
| Sportsiqo | `sportsiqo.ts` | scraper JSON | complément cotes 1X2 |
| Understat | `understat.ts` | scraper | xG (best-effort) |
| FBref | `understat.ts` → `FBrefAdapter` | — | non prioritaire en serverless (renvoie `[]`) |
| API-Football | `apiFootball.ts` | API | **backtest uniquement** : historique (fixtures terminées, stats) pour valider/calibrer le modèle |

**1xBet (source principale)** : `GET /service-api/main-line-feed/v3/games1x2?cfView=3&count=40&fcountry=77&gr=662&grMode=4&lng=fr&ref=242` sur `1xbet.bj` (miroirs `1xbet54.com`, `1xbet.com` en secours). `fcountry` est obligatoire. Marchés mappés depuis les `groupId` 1xBet : `1` = 1X2, `8` = double chance, `17` = total buts O/U (0.5→5.5), `2` = handicap asiatique, `19` = BTTS, `15`/`62` = total buts par équipe, `99` = total asiatique, `2854` = AH quart. Les marchés non reconnus sont ignorés (jamais devinés).

**API-Football (backtest)** : jamais appelée par le cron `refresh`/`predict`/`results`. Elle n'alimente que `lib/backtest/fetchHistory.ts` et le cron `/api/cron/backtest` (historique 2022-2024 sur plan Free, 100 req/jour). Le plan Free n'a pas accès à `/odds` : les backtests valident le modèle, le consensus marché vient de 1xBet.

Règles : pas de contournement anti-bot/CAPTCHA (403 → source marquée indisponible), pas de Playwright, timeouts courts, user-agent honnête.

## Démarrage local

Prérequis : Node 20+.

```powershell
npm install
cp .env.example .env.local      # puis renseigner les variables
npm run db:migrate              # applique db/schema.sql sur DATABASE_URL
npm run dev                     # http://localhost:3000
```

Variables (`.env.example`) :
- `DATABASE_URL` : Postgres (Neon / Vercel Postgres).
- `API_FOOTBALL_KEY` : clé API-Football (header `x-apisports-key`). **Jamais dans le repo.**
- `CRON_SECRET` : secret partagé des crons (en prod, requis).
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` : optionnel.
- `API_FOOTBALL_MIN_INTERVAL_MS` : optionnel (défaut 1200).

Peupler la base en local (sans attendre les crons) :

```powershell
curl -H "Authorization: Bearer $env:CRON_SECRET" http://localhost:3000/api/cron/refresh
curl -H "Authorization: Bearer $env:CRON_SECRET" http://localhost:3000/api/cron/predict
curl -H "Authorization: Bearer $env:CRON_SECRET" http://localhost:3000/api/cron/backtest
```

> Le cron `refresh` n'utilise pas API-Football : 1xBet fournit fixtures + cotes en un appel (40 matchs). Le quota API-Football (100 req/jour, saisons 2022-2024) n'est consommé que par le backtest, à raison d'une ligue par exécution (curseur `backtest_cursor`).

## Déploiement Vercel

```powershell
npx vercel link
npx vercel env add DATABASE_URL production
npx vercel env add API_FOOTBALL_KEY production
npx vercel env add CRON_SECRET production
npx vercel --prod
```

1. Créer une base Postgres (Neon ou Vercel Postgres) et récupérer l'URL de connexion (`?sslmode=require`).
2. Appliquer le schéma une fois en local sur cette base : `npm run db:migrate` (ou via `psql "$DATABASE_URL" -f db/schema.sql`).
3. Les crons quotidiens de `vercel.json` sont créés automatiquement au déploiement.
4. Vérifier : `GET https://<domaine>/api/cron/refresh` avec le header `Authorization: Bearer <CRON_SECRET>`.

## Ajouter une source en moins de 10 min

1. Créer `src/lib/sources/maSource.ts` :

```ts
import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import type { NormalizedEvent, NormalizedOdd } from "@/lib/types";
import { httpGetJson } from "./scraperUtils";

export class MaSourceAdapter implements SourceAdapter {
  readonly id = "ma-source";
  readonly metadata: SourceMetadata = { name: "MaSource", kind: "scraper", reliability: 0.8 };
  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    const data = await httpGetJson<{ matches: any[] }>(this.id, "https://ma-source.tld/api/matches");
    return data.matches.map((m) => {
      const odds: NormalizedOdd[] = [
        { marketKey: "1x2", selectionKey: "1", odd: m.o1, source: this.id, capturedAt: new Date() },
        { marketKey: "1x2", selectionKey: "X", odd: m.oX, source: this.id, capturedAt: new Date() },
        { marketKey: "1x2", selectionKey: "2", odd: m.o2, source: this.id, capturedAt: new Date() },
      ];
      return {
        fixtureId: 0, // 0 = rattaché par (équipes normalisées + jour)
        league: { id: 0, name: "MaSource" },
        kickoff: new Date(m.date),
        status: "NS",
        home: { id: 0, name: m.home }, away: { id: 0, name: m.away },
        odds,
      };
    });
  }
}
```

2. L'enregistrer dans `src/lib/sources/registry.ts` (`getAllSources()`), avec une fiabilité dans `metadata.reliability` (et éventuellement dans `DEFAULT_WEIGHTS` de `src/lib/engine/market.ts`).
3. `npm run typecheck`. C'est tout : `refresh` appelle `fetchEvents`, la fusion par `fixtureId`/`matchKey` et la déviguée se font automatiquement.

## Structure

```
db/schema.sql                 schéma Postgres idempotent
scripts/migrate.mjs           application du schéma
src/app/page.tsx              liste des matchs à venir
src/app/match/[id]/page.tsx   fiche match (sources, cotes, prédictions, value)
src/app/api/cron/*            crons (refresh, results, predict, backtest, recalibrate)
src/lib/sources/              adaptateurs + types + pipeline de fusion
src/lib/engine/               moteur: predict.ts, market.ts, service.ts
src/lib/backtest/             fetchHistory.ts (API-Football, backtest uniquement)
src/lib/db/                   connexion, cache raw_snapshots, repo
```

## Hypothèses et limites

- 1xBet est la source live principale (cotes + fixtures). Les sources secondaires dépendent de formats JSON non contractuels : parsing défensif, `SourceError` sinon. Elles ne bloquent jamais le pipeline.
- API-Football n'est pas appelée dans le pipeline live : elle sert au backtest/historique.
- Le modèle v1 utilise la forme récente (10 derniers matchs terminés en DB) + Elo simple ; sans historique, il retombe sur une moyenne de ligue (1.35 but/équipe) et le consensus marché domine via la pondération.
- Les marchés (1X2, DC, O/U 0.5-5.5, BTTS, AH, HT/FT, corners, cartons, buteur) sont **dérivés des cotes réellement présentes**, pas codés en dur ; les marchés non modélisés reçoivent un consensus marché contracté.
- Aucune donnée personnelle n'est stockée.
