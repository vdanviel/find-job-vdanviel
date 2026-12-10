export function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : trimmed;
}

export function extractJSON(value: string): unknown {
  const cleaned = stripCodeFence(value);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Continue with extraction from prose.
  }

  const shapes = [
    { open: "{", close: "}", start: cleaned.indexOf("{") },
    { open: "[", close: "]", start: cleaned.indexOf("[") },
  ]
    .filter((shape) => shape.start !== -1)
    .sort((a, b) => a.start - b.start);

  for (const { open, close, start } of shapes) {
    const end = findMatchingBracket(cleaned, start, open, close);
    const fallbackEnd = cleaned.lastIndexOf(close);
    const slicedEnd = end === -1 ? fallbackEnd : end;
    if (slicedEnd > start) {
      const sliced = cleaned.slice(start, slicedEnd + 1);
      try {
        return JSON.parse(sliced);
      } catch {
        // Try next shape.
      }
    }
  }

  const repaired = parseTruncatedJSON(cleaned);
  if (repaired !== undefined) return repaired;

  throw new Error(
    `Model did not return valid JSON. Preview: ${value.slice(0, 500)}`,
  );
}

interface JSONScan {
  stack: string[];
  inString: boolean;
  escaped: boolean;
  commas: number[];
}

// Repair output cut off by the provider output-token limit: close an
// unterminated string, drop a trailing comma, close open brackets. If that
// still does not parse (dangling `"key":`, incomplete escape/number), drop
// everything after the last comma outside a string and try again, so complete
// fields survive and callers can sanitize the rest. Returns undefined (never
// a valid JSON value) when nothing salvageable remains.
function parseTruncatedJSON(value: string): unknown {
  const start = value.search(/[{[]/);
  if (start === -1) return undefined;
  let candidate = value.slice(start).trimEnd().replace(/```$/, "").trimEnd();

  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const parsed: unknown = JSON.parse(closeTruncatedJSON(candidate));
      // "{" alone would close to "{}"; an empty container is not a salvage,
      // let the structured retry with more tokens handle it instead.
      return isEmptyContainer(parsed) ? undefined : parsed;
    } catch {
      const comma = lastCommaOutsideString(candidate);
      if (comma === -1) return undefined;
      candidate = candidate.slice(0, comma).trimEnd();
    }
  }
  return undefined;
}

function isEmptyContainer(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && value !== null &&
    Object.keys(value).length === 0;
}

function closeTruncatedJSON(text: string): string {
  const scan = scanJSON(text);
  let result = text.trimEnd().replace(/```$/, "").trimEnd();
  if (scan.inString) {
    // A trailing lone backslash escapes nothing; drop it before closing.
    if (scan.escaped) result = result.slice(0, -1);
    result += '"';
  }
  result = result.replace(/,\s*$/, "");
  for (let i = scan.stack.length - 1; i >= 0; i--) {
    result += scan.stack[i] === "{" ? "}" : "]";
  }
  return result;
}

function lastCommaOutsideString(text: string): number {
  const { commas } = scanJSON(text);
  return commas.length ? commas[commas.length - 1] : -1;
}

function scanJSON(text: string): JSONScan {
  const scan: JSONScan = {
    stack: [],
    inString: false,
    escaped: false,
    commas: [],
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (scan.inString) {
      if (scan.escaped) scan.escaped = false;
      else if (ch === "\\") scan.escaped = true;
      else if (ch === '"') scan.inString = false;
      continue;
    }
    if (ch === '"') scan.inString = true;
    else if (ch === ",") scan.commas.push(i);
    else if (ch === "{" || ch === "[") scan.stack.push(ch);
    else if (ch === "}" && scan.stack[scan.stack.length - 1] === "{") {
      scan.stack.pop();
    } else if (ch === "]" && scan.stack[scan.stack.length - 1] === "[") {
      scan.stack.pop();
    }
  }
  return scan;
}

function findMatchingBracket(
  text: string,
  start: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function jsonInstruction(schema?: unknown): string {
  const schemaText = schema === undefined
    ? ""
    : `\nJSON schema / expected shape:\n${JSON.stringify(schema, null, 2)}`;
  return `Return ONLY valid JSON. Do not wrap it in markdown. Do not add commentary.${schemaText}`;
}
