import { failed, unavailable, type ProviderResult } from "../core/provenance";

/**
 * Shared HTTP client for TRUSTED, fixed provider endpoints (Google, DataForSEO, LLM vendors).
 * It is never used for customer-supplied or crawled URLs: those go through the SSRF-guarded
 * SafeFetcher. Credentials are passed in headers or the query string by the caller and are
 * redacted from every error message produced here.
 */

export type ProviderHttpRequest = {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Substrings (keys, passwords) to scrub from any message that leaves this module. */
  secrets?: string[];
  fetchImpl?: typeof fetch;
};

export type ProviderHttpResponse = { status: number; ok: boolean; headers: Record<string, string>; text: string; json: unknown | null };

export function redactSecrets(message: string, secrets: string[] = []): string {
  let out = message.replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi, "$1[redacted]");
  // "Authorization: Bearer abc" and "Authorization: Basic abc": drop the scheme word and the credential together.
  out = out.replace(/(authorization|x-api-key|api-key)(["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',}]+/gi, "$1$2[redacted]");
  out = out.replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]");
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  return out;
}

export class ProviderHttpError extends Error {
  constructor(message: string, readonly kind: "timeout" | "network" | "aborted") {
    super(message);
  }
}

export async function providerFetch(req: ProviderHttpRequest): Promise<ProviderHttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 30_000);
  const onAbort = () => controller.abort();
  req.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await (req.fetchImpl ?? fetch)(req.url, {
      method: req.method ?? (req.body === undefined ? "GET" : "POST"),
      headers: { accept: "application/json", ...(req.body === undefined ? {} : { "content-type": "application/json" }), ...req.headers },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: controller.signal,
      redirect: "error", // a provider endpoint never legitimately redirects; refusing avoids leaking credentials to another host
    });
    const text = (await res.text()).slice(0, 5_000_000);
    let json: unknown | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    return { status: res.status, ok: res.ok, headers, text, json };
  } catch (e) {
    const aborted = controller.signal.aborted;
    if (req.signal?.aborted) throw new ProviderHttpError("Request cancelled", "aborted");
    if (aborted) throw new ProviderHttpError(`Timed out after ${req.timeoutMs ?? 30_000} ms`, "timeout");
    throw new ProviderHttpError(redactSecrets((e as Error).message, req.secrets), "network");
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Maps a failed provider response to the honest ProviderResult. Never returns data.
 * 401/403 => unauthorized, 404 => handled by the caller (often "no data"), 429 => quota, 5xx => retryable error.
 */
export function classifyHttpFailure(provider: string, res: ProviderHttpResponse, secrets: string[] = []): ProviderResult<never> {
  const snippet = redactSecrets(res.text.slice(0, 300).replace(/\s+/g, " "), secrets);
  if (res.status === 401 || res.status === 403) {
    const quota = /quota|rate.?limit|daily limit/i.test(res.text);
    if (quota) return unavailable(provider, "quota_exhausted", `${provider} quota is exhausted for this key. ${snippet}`);
    return unavailable(provider, "unauthorized", `${provider} rejected the credentials or the API is not enabled for them (HTTP ${res.status}). ${snippet}`);
  }
  if (res.status === 429) return unavailable(provider, "quota_exhausted", `${provider} rate or quota limit reached (HTTP 429). ${snippet}`);
  if (res.status >= 500) return failed(provider, `${provider} had a server error (HTTP ${res.status}). ${snippet}`, true);
  return failed(provider, `${provider} returned HTTP ${res.status}. ${snippet}`, false);
}

export function networkFailure(provider: string, e: unknown, secrets: string[] = []): ProviderResult<never> {
  if (e instanceof ProviderHttpError) {
    if (e.kind === "timeout") return unavailable(provider, "timeout", `${provider} did not answer in time. ${e.message}`);
    if (e.kind === "aborted") return failed(provider, "Cancelled", false);
    return failed(provider, `${provider} could not be reached: ${e.message}`, true);
  }
  return failed(provider, redactSecrets((e as Error).message ?? "Unknown error", secrets), true);
}
