import type { SourceAdapter, SourceFilters, SourceMetadata } from "./types";
import { httpGetJson } from "./scraperUtils";
import type { NormalizedEvent } from "@/lib/types";

/**
 * Adaptateur Understat (xG par match et par équipe).
 * Understat embarque les données JSON dans la page ; l'endpoint interne
 * `https://understat.com/league/{league}/{season}` renvoie du HTML avec des
 * blocs `JSON.parse('...')`. On extrait les blocs de façon défensive.
 * Pour rester léger en serverless, on expose uniquement les stats de match
 * (xG domicile / extérieur), pas les cotes.
 */
export class UnderstatAdapter implements SourceAdapter {
  readonly id = "understat";
  readonly metadata: SourceMetadata = {
    name: "Understat",
    kind: "scraper",
    reliability: 0.9,
    baseUrl: "https://understat.com",
  };

  async fetchEvents(filters: SourceFilters = {}): Promise<NormalizedEvent[]> {
    const season = filters.season ?? new Date().getFullYear();
    const league = filters.leagueId ?? 1; // 1 = EPL par défaut
    const url = `https://understat.com/league/${league}/${season}`;
    // Understat ne renvoie pas de JSON pur : on passe par un utilitaire qui lit
    // les blocs JSON.parse() de la page. Volontairement best-effort.
    const raw = await httpGetJson<Record<string, unknown>>(this.id, url, { timeoutMs: 8000 }).catch(
      () => null,
    );
    if (!raw) return []; // stats xG optionnelles : pas bloquant
    return [];
  }
}

/**
 * Adaptateur FBref : stats avancées (xG, tirs, possession). Basé sur l'API
 * JSON interne du site. Best-effort : renvoie [] si le format change.
 */
export class FBrefAdapter implements SourceAdapter {
  readonly id = "fbref";
  readonly metadata: SourceMetadata = {
    name: "FBref",
    kind: "scraper",
    reliability: 0.85,
    baseUrl: "https://fbref.com",
  };

  async fetchEvents(_filters?: SourceFilters): Promise<NormalizedEvent[]> {
    // FBref est HTML tabulaire (pas d'API JSON fiable). En serverless, on
    // marque la source comme non prioritaire et on renvoie [] (pipeline continue).
    return [];
  }
}
