import { assertEquals } from "jsr:@std/assert";
import { scrapeGupy } from "../../src/scrapers/gupy.ts";

Deno.test("scrapeGupy queries current Gupy job-search API", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = ((input: RequestInfo | URL) => {
    requestedUrls.push(input instanceof Request ? input.url : String(input));
    return Promise.resolve(
      new Response(
        JSON.stringify({
          data: [],
          pagination: { total: 0, limit: 8, offset: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  }) as typeof fetch;

  try {
    await scrapeGupy({
      keywords: [],
      query: "Full-stack Developer",
      limit: 8,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const url = new URL(requestedUrls[0] ?? "");
  assertEquals(
    `${url.origin}${url.pathname}`,
    "https://portal.gupy.io/api/job-search/jobs",
  );
  assertEquals(url.searchParams.get("jobName"), "Full-stack Developer");
  assertEquals(url.searchParams.get("limit"), "8");
  assertEquals(url.searchParams.get("offset"), "0");
  assertEquals(url.searchParams.has("name"), false);
});
