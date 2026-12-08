const DEFAULT_USER_AGENT =
  "find-job-vdanviel/1.0 (+https://example.invalid; respectful public job search; contact configured operator)";

export interface FetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function fetchWithTimeout(
  url: string,
  options: FetchOptions = {},
): Promise<Response> {
  const { timeoutMs = 25_000, headers, ...init } = options;
  const response = await fetch(url, {
    ...init,
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
      ...headers,
    },
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  return response;
}

export async function fetchText(
  url: string,
  options: FetchOptions = {},
): Promise<string> {
  const response = await fetchWithTimeout(url, options);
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
  const response = await fetchWithTimeout(url, {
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
