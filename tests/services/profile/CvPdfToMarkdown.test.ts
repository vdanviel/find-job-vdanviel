import { assert, assertEquals } from "jsr:@std/assert";
import {
  ensureCvMarkdownFromPdfOnStartup,
  normalizeExtractedPdfText,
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
