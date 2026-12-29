import { SourceError } from "./types";

/**
 * Utilitaires HTTP partagés par les adaptateurs "scraper" (léger, sans Playwright).
 * - Timeout court (Vercel serverless : fonction bornée).
 * - User-Agent honnête, pas de contournement anti-bot ni CAPTCHA.
 * - Échec réseau / 403 / 429 → SourceError, le pipeline continue.
 */

const UA = "PariBot/1.0 (+https://pari.example; info@pari.example)";

export interface HttpGetOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Marque la source comme "non supportée en serverless" si le site exige du rendu JS. */
  needsJs?: boolean;
}

export async function httpGetJson<T>(
  source: string,
  url: string,
  opts: HttpGetOptions = {},
): Promise<T> {
  if (opts.needsJs) {
    throw new SourceError(source, "source nécessitant un rendu JS : non supportée en serverless");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "application/json, text/plain;q=0.9, */*;q=0.5", ...opts.headers },
      signal: controller.signal,
    });
    if (res.status === 429) throw new SourceError(source, "rate limit (429)", 429, true);
    if (res.status === 403 || res.status === 401) throw new SourceError(source, "accès refusé (blocage anti-bot ?)", res.status);
    if (!res.ok) throw new SourceError(source, `HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw new SourceError(source, `fetch failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }
}

export async function httpGetText(source: string, url: string, opts: HttpGetOptions = {}): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml", ...opts.headers },
      signal: controller.signal,
    });
    if (res.status === 429) throw new SourceError(source, "rate limit (429)", 429, true);
    if (res.status === 403 || res.status === 401) throw new SourceError(source, "accès refusé (blocage anti-bot ?)", res.status);
    if (!res.ok) throw new SourceError(source, `HTTP ${res.status}`, res.status);
    return await res.text();
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw new SourceError(source, `fetch failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }
}

/** Normalise un nom d'équipe pour le matching inter-sources. */
export function canonTeam(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(fc|ac|sc|cf|afc|u\d+|reserves?|ii)\b/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}
