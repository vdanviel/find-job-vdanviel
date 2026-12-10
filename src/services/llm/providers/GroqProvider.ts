import { env } from "../../../config/env.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../LLMProvider.ts";
import { generateStructuredJSONViaChat } from "../structured.ts";
import { openAICompatibleChat } from "./openAICompatible.ts";

export class GroqProvider implements LLMProvider {
  readonly providerName = "groq";

  constructor(
    private readonly apiKey = env.GROQ_API_KEY,
    private readonly model = env.GROQ_MODEL,
    private readonly baseUrl = "https://api.groq.com/openai/v1",
  ) {
    if (!apiKey) {
      throw new Error("GROQ_API_KEY is required for LLM_PROVIDER=groq.");
    }
    if (!model) {
      throw new Error("GROQ_MODEL is required for LLM_PROVIDER=groq.");
    }
  }

  async chatCompletion(
    messages: ChatMessage[],
    options: LLMRequestOptions = {},
  ): Promise<string> {
    return await openAICompatibleChat(this.params(), messages, options, false);
  }

  async generateStructuredJSON<T = unknown>(
    messages: ChatMessage[],
    schema?: unknown,
    options: LLMRequestOptions = {},
  ): Promise<T> {
    return await generateStructuredJSONViaChat<T>(
      messages,
      schema,
      async (promptedMessages, attemptOptions) => {
        return await openAICompatibleChat(
          this.params(),
          promptedMessages,
          attemptOptions,
          true,
        );
      },
      options,
    );
  }

  private params() {
    return {
      providerName: this.providerName,
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: this.model,
    };
  }
}
