const DEFAULT_USER_AGENT =
  "find-job-vdanviel/1.0 (+https://example.invalid; respectful public job search; contact configured operator)";

const MAX_RETRIES_ON_429 = 2;
const MAX_RETRY_AFTER_MS = 10_000;
const BASE_RETRY_DELAY_MS = 500;

export interface FetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function fetchWithTimeout(
  url: string,
  options: FetchOptions = {},
): Promise<Response> {
  // No implicit timeout: callers opt in via timeoutMs when they want a bound.
  const { timeoutMs, headers, ...init } = options;
  const response = await fetch(url, {
    ...init,
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
      ...headers,
    },
    signal: init.signal ??
      (timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined),
  });
  return response;
}

/** Parses a Retry-After header (delta-seconds or HTTP-date), capped at MAX_RETRY_AFTER_MS. */
export function parseRetryAfterMs(
  header: string | null,
  nowMs: number = Date.now(),
): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    return Math.min(Number(value) * 1000, MAX_RETRY_AFTER_MS);
  }
  const retryAtMs = Date.parse(value);
  if (Number.isNaN(retryAtMs)) return undefined;
  return Math.min(Math.max(retryAtMs - nowMs, 0), MAX_RETRY_AFTER_MS);
}

async function fetchRetryingOn429(
  url: string,
  options: FetchOptions,
): Promise<Response> {
  for (let attempt = 0;; attempt++) {
    const response = await fetchWithTimeout(url, options);
    if (response.status !== 429 || attempt >= MAX_RETRIES_ON_429) {
      return response;
    }
    const delayMs = parseRetryAfterMs(response.headers.get("retry-after")) ??
      BASE_RETRY_DELAY_MS * (2 ** attempt);
    console.warn(
      `HTTP 429 for ${url}; retry ${
        attempt + 1
      }/${MAX_RETRIES_ON_429} in ${delayMs}ms`,
    );
    try {
      await response.body?.cancel();
    } catch {
      // Response body already consumed or unavailable; nothing to discard.
    }
    if (delayMs > 0) {
      await new Promise<void>((resolve) =>
        setTimeout(() => resolve(), delayMs)
      );
    }
  }
}

export async function fetchText(
  url: string,
  options: FetchOptions = {},
): Promise<string> {
  const response = await fetchRetryingOn429(url, options);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `HTTP ${response.status} ${response.statusText} for ${url}${
        body ? `: ${body.slice(0, 300)}` : ""
      }`,
    );
  }
  return await response.text();
}

export async function fetchJson<T>(
  url: string,
  options: FetchOptions = {},
): Promise<T> {
  const response = await fetchRetryingOn429(url, {
    ...options,
    headers: { Accept: "application/json", ...options.headers },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `HTTP ${response.status} ${response.statusText} for ${url}${
        body ? `: ${body.slice(0, 300)}` : ""
      }`,
    );
  }
  return await response.json() as T;
}

export function queryUrl(
  base: string,
  params: Record<string, string | number | undefined>,
): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}
