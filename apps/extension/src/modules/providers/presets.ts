import type { EffortDialect } from "@providerkit/core";
import type { ProviderShape } from "./types";
import { copilotHeaders } from "@providerkit/core/auth";
import { appName } from "./oauth";
import { i18n } from "@/i18n";

export interface ModelRouteRule {
  prefixes: readonly string[];
  shape: ProviderShape;
  /**
   * The wire root for this route when it differs from the preset's own.
   * Legacy routes without one keep the old shape-only behavior (Anthropic
   * drops a trailing `/v1`, every other shape shares the preset's base).
   */
  baseUrl?: string;
}

/** Preset provider: transport data only. Models are always fetched live. */
export interface ProviderPreset {
  id: string;
  name: string;
  shape: ProviderShape;
  baseUrl: string;
  apiKeyUrl?: string;
  /** Brand accent for the icon tile */
  color: string;
  /** Key into the icon set in ui/ProviderIcon */
  icon: IconKey;
  /**
   * Whether this family's models can receive images. Absent = capable. Only
   * DeepSeek is text-only. No provider ships per-model vision in its listing,
   * so the family flag is the single source of truth.
   */
  supportsImages?: boolean;
  /**
   * Present when the provider is signed into instead of keyed. The form swaps
   * the key field for a sign-in button and the list offers signing out.
   */
  auth?: "oauth";
  /**
   * Set on a KEYED row that can also be signed into. The form then offers both
   * and the user picks. Distinct from `auth` on purpose: `auth` says the provider
   * is paid for a different way and so earns its own row, while this says the very
   * same account can be reached without a trip to the console.
   *
   * - `"key"`: the sign-in ends in an ordinary API key on the same account,
   *   billed from the same credits (OpenRouter).
   * - `"account"`: the sign-in is the account itself and its token is the
   *   credential, renewed like a subscription's (OpenCode Zen).
   */
  signIn?: "key" | "account";
  /**
   * The endpoint serves a standing shelf of free models, which is why the row
   * leads the picker: it is the shortest path to a first working run. OpenCode
   * Zen's free shelf still needs the account sign-in or key, and its free-tier
   * wire shape lives in @providerkit/core's opencode-zen preset.
   */
  free?: true;
  /**
   * Gemini-shape only: the request path, when the backend routes by something
   * other than the model name. Antigravity's `/v1internal:…` takes the model in
   * the body's envelope instead.
   */
  path?: string;
  /**
   * Set on both rows of a product sold two ways. `name` stays the bare product
   * ("Claude", "Anthropic"); `providerDisplayName` appends which way, so a user
   * holding both a plan and a key always knows which quota a run spends. A
   * product with a single row needs no qualifier — and neither does a surface
   * that already says it, like the picker's own section headers.
   */
  paired?: true;
  /**
   * Extra request headers for the run, built per request. GitHub Copilot
   * wants an editor fingerprint, and it bills on `turn` — "user" for a turn
   * the person started, "agent" for the run's own follow-ups after tool
   * results. OpenRouter wants app attribution for its rankings
   * (`HTTP-Referer` + `X-Title`), which never varies by turn. A builder
   * rather than a constant because Copilot's half is something the preset
   * cannot know by itself.
   */
  headers?: (turn: "user" | "agent") => Record<string, string>;
  /**
   * OpenAI-shape only: this endpoint spells "think this hard" its own way, so
   * the effort goes out through @providerkit/core's `effortParams` instead of
   * as a verbatim `reasoning_effort`. OpenRouter wants its own `reasoning`
   * object, and says "none" per model: "low" for GLM 5.3 Flash and "minimal"
   * for gpt-5-mini (every explicit off is a 400 on both), an explicit "none"
   * for MiMo v2.6 Flash, and nothing for a model not measured. DeepSeek thinks
   * unless told `thinking: {type: "disabled"}`. The per-model rule lives in the
   * package, beside the measurements behind it (OpenRouter, 2026-09-26 and
   * 2026-09-27, recorded in its `OPENROUTER_NONE` doc, 0.12.3). OpenCode's
   * gateways use core's `opencode-go` table: GLM takes only high and max, and
   * DeepSeek and MiniMax answer an explicit "none" with a 400, so they get "low".
   */
  effortDialect?: Extract<EffortDialect, "openrouter" | "deepseek" | "opencode-go">;
  /**
   * Anthropic-shape only: "none" is sent as `thinking: {type: "disabled"}`
   * instead of the adaptive floor. Z.ai's coding endpoint needs it. Measured by
   * @providerkit/core on 2026-09-13, live against api.z.ai/api/anthropic on
   * glm-5.3-flash (recorded in its zai.ts): a missing thinking field gave a
   * thinking block, `disabled` gave none. The adaptive floor this endpoint got
   * before was not part of that measurement. Never on Anthropic itself: its
   * docs say Claude Fable 5 answers an explicit disabled with a 400.
   */
  explicitNone?: true;
  /**
   * The header that names the conversation on every chat turn, for the
   * endpoints that key something on it. Its value is the conversation id.
   *
   * OpenCode Go reads `x-opencode-session`, the same header pi's opencode
   * providers send. The value is the conversation id. OpenCode Zen's full
   * session and identity header set comes from @providerkit/core's
   * opencode-zen adapter; the `User-Agent` cannot ride on fetch (Chromium
   * ignores it), so origin.ts stamps it on the request.
   *
   * The ChatGPT backend reads `session-id`, and keys its prompt cache on it
   * (with `responsesCacheKey`). @providerkit/core's chatgpt preset sends the
   * same pair (0.16.0).
   */
  sessionHeader?: "x-opencode-session" | "session-id";
  /**
   * Responses-shape only: the conversation id also goes out as
   * `prompt_cache_key`. The ChatGPT backend shards its prompt cache by it, so
   * without it a conversation's turns land on different shards and the prefix
   * they re-send misses. Only ChatGPT: OpenCode's Responses shelf was never
   * checked with it.
   */
  responsesCacheKey?: true;
  /**
   * Prefix-based wire routing for gateway presets that serve different model
   * families on different endpoints (OpenCode Zen/Go). First matching rule wins;
   * anything unmatched stays on the preset's default shape and base. A rule can
   * name its own `baseUrl`; without one, Anthropic Messages sit under the
   * preset's base with `/v1` shed and other shapes keep it.
   */
  modelRoutes?: readonly ModelRouteRule[];
}

