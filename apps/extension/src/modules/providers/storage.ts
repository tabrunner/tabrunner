import { OPENCODE_PUBLIC_API_KEY } from "@providerkit/core";
import { defineItem } from "@/lib/storage";
import { engineProvider } from "./engine";
import type { ConversationEngine, ProviderConfig } from "./types";

const providersItem = defineItem<ProviderConfig[]>("providers", []);
const activeIdItem = defineItem<string | null>("active-provider", null);

export async function getProviders(): Promise<ProviderConfig[]> {
  return (await providersItem.get()).map(migrateProviderRow);
}

export async function getProvider(id: string): Promise<ProviderConfig | undefined> {
  const list = await providersItem.get();
  const found = list.find((p) => p.id === id);
  return found ? migrateProviderRow(found) : undefined;
}

/**
 * Forward-only row migrations, applied on read — stored rows converge the
 * next time anything saves them. Three rules right now: Gemini moved from the
 * OpenAI-compatible shim to the native endpoint (thought signatures only
 * survive there); OpenCode Go moved from `/zen/go/v1` to OpenCode's v2
 * inference bases; and OpenCode Zen moved to the v2 inference hosts and no
 * longer takes anonymous public access. Custom rows are never touched — only
 * the preset's own id plus its old values trigger this.
 */
function migrateProviderRow(p: ProviderConfig): ProviderConfig {
  if (p.id === "gemini" && p.baseUrl.endsWith("/v1beta/openai")) {
    return { ...p, shape: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" };
  }
  if (p.id === "opencode-go" && p.baseUrl.replace(/\/+$/, "") === "https://opencode.ai/zen/go/v1") {
    return { ...p, baseUrl: "https://opencode.ai/inference/go/openai/v1" };
  }
  if (p.id === "opencode") {
    const legacyBase = p.baseUrl.replace(/\/+$/, "") === "https://opencode.ai/zen/v1";
    const publicKey = !p.auth && p.apiKey === OPENCODE_PUBLIC_API_KEY;
    if (legacyBase || publicKey) {
      return {
        ...p,
        ...(legacyBase ? { baseUrl: "https://opencode.ai/inference/openai/v1" } : {}),
        ...(publicKey ? { apiKey: "" } : {}),
      };
    }
  }
  return p;
}

export async function saveProvider(provider: ProviderConfig): Promise<void> {
  const list = await providersItem.get();
  const idx = list.findIndex((p) => p.id === provider.id);
  if (idx >= 0) {
    list[idx] = provider;
  } else {
    list.push(provider);
  }
  await providersItem.set(list);
}

export async function removeProvider(id: string): Promise<void> {
  const list = await providersItem.get();
  const remaining = list.filter((p) => p.id !== id);
  await providersItem.set(remaining);
  // Never leave activeId dangling — fall back to the next provider, or none.
  if ((await activeIdItem.get()) === id) {
    await activeIdItem.set(remaining[0]?.id ?? null);
  }
}

export async function getActiveProviderId(): Promise<string | null> {
  return activeIdItem.get();
}

export async function getActiveProvider(): Promise<ProviderConfig | undefined> {
  return getProviderFor(undefined);
}

/**
 * The provider a conversation runs on — its pin, else the stored pick. The one
 * resolution every run goes through; see `engine.ts` for the rule itself.
 */
export async function getProviderFor(
  pin: ConversationEngine | undefined,
): Promise<ProviderConfig | undefined> {
  const [providers, activeId] = await Promise.all([getProviders(), activeIdItem.get()]);
  return engineProvider(providers, activeId, pin);
}

export async function setActiveProvider(id: string): Promise<void> {
  await activeIdItem.set(id);
}

export function watchProviders(cb: (providers: ProviderConfig[]) => void) {
  return providersItem.watch(cb);
}

export function watchActiveProvider(cb: (id: string | null) => void) {
  return activeIdItem.watch(cb);
}
