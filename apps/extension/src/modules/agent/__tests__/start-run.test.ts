import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  continuesThreadTab,
  hasPendingQuestion,
  reopenTargetFor,
  resolveRunTab,
} from "../start-run";
import { releaseBrowserOwner, tabOwner } from "@/modules/browser";
import * as browser from "@/modules/browser";
import { defaultStartUrl } from "@/lib/prefs";
import type { LastTab } from "@/modules/conversation/conversations";
import type { Message } from "@/modules/conversation/types";

describe("continuesThreadTab", () => {
  // A follow-up typed elsewhere is usually steering from wherever the user
  // happens to be reading — the side panel stays open across tab switches —
  // not a move order. The conversation's own tab outranks the send-time one.
  it("panel and bridge runs continue the thread's tab by default", () => {
    expect(continuesThreadTab("panel", false)).toBe(true);
    expect(continuesThreadTab("panel", true)).toBe(true);
    expect(continuesThreadTab("bridge", false)).toBe(true);
    expect(continuesThreadTab("bridge", true)).toBe(true);
  });

  it("an explicit target wins over the previous tab", () => {
    expect(continuesThreadTab("bridge", false, { url: "https://example.com" })).toBe(false);
    expect(continuesThreadTab("panel", false, { url: "https://example.com" })).toBe(false);
    expect(continuesThreadTab("bridge", true, { url: "https://example.com" })).toBe(false);
    expect(continuesThreadTab("bridge", false, { tabId: 42 })).toBe(false);
    expect(continuesThreadTab("bridge", false, { newTab: true })).toBe(false);
  });

  it("a schedule run returns only for a parked answer", () => {
    expect(continuesThreadTab("schedule", false)).toBe(false);
    expect(continuesThreadTab("schedule", true)).toBe(true);
  });
});