export type IconKey =
  | "openai"
  | "anthropic"
  | "deepseek"
  | "kimi"
  | "zai"
  | "qwen"
  | "gemini"
  | "groq"
  | "openrouter"
  | "opencode"
  | "ollama"
  | "mistral"
  | "xai"
  | "github"
  | "meta";

/**
 * Built-in presets. Users can also add custom OpenAI-compatible endpoints.
 *
 * Order is the picker's order, and the first entry is what the add form opens
 * on. Antigravity leads with its free quota and an account-risk warning, then
 * Zen's free shelf, subscription sign-ins and keyed providers. Each section
 * stays contiguous so the picker can group it without sorting.
 *
 * A subscription row is named for the product people actually buy (Claude,
 * ChatGPT) and a keyed row for the company whose console issues the key
 * (Anthropic, OpenAI) — the vendors draw that line themselves, so following it
 * means each row wears the name its own audience already knows. Where a vendor
 * runs one brand for both (Kimi), both rows keep it and `paired` tells them
 * apart.
 *
 * The "coding plan" endpoints (Kimi, Z.ai, QwenCloud) speak the Anthropic wire
 * format at custom base URLs — that's why they're anthropic-shaped presets,
 * not custom configs.
 */
export const PRESETS: ProviderPreset[] = [
  {
    // Google sign-in supplies the project id used by Cloud Code Assist.
    // The setup form explains the free quota and third-party account risks.
    id: "antigravity",
    name: "Google Antigravity",
    shape: "gemini",
    baseUrl: "https://daily-cloudcode-pa.googleapis.com",
    path: "/v1internal:streamGenerateContent?alt=sse",
    auth: "oauth",
    color: "#1E88E5",
    icon: "gemini",
  },
  {
    // Zen is a gateway with both free models and paid account access.
    // Keep its request compatibility separate from the setup display group.
    //
    // Two ways in: sign in with the OpenCode account (the Console's device flow,
    // the first thing the form shows) or paste a key (`apiKeyUrl`). Free means
    // $0 per token, NOT no card: an OpenCode account wants billing details
    // before it issues a key at all. Chat goes through @providerkit/core's
    // opencode-zen adapter, which carries the CLI-shaped request the free shelf
    // requires; origin.ts stamps the CLI User-Agent that fetch cannot set.
    id: "opencode",
    name: "OpenCode Zen",
    shape: "openai",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    apiKeyUrl: "https://opencode.ai/auth",
    signIn: "account",
    free: true,
    // Zen serves each model family on its own wire: Claude and Qwen on Messages,
    // GPT/Grok/Muse/SubQ on Responses, Gemini on Google's own, and the free shelf
    // plus everything else on chat completions.
    modelRoutes: [
      {
        prefixes: ["claude-", "qwen3.8-flash", "qwen3.7", "qwen3.6", "qwen3.5"],
        shape: "anthropic",
        baseUrl: "https://opencode.ai/inference/anthropic",
      },
      {
        prefixes: ["gpt-", "grok-", "muse-", "subq-"],
        shape: "responses",
        baseUrl: "https://opencode.ai/inference/openai/v1",
      },
      {
        prefixes: ["gemini-"],
        shape: "gemini",
        baseUrl: "https://opencode.ai/inference/google/v1beta",
      },
    ],
    color: "#171717",
    icon: "opencode",
  },
  {
    // The same API as `anthropic`, reached with a Claude subscription (Pro/Max)
    // sign-in instead of a key. One row per way to pay: a user with both a key
    // and a plan always knows which quota a run spends.
    id: "claude",
    name: "Claude",
    shape: "anthropic",
    baseUrl: "https://api.anthropic.com",
    auth: "oauth",
    paired: true,
    color: "#D97757",
    icon: "anthropic",
  },
  {
    // Codex lists the signed-in account's models. Never guess an Auto model
    // from the public API catalog or a static subscription shelf.
    id: "chatgpt",
    name: "ChatGPT",
    shape: "responses",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    auth: "oauth",
    paired: true,
    sessionHeader: "session-id",
    responsesCacheKey: true,
    color: "#10A37F",
    icon: "openai",
  },
  {
    // The same coding endpoint as `kimi`, reached with a subscription sign-in
    // instead of a key. Kimi bills the two separately, so they stay separate
    // rows: a user with both always knows which quota a run spends.
    id: "kimi-plan",
    name: "Kimi Coding",
    shape: "anthropic",
    baseUrl: "https://api.kimi.ai/coding",
    auth: "oauth",
    paired: true,
    color: "#0F172A",
    icon: "kimi",
  },
  {
    // The same endpoint as `xai`, reached with a SuperGrok or X Premium
    // sign-in instead of a key. Named for what people actually buy: the
    // subscription is sold as Grok, the key console is sold as xAI.
    id: "xai-plan",
    name: "Grok",
    shape: "openai",
    baseUrl: "https://api.x.ai/v1",
    auth: "oauth",
    paired: true,
    color: "#000000",
    icon: "xai",
  },
  {
    // Muse, reached with the Meta subscription. Two hops: an identity token
    // from the device flow, then a Model API key minted from it. See the Meta
    // flow in @providerkit/core/auth. Responses shape, published format.
    id: "meta",
    name: "Meta Muse",
    shape: "responses",
    baseUrl: "https://api.meta.ai/v1",
    auth: "oauth",
    color: "#0064E0",
    icon: "meta",
  },
  {
    // Copilot, reached with the GitHub subscription. Two hops to a credential
    // and a base URL the account's own plan names. The model list is live
    // (`GET /models`), filtered to what the account can actually serve.
    id: "github-copilot",
    name: "GitHub Copilot",
    shape: "openai",
    baseUrl: "https://api.individual.githubcopilot.com",
    auth: "oauth",
    headers: (turn) => copilotHeaders(appName(), turn),
    color: "#24292F",
    icon: "github",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    shape: "anthropic",
    baseUrl: "https://api.anthropic.com",
    apiKeyUrl: "https://console.anthropic.com/settings/keys",
    paired: true,
    color: "#D97757",
    icon: "anthropic",
  },
  {
    id: "openai",
    name: "OpenAI",
    shape: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKeyUrl: "https://platform.openai.com/api-keys",
    paired: true,
    color: "#000000",
    icon: "openai",
  },
  {
    id: "kimi",
    // Moonshot AI issues the key, but the endpoint is Kimi's coding plan, not
    // Moonshot's general API. The key console is a click away on `apiKeyUrl`.
    name: "Kimi Coding",
    shape: "anthropic",
    baseUrl: "https://api.kimi.ai/coding",
    apiKeyUrl: "https://platform.moonshot.ai/console/api-keys",
    paired: true,
    color: "#0F172A",
    icon: "kimi",
  },
  {
    id: "zai",
    name: "Z.ai Coding",
    shape: "anthropic",
    baseUrl: "https://api.z.ai/api/anthropic",
    apiKeyUrl: "https://z.ai/manage-apikey/apikey-list",
    explicitNone: true,
    color: "#3B5BFD",
    icon: "zai",
  },
  {
    id: "qwen",
    name: "Qwen",
    shape: "anthropic",
    baseUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
    apiKeyUrl: "https://bailian.console.aliyun.com/",
    color: "#615CED",
    icon: "qwen",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shape: "openai",
    baseUrl: "https://api.deepseek.com",
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
    color: "#4D6BFE",
    icon: "deepseek",
    // Text-only API: a screenshot (image_url) in the body is a hard 400.
    supportsImages: false,
    effortDialect: "deepseek",
  },
  {
    id: "gemini",
    name: "Gemini",
    // Native Generative Language REST, NOT the OpenAI-compatible shim: only
    // the native endpoint carries thought signatures, and dropping them
    // spins the run on textless, call-less turns (see gemini.ts).
    shape: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKeyUrl: "https://aistudio.google.com/apikey",
    color: "#1E88E5",
    icon: "gemini",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    shape: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeyUrl: "https://openrouter.ai/settings/keys",
    // Signing in mints a key on the same account, billed from the same
    // credits, so it stays one row. See the OpenRouter flow in @providerkit/core/auth.
    signIn: "key",
    effortDialect: "openrouter",
    // App attribution for OpenRouter's rankings (public, not secret). Rides
    // every chat turn and the model listing alike.
    headers: () => ({
      "HTTP-Referer": "https://tabrunner.app",
      "X-Title": "TabRunner",
    }),
    color: "#334155",
    icon: "openrouter",
  },
  {
    // The same key as `opencode`, on OpenCode's cheaper catalog. No free tier here.
    id: "opencode-go",
    name: "OpenCode Go",
    shape: "openai",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKeyUrl: "https://opencode.ai/auth",
    sessionHeader: "x-opencode-session",
    // OpenCode Go's v2 inference bases, matching @providerkit/core and cc-proxy:
    // chat completions on `…/go/openai/v1`, Anthropic Messages on
    // `…/go/anthropic` (core appends `/v1/messages`), Responses on
    // `…/go/openai/v1/responses` and Gemini on
    // `…/go/google/v1beta/models/<id>:streamGenerateContent?alt=sse`. First
    // matching prefix rule wins, so the chat-completion exceptions sit above
    // their families.
    modelRoutes: [
      {
        // Go's catalog serves these MiniMax ids on chat completions while the
        // rest of the family speaks Anthropic messages.
        prefixes: ["minimax-m2.7", "minimax-m3.1-flash", "minimax-m4"],
        shape: "openai",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
      },
      {
        prefixes: ["minimax-", "qwen", "claude-"],
        shape: "anthropic",
        baseUrl: "https://opencode.ai/inference/go/anthropic",
      },
      {
        // The one Grok Go serves on chat completions; 4.6 and 4.7 stay on
        // Responses under the `grok-` rule below.
        prefixes: ["grok-4.5"],
        shape: "openai",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
      },
      {
        prefixes: ["gpt-", "grok-", "muse-", "subq-"],
        shape: "responses",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
      },
      {
        prefixes: ["gemini-"],
        shape: "gemini",
        baseUrl: "https://opencode.ai/inference/go/google/v1beta",
      },
    ],
    color: "#404040",
    icon: "opencode",
  },
  {
    id: "groq",
    name: "Groq",
    shape: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyUrl: "https://console.groq.com/keys",
    color: "#F55036",
    icon: "groq",
  },
  {
    id: "mistral",
    name: "Mistral",
    shape: "openai",
    baseUrl: "https://api.mistral.ai/v1",
    apiKeyUrl: "https://console.mistral.ai/api-keys/",
    color: "#FF7000",
    icon: "mistral",
  },
  {
    id: "xai",
    name: "xAI",
    shape: "openai",
    baseUrl: "https://api.x.ai/v1",
    apiKeyUrl: "https://console.x.ai/",
    paired: true,
    color: "#000000",
    icon: "xai",
  },
  {
    id: "ollama",
    name: "Ollama",
    shape: "openai",
    baseUrl: "http://localhost:11434/v1",
    color: "#000000",
    icon: "ollama",
  },
];

