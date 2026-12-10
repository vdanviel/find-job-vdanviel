import { assert, assertEquals } from "jsr:@std/assert";
import { solidesListingUrls } from "../../src/scrapers/solides.ts";

// Objective: with a keyword, only the root listing (with ?search=) is used.
Deno.test("solidesListingUrls returns only root URL with search", () => {
  // Arrange & Act
  const urls = solidesListingUrls("backend");

  // Assert
  assertEquals(urls.length, 1);
  const url = new URL(urls[0]);
  assertEquals(
    `${url.origin}${url.pathname}`,
    "https://vagas.solides.com.br/",
  );
  assertEquals(url.searchParams.get("search"), "backend");
});

// Objective: without a keyword, only the bare root URL is used.
Deno.test("solidesListingUrls returns bare root URL if no keyword", () => {
  // Arrange & Act & Assert
  assertEquals(solidesListingUrls(""), ["https://vagas.solides.com.br"]);
  assertEquals(solidesListingUrls("   "), ["https://vagas.solides.com.br"]);
});

// Objective: /vagas and /jobs listing paths (production 404 noise) never appear.
Deno.test("solidesListingUrls never includes /vagas or /jobs paths", () => {
  // Arrange & Act
  const urls = [
    ...solidesListingUrls("backend"),
    ...solidesListingUrls(""),
  ];

  // Assert (pathname only — the host itself is vagas.solides.com.br)
  for (const url of urls) {
    const { pathname } = new URL(url);
    assert(pathname !== "/vagas" && !pathname.startsWith("/vagas/"), url);
    assert(pathname !== "/jobs" && !pathname.startsWith("/jobs/"), url);
  }
});
