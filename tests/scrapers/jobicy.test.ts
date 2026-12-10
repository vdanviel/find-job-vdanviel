import { assertEquals } from "jsr:@std/assert";
import { jobicyTag } from "../../src/scrapers/jobicy.ts";

// Objective: a single-token keyword is used as the Jobicy tag filter.
Deno.test("jobicyTag returns a single-word keyword as tag", () => {
  // Arrange & Act & Assert
  assertEquals(jobicyTag("backend"), "backend");
  assertEquals(jobicyTag("  typescript  "), "typescript");
});

// Objective: a phrase keyword poisons the tag filter (live jobCount 0),
// so it must fall back to the untagged pool.
Deno.test("jobicyTag returns undefined for phrase keywords", () => {
  // Arrange & Act & Assert
  assertEquals(jobicyTag("vagas compatíveis com meu perfil"), undefined);
  assertEquals(jobicyTag("senior backend"), undefined);
});

// Objective: empty/blank keywords never become a tag.
Deno.test("jobicyTag returns undefined for empty keywords", () => {
  // Arrange & Act & Assert
  assertEquals(jobicyTag(""), undefined);
  assertEquals(jobicyTag("   "), undefined);
});
