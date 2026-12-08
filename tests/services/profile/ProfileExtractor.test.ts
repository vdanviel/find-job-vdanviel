import { assert, assertEquals } from "jsr:@std/assert";
import {
  buildSearchKeywords,
  heuristicProfile,
  sanitizeCandidateProfile,
} from "../../../src/services/profile/ProfileExtractor.ts";

Deno.test("sanitizes candidate profile fields", () => {
  const profile = sanitizeCandidateProfile({
    targetPositions: ["Senior Backend", "Senior Backend", ""],
    seniority: "Senior",
    stackSkills: ["TypeScript", "Node.js", "TypeScript"],
    languages: ["Portuguese", "English"],
    preferredLocations: ["Brazil", "Remote"],
    professionalSummary: " Backend engineer ",
  });
  assertEquals(profile.targetPositions, ["Senior Backend"]);
  assertEquals(profile.stackSkills, ["TypeScript", "Node.js"]);
  assertEquals(profile.languages, ["Portuguese", "English"]);
  assertEquals(profile.preferredLocations, ["Brazil", "Remote"]);
  assertEquals(profile.professionalSummary, "Backend engineer");
  assert(profile.searchKeywords.includes("Senior Backend"));
});

Deno.test("builds dynamic search keywords and accepts user query", () => {
  const profile = sanitizeCandidateProfile({
    targetPositions: ["Frontend Engineer"],
    stackSkills: ["React", "TypeScript"],
    professionalSummary: "...",
  });
  const keywords = buildSearchKeywords(profile, "remote senior React");
  assertEquals(keywords[0], "remote senior React");
  assert(keywords.includes("Frontend Engineer"));
  assert(keywords.includes("React"));
});

Deno.test("heuristic profile finds template sections", () => {
  const profile = heuristicProfile(`
# Name
Ana
## Target Positions
- Backend Developer
## Stack & Skills
- TypeScript
- PostgreSQL
## Languages
- Portuguese
- English
## Preferred Locations
- Brazil
## Professional Summary
Backend developer building reliable APIs with TypeScript.
  `);
  assert(profile.targetPositions.includes("Backend Developer"));
  assert(profile.stackSkills.includes("TypeScript"));
  assert(profile.languages.includes("Portuguese"));
  assert(profile.preferredLocations.includes("Brazil"));
});
