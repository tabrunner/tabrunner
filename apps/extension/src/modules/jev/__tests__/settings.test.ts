import { afterEach, describe, expect, it, vi } from "vitest";
import { saveProvider, removeProvider } from "@/modules/providers/storage";
import { defineItem } from "@/lib/storage";
import {
  isExecutorCompatibleModel,
  jevEntryId,
  listOpenCodeJevModels,
  listOpenRouterExecutorModels,
  tokenBudgetForModel,
} from "../hosts";
import {
  addJevSpend,
  isJevEntryReady,
  jevForRun,
  jevSettingsItem,
  normalizeJevSettings,
  removeJevKey,
  saveJevKey,
  setActiveJev,
  setJevEnabled,
} from "../settings";

const okReply = () =>
  new Response(
    JSON.stringify({
      model: "jev-1.13-free",
      answers: {
        ok: { type: "choice", choice: "YES", probabilities: { YES: 1, NO: 0 } },
      },
      usage: { input_tokens: 40, output_tokens: 0 },
    }),
    { status: 200 },
  );

afterEach(async () => {
  vi.unstubAllGlobals();
  await removeJevKey();
  await removeProvider("opencode");
  await removeProvider("openrouter");
});

describe("jev settings", () => {
  it("migrates a legacy single-host record on read", async () => {
    const legacy = defineItem<unknown>("jev", null);
    await legacy.set({
      host: "typesafe",
      apiKey: "ts-123456",
      enabled: true,
      spent: 0.012,
    });

    const loaded = await jevSettingsItem.get();
    expect(loaded).toEqual({
      enabled: true,
      activeId: "typesafe",
      entries: [
        {
          id: "typesafe",
          host: "typesafe",
          apiKey: "ts-123456",
          spent: 0.012,
        },
      ],
    });
    expect(await jevForRun()).toEqual({ host: "typesafe", apiKey: "ts-123456" });
  });

  it("saves multiple Jev options, switches the active one, and falls back when removing the active entry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => okReply()),
    );

    await saveJevKey({ host: "opencode", model: "jev-1.13-free" });
    await saveJevKey({ host: "typesafe", apiKey: "ts-key-1" });
    await addJevSpend(0.05);

    let saved = await jevSettingsItem.get();
    expect(saved?.activeId).toBe("typesafe");
    expect(saved?.entries.map((e) => e.id)).toEqual(["opencode/jev-1.13-free", "typesafe"]);
    expect(saved?.entries.find((e) => e.id === "typesafe")?.spent).toBeCloseTo(0.05);

    await setActiveJev("opencode/jev-1.13-free");
    expect(await jevForRun()).toEqual({ host: "opencode", model: "jev-1.13-free" });

    await removeJevKey("opencode/jev-1.13-free");
    saved = await jevSettingsItem.get();
    expect(saved?.activeId).toBe("typesafe");
    expect(saved?.entries.map((e) => e.id)).toEqual(["typesafe"]);

    await setJevEnabled(false);
    expect(await jevForRun()).toBeNull();
  });

  it("reuses the configured OpenCode Zen provider credential when no Jev-specific key is set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => okReply()),
    );
    await saveProvider({
      id: "opencode",
      name: "OpenCode Zen",
      shape: "openai",
      baseUrl: "https://opencode.ai/zen/v1",
      apiKey: "oc-zen-secret",
      createdAt: 0,
    });

    await saveJevKey({ host: "opencode", model: "jev-1.13" });
    expect(await jevForRun()).toEqual({
      host: "opencode",
      model: "jev-1.13",
      apiKey: "oc-zen-secret",
    });

    expect(normalizeJevSettings(null)).toBeNull();
  });

  it("supports multiple OpenRouter decision models and reports readiness", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => okReply()),
    );
    await saveProvider({
      id: "openrouter",
      name: "OpenRouter",
      shape: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "or-secret",
      createdAt: 0,
    });

    await saveJevKey({ host: "openrouter", model: "baseten/mammoth-1:free" });
    await saveJevKey({ host: "openrouter", model: "inception/mercury-decide:free" });

    const saved = await jevSettingsItem.get();
    expect(saved?.entries.map((e) => e.id)).toEqual([
      "openrouter/baseten/mammoth-1:free",
      "openrouter/inception/mercury-decide:free",
    ]);
    expect(await jevForRun()).toEqual({
      host: "openrouter",
      model: "inception/mercury-decide:free",
      apiKey: "or-secret",
    });

    expect(
      isJevEntryReady(
        { host: "openrouter", model: "baseten/mammoth-1:free" },
        { opencode: false, openrouter: true },
      ),
    ).toBe(true);
    expect(
      isJevEntryReady(
        { host: "openrouter", model: "baseten/mammoth-1:free" },
        { opencode: false, openrouter: false },
      ),
    ).toBe(false);
    expect(
      isJevEntryReady(
        { host: "opencode", model: "jev-1.13-free" },
        { opencode: false, openrouter: false },
      ),
    ).toBe(true);
  });

  it("filters out noul-only decision models and scales token budget to context window", () => {
    expect(isExecutorCompatibleModel({ questionTypes: ["choice", "noul", "score"] })).toBe(true);
    expect(isExecutorCompatibleModel({ questionTypes: ["noul"] })).toBe(false);

    expect(tokenBudgetForModel("baseten/mammoth-1:free")).toBe(8_192);
    expect(tokenBudgetForModel("inception/mercury-decide:free")).toBe(10_000);
    expect(jevEntryId({ host: "openrouter", model: "baseten/elephant-1:free" })).toBe(
      "openrouter/baseten/elephant-1:free",
    );
  });

  it("lists OpenCode Jev models live, sorts free first, and never falls back to hardcoded ids", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [
            { id: "gpt-5.5" },
            { id: "jev-2.0" },
            { id: "jev-2.0-free", name: "Jev 2.0 Free" },
          ],
        }),
      ),
    );
    const models = await listOpenCodeJevModels();
    expect(models.map((m) => m.id)).toEqual(["jev-2.0-free", "jev-2.0"]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );
    await expect(listOpenCodeJevModels()).rejects.toThrow(/503/);
  });

  it("lists OpenRouter decision models live without a static fallback on failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [
            {
              id: "vendor/paid-decide",
              name: "Paid Decide",
              architecture: { input_modalities: ["text"], output_modalities: ["decisions"] },
              pricing: { prompt: "0.000001", completion: "0" },
            },
            {
              id: "vendor/free-decide:free",
              name: "Free Decide",
              architecture: { input_modalities: ["text"], output_modalities: ["decisions"] },
              pricing: { prompt: "0", completion: "0" },
            },
          ],
        }),
      ),
    );
    const models = await listOpenRouterExecutorModels();
    expect(models.map((m) => m.id)).toEqual(["vendor/free-decide:free", "vendor/paid-decide"]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500 })),
    );
    await expect(listOpenRouterExecutorModels()).rejects.toThrow();
  });
});