describe("resolveRunTab", () => {
  const runId = "tab-recovery";
  const opts = {
    runId,
    ownerId: "panel",
    owner: "panel" as const,
    conversationId: "chat",
    task: "Continue",
    emit: vi.fn(),
  };
  const page = (id: number, url: string): chrome.tabs.Tab => ({
    id,
    url,
    title: `tab ${id}`,
    windowId: 1,
    groupId: -1,
    index: 0,
    active: false,
    highlighted: false,
    pinned: false,
    incognito: false,
    discarded: false,
    frozen: false,
    lastAccessed: 0,
    autoDiscardable: true,
    selected: false,
    status: "complete",
  });
  const primary = page(41, "https://console.test/account");
  const current = page(42, "https://www.instagram.com/api/v1/web/fxcal/ig_sso_users/");
  const starter = page(43, "https://start.test/");
  const last: LastTab = { tabId: primary.id, url: primary.url!, title: primary.title! };
  let get: ReturnType<typeof vi.fn>;
  let create: ReturnType<typeof vi.fn>;
  let executeScript: ReturnType<typeof vi.fn>;
  let waitForLoad: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    get = vi.fn(async (id: number) => {
      const tab = [primary, current, starter].find((t) => t.id === id);
      if (!tab) throw new Error("No tab with id");
      return tab;
    });
    create = vi.fn().mockResolvedValue(starter);
    executeScript = vi.fn().mockResolvedValue([{ result: true }]);
    waitForLoad = vi.spyOn(browser, "waitForLoad").mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...chrome,
      tabs: {
        ...chrome.tabs,
        get,
        query: vi.fn(async (query: chrome.tabs.QueryInfo) => (query.active ? [current] : [])),
        create,
      },
      scripting: { executeScript },
    });
    await defaultStartUrl.set(starter.url!);
  });

  afterEach(async () => {
    await releaseBrowserOwner(runId);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const resolve = (continuation?: LastTab) =>
    resolveRunTab(opts, continuation, new AbortController().signal);

  it("uses the exact tab on an answer and never opens a copy when it is gone", async () => {
    const answer = { ...opts, tabId: current.id!, answerQuestion: true };
    await expect(resolveRunTab(answer, last, new AbortController().signal)).resolves.toMatchObject({
      tab: current,
      resumed: true,
    });
    await expect(
      resolveRunTab({ ...answer, tabId: 999 }, last, new AbortController().signal),
    ).resolves.toHaveProperty("error");
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the primary when the follow-up is sent from an error page", async () => {
    executeScript.mockImplementation(async ({ target }: { target: { tabId: number } }) => {
      if (target.tabId === current.id) throw new Error("Frame with ID 0 is showing error page");
      return [{ result: true }];
    });
    await expect(resolve(last)).resolves.toMatchObject({ tab: primary, resumed: true });
    expect(create).not.toHaveBeenCalled();
    expect(executeScript).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: { tabId: primary.id } }),
    );
  });

  it("opens a new tab when the current page is a browser error with an HTTPS URL", async () => {
    executeScript.mockRejectedValue(new Error("Frame with ID 0 is showing error page"));
    await expect(resolve()).resolves.toMatchObject({ tab: starter, opened: true, starter: true });
    expect(create).toHaveBeenCalledExactlyOnceWith({ active: false, url: starter.url });
    expect(tabOwner(starter.id!)).toBe(runId);
  });

  it("does not reopen an unusable primary's failing URL", async () => {
    executeScript.mockRejectedValue(new Error("Frame with ID 0 is showing error page"));
    await expect(resolve(last)).resolves.toMatchObject({
      tab: starter,
      opened: true,
      starter: true,
    });
    expect(create).toHaveBeenCalledExactlyOnceWith({ active: false, url: starter.url });
  });

  it("reopens a closed primary's URL rather than treating it as a live error page", async () => {
    get.mockRejectedValueOnce(new Error("No tab with id"));
    executeScript.mockRejectedValue(new Error("Frame with ID 0 is showing error page"));
    await expect(resolve(last)).resolves.toMatchObject({
      tab: starter,
      opened: true,
      starter: false,
    });
    expect(create).toHaveBeenCalledExactlyOnceWith({ active: false, url: last.url });
  });

  it.each(["about:blank", "chrome://settings/"])(
    "opens a fresh start tab when the primary moved to %s and the current page is unusable",
    async (url) => {
      get.mockResolvedValueOnce({ ...primary, url });
      executeScript.mockRejectedValue(new Error("Frame with ID 0 is showing error page"));
      await expect(resolve(last)).resolves.toMatchObject({
        tab: starter,
        opened: true,
        starter: true,
      });
      expect(create).toHaveBeenCalledExactlyOnceWith({ active: false, url: starter.url });
      expect(executeScript).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ target: { tabId: current.id } }),
      );
    },
  );

  it("uses the current page when the primary is unusable but the current page works", async () => {
    executeScript.mockImplementation(async ({ target }: { target: { tabId: number } }) => {
      if (target.tabId === primary.id) throw new Error("Frame with ID 0 is showing error page");
      return [{ result: true }];
    });
    await expect(resolve(last)).resolves.toMatchObject({ tab: current, adopted: true });
    expect(create).not.toHaveBeenCalled();
  });

  it("waits for a loading primary before checking it", async () => {
    get.mockResolvedValueOnce({ ...primary, status: "loading" });
    await expect(resolve(last)).resolves.toMatchObject({ tab: { id: primary.id }, resumed: true });
    expect(waitForLoad).toHaveBeenCalledWith(primary.id, 10_000);
    expect(waitForLoad.mock.invocationCallOrder[0]).toBeLessThan(
      executeScript.mock.invocationCallOrder[0]!,
    );
  });

  it("lets Stop unwind while the page-readiness script never answers", async () => {
    const controller = new AbortController();
    executeScript.mockImplementation(() => new Promise(() => {}));
    const pending = resolveRunTab(opts, last, controller.signal);
    await vi.waitFor(() => expect(executeScript).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("does not hide a primary claimed by another run behind a fallback", async () => {
    browser.claimTab("other-owner", primary.id!);
    try {
      await expect(resolve(last)).rejects.toThrow(/another task/i);
      expect(executeScript).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(tabOwner(primary.id!)).toBe("other-owner");
    } finally {
      await releaseBrowserOwner("other-owner");
    }
  });
});

describe("hasPendingQuestion", () => {
  const msg = (role: Message["role"], extra: Partial<Message> = {}): Message => ({
    id: crypto.randomUUID(),
    role,
    content: "",
    timestamp: 0,
    ...extra,
  });
  const ask = msg("step", { tool: "ask_user" });

  // Every owner stores its task before the run starts, so an answer is already
  // the last message when the run looks for the question it replies to.
  it("finds the question an answer was just submitted for", () => {
    expect(hasPendingQuestion([msg("user"), ask, msg("user")])).toBe(true);
  });

  it("a new task after a finished run is not an answer", () => {
    expect(hasPendingQuestion([msg("user"), msg("assistant"), msg("user")])).toBe(false);
  });

  it("a question that was already answered is not pending again", () => {
    const answered = [msg("user"), ask, msg("user"), msg("assistant"), msg("user")];
    expect(hasPendingQuestion(answered)).toBe(false);
  });
});

describe("reopenTargetFor", () => {
  const page = "https://example.com/checkout";

  it("a schedule fire puts its own page back — nobody is there to press Retry", () => {
    expect(reopenTargetFor("schedule", false, page)).toBe(page);
  });

  it("once per run: a page that closes itself must not spin the run", () => {
    expect(reopenTargetFor("schedule", true, page)).toBeUndefined();
  });

  it("a run with a person at the browser ends instead — the close was the answer", () => {
    // Panel and bridge alike: a bridge run is dispatched from an editor with
    // the browser in reach, so closing its tab is as deliberate as it gets.
    expect(reopenTargetFor("panel", false, page)).toBeUndefined();
    expect(reopenTargetFor("bridge", false, page)).toBeUndefined();
  });

  it("nothing worth reopening is nothing to reopen", () => {
    expect(reopenTargetFor("schedule", false, undefined)).toBeUndefined();
    // A blank tab is not a page, and a restricted one could not be driven —
    // either would put up a tab nobody asked for.
    expect(reopenTargetFor("schedule", false, "about:blank")).toBeUndefined();
    expect(reopenTargetFor("schedule", false, "chrome://settings")).toBeUndefined();
  });
});
