import { assertEquals } from "jsr:@std/assert";
import { scrapeGitHubBrasil } from "../../src/scrapers/githubBrasil.ts";

Deno.test("scrapeGitHubBrasil uses canonical frontendbr repository", async () => {
  const originalFetch = globalThis.fetch;
  const originalRepositories = Deno.env.get("GITHUB_JOB_REPOSITORIES");
  const originalToken = Deno.env.get("GITHUB_TOKEN");
  const requestedUrls: string[] = [];

  Deno.env.delete("GITHUB_JOB_REPOSITORIES");
  Deno.env.delete("GITHUB_TOKEN");
  globalThis.fetch = ((input: RequestInfo | URL) => {
    requestedUrls.push(input instanceof Request ? input.url : String(input));
    return Promise.resolve(
      new Response(JSON.stringify({ items: [], total_count: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  try {
    await scrapeGitHubBrasil({ keywords: [], query: "", limit: 30 });
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv("GITHUB_JOB_REPOSITORIES", originalRepositories);
    restoreEnv("GITHUB_TOKEN", originalToken);
  }

  const repositoryNames = requestedUrls.map((requestUrl) => {
    const query = new URL(requestUrl).searchParams.get("q") ?? "";
    return query
      .split(/\s+/)
      .find((part) => part.startsWith("repo:"))
      ?.slice("repo:".length);
  });

  assertEquals(repositoryNames.includes("frontendbr/vagas"), true);
  assertEquals(repositoryNames.includes("frontend-br/vagas"), false);
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) Deno.env.delete(name);
  else Deno.env.set(name, value);
}
