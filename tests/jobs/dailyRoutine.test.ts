import { assert, assertEquals } from "jsr:@std/assert";
import {
  inferJobLanguage,
  languageName,
  sanitizeEvaluation,
} from "../../src/jobs/dailyRoutine.ts";

const fallback = {
  matchScore: 50,
  shouldApply: false,
  matchReasons: [],
  concerns: [],
  missingRequirements: [],
  seniorityMatch: false,
  locationMatch: false,
  jobLanguage: "en",
  coverLetterLanguage: "English",
};

Deno.test("sanitizes and clamps LLM evaluation", () => {
  const evaluation = sanitizeEvaluation(
    {
      matchScore: 140,
      shouldApply: false,
      matchReasons: ["TypeScript"],
      concerns: [],
      missingRequirements: [],
      seniorityMatch: true,
      locationMatch: true,
      jobLanguage: "pt",
      coverLetterLanguage: "Portuguese",
    },
    fallback,
    70,
  );
  assertEquals(evaluation.matchScore, 100);
  assertEquals(evaluation.shouldApply, false);
  assertEquals(evaluation.jobLanguage, "pt");
  assertEquals(evaluation.coverLetterLanguage, "Portuguese");
});

Deno.test("applies match threshold", () => {
  const evaluation = sanitizeEvaluation(
    { matchScore: 69, shouldApply: true },
    fallback,
    70,
  );
  assertEquals(evaluation.shouldApply, false);
});

Deno.test("infers job language and target language", () => {
  assertEquals(
    inferJobLanguage({
      id: "1",
      source: "x",
      title: "Vaga",
      description: "Requisitos e experiência",
      url: "x",
    }),
    "pt",
  );
  assertEquals(
    inferJobLanguage({
      id: "1",
      source: "x",
      title: "Developer",
      description: "Requirements and experience",
      url: "x",
    }),
    "en",
  );
  assertEquals(languageName("pt-br"), "Portuguese");
  assertEquals(languageName("en"), "English");
});

Deno.test("evaluation retains concerns and missing requirements", () => {
  const evaluation = sanitizeEvaluation(
    {
      matchScore: 80,
      shouldApply: true,
      concerns: ["x"],
      missingRequirements: ["y"],
    },
    fallback,
    70,
  );
  assert(evaluation.concerns.includes("x"));
  assert(evaluation.missingRequirements.includes("y"));
});
