import { assertEquals } from "jsr:@std/assert";
import { parseRSSItems } from "../../src/scrapers/rss.ts";

Deno.test("parses RSS items including CDATA", () => {
  const items = parseRSSItems(`
<rss><channel>
<item>
<title><![CDATA[Company: Senior Developer]]></title>
<link>https://example.com/jobs/1</link>
<description><![CDATA[<p>Remote TypeScript role. Contact hr@company.com</p>]]></description>
<pubDate>Mon, 02 Dec 2024 10:00:00 GMT</pubDate>
<category>Programming</category>
</item>
</channel></rss>`);
  assertEquals(items.length, 1);
  assertEquals(items[0].title, "Company: Senior Developer");
  assertEquals(items[0].link, "https://example.com/jobs/1");
  assertEquals(
    items[0].description,
    "Remote TypeScript role. Contact hr@company.com",
  );
  assertEquals(items[0].category, "Programming");
});
