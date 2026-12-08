import { env, type LLMProviderName } from "../../config/env.ts";
import type { LLMProvider } from "./LLMProvider.ts";
import { BedrockProvider } from "./providers/BedrockProvider.ts";
import { GroqProvider } from "./providers/GroqProvider.ts";
import { OllamaProvider } from "./providers/OllamaProvider.ts";
import { OpenRouterProvider } from "./providers/OpenRouterProvider.ts";

export type LLMProviderType = LLMProviderName;

export class LLMFactory {
  static create(provider: LLMProviderName = env.LLM_PROVIDER): LLMProvider {
    switch (provider) {
      case "openrouter":
        return new OpenRouterProvider();
      case "groq":
        return new GroqProvider();
      case "ollama":
        return new OllamaProvider();
      case "amazon-bedrock":
        return new BedrockProvider();
      default:
        throw new Error(`Unsupported LLM provider: ${String(provider)}`);
    }
  }
}

export function createLLMProvider(
  provider: LLMProviderName = env.LLM_PROVIDER,
): LLMProvider {
  return LLMFactory.create(provider);
}

export type { LLMProvider };
