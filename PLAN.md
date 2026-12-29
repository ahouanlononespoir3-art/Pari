# Plan d'architecture, Pari (prédiction football multi-marchés, Vercel)

## 1. Contraintes Vercel prises en compte dès le départ
- **Next.js App Router + TypeScript**, front et back dans un seul projet. Route Handlers pour l'API et le cron, Server Components pour le rendu.
- **Serverless uniquement** : pas de worker, pas de Playwright, pas de fichier local persistant. Chaque job cron est découpé en lots (batches) bornés pour finir en < 30 s (`maxDuration = 30`).
- **Crons** (`vercel.json`) :
  - `/api/cron/refresh` : `*/20 * * * *` (toutes les 20 min) : fixtures + cotes à venir.
  - `/api/cron/results` : `0 * * * *` (horaire) : résultats réels + feedback des matchs terminés.
  - `/api/cron/predict` : `*/30 * * * *` : recalcul du consensus et des prédictions à partir du cache DB.
  - `/api/cron/recalibrate` : `0 3 * * *` (quotidien 03:00 UTC) : recalibrage des poids de sources.
  - Les crons Vercel sont en UTC. Toutes les réponses cron sont protégées par `CRON_SECRET` (`Authorization: Bearer`).
- **Base de données** : Postgres (Vercel Postgres ou Neon via `postgres`). Schéma SQL idempotent (SQL migration), pas d'ORM lourd.
- **Cache / rate limit** : Upstash Redis si configuré (REST), sinon fallback mémoire ignoré en serverless et uniquement le cache DB. Le quota API-Football est économisé par le cache DB (TTL par type de donnée) et par batching des `ids` dans les endpoints API-Football.
- **Secrets** : uniquement `process.env`. `.env.example` fourni. La clé API-Football va dans `API_FOOTBALL_KEY`, jamais dans le repo.

## 2. Modèle de données (Postgres)
- `leagues`, `teams` : référentiels (id = id API-Football).
- `fixtures` : matchs (heure, statut, score final, ligue, équipe domicile/extérieur).
- `odds_snapshots` : une ligne par `(fixture_id, source, bookmaker, market_key, selection_key, captured_at)` : cote brute, probabilité implicite brute et déviguée, `implied_fair`.
- `raw_snapshots` : réponses brutes par source et par requête (cache + audit), clé `(source, cache_key)`.
- `team_ratings` : Elo et force offensive/défensive (Dixon-Coles) par équipe, recalculés par le cron.
- `predictions` : une ligne par `(fixture_id, market_key, selection_key)` : probabilité modèle, probabilité marché, probabilité combinée, confiance, cote de référence, value bet, breakdown JSON des sources.
- `results_feedback` : résultat réel par match et par marché, log-loss, Brier, ROI simulé.
- `source_weights` : poids par source (market et modèle), mis à jour par le cron de recalibrage.
- `pipeline_runs` : journal des jobs (durée, statut, compteurs) pour observabilité.

## 3. Sources
- Interface unique : `SourceAdapter { id, kind, reliability, fetchEvents(filters): Promise<NormalizedEvent[]> }`.
- **Principal** : `lib/sources/apiFootball.ts`, client complet : fixtures, ligues, équipes, cotes, stats, compositions, événements, classements. Cache DB/Redis, gestion 429/erreurs, batching.
- **Initiaux** : `oddspedia`, `sportytrader`, `sportsiqo`, `1xbet` (endpoint `GetGamesPreviewLight`), `understat` (xG), `fbref`.
- Adaptateur qui échoue = log + le pipeline continue. Jamais de contournement anti-bot/CAPTCHA : source marquée indisponible.
- Dédup/merge : ancrage sur l'`fixture_id` API-Football, puis matching `(ligue, équipe domicile, équipe extérieur, jour)` normalisé (sans accents, majuscules, alias).

## 4. Moteur de prédiction
1. **Marché** : déviguer chaque source (méthode proportionnelle + méthode Shin en option), consensus par source pondérée par la fiabilité.
2. **Modèle** : Poisson / Dixon-Coles (forces attaque/défense), Elo, xG Understat, forme récente (`fixtures`), absences/compositions.
3. **Croisement** : moyenne pondérée marché + modèle, poids ajustés par fiabilité de source et par performance historique.
4. **Sortie par match** : pour chaque marché dérivé des cotes disponibles : probabilité, confiance (0-1), cote de référence, value bet (EV > 0), breakdown des sources.
5. **Feedback** : résultats réels, log-loss, Brier, ROI simulé, précision par marché, recalibrage via cron.

## 5. Frontend
- `/` : liste des matchs à venir avec filtre ligue et recherche.
- `/match/[id]` : fiche détaillée (comparatif sources, cotes, prédictions, confiance, valeur, verdict final unique).
- Responsive, avertissement légal et jeu responsable (.18+), aucune donnée personnelle.

## 6. Hypothèses explicites
- Le plan gratuit API-Football limite le quota : le cron `refresh` ne rafraîchit qu'un lot de ligues/matchs par exécution (curseur en DB), et ne rappelle jamais une donnée déjà en DB et encore valide.
- Les sources secondaires sont des adaptateurs best-effort : ils lisent du JSON public quand il existe, sinon marquent la source `unavailable` sans bloquer.
- Vercel Cron n'est disponible qu'en déploiement (pas en local) : en local on appelle les routes `/api/cron/*` avec le secret.
- Le site est un outil d'information : aucun paiement, aucun compte, aucune donnée personnelle stockée.

## 7. Livraison
1. Plan (ce document).
2. Squelette Next.js : structure, `vercel.json`, `db/schema.sql`, `.env.example`, `lib/sources/` (interface + client API-Football).
3. Adaptateurs initiaux.
4. Pipeline normalisation + moteur v1.
5. Frontend.
6. README (lancement local, déploiement, ajout d'une source).
