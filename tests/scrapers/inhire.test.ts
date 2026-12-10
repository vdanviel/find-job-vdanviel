import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_INHIRE_TENANTS,
  normalizeInhireJob,
} from "../../src/scrapers/inhire.ts";

// Objective: a summary-only InHire job maps to a RawJobInput.
Deno.test("normalizeInhireJob maps a summary payload", () => {
  // Arrange
  const raw = {
    displayName: " Analista de Aquisição e Performance Sr ",
    jobId: "b9488059-c6ae-4196-841e-70ac324f4b19",
    status: "published",
    workplaceType: "Remote",
    location: "BR",
    careerPageId: "default",
  };

  // Act
  const result = normalizeInhireJob(raw, "cora", "Cora");

  // Assert
  assertEquals(result?.source, "inhire");
  assertEquals(result?.sourceId, "b9488059-c6ae-4196-841e-70ac324f4b19");
  assertEquals(result?.title, "Analista de Aquisição e Performance Sr");
  assertEquals(result?.company, "Cora");
  assertEquals(
    result?.url,
    "https://cora.inhire.app/jobs/b9488059-c6ae-4196-841e-70ac324f4b19",
  );
  assertEquals(result?.description, "");
  assertEquals(result?.location, "BR");
  assertEquals(result?.remote, true);
  assertEquals(result?.tags, ["Remote"]);
});

// Objective: summary jobs without title/id are rejected.
Deno.test("normalizeInhireJob returns null without title or jobId", () => {
  // Arrange & Act & Assert
  assertEquals(normalizeInhireJob({ displayName: "Engineer" }, "cora"), null);
  assertEquals(normalizeInhireJob({ jobId: "1" }, "cora"), null);
  assertEquals(normalizeInhireJob(null, "cora"), null);
  assertEquals(normalizeInhireJob("x", "cora"), null);
});

// Objective: curated defaults exist, are unique, and exclude empty tenants.
Deno.test("DEFAULT_INHIRE_TENANTS is non-empty without duplicates", () => {
  // Arrange & Act & Assert
  assertEquals(DEFAULT_INHIRE_TENANTS.length > 0, true);
  assertEquals(
    new Set(DEFAULT_INHIRE_TENANTS).size,
    DEFAULT_INHIRE_TENANTS.length,
  );
  assertEquals(DEFAULT_INHIRE_TENANTS.includes("nubank"), false);
});
