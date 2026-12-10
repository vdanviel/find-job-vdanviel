/**
 * Application language: only two written outputs exist — Portuguese (for
 * Portuguese-language jobs) and English (for every other job, including
 * `unknown` and other languages such as es/fr/de). The cover letter and the
 * attached CV variant must both derive from this single resolution so a
 * Portuguese letter is never sent with the English CV (or vice versa).
 */
export type ApplicationLanguage = "pt" | "en";

export function isPortugueseLanguage(
  value: string | undefined | null,
): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (!normalized) return false;
  if (
    normalized === "pt" || normalized.startsWith("pt-") ||
    normalized.startsWith("pt_") || normalized.startsWith("pt ")
  ) {
    return true;
  }
  return normalized.includes("portuguese") ||
    normalized.includes("português") ||
    normalized.includes("portugues");
}

/**
 * Resolve the language the application must be written in.
 *
 * `jobLanguage` (the language of the opening) wins when it is known;
 * `coverLetterLanguage` is only consulted when the job language is
 * missing/`unknown`. Anything that is not Portuguese resolves to English.
 */
export function resolveApplicationLanguage(
  jobLanguage?: string | null,
  coverLetterLanguage?: string | null,
): ApplicationLanguage {
  const job = jobLanguage?.trim().toLowerCase() ?? "";
  if (job && job !== "unknown") {
    return isPortugueseLanguage(job) ? "pt" : "en";
  }
  const cover = coverLetterLanguage?.trim().toLowerCase() ?? "";
  if (cover && cover !== "unknown") {
    return isPortugueseLanguage(cover) ? "pt" : "en";
  }
  return "en";
}

export function applicationLanguageName(
  language: ApplicationLanguage,
): "Portuguese" | "English" {
  return language === "pt" ? "Portuguese" : "English";
}

/** Normalized human-readable cover-letter language (`Portuguese`|`English`). */
export function normalizedCoverLetterLanguage(
  jobLanguage?: string | null,
  coverLetterLanguage?: string | null,
): "Portuguese" | "English" {
  return applicationLanguageName(
    resolveApplicationLanguage(jobLanguage, coverLetterLanguage),
  );
}
