import type { ChatMessage, LLMRequestOptions } from "../LLMProvider.ts";
import { fetchWithTimeout } from "../../../utils/http.ts";

export interface OpenAICompatibleChatParams {
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
}

interface OpenAIChatResponse {
  choices?: Array<{
    message?: { content?: unknown };
    text?: string;
    finish_reason?: string;
  }>;
  error?: { message?: string } | string;
}

export async function openAICompatibleChat(
  params: OpenAICompatibleChatParams,
  messages: ChatMessage[],
  options: LLMRequestOptions = {},
  jsonMode = false,
): Promise<string> {
  const body: Record<string, unknown> = {
    model: options.model ?? params.model,
    messages,
    temperature: options.temperature ?? 0.3,
  };
  if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
  if (jsonMode) body.response_format = { type: "json_object" };

  let response = await postChat(params, body);
  if (!response.ok && jsonMode && response.status === 400) {
    const errorText = await response.text().catch(() => "");
    if (/response_format|json_object|json schema/i.test(errorText)) {
      delete body.response_format;
      response = await postChat(params, body);
    } else {
      throw new Error(
        `${params.providerName} HTTP ${response.status}: ${
          errorText.slice(0, 500)
        }`,
      );
    }
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(
      `${params.providerName} HTTP ${response.status} ${response.statusText}: ${
        errorText.slice(0, 500)
      }`,
    );
  }

  const data = await response.json() as OpenAIChatResponse;
  const first = data.choices?.[0];
  if (first?.finish_reason === "length") {
    console.warn(
      `[llm:${params.providerName}] response truncated (finish_reason=length)` +
        ` model=${String(body.model)} max_tokens=${
          String(body.max_tokens ?? "provider-default")
        }`,
    );
  }
  const content = first?.message?.content ?? first?.text ?? "";
  return contentToText(content);
}

async function postChat(
  params: OpenAICompatibleChatParams,
  body: Record<string, unknown>,
): Promise<Response> {
  return await fetchWithTimeout(
    `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.apiKey}`,
        ...params.extraHeaders,
      },
      body: JSON.stringify(body),
      timeoutMs: 60_000,
    },
  );
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part === "object" && part !== null) {
          const record = part as Record<string, unknown>;
          return typeof record.text === "string" ? record.text : "";
        }
        return "";
      })
      .join("");
  }
  return content === undefined || content === null ? "" : String(content);
}
