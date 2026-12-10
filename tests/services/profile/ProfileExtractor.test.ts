import { assert, assertEquals } from "jsr:@std/assert";
import { closeDatabase, initDatabase } from "../../../src/db/database.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../../../src/services/llm/LLMProvider.ts";
import {
  buildSearchKeywords,
  emptyCandidateProfile,
  heuristicProfile,
  ProfileExtractor,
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

/** Deterministic LLM stub: counts structured extractions without any network call. */
class CountingLlmProvider implements LLMProvider {
  calls = 0;

  async chatCompletion(
    _messages: ChatMessage[],
    _options?: LLMRequestOptions,
  ): Promise<string> {
    throw new Error("chatCompletion is not used by profile extraction");
  }

  async generateStructuredJSON<T = unknown>(
    _messages: ChatMessage[],
    _schema?: unknown,
    _options?: LLMRequestOptions,
  ): Promise<T> {
    this.calls++;
    return {
      ...emptyCandidateProfile,
      professionalSummary: "from-llm",
      targetPositions: ["Dev"],
    } as T;
  }
}

// Objective: `/refresh` must bypass the SHA-256 cache so the rebuilt cv.md is re-extracted.
Deno.test("reload uses the cache on repeat calls and force skips it", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const dir = await Deno.makeTempDir();
  try {
    const cvPath = `${dir}/cv.md`;
    const cvMarkdown = "# Candidate\n\n## Target Positions\n- Dev\n";
    await Deno.writeTextFile(cvPath, cvMarkdown);
    const llm = new CountingLlmProvider();
    const extractor = new ProfileExtractor(llm, cvPath);

    // Act — cold load populates the cache
    const first = await extractor.reload();
    // Assert
    assertEquals(llm.calls, 1);
    assertEquals(first.professionalSummary, "from-llm");
    assertEquals(extractor.cvMarkdown, cvMarkdown);

    // Act — identical CV hits the cache
    const cached = await extractor.reload();
    // Assert
    assertEquals(llm.calls, 1);
    assertEquals(cached.professionalSummary, "from-llm");

    // Act — forced reload re-extracts and refreshes the cached hash
    const forced = await extractor.reload({ force: true });
    // Assert
    assertEquals(llm.calls, 2);
    assertEquals(forced.targetPositions, ["Dev"]);

    // Act — later normal reload sees the hash saved by the forced reload
    const afterForced = await extractor.reload();
    // Assert
    assertEquals(llm.calls, 2);
    assertEquals(afterForced.professionalSummary, "from-llm");
    assertEquals(extractor.profile.professionalSummary, "from-llm");
    assertEquals(extractor.cvMarkdown, cvMarkdown);
  } finally {
    closeDatabase();
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: a changed cv.md (different hash) must invalidate the cache as well.
Deno.test("reload re-extracts when CV content changes since the cached hash", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  const dir = await Deno.makeTempDir();
  try {
    const cvPath = `${dir}/cv.md`;
    await Deno.writeTextFile(cvPath, "# Version 1\n");
    const llm = new CountingLlmProvider();
    const extractor = new ProfileExtractor(llm, cvPath);

    // Act
    await extractor.reload();
    await Deno.writeTextFile(cvPath, "# Version 2\n");
    const updated = await extractor.reload();

    // Assert
    assertEquals(llm.calls, 2);
    assertEquals(extractor.cvMarkdown, "# Version 2\n");
    assertEquals(updated.targetPositions, ["Dev"]);
  } finally {
    closeDatabase();
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: /refresh opens a short suppression window so the watcher does not
// trigger a second LLM extraction; the window must expire on its own.
// No Deno.watchFs is started here — only the public helpers are exercised.
Deno.test("watcher reload suppression activates and then expires", async () => {
  // Arrange
  closeDatabase();
  await initDatabase(":memory:");
  try {
    const extractor = new ProfileExtractor(
      new CountingLlmProvider(),
      "cv.md",
    );

    // Act — a fresh extractor has no suppression window
    const initiallySuppressed = extractor.isWatcherReloadSuppressed();
    // Assert
    assertEquals(initiallySuppressed, false);

    // Act — open a short suppression window after a forced CV rebuild
    extractor.suppressWatcherReloads(50);
    // Assert
    assertEquals(extractor.isWatcherReloadSuppressed(), true);

    // Act — let the suppression window elapse (no filesystem events involved)
    await new Promise((resolve) => setTimeout(resolve, 60));
    // Assert
    assertEquals(extractor.isWatcherReloadSuppressed(), false);
  } finally {
    closeDatabase();
  }
});
