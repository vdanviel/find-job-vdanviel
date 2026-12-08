import {
  absoluteUrl,
  cleanText,
  decodeEntities,
  stripHtml,
} from "../utils/text.ts";

export interface HtmlLink {
  href: string;
  text: string;
  attrs: string;
}

export function extractLinks(html: string, baseUrl: string): HtmlLink[] {
  const links: HtmlLink[] = [];
  const linkRegex =
    /<a\b([^>]*?)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(linkRegex)) {
    const hrefRaw = match[2] ?? match[3] ?? match[4] ?? "";
    const href = absoluteUrl(baseUrl, decodeEntities(hrefRaw));
    if (!href) continue;
    const attrs = `${match[1] ?? ""} ${match[5] ?? ""}`;
    links.push({ href, text: stripHtml(match[6] ?? ""), attrs });
  }
  return links;
}

export function extractTitle(html: string): string {
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  if (h1) return stripHtml(h1);
  const ogTitle = html.match(
    /<meta\b[^>]*(?:property|name)=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i,
  )?.[1] ??
    html.match(
      /<meta\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["']og:title["'][^>]*>/i,
    )?.[1];
  if (ogTitle) return cleanText(decodeEntities(ogTitle));
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return title ? stripHtml(title) : "";
}

export function extractMetaDescription(html: string): string {
  const description = html.match(
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i,
  )?.[1] ??
    html.match(
      /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i,
    )?.[1] ??
    html.match(
      /<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["'][^>]*>/i,
    )?.[1];
  return description ? cleanText(decodeEntities(description)) : "";
}

export function extractMainText(html: string): string {
  const match = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ??
    html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ??
    html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ??
    html;
  return stripHtml(match);
}

export function extractJSONLD(html: string): unknown[] {
  const output: unknown[] = [];
  const regex =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(regex)) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) output.push(...parsed);
      else output.push(parsed);
    } catch {
      // Ignore malformed JSON-LD.
    }
  }
  return output;
}
