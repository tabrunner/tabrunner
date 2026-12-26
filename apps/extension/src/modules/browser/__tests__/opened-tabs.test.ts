import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { claimTab, releaseBrowserOwner } from "../cdp-driver";
import { OpenedTabs } from "../opened-tabs";

const draft = vi.fn<(tabId: number) => Promise<boolean>>();
vi.mock("../snapshot", () => ({ resolveDraft: (tabId: number) => draft(tabId) }));

const tabs = new Map<
  number,
  { id: number; active: boolean; windowId: number; pendingUrl: string }
>();
const listeners = new Set<(tab: { id: number }) => void>();
const activated = new Set<(info: { tabId: number; windowId: number }) => void>();
const open = (id: number, active = false, pendingUrl = "") =>
  tabs.set(id, { id, active, windowId: 1, pendingUrl });
const show = (id: number) => {
  for (const tab of tabs.values()) tab.active = tab.id === id;
  for (const listener of activated) listener({ tabId: id, windowId: 1 });
};

beforeEach(() => {
  fakeBrowser.reset();
  tabs.clear();
  listeners.clear();
  activated.clear();
  draft.mockReset().mockResolvedValue(false);
  Object.assign(chrome, {
    tabs: {
      get: (id: number) =>
        tabs.has(id) ? Promise.resolve(tabs.get(id)) : Promise.reject(new Error("No tab")),
      remove: (id: number) => {
        tabs.delete(id);
        return Promise.resolve();
      },
      query: () => Promise.resolve([...tabs.values()].filter((tab) => tab.active)),
      update: (id: number) => {
        show(id);
        return Promise.resolve(tabs.get(id));
      },
      onActivated: {
        addListener: (listener: () => void) => activated.add(listener),
        removeListener: (listener: () => void) => activated.delete(listener),
      },
      onCreated: {
        addListener: (listener: () => void) => listeners.add(listener),
        removeListener: (listener: () => void) => listeners.delete(listener),
      },
    },
  });
});

describe("OpenedTabs", () => {
  it("closes only the tabs it was told about", async () => {
    open(1);
    open(2);
    const opened = new OpenedTabs("a");
    await opened.add(1);
    expect(await opened.settle({ done: true })).toBe(1);
    expect([...tabs.keys()]).toEqual([2]);
  });

  it("leaves a failed task's tab open, then closes it after the next one that works", async () => {
    open(1);
    const opened = new OpenedTabs("a");
    await opened.add(1);
    expect(await opened.settle({ done: false })).toBe(0);
    expect(tabs.has(1)).toBe(true);
    expect(await opened.settle({ done: true })).toBe(1);
  });

  it("hands kept tabs to the user for good, whatever the ending", async () => {
    open(1);
    const opened = new OpenedTabs("a");
    await opened.add(1);
    await opened.setKeepOpen(true);
    await opened.settle({ done: false });
    expect(await opened.settle({ done: true })).toBe(0);
    expect(tabs.has(1)).toBe(true);
  });

  it("never closes the tab on screen, not even later", async () => {
    open(1, true);
    const opened = new OpenedTabs("a");
    await opened.add(1);
    await opened.settle({ done: true });
    open(1, false);
    await opened.settle({ done: true });
    expect(tabs.has(1)).toBe(true);
  });

  it("waits for unsent text, and for a page too stuck to say", async () => {
    vi.useFakeTimers();
    open(1);
    open(2);
    draft.mockImplementation((id) => (id === 1 ? Promise.resolve(true) : new Promise(() => {})));
    const opened = new OpenedTabs("a");
    await opened.add(1);
    await opened.add(2);
    const settled = opened.settle({ done: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled).toBe(0);
    vi.useRealTimers();
    draft.mockReset().mockResolvedValue(false);
    expect(await opened.settle({ done: true })).toBe(2);
  });

  it("closes a page that cannot run scripts", async () => {
    open(1);
    draft.mockRejectedValue(new Error("Cannot access contents of the page"));
    const opened = new OpenedTabs("a");
    await opened.add(1);
    expect(await opened.settle({ done: true })).toBe(1);
  });

  it("leaves a tab another run is driving", async () => {
    open(1);
    claimTab("other-run", 1);
    const opened = new OpenedTabs("a");
    await opened.add(1);
    expect(await opened.settle({ done: true, runId: "my-run" })).toBe(0);
    await releaseBrowserOwner("other-run");
    expect(await opened.settle({ done: true, runId: "my-run" })).toBe(1);
  });

  it("counts the tab a clicked link opens, and no other", async () => {
    const opened = new OpenedTabs("a");
    const stop = opened.watch();
    const arrive = (id: number, url: string) => {
      open(id, false, url);
      for (const listener of listeners) listener({ id });
    };
    arrive(1, "https://a.test/before-any-click");
    opened.expect("https://a.test/report", 9);
    arrive(2, "https://a.test/users-own-tab");
    arrive(3, "https://a.test/report");
    await vi.waitFor(async () => expect(await opened.settle({ done: true })).toBe(1));
    arrive(4, "https://a.test/report");
    stop();
    expect(listeners.size).toBe(0);
    expect(await opened.settle({ done: true })).toBe(0);
    expect([...tabs.keys()]).toEqual([1, 2, 4]);
  });

  it.each([
    ["puts the user back when a background page pushes a tab to the front", 9, 9],
    ["leaves the new tab in view when the user is watching the page that opened it", 1, 2],
  ])("%s", async (_name, onScreen, expected) => {
    open(9);
    open(1);
    show(onScreen);
    const opened = new OpenedTabs("a");
    const stop = opened.watch();
    await Promise.resolve();
    opened.expect("https://a.test/report", 1);
    open(2, false, "https://a.test/report");
    show(2);
    for (const listener of listeners) listener({ id: 2 });
    await vi.waitFor(() => expect(tabs.get(expected)?.active).toBe(true));
    stop();
    expect(activated.size).toBe(0);
  });

  it("remembers its tabs and the choice to keep them across a worker restart", async () => {
    open(1);
    await new OpenedTabs("a").add(1);
    await new OpenedTabs("a").dispose({ close: true });
    expect(tabs.has(1)).toBe(false);

    open(2);
    const before = new OpenedTabs("a");
    await before.add(2);
    await before.setKeepOpen(true);
    const after = new OpenedTabs("a");
    expect(await after.keepsOpen()).toBe(true);
    await after.dispose({ close: true });
    expect(tabs.has(2)).toBe(true);
    expect(await new OpenedTabs("a").settle({ done: true })).toBe(0);
  });
});
