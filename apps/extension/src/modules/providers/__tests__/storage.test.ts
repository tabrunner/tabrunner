import { describe, it, expect } from "vitest";
import {
  getActiveProvider,
  getProvider,
  getProviders,
  saveProvider,
  setActiveProvider,
} from "../storage";
import type { ProviderConfig } from "../types";

// Storage stand-in comes from src/test-setup.ts (vitest setupFiles).

const shimRow: ProviderConfig = {
  id: "gemini",
  name: "Gemini",
  shape: "openai",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  apiKey: "sk-test",
  createdAt: 0,
};

const zenRow: ProviderConfig = {
  ...shimRow,
  id: "opencode",
  name: "OpenCode Zen",
  baseUrl: "https://opencode.ai/zen/v1",
  apiKey: "oc_saved",
};

describe("provider row migration", () => {
  it("re-points a stored Gemini shim row at the native endpoint on read", async () => {
    await saveProvider(shimRow);
    const found = (await getProviders()).find((p) => p.id === "gemini");
    expect(found?.shape).toBe("gemini");
    expect(found?.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
  });

  it("re-points a stored Zen row at the v2 inference host", async () => {
    await saveProvider(zenRow);
    await setActiveProvider(zenRow.id);
    const found = await getProvider(zenRow.id);
    expect(found?.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
    expect(found?.apiKey).toBe("oc_saved");
    expect((await getActiveProvider())?.id).toBe(zenRow.id);
  });

  it("clears a saved anonymous public key from an old Zen row", async () => {
    await saveProvider({ ...zenRow, apiKey: "public" });
    const found = await getProvider(zenRow.id);
    expect(found?.apiKey).toBe("");
    expect(found?.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
    const signedIn: ProviderConfig = {
      ...zenRow,
      apiKey: "",
      auth: { accessToken: "at", refreshToken: "rt", expiresAt: 0 },
    };
    await saveProvider(signedIn);
    expect((await getProvider(zenRow.id))?.auth).toEqual(signedIn.auth);
  });

  it("leaves custom rows alone, even on a lookalike base", async () => {
    await saveProvider({ ...shimRow, id: "custom-1", name: "My gateway" });
    const found = (await getProviders()).find((p) => p.id === "custom-1");
    expect(found?.shape).toBe("openai");
    expect(found?.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
  });

  it("re-points a stored OpenCode Go row at the v2 inference base on read", async () => {
    const go: ProviderConfig = {
      ...shimRow,
      id: "opencode-go",
      name: "OpenCode Go",
      baseUrl: "https://opencode.ai/zen/go/v1",
      apiKey: "sk-go",
    };
    await saveProvider(go);
    expect(await getProvider("opencode-go")).toEqual({
      ...go,
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
    });
  });
});
