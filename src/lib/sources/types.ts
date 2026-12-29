import type { NormalizedEvent } from "@/lib/types";

export interface SourceFilters {
  /** Nombre max de matchs retournés. */
  limit?: number;
  /** Ligue API-Football. */
  leagueId?: number;
  /** Fenêtre temporelle ISO. */
  from?: string;
  to?: string;
  /** Statut court (ex. "NS", "FT"). */
  status?: string;
  /** IDs fixture API-Football (ex. "12345-67890"). */
  ids?: string;
  /** Saison (ex. 2025). */
  season?: number;
  /** Filtre pays 1xBet (fcountry). */
  fcountry?: number;
}

export interface SourceMetadata {
  name: string;
  kind: "api" | "scraper";
  /** Fiabilité des cotes, 0..1. */
  reliability: number;
  baseUrl?: string;
  /** true si la source est marquée indisponible (blocage, 429 persistant). */
  unavailable?: boolean;
}

/** Interface commune à tous les adaptateurs. */
export interface SourceAdapter {
  readonly id: string;
  readonly metadata: SourceMetadata;
  /** Récupère et normalise les matchs. Lève SourceError en cas d'échec. */
  fetchEvents(filters?: SourceFilters): Promise<NormalizedEvent[]>;
  healthCheck?(): Promise<boolean>;
}

export class SourceError extends Error {
  constructor(
    public readonly source: string,
    message: string,
    public readonly statusCode?: number,
    public readonly isRateLimit = false,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export interface CacheStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export const noopCache: CacheStore = {
  async get<T>(): Promise<T | null> { return null; },
  async set(): Promise<void> {},
  async delete(): Promise<void> {},
};
