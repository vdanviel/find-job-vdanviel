import type { ChatMessage, LLMRequestOptions } from "./LLMProvider.ts";
import { extractJSON, jsonInstruction } from "./json.ts";

export async function generateStructuredJSONViaChat<T>(
  messages: ChatMessage[],
  schema: unknown,
  requestJSON: (messages: ChatMessage[]) => Promise<string>,
): Promise<T> {
  const instruction = jsonInstruction(schema);
  const firstAttemptMessages: ChatMessage[] = [...messages, {
    role: "user",
    content: instruction,
  }];
  const firstOutput = await requestJSON(firstAttemptMessages);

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
    const secondOutput = await requestJSON(retryMessages);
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
