import { describe, expect, it } from "vitest";
import { routeModel } from "../models";
import { PRESETS, presetSection, providerDisplayName, providerName } from "../presets";

describe("provider names", () => {
  it("qualifies only the products sold two ways", () => {
    // A plan and a key spend different quotas: the label has to say which.
    expect(providerDisplayName({ id: "claude", name: "" })).toBe("Claude (Subscription)");
    expect(providerDisplayName({ id: "anthropic", name: "" })).toBe("Anthropic (API key)");
    // One row, one way to pay, nothing to disambiguate.
    expect(providerDisplayName({ id: "deepseek", name: "" })).toBe("DeepSeek");
  });

  it("keeps the bare product name for surfaces that say the method themselves", () => {
    expect(providerName({ id: "claude", name: "" })).toBe("Claude");
    expect(providerName({ id: "anthropic", name: "" })).toBe("Anthropic");
  });

  it("falls back to the stored name for custom endpoints", () => {
    expect(providerDisplayName({ id: "custom-1", name: "My gateway" })).toBe("My gateway");
  });

  it("pairs presets in twos", () => {
    // A lone `paired` row would wear a qualifier answering a question nobody asked.
    const paired = PRESETS.filter((p) => p.paired);
    expect(paired.filter((p) => p.auth === "oauth")).toHaveLength(paired.length / 2);
  });

  it("keeps every picker section one run", () => {
    // The picker chunks PRESETS into sections by scanning runs, never sorting:
    // a row parked out of place would open a second heading of the same name.
    const sections = PRESETS.map(presetSection);
    const runs = sections.filter((section, i) => section !== sections[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });

  it("opens on Antigravity without giving it Zen's transport flags", () => {
    expect(PRESETS[0]?.id).toBe("antigravity");
    expect(presetSection(PRESETS[0]!)).toBe("free");
    expect(PRESETS[0]?.auth).toBe("oauth");
    expect(PRESETS[0]?.free).toBeUndefined();
    expect(PRESETS[0]?.sessionHeader).toBeUndefined();
  });

  it("keeps Zen's integration behind a disabled flag at the bottom", () => {
    const zen = PRESETS.find((p) => p.id === "opencode");
    expect(zen?.signIn).toBe("account");
    expect(zen?.auth).toBeUndefined();
    expect(zen?.free).toBe(true);
    expect(zen?.disabled).toBe(true);
    expect(zen && presetSection(zen)).toBe("unavailable");
    expect(PRESETS.at(-1)).toBe(zen);
  });

  it("ships no hardcoded model lists on any preset", () => {
    for (const preset of PRESETS) {
      expect("models" in preset).toBe(false);
      expect("staticModels" in preset).toBe(false);
    }
  });

  it("routes each Zen family by prefix and keeps the free shelf on chat completions", () => {
    const zen = PRESETS.find((p) => p.id === "opencode");
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "claude-sonnet-6")).toEqual({
      shape: "anthropic",
      baseUrl: "https://opencode.ai/zen",
    });
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "gpt-6.2")).toEqual({
      shape: "responses",
      baseUrl: "https://opencode.ai/zen/v1",
    });
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "gemini-4-argon")).toEqual({
      shape: "gemini",
      baseUrl: "https://opencode.ai/zen/v1",
    });
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "big-pickle")).toBeUndefined();
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "gpt-free")).toBeUndefined();
    expect(routeModel(zen, "https://opencode.ai/zen/v1", "glm-5.3-flash-free")).toBeUndefined();
  });

  it("gives Antigravity its Cloud Code Assist path and OAuth mode for live discovery", () => {
    const antigravity = PRESETS.find((p) => p.id === "antigravity");
    expect(antigravity?.shape).toBe("gemini");
    expect(antigravity?.path).toBe("/v1internal:streamGenerateContent?alt=sse");
    expect(antigravity?.auth).toBe("oauth");
  });

  it("names a session header only where the endpoint reads one", () => {
    // OpenCode's free tier answers FreeTierError without its routing header;
    // the ChatGPT backend keys its prompt cache on `session-id`.
    const flagged = PRESETS.filter((p) => p.sessionHeader).map((p) => [p.id, p.sessionHeader]);
    expect(flagged).toEqual([
      ["chatgpt", "session-id"],
      ["opencode-go", "x-opencode-session"],
      ["opencode", "x-opencode-session"],
    ]);
  });

  it("routes Go families across the v2 inference bases", () => {
    const go = PRESETS.find((p) => p.id === "opencode-go");
    expect(go?.baseUrl).toBe("https://opencode.ai/inference/go/openai/v1");
    const base = "https://opencode.ai/inference/go/openai/v1";
    expect(routeModel(go, base, "muse-spark-1.3-contributor")).toEqual({
      shape: "responses",
      baseUrl: base,
    });
    expect(routeModel(go, base, "subq-1")).toEqual({ shape: "responses", baseUrl: base });
    expect(routeModel(go, base, "grok-4.7")).toEqual({ shape: "responses", baseUrl: base });
    expect(routeModel(go, base, "gpt-6-luna")).toEqual({ shape: "responses", baseUrl: base });
    expect(routeModel(go, base, "qwen3.8-max")).toEqual({
      shape: "anthropic",
      baseUrl: "https://opencode.ai/inference/go/anthropic",
    });
    expect(routeModel(go, base, "qwen3.5-plus")).toEqual({
      shape: "anthropic",
      baseUrl: "https://opencode.ai/inference/go/anthropic",
    });
    expect(routeModel(go, base, "claude-sonnet-5-5")).toEqual({
      shape: "anthropic",
      baseUrl: "https://opencode.ai/inference/go/anthropic",
    });
    expect(routeModel(go, base, "minimax-m3")).toEqual({
      shape: "anthropic",
      baseUrl: "https://opencode.ai/inference/go/anthropic",
    });
    expect(routeModel(go, base, "gemini-3.8-flash")).toEqual({
      shape: "gemini",
      baseUrl: "https://opencode.ai/inference/go/google/v1beta",
    });
    for (const model of ["minimax-m2.7", "minimax-m3.1-flash", "minimax-m4", "grok-4.5"]) {
      expect(routeModel(go, base, model), model).toEqual({ shape: "openai", baseUrl: base });
    }
    expect(routeModel(go, base, "mimo-v2.6-flash")).toBeUndefined();
    expect(routeModel(go, base, "glm-5.3")).toBeUndefined();
  });
});
