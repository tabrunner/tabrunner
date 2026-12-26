import { storage } from "wxt/utils/storage";
import { createLogger } from "@/lib/logger";
import { bounded } from "@/lib/race";
import type { TabId } from "@/shared/types";
import { tabOwner } from "./cdp-driver";
import { resolveDraft } from "./snapshot";

const log = createLogger("browser");

/** A page that has not answered by then (a dialog is up, it froze) counts as holding a draft. */
const DRAFT_WAIT_MS = 1_000;
/** How long after a click its new tab can still show up. */
const EXPECT_MS = 3_000;

interface OpenedTabsState {
  tabIds: TabId[];
  /** Whoever gave the task wants its tabs left open. Outlives a question, whose answer is a new run. */
  keepOpen: boolean;
}

/**
 * The tabs TabRunner opened for one MCP client or one schedule, so it can close them once their
 * work is done. A tab the user had open is never in here, even when a run drives it.
 *
 * Kept in session storage on purpose: it survives a worker restart between tasks, and dies with
 * the browser, because Chrome hands the same tab ids out again to other pages after a restart.
 */
export class OpenedTabs {
  private readonly item;
  private loaded: Promise<OpenedTabsState> | undefined;
  private expected: { url: string; fromTabId: TabId; until: number } | undefined;

  constructor(ownerId: string) {
    this.item = storage.defineItem<OpenedTabsState | null>(
      `session:tabrunner:opened-tabs:${ownerId}`,
      { fallback: null },
    );
  }

  async add(tabId: TabId): Promise<void> {
    const state = await this.load();
    if (state.tabIds.includes(tabId)) return;
    state.tabIds.push(tabId);
    await this.save(state);
  }

  async setKeepOpen(keepOpen: boolean): Promise<void> {
    const state = await this.load();
    if (state.keepOpen === keepOpen) return;
    state.keepOpen = keepOpen;
    await this.save(state);
  }

  async keepsOpen(): Promise<boolean> {
    return (await this.load()).keepOpen;
  }

  /** A click is about to open `url` in a new tab. That tab is ours too, once `watch` sees it. */
  expect(url: string, fromTabId: TabId): void {
    this.expected = { url, fromTabId, until: Date.now() + EXPECT_MS };
  }

  /**
   * Pick up the tabs that clicks open, for as long as the work runs. Returns the way to stop.
   *
   * Matched by address, because `openerTabId` lies here: for a page in the background Chrome
   * names the tab on the user's screen as the opener.
   * ponytail: a page that calls window.open itself is missed, so that tab stays open and in view.
   * Catching it takes the webNavigation permission (onCreatedNavigationTarget).
   */
  watch(): () => void {
    const screen = watchScreen();
    const onCreated = ({ id }: chrome.tabs.Tab): void => {
      const expected = this.expected;
      if (id === undefined || !expected || Date.now() > expected.until) return;
      void (async () => {
        // The event itself comes too early to carry the address.
        const tab = await chrome.tabs.get(id);
        if ((tab.pendingUrl || tab.url) !== expected.url) return;
        this.expected = undefined;
        await this.add(id);
        await screen.giveBack(tab, expected.fromTabId);
      })().catch((error: unknown) => log.warn("could not track a new tab", String(error)));
    };
    chrome.tabs.onCreated.addListener(onCreated);
    return () => {
      chrome.tabs.onCreated.removeListener(onCreated);
      screen.stop();
    };
  }

  /**
   * The work ended. Tabs to keep become the user's, and TabRunner never closes them after that.
   * The rest close only when the work is `done`: a failed or stopped page is worth a look.
   * Returns how many closed. Never throws, because it runs inside cleanup.
   */
  async settle({ done, runId }: { done: boolean; runId?: string }): Promise<number> {
    try {
      const state = await this.load();
      if (state.keepOpen) {
        state.tabIds = [];
        state.keepOpen = false;
        await this.save(state);
        return 0;
      }
      if (!done) return 0;
      const ending = [...state.tabIds];
      const results = await Promise.all(ending.map((id) => closeTab(id, runId)));
      // Drop only what this pass settled: a click's tab can still join the list meanwhile.
      const settled = new Set(ending.filter((_, i) => results[i] !== "waiting"));
      state.tabIds = state.tabIds.filter((id) => !settled.has(id));
      await this.save(state);
      return results.filter((result) => result === "closed").length;
    } catch (error) {
      log.warn("could not close finished tabs", String(error));
      return 0;
    }
  }

  /** The owner is gone for good. Closes what it left behind and forgets the list. */
  async dispose({ close }: { close: boolean }): Promise<void> {
    if (close) await this.settle({ done: true });
    await this.item.removeValue();
  }

  private load(): Promise<OpenedTabsState> {
    return (this.loaded ??= this.item
      .getValue()
      .then((stored) => stored ?? { tabIds: [], keepOpen: false }));
  }

  private save(state: OpenedTabsState): Promise<void> {
    return this.item.setValue({ ...state, tabIds: [...state.tabIds] });
  }
}

/**
 * Chrome brings a link's new tab to the front even when the page behind it is in the background.
 * This remembers what the user had on screen, to put it back.
 */
function watchScreen() {
  const screens = new Map<number, { now: TabId; before?: TabId }>();
  const onActivated = ({ tabId, windowId }: { tabId: TabId; windowId: number }): void => {
    screens.set(windowId, { now: tabId, before: screens.get(windowId)?.now });
  };
  chrome.tabs.onActivated.addListener(onActivated);
  void chrome.tabs
    .query({ active: true })
    .then((tabs) => {
      for (const { id, windowId } of tabs) {
        if (id !== undefined && !screens.has(windowId)) screens.set(windowId, { now: id });
      }
    })
    .catch(() => {});
  return {
    async giveBack({ id, active, windowId }: chrome.tabs.Tab, fromTabId: TabId): Promise<void> {
      const screen = screens.get(windowId);
      const previous = screen?.now === id ? screen?.before : screen?.now;
      // On the page that opened it, the user is watching the work, so the new tab may stay in view.
      if (!active || previous === undefined || previous === fromTabId) return;
      await chrome.tabs.update(previous, { active: true });
    },
    stop: () => chrome.tabs.onActivated.removeListener(onActivated),
  };
}

/**
 * "theirs" is a tab that is gone or on the user's screen, so it stops being ours to close.
 * "waiting" stays on the list for the next time work ends.
 */
async function closeTab(
  tabId: TabId,
  runId: string | undefined,
): Promise<"closed" | "theirs" | "waiting"> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || tab.active) return "theirs";
  // A page that cannot run a script (a PDF, an error page) has no field to type in.
  const draft = await bounded(resolveDraft(tabId), DRAFT_WAIT_MS).catch(() => false);
  if (draft !== false) return "waiting";
  const owner = tabOwner(tabId);
  if (owner !== undefined && owner !== runId) return "waiting";
  try {
    await chrome.tabs.remove(tabId);
    return "closed";
  } catch {
    return "theirs";
  }
}
