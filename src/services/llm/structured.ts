import type { ChatMessage, LLMRequestOptions } from "./LLMProvider.ts";
import { extractJSON, jsonInstruction } from "./json.ts";

export const DEFAULT_STRUCTURED_MAX_TOKENS = 4_000;
const MAX_STRUCTURED_RETRY_MAX_TOKENS = 8_192;

export async function generateStructuredJSONViaChat<T>(
  messages: ChatMessage[],
  schema: unknown,
  requestJSON: (
    messages: ChatMessage[],
    options: LLMRequestOptions,
  ) => Promise<string>,
  options: LLMRequestOptions = {},
): Promise<T> {
  const instruction = jsonInstruction(schema);
  const firstAttemptMessages: ChatMessage[] = [...messages, {
    role: "user",
    content: instruction,
  }];
  // Providers only send a token limit when the caller supplies one, and model
  // defaults can be far below what a structured payload needs (truncating it
  // mid-string). Always send an explicit limit; the correction retry gets
  // double (capped) in case the first attempt hit that limit.
  const firstOptions: LLMRequestOptions = {
    ...options,
    maxTokens: options.maxTokens ?? DEFAULT_STRUCTURED_MAX_TOKENS,
  };
  const firstOutput = await requestJSON(firstAttemptMessages, firstOptions);

  try {
    return extractJSON(firstOutput) as T;
  } catch (firstError) {
    const retryMessages: ChatMessage[] = [
      ...messages,
      { role: "assistant", content: firstOutput.slice(0, 4_000) },
      {
        role: "user",
        content:
          `${instruction}\nThe previous response was not valid JSON. Return corrected JSON only. Error: ${
            firstError instanceof Error
              ? firstError.message.slice(0, 300)
              : String(firstError).slice(0, 300)
          }`,
      },
    ];
    const firstMaxTokens = firstOptions.maxTokens ??
      DEFAULT_STRUCTURED_MAX_TOKENS;
    const retryOptions: LLMRequestOptions = {
      ...firstOptions,
      maxTokens: Math.max(
        firstMaxTokens,
        Math.min(firstMaxTokens * 2, MAX_STRUCTURED_RETRY_MAX_TOKENS),
      ),
    };
    const secondOutput = await requestJSON(retryMessages, retryOptions);
    return extractJSON(secondOutput) as T;
  }
}

export function withJSONInstruction(
  messages: ChatMessage[],
  schema?: unknown,
): ChatMessage[] {
  return [...messages, { role: "user", content: jsonInstruction(schema) }];
}

export function commonOptions(
  options: LLMRequestOptions = {},
): LLMRequestOptions {
  return {
    temperature: options.temperature ?? 0.3,
    maxTokens: options.maxTokens ?? 4_000,
    ...options,
  };
}
