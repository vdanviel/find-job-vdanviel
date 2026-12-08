import { cleanText, isoDate, stripHtml } from "../utils/text.ts";

export interface RSSItem {
  title: string;
  link: string;
  description: string;
  pubDate?: string;
  category?: string;
  company?: string;
  raw: Record<string, string>;
}

export function parseRSSItems(xml: string): RSSItem[] {
  const items: RSSItem[] = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  for (const match of xml.matchAll(itemRegex)) {
    const block = match[1];
    const title = xmlTag(block, "title");
    const link = xmlTag(block, "link") || xmlTag(block, "guid");
    const description = stripHtml(
      xmlTag(block, "description") || xmlTag(block, "content:encoded"),
    );
    const pubDateRaw = xmlTag(block, "pubDate") || xmlTag(block, "published") ||
      xmlTag(block, "dc:date");
    const category = xmlTag(block, "category");
    const company = xmlTag(block, "company") || xmlTag(block, "creator") ||
      xmlTag(block, "dc:creator");
    const raw: Record<string, string> = {};
    for (
      const name of [
        "title",
        "link",
        "description",
        "pubDate",
        "category",
        "company",
        "author",
        "guid",
      ]
    ) {
      raw[name] = xmlTag(block, name);
    }
    items.push({
      title,
      link,
      description,
      pubDate: isoDate(pubDateRaw),
      category: category || undefined,
      company: company || undefined,
      raw,
    });
  }
  return items;
}

export function xmlTag(block: string, name: string): string {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = block.match(
    new RegExp(`<${escapedName}\\b[^>]*>([\\s\\S]*?)<\\/${escapedName}>`, "i"),
  );
  if (!match) return "";
  return cleanXML(match[1]);
}

function cleanXML(value: string): string {
  return cleanText(
    value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"),
  );
}
