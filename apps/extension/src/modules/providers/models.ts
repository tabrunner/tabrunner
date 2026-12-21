import type { ModelInfo, ProviderConfig, ReasoningEffort, ResolvedProviderConfig } from "./types";
import { ProviderError, REASONING_EFFORTS } from "./types";
import { claudeEffortLevels } from "./anthropic";
import { PRESETS } from "./presets";
import type { ProviderPreset } from "./presets";
import {
  apiUrl,
  classifyHttp,
  isTransportFailure,
  listModels as coreListModels,
  ProviderError as CoreProviderError,
  type ListedModel,
} from "@providerkit/core";
import { listAntigravityModels, listChatGPTModels } from "@providerkit/core/auth";
import { anthropicHeaders, anthropicOAuthHeaders, networkError, providerHeaders } from "./http";
import { ensureProviderCredential } from "./credential";
import { stampAntigravityModelsUserAgent } from "./origin";
import { i18n } from "@/i18n";

/** What a model listing is keyed on — the connection, never the per-task choices. */
export type ModelsTarget = Pick<ProviderConfig, "id" | "shape" | "baseUrl" | "apiKey" | "auth">;

/** The target for a stored config — an OAuth provider lists with its access token as bearer. */
export function modelsTarget(p: ModelsTarget): ModelsTarget {
  return {
    id: p.id,
    shape: p.shape,
    // The host the credential is pinned to when the vendor picked one per
    // account (GitHub Copilot), else the preset's own.
    baseUrl: p.auth?.baseUrl ?? p.baseUrl,
    apiKey: p.auth?.accessToken ?? p.apiKey,
    ...(p.auth ? { auth: p.auth } : {}),
  };
}

/**
 * List a stored provider's models, renewing its credential first.
 *
 * The picker reads the config straight out of storage, so its access token is
 * only as fresh as the last run left it — and GitHub Copilot's lasts 25
 * minutes. Listing with a dead one falls back to the preset's cold-start
 * models, which is the picker quietly hiding most of the account's catalog.
 */
export async function listStoredModels(
  p: ProviderConfig,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const target = modelsTarget(await ensureProviderCredential(p));
  const models = await listModels(target, signal);
  writeModelsCache(target, models);
  return models;
}

/**
 * Successful listings, cached per connection.
 * ponytail: session-long cache with no expiry — the chip row remounts every
 * time the history view opens and must not refetch identical params. The
 * ceiling is a stale list if the endpoint's models change mid-session;
 * upgrade path is a TTL or revalidating on focus.
 */
const modelsCache = new Map<string, ModelInfo[]>();

export function readModelsCache(target: ModelsTarget): ModelInfo[] | undefined {
  return modelsCache.get(JSON.stringify(target));
}

export function writeModelsCache(target: ModelsTarget, models: ModelInfo[]): void {
  modelsCache.set(JSON.stringify(target), models);
}

/**
 * Models cached from this session's live listing for `p`, or empty before the
 * first listing lands. Never returns hardcoded preset models.
 */
export function knownModels(p: ProviderConfig): ModelInfo[] {
  return readModelsCache(modelsTarget(p)) ?? [];
}

/**
 * Live model listing: queries the provider's own catalog endpoint.
 * Never returns static fallback model lists.
 */