export type PresetSection = "free" | "subscription" | "key";

/**
 * Which picker section a preset sits under. The picker chunks PRESETS by
 * scanning runs, never sorting, so a section must stay one run: a row parked
 * out of place would open a second heading of the same name.
 */
export function presetSection(preset: ProviderPreset): PresetSection {
  // Antigravity's free quota is a display fact, not Zen's transport behavior.
  if (preset.id === "antigravity" || preset.free) return "free";
  return preset.auth === "oauth" ? "subscription" : "key";
}

/**
 * The product's own name — "Claude", "Anthropic", "DeepSeek". The preset's
 * current name wins over the copy saved into the config at add time, so
 * renaming a preset shows up everywhere without asking the user to re-save.
 *
 * For surfaces whose surrounding copy already says how the provider is paid
 * for: the picker under its section header, the sign-in card ("Sign in with
 * Claude"), a form already sitting on one row's edit path.
 */
export function providerName(provider: { id: string; name: string }): string {
  return PRESETS.find((p) => p.id === provider.id)?.name ?? provider.name;
}

/**
 * Label for a stored provider, qualified by how it's paid for wherever the
 * name alone is ambiguous — a chat header offering both Kimi rows, or a list
 * where "Claude" next to "Anthropic" doesn't say which quota a run spends.
 * Everything unpaired reads as its bare name.
 */
export function providerDisplayName(provider: { id: string; name: string }): string {
  const preset = PRESETS.find((p) => p.id === provider.id);
  if (!preset?.paired) return providerName(provider);
  // Localized both ways — "API key" is a phrase, not the bare acronym, because
  // it's the half of the pair a first-timer has to be taught.
  const how = preset.auth === "oauth" ? i18n.t("common.subscription") : i18n.t("common.apiKey");
  return `${preset.name} (${how})`;
}
