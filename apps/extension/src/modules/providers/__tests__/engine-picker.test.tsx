import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setI18n } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Popover } from "@/components/Popover";
import type { AddProviderDialog } from "../ui/AddProviderDialog";
import { i18n } from "@/i18n";
import { modelsTarget, writeModelsCache } from "../models";
import { saveProvider } from "../storage";
import type { ProviderConfig } from "../types";
import { EnginePicker } from "../ui/EnginePicker";
import { useProvidersStore } from "../ui/store";

// These checks cover listing state; real popover and keyboard behavior are checked in Chrome.
vi.mock("@/components/Popover", () => ({
  Popover: ({ trigger, children }: ComponentProps<typeof Popover>) => (
    <section>
      {trigger}
      {children}
    </section>
  ),
}));
vi.mock("../ui/UsageSection", () => ({ UsageSection: () => null }));
vi.mock("../ui/AddProviderDialog", () => ({
  AddProviderDialog: ({ open, initialProvider }: ComponentProps<typeof AddProviderDialog>) =>
    open ? (
      <div role="dialog">{initialProvider ? `Update ${initialProvider.id}` : "Add provider"}</div>
    ) : null,
}));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeAll(() => setI18n(i18n));
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function provider(token: string): ProviderConfig {
  return {
    id: "chatgpt",
    name: "ChatGPT",
    shape: "responses",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    apiKey: "",
    auth: { accessToken: token, refreshToken: "refresh", expiresAt: Date.now() + 3_600_000 },
    createdAt: 0,
  };
}

async function render(
  config: ProviderConfig,
  providers = [config],
  onPick: ComponentProps<typeof EnginePicker>["onPick"] = vi.fn(),
): Promise<void> {
  await saveProvider(config);
  useProvidersStore.setState({ providers, activeId: config.id, loaded: true });
  await act(async () => root.render(<EnginePicker provider={config} onPick={onPick} />));
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function catalog(id: string): Response {
  return Response.json({ models: [{ slug: id, visibility: "list" }] });
}

describe("disabled chat provider", () => {
  const retired: ProviderConfig = {
    id: "opencode",
    name: "OpenCode Zen",
    shape: "openai",
    baseUrl: "https://opencode.ai/zen/v1",
    apiKey: "saved-key",
    model: "big-pickle",
    reasoningEffort: "high",
    createdAt: 0,
  };

  it("keeps the saved pin visible without fetching models and offers its one supported alternative", async () => {
    const alternative = provider("picker-alternative");
    const onPick = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);
    await render(retired, [retired, alternative], onPick);
    expect(fetch).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "OpenCode Zen is unavailable for chats",
    );
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toContain("big-pickle");
    expect(container.textContent).not.toContain("Reasoning effort");
    expect(container.querySelectorAll("button[aria-pressed]")).toHaveLength(1);
    expect(onPick).not.toHaveBeenCalled();
    const tab = container.querySelector('button[aria-pressed="false"]');
    if (!(tab instanceof HTMLButtonElement)) throw new Error("Missing alternative provider");
    expect(tab.title).toContain("ChatGPT");
    expect(tab.textContent).toBe("ChatGPT (Subscription)");
    await act(async () => tab.click());
    expect(onPick).toHaveBeenCalledWith({ providerId: alternative.id }, false);
    expect(useProvidersStore.getState().providers[0]).toEqual(retired);
  });

  it("offers adding a provider when no supported alternative is configured", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", fetch);
    await render(retired);
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => button("Add a provider…").click());
    expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Add provider");
    expect(useProvidersStore.getState().providers).toEqual([retired]);
  });

  it("never offers Zen as a provider tab beside supported choices", async () => {
    const active = provider("picker-supported");
    writeModelsCache(modelsTarget(active), [{ id: "available-model" }]);
    const go: ProviderConfig = { ...retired, id: "opencode-go", name: "OpenCode Go" };
    await render(active, [retired, active, go]);
    const tabs = Array.from(container.querySelectorAll("button[aria-pressed]"));
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.getAttribute("title"))).toEqual([
      "ChatGPT (Subscription)",
      expect.stringContaining("OpenCode Go"),
    ]);
  });
});

