import path from "node:path";
import type { CredentialStore, Models, MutableModels } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { FileCredentialStore } from "./credential-store.js";

export interface KovinModelsOptions {
  dataDir: string;
  credentialStore?: CredentialStore;
}

export interface ProviderSummary {
  id: string;
  name: string;
  configured: boolean;
  authSource?: string;
  authType?: "api_key" | "oauth";
  supportsOAuth: boolean;
  supportsApiKey: boolean;
  models: Array<{ id: string; name: string; contextWindow?: number }>;
}

/**
 * Look up a model's context window size (in tokens) from the pi-ai model registry.
 */
export function resolveModelContextWindow(
  models: Models,
  providerId: string,
  modelId: string,
): number | undefined {
  const provider = models.getProvider(providerId);
  if (!provider) return undefined;
  const found = provider.getModels().find((m) => m.id === modelId);
  const cw = found?.contextWindow;
  return typeof cw === "number" && cw > 0 ? cw : undefined;
}

const FEATURED_PROVIDERS = ["openai-codex", "openai", "anthropic", "google"];

export function createKovinModels(options: KovinModelsOptions): {
  models: MutableModels;
  credentialStore: CredentialStore;
} {
  const credentialStore =
    options.credentialStore ??
    new FileCredentialStore(path.join(options.dataDir, "pi-credentials.json"));

  const models = builtinModels({
    credentials: credentialStore,
  });

  return { models, credentialStore };
}

export async function listFeaturedProviders(models: Models): Promise<ProviderSummary[]> {
  const summaries: ProviderSummary[] = [];
  for (const id of FEATURED_PROVIDERS) {
    const provider = models.getProvider(id);
    if (!provider) continue;
    let check;
    try {
      check = await models.checkAuth(id);
    } catch {
      check = undefined;
    }
    const modelList = provider.getModels().map((m) => ({
      id: m.id,
      name: m.name || m.id,
      ...(typeof m.contextWindow === "number" && m.contextWindow > 0
        ? { contextWindow: m.contextWindow }
        : {}),
    }));
    summaries.push({
      id: provider.id,
      name: provider.name,
      configured: Boolean(check),
      authSource: check?.source,
      authType: check?.type,
      supportsOAuth: Boolean(provider.auth.oauth),
      supportsApiKey: Boolean(provider.auth.apiKey),
      models: modelList,
    });
  }
  return summaries;
}
