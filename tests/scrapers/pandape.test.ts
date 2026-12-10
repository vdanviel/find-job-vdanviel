import { assertEquals } from "jsr:@std/assert";
import { DEFAULT_PANDAPE_COMPANIES } from "../../src/scrapers/pandape.ts";

// Objective: curated tenant defaults exist and contain no duplicates.
Deno.test("DEFAULT_PANDAPE_COMPANIES is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_PANDAPE_COMPANIES.length > 0, true);
  assertEquals(
    new Set(DEFAULT_PANDAPE_COMPANIES).size,
    DEFAULT_PANDAPE_COMPANIES.length,
  );
  assertEquals(DEFAULT_PANDAPE_COMPANIES.includes("movida"), true);
});
