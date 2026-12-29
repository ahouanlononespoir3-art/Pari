-- Pari: schema Postgres (Vercel Postgres / Neon). Idempotent.
-- IDs API-Football comme ancrage pour fixtures, leagues, teams.

CREATE TABLE IF NOT EXISTS leagues (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  country       TEXT,
  season        INTEGER NOT NULL,
  logo          TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teams (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  logo          TEXT,
  country       TEXT,
  elo           DOUBLE PRECISION NOT NULL DEFAULT 1500,
  attack        DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  defense       DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fixtures (
  id            INTEGER PRIMARY KEY,                -- API-Football fixture id
  league_id     INTEGER REFERENCES leagues(id),
  season        INTEGER,
  kickoff       TIMESTAMPTZ NOT NULL,
  status_short  TEXT NOT NULL DEFAULT 'NS',
  status_long   TEXT,
  home_id       INTEGER NOT NULL,
  away_id       INTEGER NOT NULL,
  home_name     TEXT NOT NULL,
  away_name     TEXT NOT NULL,
  home_goals    INTEGER,
  away_goals    INTEGER,
  venue         TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fixtures_kickoff_idx ON fixtures (kickoff);
CREATE INDEX IF NOT EXISTS fixtures_status_idx ON fixtures (status_short);
CREATE INDEX IF NOT EXISTS fixtures_league_idx ON fixtures (league_id);

CREATE TABLE IF NOT EXISTS raw_snapshots (
  source        TEXT NOT NULL,
  cache_key     TEXT NOT NULL,
  payload       JSONB NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (source, cache_key)
);

CREATE TABLE IF NOT EXISTS odds_snapshots (
  id           BIGSERIAL PRIMARY KEY,
  fixture_id   INTEGER NOT NULL,
  source       TEXT NOT NULL,
  bookmaker    TEXT,
  market_key   TEXT NOT NULL,
  selection_key TEXT NOT NULL,
  odd          DOUBLE PRECISION NOT NULL,
  implied      DOUBLE PRECISION NOT NULL,
  fair         DOUBLE PRECISION NOT NULL,           -- probabilité déviguée (0..1)
  captured_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (fixture_id, source, bookmaker, market_key, selection_key)
);
CREATE INDEX IF NOT EXISTS odds_fixture_idx ON odds_snapshots (fixture_id);

CREATE TABLE IF NOT EXISTS team_stats (
  fixture_id    INTEGER NOT NULL,
  team_id       INTEGER NOT NULL,
  source        TEXT NOT NULL DEFAULT 'api-football',
  xg            DOUBLE PRECISION,
  xga           DOUBLE PRECISION,
  shots         DOUBLE PRECISION,
  shots_on      DOUBLE PRECISION,
  possession    DOUBLE PRECISION,
  corners       DOUBLE PRECISION,
  cards         DOUBLE PRECISION,
  captured_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (fixture_id, team_id, source)
);

CREATE TABLE IF NOT EXISTS predictions (
  fixture_id     INTEGER NOT NULL,
  market_key     TEXT NOT NULL,
  selection_key  TEXT NOT NULL,
  prob_model     DOUBLE PRECISION NOT NULL,
  prob_market    DOUBLE PRECISION,
  prob_final     DOUBLE PRECISION NOT NULL,
  confidence     DOUBLE PRECISION NOT NULL,
  ref_odd        DOUBLE PRECISION,
  value          DOUBLE PRECISION,
  is_value       BOOLEAN NOT NULL DEFAULT false,
  breakdown      JSONB NOT NULL DEFAULT '{}'::jsonb,
  computed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (fixture_id, market_key, selection_key)
);

CREATE TABLE IF NOT EXISTS results_feedback (
  fixture_id     INTEGER NOT NULL,
  market_key     TEXT NOT NULL,
  selection_key  TEXT NOT NULL,
  outcome        BOOLEAN NOT NULL,
  odd            DOUBLE PRECISION,
  profit         DOUBLE PRECISION,
  prob_predicted DOUBLE PRECISION,
  log_loss       DOUBLE PRECISION,
  computed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (fixture_id, market_key, selection_key)
);

CREATE TABLE IF NOT EXISTS source_weights (
  source         TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'market',   -- market | model
  weight         DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  reliability    DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source, kind)
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id          BIGSERIAL PRIMARY KEY,
  job         TEXT NOT NULL,
  status      TEXT NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS pipeline_state (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
