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

  throw new Error(
    `Model did not return valid JSON. Preview: ${value.slice(0, 500)}`,
  );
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
