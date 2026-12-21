import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The composer's two behaviors: the morph button (one slot — ↑ Send/Queue
// whenever there's text, ■ Stop only while steering with an empty input) and
// the run-mode control, which is a two-state preference while idle and
// becomes the walk-away action ("Run in background") while a run of this
// panel's own is live. Also covers the live plan and its history.
// Same createRoot+act seam as chat-input-slash.test.tsx.

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { setI18n } from "react-i18next";
import { i18n } from "@/i18n";
import type { Command, Event as RunEvent, PanelMessage } from "@/shared/protocol";
import { getMessages } from "../conversations";
import { TranscriptWriter } from "../transcript";
import { MessageList } from "../ui/MessageList";
import { ChatInput } from "../ui/ChatInput";
import { HelpDialog } from "../ui/HelpDialog";
import { setHelpOpen } from "../ui/help-open";
import { RunModeToggle } from "../ui/RunModeToggle";
import { RunStatus } from "../ui/RunStatus";
import { useConversationStore } from "../ui/store";
import type { RunSummary } from "../conversations";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => setI18n(i18n));

interface Harness {
  container: HTMLElement;
  root: Root;
}

async function render(ui: React.ReactElement): Promise<Harness> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(ui));
  return { container, root };
}

async function unmount({ container, root }: Harness) {
  await act(async () => root.unmount());
  container.remove();
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const morphButton = (h: Harness, label: string) =>
  h.container.querySelector(`button[aria-label="${label}"]`);

beforeEach(() => {
  useConversationStore.setState({
    messages: [],
    conversations: [],
    activeId: null,
    activeRunId: null,
    draft: "",
    pastedTexts: [],
    collapseDisabled: false,
    runMode: "foreground",
    status: "idle",
    usage: { input: 0, output: 0 },
    runStartedAt: null,
    runEndedAt: null,
    planApproval: null,
    planApproved: false,
    planAnswerPending: false,
    planAnswerFailed: false,
    replanning: false,
    queued: [],
    queuedRun: null,
    board: { running: [], pendingQuestions: [], queue: [] },
    drivingTab: null,
    bridgeActive: [],
  });
});

afterEach(() => {
  useConversationStore.getState().disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("morph button", () => {
  it("is a disabled Send when idle with an empty input", async () => {
    const h = await render(<ChatInput />);
    const send = morphButton(h, "Send");
    expect(send).not.toBeNull();
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(morphButton(h, "Stop")).toBeNull();
    await unmount(h);
  });

  it("is Stop while steering with an empty input, Queue once there's text", async () => {
    useConversationStore.setState({ status: "running", runStartedAt: Date.now() });
    const h = await render(<ChatInput />);
    expect(morphButton(h, "Stop")).not.toBeNull();
    expect(morphButton(h, "Send")).toBeNull();

    await act(async () => useConversationStore.getState().setDraft("keep going"));
    expect(morphButton(h, "Queue")).not.toBeNull();
    expect(morphButton(h, "Stop")).toBeNull();
    await unmount(h);
  });

  it("never stops while our own run only waits in the queue", async () => {
    useConversationStore.setState({
      queuedRun: { id: "q1", position: 1, task: "next thing" },
      board: {
        running: [],
        pendingQuestions: [],
        queue: [
          {
            id: "q1",
            conversationId: "c1",
            owner: "panel",
            ownerId: "panel:c1",
            task: "next thing",
            enqueuedAt: 1,
          },
        ],
      },
    });
    const h = await render(<ChatInput />);
    expect(morphButton(h, "Stop")).toBeNull();
    expect(morphButton(h, "Send")).not.toBeNull();
    await unmount(h);
  });
});

describe("parallel runs on different conversations", () => {
  it("keeps this panel's live band and Stop when a bridge client works elsewhere", async () => {
    useConversationStore.setState({
      activeId: "panel-chat",
      activeRunId: "run-panel",
      status: "running",
      runStartedAt: Date.now(),
      bridgeActive: [
        {
          clientId: "client-other",
          runId: "run-other",
          conversationId: "other-chat",
          mode: "direct",
          client: "Editor",
        },
      ],
      board: {
        running: [
          {
            id: "run-other",
            ownerId: "client-other",
            owner: "bridge",
            conversationId: "other-chat",
            task: "Read another page",
            startedAt: 1,
          },
          {
            id: "run-panel",
            ownerId: "panel:panel-chat",
            owner: "panel",
            conversationId: "panel-chat",
            task: "Check this invoice",
            startedAt: Date.now(),
          },
        ],
        pendingQuestions: [],
        queue: [],
      },
    });
    const h = await render(
      <>
        <RunStatus />
        <ChatInput />
      </>,
    );
    expect(morphButton(h, "Stop")).not.toBeNull();
    expect(h.container.textContent).not.toContain("Editor");
    expect(h.container.querySelector('[role="status"]')).not.toBeNull();
    await unmount(h);
  });
});

describe("the parked plan gate", () => {
  it("typed text answers the gate instead of queueing behind a run that cannot move", async () => {
    let receive: ((msg: PanelMessage) => void) | undefined;
    const postMessage = vi.fn<(cmd: Command) => void>();
    vi.stubGlobal("chrome", {
      ...chrome,
      windows: { getCurrent: async () => ({ id: 1 }) },
      runtime: {
        ...chrome.runtime,
        connect: () => ({
          postMessage,
          disconnect() {},
          onMessage: {
            addListener: (fn: (msg: PanelMessage) => void) => {
              receive = fn;
            },
          },
          onDisconnect: { addListener() {} },
        }),
      },
    });
    useConversationStore.setState({
      status: "running",
      runStartedAt: Date.now(),
      planApproval: { requestId: "r1", steps: ["a"], current: 0, reapproval: false, deferred: [0] },
      draft: "Use [Pasted 5 lines]",
      pastedTexts: [{ token: "[Pasted 5 lines]", content: "a\nb\nc\nd\ne" }],
      activeId: "gate-note",
      activeRunId: "run-gate-note",
    });
    const h = await render(<ChatInput />);
    const area = h.container.querySelector("textarea")!;
    expect(area.placeholder).toBe("What should change in the plan?");
    const send = morphButton(h, "Send changes");
    expect(send).not.toBeNull();
    await click(send!);

    const feedback = "Use a\nb\nc\nd\ne";
    expect(useConversationStore.getState().queued).toEqual([]);
    expect(useConversationStore.getState().planAnswerPending).toBe(true);
    expect(area.value).toBe("Use [Pasted 5 lines]");
    expect(area.readOnly).toBe(true);
    expect(send?.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(postMessage.mock.calls.filter(([cmd]) => cmd.type === "plan_approval")).toEqual([
      [
        {
          type: "plan_approval",
          requestId: "r1",
          runId: "run-gate-note",
          approved: false,
          feedback,
          deferred: [0],
        },
      ],
    ]);
    expect(await getMessages("gate-note")).toEqual([]);

    // The worker persists the same receipt that disarms the panel and clears the draft.
    const answer: RunEvent = { type: "plan_answered", requestId: "r1", approved: false, feedback };
    new TranscriptWriter("gate-note").apply(answer);
    await act(async () => receive?.(answer));
    const st = useConversationStore.getState();
    expect(st.planApproval).toBeNull();
    expect(st.planAnswerPending).toBe(false);
    expect(st.replanning).toBe(true);
    expect(st.draft).toBe("");
    expect(st.pastedTexts).toEqual([]);
    expect(st.messages).toContainEqual(
      expect.objectContaining({ role: "user", content: feedback }),
    );
    await vi.waitFor(async () =>
      expect(await getMessages("gate-note")).toContainEqual(
        expect.objectContaining({ role: "user", content: feedback }),
      ),
    );
    await unmount(h);
  });
});

describe("run mode: a preference while idle, the walk-away while running", () => {
  const toggleButton = (h: Harness) => {
    const btn = h.container.querySelector("button");
    if (!btn) throw new Error("no toggle");
    return btn;
  };

  it("idle with an old plan card: the flip is only a preference", async () => {
    useConversationStore.setState({
      messages: [{ id: "m1", role: "plan", content: "", steps: ["a"], timestamp: 1000 }],
    });
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const h = await render(<RunModeToggle />);
    expect(toggleButton(h).textContent).toBe("In foreground");
    await click(toggleButton(h));
    expect(useConversationStore.getState().runMode).toBe("background");
    expect(close).not.toHaveBeenCalled();
    await unmount(h);
  });

  it("live run past the plan gate: the control is the walk-away action", async () => {
    useConversationStore.setState({
      status: "running",
      runStartedAt: Date.now(),
      planApproved: true,
    });
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const h = await render(<RunModeToggle />);
    expect(toggleButton(h).textContent).toBe("Run in background");
    // A trigger, not a switch: the live action dresses in brand, the idle
    // preference stays ghost.
    expect(toggleButton(h).className).toContain("text-brand-700");
    await click(toggleButton(h));
    expect(close).toHaveBeenCalledTimes(1);
    // An act on the run in flight, not a vote on where the next one goes.
    expect(useConversationStore.getState().runMode).toBe("foreground");
    await unmount(h);
  });

  it("parked on the plan approval: the action is there but cannot strand the gate", async () => {
    useConversationStore.setState({
      status: "running",
      runStartedAt: Date.now(),
      planApproval: { requestId: "r1", steps: ["a"], current: 0, reapproval: false },
    });
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const h = await render(<RunModeToggle />);
    expect(toggleButton(h).disabled).toBe(true);
    await click(toggleButton(h));
    expect(close).not.toHaveBeenCalled();
    await unmount(h);
  });
});

describe("the live plan", () => {
  const PLAN = ["find the listing", "open it", "read the price", "check stock", "report back"];
  const started = Date.now();
  const plan = {
    id: "p1",
    role: "plan",
    content: "",
    steps: PLAN,
    current: 5,
    timestamp: started,
  } as const;
  const live = () =>
    useConversationStore.setState({
      status: "running",
      runStartedAt: started,
      messages: [plan],
    });
  const toggle = async (h: Harness) => {
    await act(async () => {
      h.container.querySelector<HTMLElement>("[data-plan] summary")!.click();
      // Native details dispatches toggle in a later task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  it("does not show a queued submission as working or choosing an action", async () => {
    Element.prototype.scrollTo = function () {};
    useConversationStore.setState({
      status: "running",
      runStartedAt: started,
      messages: [{ id: "u", role: "user", content: "next thing", timestamp: started }],
      queuedRun: { id: "q", position: 2, task: "next thing" },
    });
    const h = await render(
      <>
        <MessageList />
        <RunStatus />
      </>,
    );
    expect(h.container.textContent).not.toContain("Choosing the next step");
    expect(h.container.textContent).not.toContain("Working");
    await unmount(h);
  });

  it("opens the full plan and still reads progress from legacy transcripts", async () => {
    live();
    const h = await render(<RunStatus />);
    expect(h.container.querySelector<HTMLDetailsElement>("[data-plan]")?.open).toBe(true);
    expect(h.container.textContent).toContain("find the listing");
    expect(h.container.textContent).toContain("5/5 done");
    expect(h.container.querySelector('[aria-current="step"]')).toBeNull();
    await toggle(h);
    expect(h.container.textContent).not.toContain("find the listing");
    await toggle(h);
    expect(h.container.textContent).toContain("find the listing");
    await unmount(h);
  });

  it("follows a cursor jump without checking skipped steps or reopening the list", async () => {
    live();
    const update = (current: number) =>
      useConversationStore.setState({
        messages: [{ ...plan, current, completed: [], deferred: [4] }],
      });
    update(0);
    const h = await render(<RunStatus />);
    await toggle(h);
    await act(async () => update(3));
    expect(h.container.querySelector<HTMLDetailsElement>("[data-plan]")?.open).toBe(false);
    expect(h.container.querySelector('[aria-current="step"]')?.textContent).toContain("Now");
    expect(h.container.textContent).toContain("check stock");
    expect(h.container.textContent).toContain("Next confirmation");
    expect(h.container.textContent).toContain("report back");
    expect(h.container.textContent).not.toContain("open it");
    expect(h.container.textContent).toContain("0/5 done");
    await unmount(h);
  });

  it("shows one live plan, then moves it into folded history without a current step", async () => {
    Element.prototype.scrollTo = function () {};
    live();
    useConversationStore.setState({
      messages: [{ ...plan, current: 2, completed: [0], declined: [1], deferred: [1, 4] }],
    });
    const h = await render(
      <>
        <MessageList />
        <RunStatus />
      </>,
    );
    expect(h.container.querySelectorAll("[data-plan]")).toHaveLength(1);
    expect(h.container.querySelector('[aria-current="step"]')?.textContent).toContain(
      "read the price",
    );
    const steps = h.container.querySelectorAll("[data-plan] li");
    expect(steps).toHaveLength(5);
    expect(steps[0]?.textContent).toContain("Completed");
    expect(steps[1]?.textContent).toContain("Declined");
    expect(steps[3]?.textContent).toContain("Pending");
    expect(steps[4]?.textContent).toContain("Next confirmation");
    expect(h.container.textContent).toContain("1/5 done");
    await act(async () =>
      useConversationStore.setState({ status: "idle", runEndedAt: Date.now() }),
    );
    expect(h.container.querySelectorAll("[data-plan]")).toHaveLength(1);
    expect(h.container.textContent).toContain("1/5 done");
    expect(h.container.textContent).not.toContain("read the price");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "e" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(h.container.textContent).toContain("Completed");
    expect(h.container.textContent).toContain("Declined");
    expect(h.container.querySelector('[aria-current="step"]')).toBeNull();
    await unmount(h);
  });
});

describe("the run band's token spend", () => {
  // `usage` is summed from the events THIS panel received, and a panel receives
  // none while it is closed — a background run closes it at the plan gate by
  // design. Left to its own sum the band reported the fraction of turns it
  // happened to witness as if it were the whole run: "3m 25s · 15.9k" for a run
  // whose last turn alone sent 15.6k. The writer counted every turn.
  const settledWith = (lastRun: RunSummary) =>
    useConversationStore.setState({
      status: "idle",
      activeId: "c1",
      runStartedAt: 1000,
      runEndedAt: 206_000,
      usage: { input: 15_600, output: 300 },
      conversations: [{ id: "c1", title: "t", createdAt: 0, updatedAt: 0, taskCount: 1, lastRun }],
    });

  // The receipt joins with a no-break space so a wrap never starts a line on a dot.
  const band = (h: Harness) => (h.container.textContent ?? "").replaceAll("\u00a0", " ");

  it("prefers the writer's complete count over this panel's partial sum", async () => {
    settledWith({ startedAt: 1000, endedAt: 206_000, input: 88_000, output: 4_100, ok: true });
    const h = await render(<RunStatus />);
    expect(band(h)).toContain("88.0k in · 4.1k out");
    expect(band(h)).not.toContain("15.6k");
    await unmount(h);
  });

  it("falls back to its own sum in the tick before the summary lands", async () => {
    settledWith({ startedAt: 0, endedAt: 0, input: 0, output: 0, ok: true });
    useConversationStore.setState({ conversations: [] });
    const h = await render(<RunStatus />);
    expect(band(h)).toContain("15.6k in · 300 out");
    await unmount(h);
  });

  // The sum read as the chat's size ("3.6M tokens" beside "46.2k context").
  // Input and output stay apart, and the live band says so beside the gauge.
  it("live: reads as input and output, never one total", async () => {
    useConversationStore.setState({
      status: "running",
      runStartedAt: Date.now(),
      usage: { input: 3_500_000, output: 5_300 },
    });
    const h = await render(<RunStatus />);
    expect(band(h)).toContain("3.5M in · 5.3k out");
    expect(band(h)).not.toContain("tokens");
    await unmount(h);
  });
});

describe("the ? help gesture", () => {
  const pressKey = (h: Harness, key: string) =>
    act(async () => {
      h.container
        .querySelector("textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });

  it("opens the sheet only on a pristine composer — with a draft, ? is a character", async () => {
    const h = await render(
      <>
        <ChatInput />
        <HelpDialog />
      </>,
    );
    await act(async () => useConversationStore.getState().setDraft("what does this page say"));
    await pressKey(h, "?");
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => useConversationStore.getState().setDraft(""));
    await pressKey(h, "?");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    // The command table is generated — one row per registered slash command.
    expect(dialog!.textContent).toContain("/compact");
    // And the gesture never became a draft character.
    expect(useConversationStore.getState().draft).toBe("");
    await unmount(h);
    setHelpOpen(false);
  });
});

describe("the finished band's go-to-tab action", () => {
  // The bare "Go to tab" button became the same chip the live band wears: it
  // NAMES the tab instead of only admitting one exists, and stays visible for
  // the whole settled band rather than reading as a one-shot action.
  const goToTab = (h: Harness) =>
    [...h.container.querySelectorAll("button")].find((b) => b.textContent === "Cart");

  it("names the run's last tab, and the click brings it forward", async () => {
    useConversationStore.setState({
      status: "idle",
      activeId: "c1",
      conversations: [
        {
          id: "c1",
          title: "t",
          createdAt: 0,
          updatedAt: 0,
          taskCount: 1,
          lastRun: { startedAt: 0, endedAt: 1000, input: 1, output: 1, ok: true },
          tabs: [{ url: "https://example.com/cart", title: "Cart", tabId: 42 }],
        },
      ],
    });
    const tabs = {
      update: vi.fn(async () => ({})),
      get: vi.fn(async () => ({ windowId: 7 })),
    };
    const windows = { update: vi.fn(async () => ({})) };
    (globalThis as Record<string, unknown>).chrome = {
      ...((globalThis as Record<string, unknown>).chrome ?? {}),
      tabs,
      windows,
    };
    const h = await render(<RunStatus />);
    const button = goToTab(h);
    expect(button).toBeDefined();

    await click(button!);
    // The user's own click pulls the window too — they asked to see the tab.
    expect(windows.update).toHaveBeenCalledWith(7, { focused: true });
    expect(tabs.update).toHaveBeenCalledWith(42, { active: true });
    await unmount(h);
  });

  it("no tab to go to, no offer", async () => {
    useConversationStore.setState({
      status: "idle",
      activeId: "c1",
      conversations: [
        {
          id: "c1",
          title: "t",
          createdAt: 0,
          updatedAt: 0,
          taskCount: 1,
          lastRun: { startedAt: 0, endedAt: 1000, input: 1, output: 1, ok: true },
        },
      ],
    });
    const h = await render(<RunStatus />);
    expect(goToTab(h)).toBeUndefined();
    await unmount(h);
  });
});

describe("live plan permissions", () => {
  it("updates the plan at once and sends the worker the new step permissions", async () => {
    const postMessage = vi.fn<(cmd: Command) => void>();
    vi.stubGlobal("chrome", {
      ...chrome,
      windows: { getCurrent: async () => ({ id: 1 }) },
      runtime: {
        ...chrome.runtime,
        connect: () => ({
          postMessage,
          disconnect() {},
          onMessage: { addListener() {} },
          onDisconnect: { addListener() {} },
        }),
      },
    });
    const started = Date.now();
    useConversationStore.setState({
      activeId: "perm-chat",
      activeRunId: "run-perm",
      status: "running",
      runStartedAt: started,
      planMsgId: "p1",
      messages: [
        {
          id: "p1",
          role: "plan",
          content: "",
          steps: ["Open the form", "Send the invoice"],
          current: 0,
          completed: [],
          confirm: [1],
          deferred: [1],
          timestamp: started + 1,
        },
      ],
    });
    useConversationStore.getState().setStepsAllowed([1], true);
    expect(useConversationStore.getState().messages[0]?.deferred).toBeUndefined();
    expect(postMessage).toHaveBeenCalledWith({
      type: "set_steps_allowed",
      runId: "run-perm",
      steps: [1],
      allowed: true,
    });
    useConversationStore.getState().setStepsAllowed([1], false);
    expect(useConversationStore.getState().messages[0]?.deferred).toEqual([1]);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: "set_steps_allowed",
      runId: "run-perm",
      steps: [1],
      allowed: false,
    });
  });
});
