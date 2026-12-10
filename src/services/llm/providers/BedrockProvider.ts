import {
  BedrockRuntimeClient,
  ConverseCommand,
} from "npm:@aws-sdk/client-bedrock-runtime";
import { env } from "../../../config/env.ts";
import type {
  ChatMessage,
  LLMProvider,
  LLMRequestOptions,
} from "../LLMProvider.ts";
import { generateStructuredJSONViaChat } from "../structured.ts";

export class BedrockProvider implements LLMProvider {
  readonly providerName = "amazon-bedrock";
  private readonly client: BedrockRuntimeClient;

  constructor(
    private readonly modelId = env.BEDROCK_MODEL_ID,
    region = env.AWS_REGION,
  ) {
    if (!modelId) {
      throw new Error(
        "BEDROCK_MODEL_ID is required for LLM_PROVIDER=amazon-bedrock.",
      );
    }
    if (!region) {
      throw new Error(
        "AWS_REGION is required for LLM_PROVIDER=amazon-bedrock.",
      );
    }

    // Default Credential Provider Chain: no credentials object is supplied.
    this.client = new BedrockRuntimeClient({ region });
  }

  async chatCompletion(
    messages: ChatMessage[],
    options: LLMRequestOptions = {},
  ): Promise<string> {
    return await this.converse(messages, options);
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
        return await this.converse(promptedMessages, {
          temperature: 0,
          ...attemptOptions,
        });
      },
      options,
    );
  }

  private async converse(
    messages: ChatMessage[],
    options: LLMRequestOptions,
  ): Promise<string> {
    const system = messages.filter((message) => message.role === "system").map((
      message,
    ) => ({ text: message.content }));
    const conversation = messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant"
          ? "assistant" as const
          : "user" as const,
        content: [{ text: message.content }],
      }));

    // Bedrock Converse requires alternating user/assistant messages. Merge
    // adjacent same-role turns while preserving content.
    const normalized: typeof conversation = [];
    for (const message of conversation) {
      const previous = normalized[normalized.length - 1];
      if (previous?.role === message.role) {
        previous.content.push({ text: message.content[0].text });
      } else {
        normalized.push(message);
      }
    }
    if (normalized[0]?.role === "assistant") {
      normalized.unshift({ role: "user", content: [{ text: "" }] });
    }
    if (!normalized.length) {
      normalized.push({ role: "user", content: [{ text: "" }] });
    }

    const command = new ConverseCommand({
      modelId: options.model ?? this.modelId,
      ...(system.length ? { system } : {}),
      messages: normalized,
      inferenceConfig: {
        temperature: options.temperature ?? 0.3,
        maxTokens: options.maxTokens ?? 4_000,
      },
    });

    const response = await this.client.send(command);
    if (response.stopReason === "max_tokens") {
      console.warn(
        `[llm:amazon-bedrock] response truncated (stopReason=max_tokens)` +
          ` model=${options.model ?? this.modelId}` +
          ` maxTokens=${options.maxTokens ?? 4_000}`,
      );
    }
    const content = response.output?.message?.content ?? [];
    return content.map((block) =>
      "text" in block && typeof block.text === "string" ? block.text : ""
    ).join("");
  }
}
