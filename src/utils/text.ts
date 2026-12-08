export function cleanText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

export function stripHtml(value: unknown): string {
  if (value === undefined || value === null) return "";
  const html = String(value);
  const withoutIgnored = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ");
  return cleanText(decodeEntities(withoutIgnored.replace(/<[^>]+>/g, " ")));
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(
      /&#(\d+);/g,
      (_, n: string) => String.fromCharCode(Number.parseInt(n, 10)),
    )
    .replace(
      /&#x([0-9a-f]+);/gi,
      (_, n: string) => String.fromCharCode(Number.parseInt(n, 16)),
    );
}

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function uniq(
  values: Iterable<string>,
  caseInsensitive = true,
): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const raw of values) {
    const value = cleanText(raw);
    if (!value) continue;
    const key = caseInsensitive ? value.toLowerCase() : value;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

export function safeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function randomBetween(min: number, max: number): number {
  if (max <= min) return Math.max(0, min);
  return Math.floor(min + Math.random() * (max - min + 1));
}

export function isoDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;
  const numeric = Number(raw);
  const date = Number.isFinite(numeric)
    ? new Date(numeric > 10_000_000_000 ? numeric : numeric * 1000)
    : new Date(raw);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

export function absoluteUrl(
  base: string,
  href: string | null | undefined,
): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (
    !trimmed || trimmed.startsWith("javascript:") || trimmed.startsWith("#")
  ) return undefined;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return undefined;
  }
}
