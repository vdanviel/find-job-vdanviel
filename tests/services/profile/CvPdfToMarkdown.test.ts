import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  applyCvPattern,
  ensureCvMarkdownFromPdfOnStartup,
  normalizeExtractedPdfText,
  rebuildCvMarkdownFromPdf,
  resolveCvPatternPath,
} from "../../../src/services/profile/CvPdfToMarkdown.ts";

Deno.test("creates Markdown from PDF when CV Markdown is missing", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/nested/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));

    let receivedPdfPath = "";
    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async (path) => {
        receivedPdfPath = path;
        return "  # Candidate Profile\r\n\r\n- Backend Developer\r\n  ";
      },
    });

    assertEquals(result.status, "converted");
    assertEquals(result.outputPath, mdPath);
    assertEquals(receivedPdfPath, pdfPath);
    assertEquals(
      await Deno.readTextFile(mdPath),
      "# Candidate Profile\n\n- Backend Developer\n",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("creates Markdown from PDF when CV Markdown exists but is blank", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, "   \n");

    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "Name\nCandidate",
    });

    assertEquals(result.status, "converted");
    assertEquals(await Deno.readTextFile(mdPath), "Name\nCandidate\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("does not overwrite non-empty CV Markdown or read PDF", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, "# My reviewed CV\n");

    let extractorCalled = false;
    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => {
        extractorCalled = true;
        return "replacement";
      },
    });

    assertEquals(result.status, "md_not_empty");
    assertEquals(extractorCalled, false);
    assertEquals(await Deno.readTextFile(mdPath), "# My reviewed CV\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("no-ops when CV PDF is missing and Markdown is empty", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/missing.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeTextFile(mdPath, "");

    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "should not run",
    });

    assertEquals(result.status, "pdf_missing");
    assertEquals(await Deno.readTextFile(mdPath), "");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("does not create Markdown when PDF has no extractable text", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/scan.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));

    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => " \n\n ",
    });

    assertEquals(result.status, "no_text");
    let exists = true;
    try {
      await Deno.stat(mdPath);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) exists = false;
      else throw error;
    }
    assertEquals(exists, false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("reports extraction failure without overwriting Markdown", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/invalid.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, "");

    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => {
        throw new Error("invalid PDF");
      },
    });

    assertEquals(result.status, "failed");
    assertEquals(result.error, "invalid PDF");
    assertEquals(await Deno.readTextFile(mdPath), "");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("reports PDF path that is not a file", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/pdf-directory`;
    const mdPath = `${dir}/cv.md`;
    await Deno.mkdir(pdfPath);

    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "should not run",
    });

    assertEquals(result.status, "pdf_not_file");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("normalizes PDF line endings and drops empty output", () => {
  assertEquals(
    normalizeExtractedPdfText("\r\nA\r\n\r\nB\rC\n\n"),
    "A\n\nB\nC\n",
  );
  assertEquals(normalizeExtractedPdfText(" \n\r\n "), "");
  assert(!normalizeExtractedPdfText(""));
});

// Objective: `/refresh` must overwrite an existing non-empty cv.md from cv.pdf.
Deno.test("rebuild overwrites non-empty Markdown and invokes the extractor", async () => {
  // Arrange
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    const extracted = "  novo texto\r\n ";
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, "conteúdo antigo\n");
    let extractorCalls = 0;
    let receivedPdfPath = "";

    // Act
    const result = await rebuildCvMarkdownFromPdf({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async (path) => {
        extractorCalls++;
        receivedPdfPath = path;
        return extracted;
      },
    });

    // Assert
    assertEquals(result.status, "converted");
    assertEquals(result.outputPath, mdPath);
    assertEquals(receivedPdfPath, pdfPath);
    assertEquals(extractorCalls, 1);
    assertEquals(await Deno.readTextFile(mdPath), "novo texto\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: a missing PDF during `/refresh` keeps the previously reviewed cv.md.
Deno.test("rebuild reports pdf_missing and keeps existing Markdown", async () => {
  // Arrange
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/missing.pdf`;
    const mdPath = `${dir}/cv.md`;
    const original = "conteúdo antigo\n";
    await Deno.writeTextFile(mdPath, original);
    let extractorCalled = false;

    // Act
    const result = await rebuildCvMarkdownFromPdf({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => {
        extractorCalled = true;
        return "novo texto";
      },
    });

    // Assert
    assertEquals(result.status, "pdf_missing");
    assertEquals(result.outputPath, mdPath);
    assertEquals(extractorCalled, false);
    assertEquals(await Deno.readTextFile(mdPath), original);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: whitespace-only extraction (e.g. a scanned PDF) must not destroy cv.md.
Deno.test("rebuild reports no_text and leaves existing Markdown unchanged", async () => {
  // Arrange
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/scan.pdf`;
    const mdPath = `${dir}/cv.md`;
    const original = "conteúdo antigo\n";
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, original);

    // Act
    const result = await rebuildCvMarkdownFromPdf({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "  \r\n ",
    });

    // Assert
    assertEquals(result.status, "no_text");
    assertEquals(await Deno.readTextFile(mdPath), original);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: extraction failures are surfaced to the user without data loss.
Deno.test("rebuild reports failed with the error and keeps existing Markdown", async () => {
  // Arrange
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/invalid.pdf`;
    const mdPath = `${dir}/cv.md`;
    const original = "conteúdo antigo\n";
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(mdPath, original);

    // Act
    const result = await rebuildCvMarkdownFromPdf({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => {
        throw new Error("PDF corrompido");
      },
    });

    // Assert
    assertEquals(result.status, "failed");
    assertStringIncludes(result.error ?? "", "PDF corrompido");
    assertEquals(await Deno.readTextFile(mdPath), original);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: a non-file PDF path is rejected just like a missing one.
Deno.test("rebuild reports pdf_not_file and keeps existing Markdown", async () => {
  // Arrange
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/pdf-directory`;
    const mdPath = `${dir}/cv.md`;
    const original = "conteúdo antigo\n";
    await Deno.mkdir(pdfPath);
    await Deno.writeTextFile(mdPath, original);
    let extractorCalled = false;

    // Act
    const result = await rebuildCvMarkdownFromPdf({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => {
        extractorCalled = true;
        return "novo texto";
      },
    });

    // Assert
    assertEquals(result.status, "pdf_not_file");
    assertEquals(extractorCalled, false);
    assertEquals(await Deno.readTextFile(mdPath), original);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// Objective: the CV pattern structures the Markdown built from the PDF text.
Deno.test("applyCvPattern renders pattern sections with extracted section content", () => {
  const pattern = "## Name\n\n[Full Name]\n";
  const extracted = "## Name\n\nVictor Daniel\n";
  const expected = "## Name\n\nVictor Daniel\n";
  assertEquals(applyCvPattern(pattern, extracted), expected);
});

Deno.test("applyCvPattern keeps pattern structural lines for matched sections", () => {
  const pattern = "## Target Positions\n\n> Note one\n\n- [Role]\n";
  const extracted = "## Target Positions\n\n- Backend\n- Full-stack\n";
  const expected =
    "## Target Positions\n\n> Note one\n\n- Backend\n- Full-stack\n";
  assertEquals(applyCvPattern(pattern, extracted), expected);
});

Deno.test("applyCvPattern returns extracted text when no pattern section matches", () => {
  const pattern = "## Name\n\n[Full Name]\n";
  const extracted = "Victor Daniel\n";
  assertEquals(applyCvPattern(pattern, extracted), "Victor Daniel\n");
});

Deno.test("applyCvPattern includes nested block headings in section content", () => {
  const pattern = "## Experience\n\n- [Entry]\n";
  const extracted =
    "## Experience\n\n### HERMANOS — Fullstack Software Developer\n\n- Period: 10/2024 – 12/2026\n";
  const expected =
    "## Experience\n\n### HERMANOS — Fullstack Software Developer\n- Period: 10/2024 – 12/2026\n";
  assertEquals(applyCvPattern(pattern, extracted), expected);
});

Deno.test("applyCvPattern drops pattern blocks without extracted counterpart", () => {
  const pattern =
    "## Name\n\n[Full Name]\n## Experience\n\n- Period: [Period]\n";
  const extracted = "## Name\n\nVictor\n";
  assertEquals(applyCvPattern(pattern, extracted), "## Name\n\nVictor\n");
});

Deno.test("resolveCvPatternPath defaults to the pattern next to the Markdown", () => {
  assertEquals(resolveCvPatternPath("./data/cv.md"), "./data/cv-pattern.md");
  assertEquals(resolveCvPatternPath("cv.md"), "cv-pattern.md");
  assertEquals(
    resolveCvPatternPath("./data/cv.md", "./other/pattern.md"),
    "./other/pattern.md",
  );
});

Deno.test("conversion writes Markdown structured by the CV pattern", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(
      `${dir}/cv-pattern.md`,
      "## Name\n\n[Full Name]\n",
    );
    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "## Name\n\nVictor Daniel\n",
    });

    assertEquals(result.status, "converted");
    assertEquals(await Deno.readTextFile(mdPath), "## Name\n\nVictor Daniel\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("conversion honors patternPath option", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    const patternPath = `${dir}/custom-pattern.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(patternPath, "## Name\n\n[Full Name]\n");
    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      patternPath,
      extractPdfToMarkdown: async () => "## Name\n\nVictor Daniel\n",
    });

    assertEquals(result.status, "converted");
    assertEquals(await Deno.readTextFile(mdPath), "## Name\n\nVictor Daniel\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("conversion falls back to extracted text when the pattern is blank", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const pdfPath = `${dir}/cv.pdf`;
    const mdPath = `${dir}/cv.md`;
    await Deno.writeFile(pdfPath, new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    await Deno.writeTextFile(`${dir}/cv-pattern.md`, "   \n");
    const result = await ensureCvMarkdownFromPdfOnStartup({
      pdfPath,
      mdPath,
      extractPdfToMarkdown: async () => "Victor Daniel\n",
    });

    assertEquals(result.status, "converted");
    assertEquals(await Deno.readTextFile(mdPath), "Victor Daniel\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
