import { assertEquals } from "jsr:@std/assert";
import {
  isPortugueseLanguage,
  normalizedCoverLetterLanguage,
  resolveApplicationLanguage,
} from "../../src/utils/language.ts";

Deno.test("isPortugueseLanguage recognizes pt codes and names", () => {
  for (const value of ["pt", "pt-br", "pt_BR", "Portuguese", "português"]) {
    assertEquals(isPortugueseLanguage(value), true, value);
  }
  for (const value of ["en", "es", "Spanish", "unknown", "", undefined]) {
    assertEquals(isPortugueseLanguage(value), false, String(value));
  }
});

Deno.test("job language wins over an inconsistent cover-letter hint", () => {
  assertEquals(resolveApplicationLanguage("pt", "English"), "pt");
  assertEquals(resolveApplicationLanguage("en", "Portuguese"), "en");
  assertEquals(resolveApplicationLanguage("pt-BR", undefined), "pt");
});

Deno.test("unknown job language falls back to the cover-letter hint", () => {
  assertEquals(resolveApplicationLanguage("unknown", "Portuguese"), "pt");
  assertEquals(resolveApplicationLanguage(undefined, "Portuguese"), "pt");
  assertEquals(resolveApplicationLanguage("unknown", "Spanish"), "en");
  assertEquals(resolveApplicationLanguage(undefined, undefined), "en");
});

Deno.test("every non-Portuguese language normalizes to English", () => {
  for (const value of ["en", "es", "fr", "de", "it", "unknown"]) {
    assertEquals(normalizedCoverLetterLanguage(value, value), "English", value);
  }
  assertEquals(normalizedCoverLetterLanguage("pt", "Portuguese"), "Portuguese");
});
