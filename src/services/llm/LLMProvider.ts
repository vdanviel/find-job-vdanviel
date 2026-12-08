export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface LLMRequestOptions {
  temperature?: number;
  maxTokens?: number;
  model?: string;
}

export interface LLMProvider {
  /** Free-form chat completion. Returns assistant text. */
  chatCompletion(
    messages: ChatMessage[],
    options?: LLMRequestOptions,
  ): Promise<string>;
  /** Structured JSON completion. Callers validate/sanitize provider output. */
  generateStructuredJSON<T = unknown>(
    messages: ChatMessage[],
    schema?: unknown,
    options?: LLMRequestOptions,
  ): Promise<T>;
}
