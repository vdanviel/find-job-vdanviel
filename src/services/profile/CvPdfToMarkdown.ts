import { extractText } from "npm:unpdf";

export type PdfToMarkdownExtractor = (pdfPath: string) => Promise<string>;

export type CvPdfToMarkdownStatus =
  | "md_not_empty"
  | "pdf_missing"
  | "pdf_not_file"
  | "no_text"
  | "converted"
  | "failed";

export interface CvPdfToMarkdownOptions {
  pdfPath: string;
  mdPath: string;
  extractPdfToMarkdown?: PdfToMarkdownExtractor;
  /** Overwrite an existing non-empty Markdown file. Default: false. */
  force?: boolean;
}

export interface CvPdfToMarkdownResult {
  status: CvPdfToMarkdownStatus;
  outputPath: string;
  error?: string;
}

export async function ensureCvMarkdownFromPdfOnStartup(
  options: CvPdfToMarkdownOptions,
): Promise<CvPdfToMarkdownResult> {
  return await convertCvPdfToMarkdown({ ...options, force: false });
}

export async function rebuildCvMarkdownFromPdf(
  options: Omit<CvPdfToMarkdownOptions, "force">,
): Promise<CvPdfToMarkdownResult> {
  return await convertCvPdfToMarkdown({ ...options, force: true });
}

async function convertCvPdfToMarkdown(
  options: CvPdfToMarkdownOptions,
): Promise<CvPdfToMarkdownResult> {
  const { pdfPath, mdPath, force = false } = options;
  const outputPath = mdPath;

  if (!force) {
    try {
      const existingMarkdown = await readTextIfExists(mdPath);
      if (existingMarkdown.trim()) {
        return { status: "md_not_empty", outputPath };
      }
    } catch (error) {
      return failed(outputPath, error);
    }
  }

  let pdfInfo: Deno.FileInfo;
  try {
    pdfInfo = await Deno.stat(pdfPath);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return { status: "pdf_missing", outputPath };
    }
    return failed(outputPath, error);
  }

  if (!pdfInfo.isFile) return { status: "pdf_not_file", outputPath };

  let extractedText: string;
  try {
    const extractor = options.extractPdfToMarkdown ?? extractCvPdfToMarkdown;
    extractedText = await extractor(pdfPath);
  } catch (error) {
    return failed(outputPath, error);
  }

  const markdown = normalizeExtractedPdfText(extractedText);
  if (!markdown) return { status: "no_text", outputPath };

  try {
    // Startup only: a file created while extraction was running must not be
    // overwritten. A forced rebuild intentionally skips this guard.
    if (!force) {
      const latestMarkdown = await readTextIfExists(mdPath);
      if (latestMarkdown.trim()) return { status: "md_not_empty", outputPath };
    }

    await Deno.mkdir(parentDir(mdPath), { recursive: true });
    await Deno.writeTextFile(mdPath, markdown);
  } catch (error) {
    return failed(outputPath, error);
  }

  return { status: "converted", outputPath };
}

export async function extractCvPdfToMarkdown(pdfPath: string): Promise<string> {
  const pdfData = await Deno.readFile(pdfPath);
  const { text } = await extractText(pdfData, { mergePages: true });
  return Array.isArray(text) ? text.join("\n\n") : text;
}

export function normalizeExtractedPdfText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  return normalized ? `${normalized}\n` : "";
}

async function readTextIfExists(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return "";
    throw error;
  }
}

function failed(outputPath: string, error: unknown): CvPdfToMarkdownResult {
  return { status: "failed", outputPath, error: formatError(error) };
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parentDir(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  if (index === -1) return ".";
  if (index === 0) return "/";
  return normalized.slice(0, index);
}