describe("account model picker", () => {
  it("offers one explicit retry after failure without a loop or an unverified model", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ error: "offline" }, { status: 503 }))
      .mockResolvedValueOnce(catalog("account-model"));
    vi.stubGlobal("fetch", fetch);
    await render({ ...provider("picker-failed"), model: "saved-unverified" });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("did not load");
    expect(container.textContent).not.toContain("is not listed");
    expect(container.querySelector("input")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => button("Refresh models").click());
    expect(button("account-model")).toBeDefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("saved-unverified, is not listed");
    expect(container.querySelector('button[title="saved-unverified"]')).toBeNull();
  });

  it("shows a pending refresh at once and keeps the old list when it fails", async () => {
    const config = provider("picker-refresh");
    writeModelsCache(modelsTarget(config), [{ id: "saved-model" }]);
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValue(pending);
    vi.stubGlobal("fetch", fetch);
    await render(config);
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => button("Refresh models").click());
    expect(button("Refreshing…").disabled).toBe(true);
    expect(button("saved-model")).toBeDefined();
    await act(async () => finish(Response.json({ error: "unavailable" }, { status: 503 })));
    expect(button("saved-model")).toBeDefined();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("may be out of date");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("503");
    expect(button("Refresh models").disabled).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("distinguishes an authoritative empty list from failure and offers refresh", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ models: [] })));
    await render({ ...provider("picker-empty"), model: "saved-unverified" });
    expect(container.textContent).not.toContain("Choose a model from this list");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("no usable models");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Refresh models")).toBeDefined();
    expect(container.querySelector("input")).toBeNull();
    expect(container.textContent).not.toContain("gpt-6-sol");
  });

  it("loads Google Antigravity models live without falling back to hardcoded presets", async () => {
    const updateSessionRules = vi.fn(() => Promise.resolve());
    (globalThis as Record<string, unknown>).chrome = {
      declarativeNetRequest: { updateSessionRules },
      runtime: { getManifest: () => ({ version: "0.0.0-test" }) },
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          models: { "live-antigravity-model": { displayName: "Live Antigravity" } },
          agentModelSorts: [{ groups: [{ modelIds: ["live-antigravity-model"] }] }],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const ag: ProviderConfig = {
      id: "antigravity",
      name: "Google Antigravity",
      shape: "gemini",
      baseUrl: "https://daily-cloudcode-pa.googleapis.com",
      apiKey: "",
      auth: {
        accessToken: "ag-token",
        refreshToken: "ag-refresh",
        expiresAt: Date.now() + 3_600_000,
        projectId: "proj-1",
      },
      createdAt: 0,
    };
    await render(ag);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("did not load");
    expect(container.textContent).not.toContain("gemini-4-argon");
    await act(async () => button("Refresh models").click());
    expect(button("Live Antigravity")).toBeDefined();
  });

  it("offers refresh and manual entry when a keyed endpoint cannot list models", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ message: "Not support" }, { status: 404 })),
    );
    const onPick = vi.fn();
    const qwen: ProviderConfig = {
      id: "qwen",
      name: "Qwen",
      shape: "anthropic",
      baseUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
      apiKey: "sk-qwen",
      createdAt: 0,
    };
    await render(qwen, [qwen], onPick);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Refresh models");
    expect(container.textContent).not.toContain("qwen3.8-max");
    expect(button("Refresh models")).toBeDefined();
    const input = container.querySelector("input");
    if (!(input instanceof HTMLInputElement)) throw new Error("Missing manual model input");
    expect(button("Use")).toBeDefined();
  });
});

describe("model list failures", () => {
  const go: ProviderConfig = {
    id: "opencode-go",
    name: "OpenCode Go",
    shape: "openai",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKey: "saved-key",
    createdAt: 0,
  };

  it("offers a new key for a refused key and shows the real failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: { message: "Invalid API key" } }, { status: 401 }),
        ),
    );
    await render(go);
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("didn't accept the saved key");
    expect(alert).toContain("401");
    expect(alert).toContain("Invalid API key");
    expect(alert).not.toContain("Try Refresh models");
    expect(button("Refresh models")).toBeDefined();
    expect(container.querySelector("input")).toBeDefined();
    await act(async () => button("Enter a new key").click());
    expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Update opencode-go");
  });

  it("does not blame the key for a rate-limited list failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: { message: "Rate limit reached" } }, { status: 429 }),
        ),
    );
    await render(go);
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("Rate limit reached");
    expect(alert).toContain("429");
    expect(alert).not.toContain("didn't accept");
    expect(container.textContent).not.toContain("Enter a new key");
    expect(button("Refresh models")).toBeDefined();
    expect(container.querySelector("input")).toBeDefined();
  });

  it("offers sign in again when a signed-in provider refuses its credential", async () => {
    const claude: ProviderConfig = {
      id: "claude",
      name: "Claude",
      shape: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "",
      auth: {
        accessToken: "refused-token",
        refreshToken: "refresh",
        expiresAt: Date.now() + 3_600_000,
      },
      createdAt: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(Response.json({ error: { message: "Unauthorized" } }, { status: 401 })),
    );
    await render(claude);
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("didn't accept the saved account");
    expect(alert).toContain("401");
    expect(alert).toContain("Unauthorized");
    expect(container.querySelector("input")).toBeDefined();
    expect(button("Refresh models")).toBeDefined();
    await act(async () => button("Sign in again").click());
    expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Update claude");
  });

  it("shows the refusal in the required-list branch and offers sign in again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith("https://registry.npmjs.org/")) {
          return Response.json({ version: "0.179.0" });
        }
        return Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
      }),
    );
    await render(provider("refused-token"));
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("didn't accept the saved account");
    expect(alert).toContain("401");
    expect(alert).not.toContain("Check your connection");
    expect(button("Refresh models")).toBeDefined();
    await act(async () => button("Sign in again").click());
    expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Update chatgpt");
  });
});
