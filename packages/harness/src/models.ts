import path from "node:path";
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Api,
  type CredentialStore,
  type Model,
  type ModelThinkingLevel,
  type Models,
  type MutableModels,
  type Provider,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { ThinkingLevel } from "@kovin/core";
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
  models: Array<{
    id: string;
    name: string;
    contextWindow?: number;
    thinkingLevels?: ThinkingLevel[];
  }>;
}

/**
 * Extract the distinct reasoning/effort levels supported by a model for UI selection.
 * Deduplicates `"minimal"` when `"low"` is also supported and maps to the exact same
 * provider-native value (e.g., OpenAI GPT-6.x maps both minimal and low -> "low").
 */
export function extractSelectableThinkingLevels(model: Model<Api>): ThinkingLevel[] {
  if (!model.reasoning) return [];
  const supported = getSupportedThinkingLevels(model) as ThinkingLevel[];
  if (supported.length === 0) return [];

  const levelMap = (model as { thinkingLevelMap?: Partial<Record<ThinkingLevel, unknown>> })
    .thinkingLevelMap;
  if (levelMap && supported.includes("minimal") && supported.includes("low")) {
    const minVal = levelMap.minimal;
    const lowVal = levelMap.low;
    if (minVal !== undefined && minVal === lowVal) {
      return supported.filter((lvl) => lvl !== "minimal");
    }
  }
  return [...supported];
}

export function resolveSupportedThinkingLevels(
  models: Models,
  providerId: string,
  modelId: string,
): ThinkingLevel[] {
  const provider = models.getProvider(providerId);
  if (!provider) return [];
  const found = provider.getModels().find((m) => m.id === modelId);
  if (!found) return [];
  return extractSelectableThinkingLevels(found);
}

/**
 * Resolve the effective thinking/effort level for `(providerId, modelId)`:
 * - Returns `undefined` when the model does not support reasoning.
 * - Clamps `requested` (or falls back to `"medium"`) to a valid level supported by the model.
 */
export function resolveEffectiveThinkingLevel(
  models: Models,
  providerId: string,
  modelId: string,
  requested?: ThinkingLevel,
): ThinkingLevel | undefined {
  const provider = models.getProvider(providerId);
  if (!provider) return requested;
  const found = provider.getModels().find((m) => m.id === modelId);
  if (!found) return requested;
  if (!found.reasoning) return undefined;
  const clamped = clampThinkingLevel(found, (requested ?? "medium") as ModelThinkingLevel) as ThinkingLevel;
  // Normalize alias "minimal" -> "low" when both map identically on this model
  const selectable = extractSelectableThinkingLevels(found);
  if (clamped === "minimal" && !selectable.includes("minimal") && selectable.includes("low")) {
    return "low";
  }
  return clamped;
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

function extractVersionTuple(id: string): [number, number, number] {
  // Matches patterns like "6.3", "5.6", "4-5", "6" in model IDs
  const dotted = id.match(/(?:^|[-_])(\d+)\.(\d+)(?:\.(\d+))?(?:$|[-_])/);
  if (dotted) {
    return [Number(dotted[1]), Number(dotted[2]), Number(dotted[3] ?? 0)];
  }
  const hyphenPair = id.match(/(?:^|[-_])(\d+)-(\d+)(?:$|[-_])/);
  if (hyphenPair && Number(hyphenPair[2]) < 100) {
    return [Number(hyphenPair[1]), Number(hyphenPair[2]), 0];
  }
  const single = id.match(/(?:^|[-_])(\d+)(?:$|[-_])/);
  if (single && Number(single[1]) < 100) {
    return [Number(single[1]), 0, 0];
  }
  return [0, 0, 0];
}

function compareModelsNewestFirst(a: { id: string }, b: { id: string }): number {
  const va = extractVersionTuple(a.id);
  const vb = extractVersionTuple(b.id);
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return vb[i] - va[i];
  }
  return a.id.localeCompare(b.id);
}

async function resolveProviderAvailability(
  models: Models,
  provider: Provider,
): Promise<{
  configured: boolean;
  authSource?: string;
  authType?: "api_key" | "oauth";
}> {
  const requiresAuth = Boolean(provider.auth.oauth || provider.auth.apiKey);
  if (!requiresAuth) {
    // Auth-less providers (e.g., local endpoints or test faux providers) are immediately usable
    return { configured: true, authSource: "none" };
  }
  try {
    const check = await models.checkAuth(provider.id);
    if (check) {
      return {
        configured: true,
        authSource: check.source,
        authType: check.type,
      };
    }
  } catch {
    // fall through as unconfigured
  }
  return { configured: false };
}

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

/**
 * Validate that a requested `(providerId, modelId)` exists in the registry and that
 * its provider is currently authenticated/usable.
 */
export async function validateModelSelection(
  models: Models,
  providerId: string,
  modelId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const provider = models.getProvider(providerId);
  if (!provider) {
    return { ok: false, reason: `Unknown LLM provider "${providerId}".` };
  }
  const availableModels = provider.getModels();
  if (!availableModels.some((m) => m.id === modelId)) {
    return {
      ok: false,
      reason: `Model "${modelId}" is not available on provider "${providerId}".`,
    };
  }
  const availability = await resolveProviderAvailability(models, provider);
  if (!availability.configured) {
    return {
      ok: false,
      reason: `LLM provider "${providerId}" is not configured or authenticated. Configure credentials (e.g. \`kovin login\` or API key env var) first.`,
    };
  }
  return { ok: true };
}

/**
 * List LLM providers and their models (newest versions first).
 * - Includes featured providers plus any other registered provider that is authenticated/usable.
 * - When `onlyConfigured` is true, returns ONLY providers that are currently authenticated and
 *   have at least one selectable model.
 */
export async function listFeaturedProviders(
  models: Models,
  options?: { onlyConfigured?: boolean },
): Promise<ProviderSummary[]> {
  const onlyConfigured = Boolean(options?.onlyConfigured);
  const orderedIds: string[] = [];
  const seen = new Set<string>();

  for (const id of FEATURED_PROVIDERS) {
    if (models.getProvider(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const p of models.getProviders()) {
    if (!seen.has(p.id)) {
      orderedIds.push(p.id);
      seen.add(p.id);
    }
  }

  const summaries: ProviderSummary[] = [];
  for (const id of orderedIds) {
    const provider = models.getProvider(id);
    if (!provider) continue;
    const isFeatured = FEATURED_PROVIDERS.includes(id);
    const availability = await resolveProviderAvailability(models, provider);

    // Non-featured providers are only surfaced when they are actually configured/usable
    if (!isFeatured && !availability.configured) continue;
    if (onlyConfigured && !availability.configured) continue;

    const modelList = provider
      .getModels()
      .map((m) => {
        const thinkingLevels = extractSelectableThinkingLevels(m);
        return {
          id: m.id,
          name: m.name || m.id,
          ...(typeof m.contextWindow === "number" && m.contextWindow > 0
            ? { contextWindow: m.contextWindow }
            : {}),
          ...(thinkingLevels.length > 0 ? { thinkingLevels } : {}),
        };
      })
      .sort(compareModelsNewestFirst);

    if (onlyConfigured && modelList.length === 0) continue;

    summaries.push({
      id: provider.id,
      name: provider.name,
      configured: availability.configured,
      authSource: availability.authSource,
      authType: availability.authType,
      supportsOAuth: Boolean(provider.auth.oauth),
      supportsApiKey: Boolean(provider.auth.apiKey),
      models: modelList,
    });
  }
  return summaries;
}
