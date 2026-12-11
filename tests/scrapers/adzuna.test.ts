import { assertEquals } from "jsr:@std/assert";
import { adzunaWhere, normalizeAdzunaJob } from "../../src/scrapers/adzuna.ts";

// Objective: a complete Adzuna /br search result maps to a RawJobInput.
Deno.test("normalizeAdzunaJob maps a full /br payload", () => {
  // Arrange
  const raw = {
    id: "123",
    title: "Desenvolvedor Backend",
    redirect_url: "https://www.adzuna.com.br/jobs/land/ad/123",
    company: { display_name: "Empresa X" },
    location: { display_name: "São Paulo, SP", area: ["Brazil", "São Paulo"] },
    description: "API REST <b>Node</b>",
    created: "2026-12-01T10:00:00Z",
    category: { label: "TI Jobs", tag: "it-jobs" },
    contract_type: "permanent",
  };

  // Act
  const result = normalizeAdzunaJob(raw);

  // Assert
  assertEquals(result?.source, "adzuna");
  assertEquals(result?.sourceId, "123");
  assertEquals(result?.title, "Desenvolvedor Backend");
  assertEquals(result?.company, "Empresa X");
  assertEquals(result?.url, "https://www.adzuna.com.br/jobs/land/ad/123");
  assertEquals(result?.description, "API REST Node");
  assertEquals(result?.location, "São Paulo, SP");
  assertEquals(result?.country, "Brazil");
  assertEquals(result?.postedAt, "2026-12-01T10:00:00Z");
  assertEquals(result?.tags, ["TI Jobs", "permanent"]);
});

// Objective: ADZUNA_WHERE fixes the location; otherwise the query wins.
Deno.test("adzunaWhere honors fixed env over query location", () => {
  // Arrange
  Deno.env.delete("ADZUNA_WHERE");

  // Act & Assert
  assertEquals(adzunaWhere({ keywords: [], location: "Brasil" }), "Brasil");
  assertEquals(adzunaWhere({ keywords: [] }), undefined);
  Deno.env.set("ADZUNA_WHERE", "United States");
  assertEquals(
    adzunaWhere({ keywords: [], location: "Brasil" }),
    "United States",
  );
  Deno.env.delete("ADZUNA_WHERE");
});

// Objective: listings without title/url are rejected.
Deno.test("normalizeAdzunaJob returns null without title or url", () => {
  // Arrange & Act & Assert
  assertEquals(
    normalizeAdzunaJob({ redirect_url: "https://x.example/1" }),
    null,
  );
  assertEquals(normalizeAdzunaJob({ title: "Dev" }), null);
  assertEquals(normalizeAdzunaJob(null), null);
  assertEquals(normalizeAdzunaJob("x"), null);
});
