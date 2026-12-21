import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setI18n } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import type { AddProviderDialog } from "../ui/AddProviderDialog";
import { ProviderList } from "../ui/ProviderList";
import { useProvidersStore } from "../ui/store";
import { getProvider, saveProvider } from "../storage";
import type { ProviderConfig } from "../types";

vi.mock("../ui/AddProviderDialog", () => ({
  AddProviderDialog: ({ trigger, initialProvider }: ComponentProps<typeof AddProviderDialog>) => (
    <div data-initial-provider={initialProvider?.id ?? "new"}>{trigger}</div>
  ),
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
});

const zen: ProviderConfig = {
  id: "opencode",
  name: "OpenCode Zen",
  shape: "openai",
  baseUrl: "https://opencode.ai/inference/openai/v1",
  apiKey: "",
  model: "big-pickle",
  createdAt: 0,
};

async function render(
  providers: ProviderConfig[],
  activeId: string | null = providers[0]?.id ?? null,
): Promise<void> {
  for (const provider of providers) await saveProvider(provider);
  useProvidersStore.setState({ providers, activeId, loaded: true });
  await act(async () => root.render(<ProviderList />));
}

describe("provider list", () => {
  it("offers sign-in for Zen without credentials and removes only after confirmation", async () => {
    await render([zen], null);
    const row = container.querySelector("li");
    expect(row?.textContent).toContain("OpenCode Zen");
    expect(row?.textContent).toContain("Not signed in");
    expect(row?.textContent).toContain("big-pickle");
    expect(
      Array.from(row?.querySelectorAll("button") ?? []).map((button) => button.textContent),
    ).toEqual(["Sign in", "Remove"]);
    expect(
      row?.querySelector("[data-initial-provider]")?.getAttribute("data-initial-provider"),
    ).toBe("opencode");
    expect(await getProvider(zen.id)).toEqual(zen);
    const remove = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Remove",
    );
    if (!remove) throw new Error("Missing remove action");
    await act(async () => remove.click());
    expect(await getProvider(zen.id)).toEqual(zen);
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("This is your active provider");
    const confirm = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (button) => button.textContent === "Remove",
    );
    if (!confirm) throw new Error("Missing removal confirmation");
    await act(async () => confirm.click());
    expect(await getProvider(zen.id)).toBeUndefined();
  });

  it("shows connected rows before rows missing credentials and marks the active one", async () => {
    const connected: ProviderConfig = {
      ...zen,
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-1",
    };
    const missing: ProviderConfig = {
      ...zen,
      id: "custom-missing",
      name: "Needs a key",
      apiKey: "",
    };
    await render([missing, connected]);
    const rows = Array.from(container.querySelectorAll("li"));
    expect(rows[0]?.textContent).toContain("OpenRouter");
    expect(rows[0]?.textContent).toContain("Connected");
    expect(rows[1]?.textContent).toContain("Needs a key");
    expect(rows[1]?.textContent).toContain("No API key");
    expect(await getProvider(connected.id)).toEqual(connected);
  });
});
