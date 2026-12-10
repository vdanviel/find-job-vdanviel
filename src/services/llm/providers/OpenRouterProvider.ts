import { env } from "../../../config/env.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../LLMProvider.ts";
import { generateStructuredJSONViaChat } from "../structured.ts";
import { openAICompatibleChat } from "./openAICompatible.ts";

export class OpenRouterProvider implements LLMProvider {
  readonly providerName = "openrouter";

  constructor(
    private readonly apiKey = env.OPENROUTER_API_KEY,
    private readonly model = env.OPENROUTER_MODEL,
    private readonly baseUrl = "https://openrouter.ai/api/v1",
  ) {
    if (!apiKey) {
      throw new Error(
        "OPENROUTER_API_KEY is required for LLM_PROVIDER=openrouter.",
      );
    }
    if (!model) {
      throw new Error(
        "OPENROUTER_MODEL is required for LLM_PROVIDER=openrouter.",
      );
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
      extraHeaders: {
        "HTTP-Referer": "https://github.com/find-job-vdanviel",
        "X-Title": env.APP_NAME,
      },
    };
  }
}
