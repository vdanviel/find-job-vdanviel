import { assertEquals } from "jsr:@std/assert";
import {
  extractLatestThreadId,
  parseHiringCommentText,
} from "../../src/scrapers/hackerNews.ts";

// Objective: pipe format yields company + title from the first line.
Deno.test("parseHiringCommentText parses pipe format", () => {
  // Arrange & Act & Assert
  assertEquals(
    parseHiringCommentText(
      "Acme Corp | Senior Backend Engineer\nWe build APIs",
    ),
    { company: "Acme Corp", title: "Senior Backend Engineer" },
  );
  assertEquals(
    parseHiringCommentText("Acme Corp — Senior Backend Engineer"),
    { company: "Acme Corp", title: "Senior Backend Engineer" },
  );
});

// Objective: a single-line header without separators is just a title.
Deno.test("parseHiringCommentText parses single-line format", () => {
  // Arrange & Act & Assert
  assertEquals(parseHiringCommentText("Senior Backend Engineer (Remote)"), {
    title: "Senior Backend Engineer (Remote)",
  });
  // HTML paragraphs: first paragraph is the header line.
  assertEquals(
    parseHiringCommentText(
      "<p>Senior Backend Engineer (Remote)</p><p>Details</p>",
    ),
    {
      title: "Senior Backend Engineer (Remote)",
    },
  );
});

// Objective: empty or short lines are not hiring headers.
Deno.test("parseHiringCommentText returns null for empty/short text", () => {
  // Arrange & Act & Assert
  assertEquals(parseHiringCommentText(""), null);
  assertEquals(parseHiringCommentText("   \n  "), null);
  assertEquals(parseHiringCommentText("short"), null);
  assertEquals(parseHiringCommentText("[flagged]"), null);
});

// Objective: the first Algolia hit id is the latest thread id.
Deno.test("extractLatestThreadId returns first hit objectID", () => {
  // Arrange & Act & Assert
  assertEquals(
    extractLatestThreadId({ hits: [{ objectID: "12345" }, { objectID: "9" }] }),
    "12345",
  );
  assertEquals(extractLatestThreadId({ hits: [{ objectID: 678 }] }), "678");
});

// Objective: payloads without hits yield no thread id.
Deno.test("extractLatestThreadId returns empty without hits", () => {
  // Arrange & Act & Assert
  assertEquals(extractLatestThreadId({ hits: [] }), "");
  assertEquals(extractLatestThreadId({}), "");
  assertEquals(extractLatestThreadId(null), "");
  assertEquals(extractLatestThreadId({ hits: [{}] }), "");
});
