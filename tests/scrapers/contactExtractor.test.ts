import { assert, assertEquals, assertFalse } from "jsr:@std/assert";
import {
  extractContactEmails,
  isValidContactEmail,
  pickContactEmail,
} from "../../src/scrapers/contactExtractor.ts";

Deno.test("extracts recruitment/HR emails and mailto links", () => {
  const emails = extractContactEmails(`
    noreply@company.com
    no-reply@company.com
    support@company.com
    recruiting@company.com
    hr@company.com
    <a href="mailto:talent@company.com?subject=Vaga">Talent</a>
    contact@company.com
  `);
  assert(emails.includes("recruiting@company.com"));
  assert(emails.includes("hr@company.com"));
  assert(emails.includes("talent@company.com"));
  assert(emails.includes("contact@company.com"));
  assertFalse(emails.includes("noreply@company.com"));
  assertFalse(emails.includes("no-reply@company.com"));
  assertFalse(emails.includes("support@company.com"));
  assertEquals(pickContactEmail("hr@company.com"), "hr@company.com");
});

Deno.test("filters placeholders and ranks recruiting addresses", () => {
  const emails = extractContactEmails(
    "example@example.com contact@company.com hiring@company.com",
  );
  assertFalse(emails.includes("example@example.com"));
  assertEquals(emails[0], "hiring@company.com");
  assert(isValidContactEmail("recruiter@company.com"));
  assertFalse(isValidContactEmail("no-reply@company.com"));
  assertFalse(isValidContactEmail("support@company.com"));
});
