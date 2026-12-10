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
  /**
   * Path to the CV pattern used to structure the generated Markdown.
   * Default: `<dir of mdPath>/cv-pattern.md`.
   */
  patternPath?: string;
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

    const outputMarkdown = await resolveOutputMarkdown(
      mdPath,
      markdown,
      options.patternPath,
    );
    await Deno.mkdir(parentDir(mdPath), { recursive: true });
    await Deno.writeTextFile(mdPath, outputMarkdown);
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

/**
 * Resolve the CV pattern path. Defaults to `<dir of mdPath>/cv-pattern.md`.
 */
export function resolveCvPatternPath(
  mdPath: string,
  patternPath?: string,
): string {
  if (patternPath !== undefined) return patternPath;
  const dir = parentDir(mdPath);
  if (dir === "." || dir === "") return "cv-pattern.md";
  return `${dir}/cv-pattern.md`;
}

/**
 * Build the Markdown output from the CV pattern and the extracted PDF text.
 *
 * The pattern defines the structure: headings and non-placeholder lines are
 * preserved. For each pattern section (heading), the placeholder lines are
 * replaced by the content of the matching extracted section (sections are
 * matched by heading). Pattern lines with wrapped placeholders (a line with
 * `[` but no `]`) are merged with the following line(s) first.
 *
 * When no pattern section matches the extracted text, the extracted text is
 * returned unchanged.
 */
export function applyCvPattern(pattern: string, extracted: string): string {
  const patternBlocks = splitMarkdownBlocks(
    mergeWrappedPlaceholderLines(splitLines(pattern)),
  );
  const extractedBlocks = splitMarkdownBlocks(
    mergeWrappedPlaceholderLines(splitLines(extracted)),
  );
  const extractedIndex = new Map<string, number>();
  extractedBlocks.forEach((block, index) => {
    if (block.heading !== null) {
      extractedIndex.set(blockKey(block.heading), index);
    }
  });

  const output: string[] = [];
  let rendered = false;
  for (const block of patternBlocks) {
    if (block.heading === null) {
      for (const line of block.lines) output.push(line);
      continue;
    }
    const index = extractedIndex.get(blockKey(block.heading));
    if (index === undefined) continue;
    rendered = true;
    output.push(block.heading);
    for (const line of block.lines) {
      if (!line.includes("[")) output.push(line);
    }
    for (const line of collectSectionLines(extractedBlocks, index)) {
      output.push(line);
    }
  }
  if (!rendered) return extracted;
  if (output.length === 0) return "";
  return `${output.join("\n")}\n`;
}

interface MarkdownBlock {
  heading: string | null;
  lines: string[];
}

function splitMarkdownBlocks(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let current: MarkdownBlock = { heading: null, lines: [] };
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) {
      blocks.push(current);
      current = { heading: line, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  blocks.push(current);
  return blocks;
}

function blockKey(heading: string): string {
  return heading.replace(/^#{1,6}\s*/, "").trim().replace(/\s+/g, " ")
    .toLowerCase();
}

function headingLevel(heading: string): number {
  return /^#+/.exec(heading)![0].length;
}

function collectSectionLines(
  blocks: MarkdownBlock[],
  startIndex: number,
): string[] {
  const start = blocks[startIndex];
  if (start === undefined || start.heading === null) return [];
  const level = headingLevel(start.heading);
  // A section's content covers the matched block plus nested blocks
  // (deeper headings), stopping at the next block with a heading level
  // greater than or equal to max(level, 2).
  const threshold = Math.max(level, 2);
  const lines: string[] = [];
  for (let index = startIndex; index < blocks.length; index++) {
    const block = blocks[index];
    if (
      index > startIndex && block.heading !== null &&
      headingLevel(block.heading) <= threshold
    ) break;
    if (index > startIndex && block.heading !== null) lines.push(block.heading);
    for (const line of block.lines) {
      if (line.trim() !== "") lines.push(line);
    }
  }
  return lines;
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function countMatches(line: string, regex: RegExp): number {
  const matches = line.match(regex);
  return matches === null ? 0 : matches.length;
}

function hasUnclosedPlaceholder(line: string): boolean {
  return countMatches(line, /\[/g) > countMatches(line, /\]/g);
}

function mergeWrappedPlaceholderLines(lines: string[]): string[] {
  const merged: string[] = [];
  let buffer: string | null = null;
  for (const line of lines) {
    if (buffer !== null) {
      buffer = `${buffer} ${line.trim()}`;
      if (!hasUnclosedPlaceholder(buffer)) {
        merged.push(buffer);
        buffer = null;
      }
      continue;
    }
    if (hasUnclosedPlaceholder(line)) {
      buffer = line;
      continue;
    }
    merged.push(line);
  }
  if (buffer !== null) merged.push(buffer);
  return merged;
}

async function readTextIfExists(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return "";
    throw error;
  }
}

/**
 * Resolve the Markdown to write: the extracted text, or the output built
 * from the CV pattern (when the pattern file exists and is not blank).
 */
async function resolveOutputMarkdown(
  mdPath: string,
  extracted: string,
  patternPathOption?: string,
): Promise<string> {
  const patternPath = resolveCvPatternPath(mdPath, patternPathOption);
  let pattern: string | undefined;
  try {
    pattern = await Deno.readTextFile(patternPath);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  if (pattern !== undefined && pattern.trim() !== "") {
    return applyCvPattern(pattern, extracted);
  }
  return extracted;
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