export async function listModels(
  // `id` is optional because the add form checks a key it has not named yet,
  // and a provider with no id has no preset, so no extra headers either.
  config: Pick<ProviderConfig, "shape" | "baseUrl" | "apiKey" | "auth"> & { id?: string },
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  if (config.id === "chatgpt") {
    return listCoreCatalog(config, "ChatGPT", signal, () =>
      listChatGPTModels(
        {
          accessToken: config.auth?.accessToken ?? config.apiKey,
          chatgptAccountId: config.auth?.chatgptAccountId,
        },
        {
          baseUrl: config.baseUrl,
          // Leave clientVersion unset: ProviderKit looks up the newest stable
          // Codex version on npm. The endpoint filters the account's catalog by
          // minimal_client_version, and the extension's own version is far
          // lower, which returned an empty list for every account.
          signal,
          timeoutMs: 8_000,
        },
      ),
    );
  }
  if (config.id === "antigravity") {
    await stampAntigravityModelsUserAgent();
    return listCoreCatalog(config, "Google Antigravity", signal, () =>
      listAntigravityModels(
        {
          accessToken: config.auth?.accessToken ?? config.apiKey,
          ...(config.auth?.projectId ? { projectId: config.auth.projectId } : {}),
        },
        { signal, timeoutMs: 8_000 },
      ),
    );
  }
  if (config.id === "opencode") {
    return listCoreCatalog(config, "OpenCode Zen", signal, () =>
      coreListModels({
        preset: "opencode-zen",
        apiKey: config.apiKey,
        ...(signal ? { signal } : {}),
        timeoutMs: 8_000,
      }),
    );
  }
  // Native Gemini lists at GET {base}/models with the key in a header, and
  // answers a different shape ({models:[{name:"models/x"}]}) parsed below.
  if (config.shape === "gemini") return listGeminiModels(config, signal);
  const url = apiUrl(config.baseUrl, config.shape === "anthropic" ? "/v1/models" : "/models");
  // Signed-in providers list with their access token (OAuth-token mode); key
  // providers with x-api-key. Callers pass an ensureProviderCredential'd config.
  const headers: Record<string, string> =
    config.shape === "anthropic"
      ? config.auth
        ? anthropicOAuthHeaders(config.apiKey)
        : anthropicHeaders(config.apiKey)
      : {
          Authorization: `Bearer ${config.apiKey}`,
          ...providerHeaders(config.id ?? ""),
        };

  const res = await fetch(url, { headers, signal: signal ?? AbortSignal.timeout(8_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ProviderError(
      i18n.t("errors.modelListError", { status: res.status, detail: text || res.statusText }),
      res.status,
    );
  }

  const entries = parseModelEntries(await res.json(), config.id);
  return config.shape === "openai" || config.shape === "responses"
    ? entries.filter((m) => !isNonChatModel(m.id))
    : entries;
}

/**
 * Run one of @providerkit/core's catalog readers and translate its failures to
 * TabRunner's error envelope. Core returns the same model shape for every
 * provider; keep the fields TabRunner's pickers read.
 */
async function listCoreCatalog(
  config: Pick<ProviderConfig, "shape" | "baseUrl" | "apiKey" | "auth"> & { id?: string },
  name: string,
  signal: AbortSignal | undefined,
  fetchCatalog: () => Promise<ListedModel[]>,
): Promise<ModelInfo[]> {
  try {
    return (await fetchCatalog()).map((entry) => ({
      id: entry.id,
      ...(entry.name ? { name: entry.name } : {}),
      ...(entry.created !== undefined ? { created: entry.created } : {}),
      ...(entry.contextLength !== undefined ? { contextLength: entry.contextLength } : {}),
      ...(entry.reasoningEfforts ? { reasoningEfforts: entry.reasoningEfforts } : {}),
    }));
  } catch (error) {
    if (isTransportFailure(error)) {
      throw networkError({ id: config.id ?? "", name, auth: config.auth });
    }
    if (!(error instanceof CoreProviderError)) throw error;
    throw new ProviderError(
      i18n.t("errors.modelListError", {
        status: error.status ?? 0,
        detail: error.body ?? error.message,
      }),
      error.status ?? 0,
      error.kind,
    );
  }
}

/**
 * Native Gemini model listing. Same contract as listModels (throws
 * ProviderError with status on refusal, so the add form reads rejections the
 * same way), but the endpoint speaks its own dialect: key in
 * `x-goog-api-key`, ids prefixed `models/`, display names separate. The
 * non-chat filter still applies — the catalog mixes embeddings, TTS, image
 * and live models into the same list.
 */
async function listGeminiModels(
  config: Pick<ProviderConfig, "shape" | "baseUrl" | "apiKey" | "auth"> & { id?: string },
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const url = apiUrl(config.baseUrl, "/models");
  const res = await fetch(url, {
    headers: { "x-goog-api-key": config.apiKey, ...providerHeaders(config.id ?? "") },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ProviderError(
      i18n.t("errors.modelListError", { status: res.status, detail: text || res.statusText }),
      res.status,
    );
  }
  const body = (await res.json()) as { models?: unknown };
  if (!Array.isArray(body.models)) throw new ProviderError(i18n.t("errors.noModelData"), 0);
  const out: ModelInfo[] = [];
  for (const entry of body.models) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const name = record.name;
    if (typeof name !== "string" || !name) continue;
    // `models/gemini-3.5-flash` → `gemini-3.5-flash`: the REST path wants the
    // bare id, and so does everything downstream (see bareModelId).
    const id = name.replace(/^models\//, "");
    if (!id) continue;
    const display = record.displayName;
    out.push({
      id,
      ...(typeof display === "string" && display.trim() && display !== id
        ? { name: display.trim() }
        : {}),
    });
  }
  return out.filter((m) => !isNonChatModel(m.id));
}

/**
 * Spend a credential once: list with it, and report both halves — whether the
 * endpoint refuses it, and what it serves. The add form checks the key before
 * storing it AND warms the picker's cache with the same listing, so the panel
 * opens on the live shelf instead of the preset fallback; without the
 * hand-off the check's fetch is thrown away and the picker pays for a second
 * one (or shows stale presets when that one fails).
 *
 * Only an outright rejection counts as "no". An endpoint with no list route
 * (QwenCloud 404s), an offline machine, or a timed-out check prove nothing
 * about the key — those still add, with no models to warm.
 */
export async function checkCredential(
  config: Pick<ProviderConfig, "shape" | "baseUrl" | "apiKey" | "auth"> & { id?: string },
  signal?: AbortSignal,
): Promise<{ rejected: boolean; models: ModelInfo[] }> {
  try {
    return { rejected: false, models: await listModels(config, signal) };
  } catch (e) {
    if (!(e instanceof ProviderError)) return { rejected: false, models: [] };
    return { rejected: classifyHttp(e.status, e.message) === "auth", models: [] };
  }
}

/**
 * Does the endpoint refuse this credential? Checked when a provider is added,
 * with the cheapest authenticated call there is, so a mistyped or wrong-vendor
 * key fails in the form instead of halfway through the user's first task.
 */
export async function isKeyRejected(
  config: Pick<ProviderConfig, "shape" | "baseUrl" | "apiKey" | "auth"> & { id?: string },
  signal?: AbortSignal,
): Promise<boolean> {
  return (await checkCredential(config, signal)).rejected;
}

/**
 * Whether a failed model listing is a credential refusal a fresh sign-in or
 * key would fix. Rate limits, missing list routes, timeouts and transport
 * failures stay ordinary failures: retrying or a manual model id is the way
 * forward, and the UI must not tell the person their key is wrong.
 */
export function isListAuthFailure(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  if (error.kind === "auth") return true;
  const status = error.status;
  if (status === 401 || status === 403) return true;
  if (!status || status === 429 || status >= 500) return false;
  return classifyHttp(status, error.message) === "auth";
}

/**
 * Newest model wins; ties or missing timestamps keep the first entry. The
 * first is the codebase's auto convention everywhere else (the run's
 * `preset.models[0]` fallback, `resolvedModel`, the picker's auto row), and
 * presets and live listings both lead with the newest — so a last-wins tie
 * named the oldest model as "auto" while the run used the newest.
 */
export function pickLatestModel(models: ModelInfo[]): ModelInfo | undefined {
  let best: ModelInfo | undefined;
  for (const m of models) {
    if (!best || (m.created ?? -Infinity) > (best.created ?? -Infinity)) best = m;
  }
  return best;
}

/**
 * Resolve the config's effective model: the user's persisted choice, else the
 * newest the endpoint serves, else the preset's first entry. Throws a clear
 * error when none of the three works — never sends an empty model upstream.
 *
 * Gateway presets (OpenCode Zen/Go) serve different models on different wire
 * endpoints, so the resolution also carries the model's own shape and base —
 * see routeModel. The stored config keeps the preset's shape; only the
 * run-time resolution is rerouted.
 *
 * The effort is the stored one only when the resolved model takes it (see
 * effectiveEffort). The stored choice is never rewritten here.
 */
export async function resolveProviderModel(
  config: ProviderConfig,
): Promise<ResolvedProviderConfig> {
  // Image support is a property of the family, not the model — no endpoint
  // ships per-model vision flags, so the preset is the single source.
  const preset = PRESETS.find((p) => p.id === config.id);
  const supportsImages = preset?.supportsImages ?? true;

  const ready = await ensureProviderCredential(config);
  const model = await resolveModelId(ready);
  return {
    ...ready,
    model,
    supportsImages,
    reasoningEffort: effectiveEffort(ready, model),
    ...routeModel(preset, ready.baseUrl, model),
  };
}

/**
 * The effort levels `model` takes on this provider, read on the wire it runs
 * on: a gateway sends some models over Anthropic Messages (routeModel), and
 * there anthropic.ts's per-model table decides. Every other wire, and a model
 * not known yet, offers every level as before. A level such a model rejects
 * still comes back as a provider 400, shown in chat.
 */
export function effortLevels(
  p: ProviderConfig,
  model: string | undefined,
): readonly ReasoningEffort[] {
  if (p.id === "chatgpt") {
    return knownModels(p).find((entry) => entry.id === model)?.reasoningEfforts ?? [];
  }
  if (model === undefined) return REASONING_EFFORTS;
  const preset = PRESETS.find((pr) => pr.id === p.id);
  const shape = routeModel(preset, p.baseUrl, model)?.shape ?? p.shape;
  return shape === "anthropic" ? claudeEffortLevels(model) : REASONING_EFFORTS;
}

/**
 * The stored effort, when `model` takes it. Otherwise undefined: nothing is
 * sent, and the model runs at its own default. The stored choice stays, so a
 * switch back to a model that takes it brings it back.
 */
export function effectiveEffort(
  p: ProviderConfig,
  model: string | undefined,
): ReasoningEffort | undefined {
  const effort = p.reasoningEffort;
  return effort && effortLevels(p, model).includes(effort) ? effort : undefined;
}

/** The model id, before routing: persisted choice or newest from live listing. */
async function resolveModelId(config: ProviderConfig): Promise<string> {
  if (config.id === "chatgpt" || config.id === "antigravity") {
    const models = await listStoredModels(config);
    if (config.model && !models.some((model) => model.id === config.model)) {
      throw new ProviderError(
        i18n.t("errors.modelUnavailable", { model: config.model, name: config.name }),
        400,
        "model",
      );
    }
    const available = config.model ?? pickLatestModel(models)?.id;
    if (available) return available;
    throw new ProviderError(
      i18n.t("errors.noAvailableModels", { name: config.name }),
      400,
      "model",
    );
  }
  if (config.model) return config.model;

  try {
    const latest = pickLatestModel(await listStoredModels(config));
    if (latest) return latest.id;
  } catch {
    // Endpoint has no list route or is unreachable: require a manual choice.
  }

  throw new ProviderError(i18n.t("errors.noModel", { name: config.name }), 0);
}

/**
 * The wire endpoint a gateway model actually lives on. A route carrying its own
 * `baseUrl` uses it verbatim (OpenCode Zen's and Go's v2 inference hosts). A
 * legacy shape-only route keeps the old rule: Anthropic Messages sits one level
 * up from the preset's `/v1` base, so it sheds the `/v1` suffix the preset
 * carries and the adapter appends `/v1/messages`; other shapes stay on the
 * preset's base. Unmatched ids stay on the preset's default shape and base.
 */
export function routeModel(
  preset: ProviderPreset | undefined,
  baseUrl: string,
  model: string,
): Pick<ResolvedProviderConfig, "shape" | "baseUrl"> | undefined {
  if (!preset?.modelRoutes) return undefined;
  const match = preset.modelRoutes.find((rule) =>
    rule.prefixes.some((prefix) => model.startsWith(prefix)),
  );
  if (!match) return undefined;
  if (!match.baseUrl && match.shape === preset.shape) return undefined;
  const routedBase =
    match.baseUrl ?? (match.shape === "anthropic" ? baseUrl.replace(/\/v1\/?$/, "") : baseUrl);
  return { shape: match.shape, baseUrl: routedBase };
}

function parseModelEntries(body: unknown, providerId?: string): ModelInfo[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new ProviderError(i18n.t("errors.noModelData"), 0);
  const raws: Record<string, unknown>[] = [];
  for (const entry of data) {
    const record = (entry ?? {}) as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "string" || !id) continue;
    raws.push(record);
  }
  // GitHub Copilot lists every model the API knows, not every model the
  // account may serve — picking a disabled one answers `model_not_supported`
  // at run time. Same filter pi applies on the same endpoint: only
  // picker-enabled models whose policy isn't disabled, falling back to
  // policy-enabled ones when no picker flag is set at all (some Individual
  // accounts report false for every flag despite explicit enabled policies).
  // Models without tool-call support are dropped either way — an agent that
  // cannot call tools is not a runnable engine.
  //
  // OpenCode Go's catalog carries every modality too. Its `type` and
  // `recommended_api` metadata mark the chat entries; decision, image, speech,
  // embedding and video rows are not runnable engines either.
  const kept =
    providerId === "github-copilot"
      ? filterCopilotEntries(raws)
      : providerId === "opencode-go"
        ? raws.filter(isOpenCodeChatEntry)
        : raws;
  return kept.map((record) => {
    const id = record.id as string;
    return {
      id,
      name: parseName(record, id),
      created: parseCreated(record),
      contextLength: parseContextLength(record),
    };
  });
}

const OPENCODE_CHAT_APIS = new Set([
  "chat-completions",
  "responses",
  "messages",
  "generate-content",
  "interactions",
]);

/**
 * Whether an OpenCode Go catalog row can be chatted with. Mirrors
 * `@providerkit/core`'s `isOpenCodeChatEntry`: a missing type or API keeps the
 * row, while any other modality or API is dropped.
 */
function isOpenCodeChatEntry(entry: Record<string, unknown>): boolean {
  const type = typeof entry.type === "string" ? entry.type.trim() : "";
  if (type && type !== "chat") return false;
  const api = typeof entry.recommended_api === "string" ? entry.recommended_api.trim() : "";
  return !api || OPENCODE_CHAT_APIS.has(api);
}

/**
 * Which Copilot `/models` entries the account can actually run. Mirrors pi's
 * `parseGitHubCopilotModelCatalog` on the same response shape.
 */
function filterCopilotEntries(raws: Record<string, unknown>[]): Record<string, unknown>[] {
  const usable = raws.filter((record) => {
    const supports = (
      (record.capabilities as Record<string, unknown> | undefined)?.supports as
        | Record<string, unknown>
        | undefined
    )?.tool_calls;
    return supports !== false;
  });
  const picked = usable.filter(
    (record) =>
      record.model_picker_enabled === true &&
      (record.policy as Record<string, unknown> | undefined)?.state !== "disabled",
  );
  if (picked.length > 0) return picked;
  const enabled = usable.filter(
    (record) => (record.policy as Record<string, unknown> | undefined)?.state === "enabled",
  );
  return enabled.length > 0 ? enabled : usable;
}

/** Anthropic lists `display_name`, OpenRouter-style endpoints list `name`; plain OpenAI has neither. */
function parseName(entry: Record<string, unknown>, id: string): string | undefined {
  for (const key of ["display_name", "name"]) {
    const value = entry[key];
    if (typeof value === "string" && value.trim() && value !== id) return value.trim();
  }
  return undefined;
}

/**
 * The context window, when the endpoint volunteers it. OpenRouter ships
 * `context_length`, LM Studio `max_context_length`, Ollama `context_window` —
 * Anthropic and OpenAI ship none, which is why this is only one rung of the
 * ladder in context-window.ts and never the whole answer.
 */
function parseContextLength(entry: Record<string, unknown>): number | undefined {
  for (const key of ["context_length", "max_context_length", "context_window"]) {
    const value = entry[key];
    // Below 1k is a unit we don't recognize (or a broken listing), not a window.
    if (typeof value === "number" && Number.isFinite(value) && value >= 1_000) return value;
  }
  return undefined;
}

/** Endpoints report `created` (unix s) and/or `created_at` (ISO) — normalize to ms. */
function parseCreated(entry: Record<string, unknown>): number | undefined {
  if (typeof entry.created === "number" && Number.isFinite(entry.created)) {
    return entry.created * 1000;
  }
  if (typeof entry.created_at === "string") {
    const ms = Date.parse(entry.created_at);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

// ponytail: name heuristic — big OpenAI-shape catalogs (OpenAI, OpenRouter,
// Gemini) mix embeddings/tts/image/live/realtime models into /models. Ceiling:
// a chat model with an unlucky name gets hidden; it stays reachable via free-text entry.
const NON_CHAT_PATTERN =
  /embed|whisper|tts|dall-e|image|moderation|realtime|audio|transcrib|search-preview|-live|veo|robot|research|computer-use|\bjev\b/i;

function isNonChatModel(id: string): boolean {
  return NON_CHAT_PATTERN.test(id);
}
