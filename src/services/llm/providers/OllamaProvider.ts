import { env } from "../../../config/env.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../LLMProvider.ts";
import { generateStructuredJSONViaChat } from "../structured.ts";
import { fetchWithTimeout } from "../../../utils/http.ts";

interface OllamaChatResponse {
  message?: { content?: string };
  response?: string;
  error?: string;
  done_reason?: string;
}

export class OllamaProvider implements LLMProvider {
  constructor(
    private readonly baseUrl = env.OLLAMA_BASE_URL,
    private readonly model = env.OLLAMA_MODEL,
  ) {
    if (!baseUrl) {
      throw new Error("OLLAMA_BASE_URL is required for LLM_PROVIDER=ollama.");
    }
    if (!model) {
      throw new Error("OLLAMA_MODEL is required for LLM_PROVIDER=ollama.");
    }
  }

  async chatCompletion(
    messages: ChatMessage[],
    options: LLMRequestOptions = {},
  ): Promise<string> {
    return await this.request(messages, options, false);
  }

  async generateStructuredJSON<T = unknown>(
    messages: ChatMessage[],
    schema?: unknown,
    options: LLMRequestOptions = {},
  ): Promise<T> {
    // Prefer Ollama's native JSON format while still sharing strict extraction,
    // correction retry and caller-side sanitization.
    return await generateStructuredJSONViaChat<T>(
      messages,
      schema,
      async (promptedMessages, attemptOptions) => {
        return await this.request(promptedMessages, attemptOptions, true);
      },
      options,
    );
  }

  private async request(
    messages: ChatMessage[],
    options: LLMRequestOptions,
    jsonMode: boolean,
  ): Promise<string> {
    const body: Record<string, unknown> = {
      model: options.model ?? this.model,
      messages,
      stream: false,
      options: {
        temperature: options.temperature ?? 0.3,
        ...(options.maxTokens ? { num_predict: options.maxTokens } : {}),
      },
      ...(jsonMode ? { format: "json" } : {}),
    };

    const response = await fetchWithTimeout(
      `${this.baseUrl.replace(/\/+$/, "")}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        timeoutMs: 120_000,
      },
    );

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Ollama HTTP ${response.status} ${response.statusText}: ${
          errorText.slice(0, 500)
        }`,
      );
    }

    const data = await response.json() as OllamaChatResponse;
    if (data.done_reason === "length") {
      console.warn(
        `[llm:ollama] response truncated (done_reason=length)` +
          ` model=${String(body.model)} num_predict=${
            String(options.maxTokens ?? "provider-default")
          }`,
      );
    }
    if (data.error) throw new Error(`Ollama error: ${data.error}`);
    return data.message?.content ?? data.response ?? "";
  }
}
