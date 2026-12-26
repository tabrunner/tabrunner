import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireRun, getOwnerRun, listActiveRuns, releaseRun } from "@/modules/agent/active-runs";
import type { ActiveRun } from "@/modules/agent/active-runs";
import {
  cancelQueued,
  clearPendingQuestion,
  listQueue,
  markRunningTab,
  markPendingQuestion,
  submitRun,
  restorePendingQuestions,
} from "@/modules/agent/run-queue";
import type { StartRunOptions } from "@/modules/agent/start-run";
import type { Event } from "@/shared/protocol";
import type { ProviderConfig } from "@/modules/providers/types";
import type { DaemonMessage, ExtensionMessage, BridgeStatus } from "../protocol";
import { bridgeThread } from "../config";
import * as conversations from "@/modules/conversation/conversations";

const socket: {
  onMessage?: (message: DaemonMessage) => void;
  onOpen?: () => void;
  onDisconnect?: () => void;
} = {};
const sent: ExtensionMessage[] = [];
const runs = new Map<string, { opts: StartRunOptions; run: ActiveRun; finish: () => void }>();
const claims = new Map<number, string>();
const parkedChats = new Set<string>();
const removed: number[] = [];
const capture = vi.fn((tabId: number) => Promise.resolve(`data:image/jpeg;base64,${tabId}`));
const executeTool = vi.fn((..._args: unknown[]) =>
  Promise.resolve({ ok: true, data: { pageContent: "button" } }),
);
const appended = vi.fn((..._args: unknown[]) => Promise.resolve());
const applyTranscript = vi.fn();
let nextTab = 20;
let activeProvider: ProviderConfig | null = null;

vi.mock("../ws-client", () => ({
  BridgeSocket: class {
    constructor(
      onMessage: (message: DaemonMessage) => void,
      onOpen: () => void,
      onDisconnect: () => void,
    ) {
      Object.assign(socket, { onMessage, onOpen, onDisconnect });
    }
    start(): void {}
    send(message: ExtensionMessage): void {
      sent.push(message);
    }
  },
}));
vi.mock("@/modules/agent/start-run", () => ({
  startAgentRun: (opts: StartRunOptions) => {
    const acquired = acquireRun(opts.conversationId, opts.owner, opts.ownerId, opts.runId);
    if (!acquired.ok) return Promise.resolve({ ok: false, active: acquired.active });
    const run = acquired.run;
    if (opts.answerQuestion) clearPendingQuestion(opts.conversationId);
    const onAskUser: StartRunOptions["onAskUser"] = (question, choices) => {
      parkedChats.add(opts.conversationId);
      markPendingQuestion(opts.conversationId, question, choices);
      opts.onAskUser?.(question, choices);
    };
    return new Promise<{ ok: true }>((resolve) => {
      runs.set(run.id, {
        opts: { ...opts, onAskUser },
        run,
        finish: () => {
          releaseRun(run);
          runs.delete(run.id);
          resolve({ ok: true });
        },
      });
    });
  },
}));
vi.mock("@/modules/conversation", () => ({
  appendMessageTo: (...args: unknown[]) => appended(...args),
  openAgentConversation: () => Promise.resolve(),
  getThreadTabsFor: () => Promise.resolve({ tabs: [] }),
  recordDrivenTabFor: () => Promise.resolve(),
}));
vi.mock("@/modules/conversation/transcript", () => ({
  TranscriptWriter: class {
    constructor(readonly conversationId: string) {}
    apply(event: Event): void {
      applyTranscript(this.conversationId, event);
    }
  },
}));
vi.mock("@/modules/browser", async () => ({
  OpenedTabs: (await import("@/modules/browser/opened-tabs")).OpenedTabs,
  createDriver: () => ({}),
  claimTab: (owner: string, tabId: number) => {
    if (claims.has(tabId) && claims.get(tabId) !== owner) throw new Error("tab in use");
    claims.set(tabId, owner);
  },
  tabOwner: (tabId: number) => claims.get(tabId) ?? null,
  isAttached: (tabId: number) => claims.has(tabId),
  releaseBrowserOwner: (owner: string) => {
    for (const [tabId, holder] of claims) if (holder === owner) claims.delete(tabId);
    return Promise.resolve();
  },
  showAgentIndicator: () => Promise.resolve(),
  hideAgentIndicator: () => Promise.resolve(),
  isRestrictedUrl: () => false,
  waitForLoad: () => Promise.resolve(),
  screenshot: (tabId: number) => capture(tabId),
}));
vi.mock("@/modules/agent/tools", () => ({
  executeTool: (...args: unknown[]) => executeTool(...args),
  formatSuccessSummary: () => "did the thing",
  formatDetail: () => undefined,
}));
vi.mock("@/modules/providers", () => ({
  getActiveProvider: () => Promise.resolve(activeProvider),
}));

const { Bridge } = await import("../bridge");

function request(
  clientId: string,
  requestId: string,
  method: string,
  params: Record<string, unknown> = {},
  runId?: string,
): void {
  socket.onMessage?.({
    type: "request",
    clientId,
    requestId,
    method,
    params,
    ...(runId ? { runId } : {}),
  });
}

async function response(requestId: string) {
  await vi.waitFor(() =>
    expect(
      sent.some((message) => message.type === "response" && message.requestId === requestId),
    ).toBe(true),
  );
  const message = sent.find(
    (message) => message.type === "response" && message.requestId === requestId,
  );
  if (!message || message.type !== "response") throw new Error("missing response");
  return message;
}

async function begin(clientId: string, requestId = `${clientId}-run`) {
  request(clientId, requestId, "run", { task: "read the page", agent: clientId });
  const answer = await response(requestId);
  expect(answer.ok).toBe(true);
  const result = answer.result as { runId: string; conversationId: string; queued?: number };
  return result;
}

function emit(runId: string, event: Event): void {
  runs.get(runId)?.opts.emit(event);
}

async function finish(runId: string): Promise<void> {
  emit(runId, { type: "done", summary: "done" });
  runs.get(runId)?.finish();
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  claims.clear();
  capture
    .mockReset()
    .mockImplementation((tabId: number) => Promise.resolve(`data:image/jpeg;base64,${tabId}`));
  applyTranscript.mockClear();
  appended.mockClear();
  executeTool.mockClear();
  nextTab = 20;
  removed.length = 0;
  activeProvider = null;
  Object.assign(chrome, {
    tabs: {
      query: () => Promise.resolve([{ id: 7, windowId: 1, url: "https://user.test/" }]),
      create: () => Promise.resolve({ id: nextTab++ }),
      get: (id: number) =>
        Promise.resolve({ id, windowId: 1, title: `Tab ${id}`, url: `https://${id}.test/` }),
      remove: (id: number) => {
        removed.push(id);
        return Promise.resolve();
      },
      onCreated: { addListener: () => {}, removeListener: () => {} },
      onActivated: { addListener: () => {}, removeListener: () => {} },
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  });
});

afterEach(async () => {
  for (const entry of listQueue()) cancelQueued(entry.id);
  for (const chat of parkedChats) clearPendingQuestion(chat);
  parkedChats.clear();
  for (const { finish: drain } of [...runs.values()]) drain();
  for (const run of listActiveRuns()) releaseRun(run);
  await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Bridge client ownership", () => {
  it("runs two clients concurrently with distinct threads, events and writers", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    expect(a.conversationId).not.toBe(b.conversationId);
    expect(listActiveRuns()).toHaveLength(2);
    expect(bridge.activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          clientId: "a",
          runId: a.runId,
          conversationId: a.conversationId,
        }),
        expect.objectContaining({
          clientId: "b",
          runId: b.runId,
          conversationId: b.conversationId,
        }),
      ]),
    );
    emit(a.runId, { type: "step", tool: "click", summary: "A clicked", ok: true });
    emit(b.runId, { type: "step", tool: "type", summary: "B typed", ok: true });
    expect(sent).toContainEqual({
      type: "event",
      clientId: "a",
      runId: a.runId,
      conversationId: a.conversationId,
      event: { type: "step", tool: "click", summary: "A clicked", ok: true },
    });
    expect(applyTranscript).toHaveBeenCalledWith(
      b.conversationId,
      expect.objectContaining({ summary: "B typed" }),
    );
    request("a", "a-status", "sync");
    expect((await response("a-status")).result).toMatchObject({
      steps: [{ summary: "A clicked" }],
    });
    await finish(a.runId);
    expect(bridge.activity).toEqual([expect.objectContaining({ clientId: "b" })]);
  });

  it("returns only the caller's queue and uses local positions", async () => {
    const bridge = new Bridge();
    bridge.start();
    await begin("a");
    await begin("b");
    await begin("b", "b-queued");
    const queued = await begin("a", "a-queued");
    expect(queued.queued).toBe(1);
    request("a", "a-queue", "sync");
    const status = (await response("a-queue")).result as BridgeStatus;
    expect(status.queue).toEqual([
      expect.objectContaining({
        runId: queued.runId,
        conversationId: queued.conversationId,
        position: 1,
      }),
    ]);
  });

  it("rejects cross-client and stale controls without stopping newer work", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    for (const method of ["stop", "steer", "answer", "newConversation", "compact", "screenshot"]) {
      request("a", method, method, { text: "change it" }, b.runId);
      expect((await response(method)).error?.code).toBe("stale-run");
    }
    expect(getOwnerRun("bridge", "b")?.controller.signal.aborted).toBe(false);
    request("a", "steer-own", "steer", { text: "look again" }, a.runId);
    expect((await response("steer-own")).ok).toBe(true);
    expect(getOwnerRun("bridge", "a")?.injectedQueue).toEqual([
      expect.objectContaining({ text: "look again" }),
    ]);
    expect(getOwnerRun("bridge", "b")?.injectedQueue).toEqual([]);
    await finish(a.runId);
    const next = await begin("a", "a-next");
    request("a", "stale-stop", "stop", {}, a.runId);
    expect((await response("stale-stop")).error?.code).toBe("stale-run");
    expect(getOwnerRun("bridge", "a")?.id).toBe(next.runId);
    expect(getOwnerRun("bridge", "a")?.controller.signal.aborted).toBe(false);
  });

  it("aborts without freeing the owner lane until cleanup, and cancels only one queued ID", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const q1 = await begin("a", "q1");
    const q2 = await begin("a", "q2");
    request("a", "cancel-one", "stop", {}, q1.runId);
    expect((await response("cancel-one")).ok).toBe(true);
    expect(listQueue().map((entry) => entry.id)).toEqual([q2.runId]);
    request("a", "stop-a", "stop", {}, a.runId);
    expect((await response("stop-a")).ok).toBe(true);
    expect(getOwnerRun("bridge", "a")?.id).toBe(a.runId);
    expect(getOwnerRun("bridge", "a")?.controller.signal.aborted).toBe(true);
    expect(runs.has(q2.runId)).toBe(false);
    await finish(a.runId);
    expect(runs.has(q2.runId)).toBe(true);
    expect(getOwnerRun("bridge", "a")?.id).toBe(q2.runId);
  });

  it("tells the run whether to leave its tabs open", async () => {
    new Bridge().start();
    const a = await begin("a");
    expect(runs.get(a.runId)?.opts.keepOpen).toBe(false);
    request("b", "b-keep", "run", { task: "open the report", keepOpen: true });
    const b = (await response("b-keep")).result as { runId: string };
    expect(runs.get(b.runId)?.opts.keepOpen).toBe(true);
    expect(runs.get(b.runId)?.opts.openedTabs).toBeDefined();
  });

  it("answers only the caller's current question once", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    emit(a.runId, { type: "driving", tabId: 21, windowId: 1, title: "Form" });
    markRunningTab(a.runId, 21, 1);
    const queued = await begin("a", "a-follow-up");
    expect(queued.queued).toBe(1);

    runs.get(a.runId)?.opts.onAskUser?.("Which account?", ["Work", "Home"]);
    runs.get(b.runId)?.opts.onAskUser?.("Send it?");
    request("b", "wrong-answer", "answer", { text: "Work" }, a.runId);
    expect((await response("wrong-answer")).error?.code).toBe("stale-run");
    request("a", "answer-a", "answer", { text: "Work" }, a.runId);
    expect((await response("answer-a")).ok).toBe(true);
    request("a", "answer-again", "answer", { text: "Home" }, a.runId);
    expect((await response("answer-again")).error?.code).toBe("no-question");
    expect(listQueue()).toHaveLength(2);
    await finish(a.runId);
    expect(runs.has(queued.runId)).toBe(false);
    expect([...runs.values()].find(({ opts }) => opts.task === "Work")?.opts).toMatchObject({
      tabId: 21,
      answerQuestion: true,
    });
    request("b", "b-status", "sync");
    expect((await response("b-status")).result).toMatchObject({
      state: "question",
      question: "Send it?",
    });
  });

  it("rejects a second answer when the panel already claimed the question", async () => {
    new Bridge().start();
    const a = await begin("a");
    markRunningTab(a.runId, 70, 1);
    runs.get(a.runId)?.opts.onAskUser?.("Which account?");
    const launch = vi.fn(() => {
      clearPendingQuestion(a.conversationId);
    });
    expect(
      submitRun({
        id: "panel-reply",
        owner: "panel",
        ownerId: "panel",
        conversationId: a.conversationId,
        task: "Work account",
        questionRunId: a.runId,
        launch,
      }),
    ).toMatchObject({ queued: 1 });
    request("a", "second-answer", "answer", { text: "Other account" }, a.runId);
    expect((await response("second-answer")).error?.code).toBe("no-question");
    await finish(a.runId);
    expect(launch).toHaveBeenCalledOnce();
    request("a", "panel-answered", "sync");
    expect((await response("panel-answered")).result).toMatchObject({
      state: "done",
      question: null,
    });
  });

  it("does not retarget a queued task when the active tab changes", async () => {
    new Bridge().start();
    const running = await begin("a");
    const query = vi.spyOn(chrome.tabs, "query");
    request("a", "current-at-submit", "run", { task: "Read current", background: false });
    const queued = (await response("current-at-submit")).result as {
      runId: string;
      queued?: number;
    };
    expect(queued.queued).toBe(1);
    expect(query).toHaveBeenCalledExactlyOnceWith({ active: true, currentWindow: true });
    query.mockClear();
    await finish(running.runId);
    expect(query).not.toHaveBeenCalled();
    expect(runs.get(queued.runId)?.opts.tabId).toBe(7);
  });

  it("lists and adopts an existing tab without opening a scratch tab", async () => {
    new Bridge().start();
    request("a", "open-tabs", "browserTabs", { query: "user.test" });
    expect((await response("open-tabs")).result).toMatchObject({ data: { tabs: [{ id: 7 }] } });
    request("a", "use-existing", "browserStart", { goal: "Read existing", tabId: 7 });
    const started = await response("use-existing");
    expect(started.ok).toBe(true);
    expect(claims.has(7)).toBe(true);
    expect(nextTab).toBe(20);
    const { runId } = started.result as { runId: string };
    request("a", "end-existing", "browserEnd", {}, runId);
    expect((await response("end-existing")).ok).toBe(true);
    request("a", "use-new", "browserStart", { goal: "Read new", newTab: true });
    expect((await response("use-new")).ok).toBe(true);
    expect(claims.has(20)).toBe(true);
  });

  it("requires the current confirmation and continues the same run after a reply", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const pending = runs.get(a.runId)?.opts.onActionApproval?.({
      steps: ["Send the message"],
      current: 0,
      reapproval: false,
      action: "Send the message",
    });
    request("a", "status-confirmation", "sync");
    const status = (await response("status-confirmation")).result as BridgeStatus;
    expect(status).toMatchObject({ state: "question", runId: a.runId });
    request(
      "a",
      "wrong-confirmation",
      "answer",
      { confirmationId: "stale", approve: true },
      a.runId,
    );
    expect((await response("wrong-confirmation")).error?.code).toBe("confirmation-required");
    request(
      "a",
      "accept-confirmation",
      "answer",
      { confirmationId: status.confirmationId, approve: true },
      a.runId,
    );
    expect((await response("accept-confirmation")).result).toEqual({ resumed: true });
    await expect(pending).resolves.toEqual({ approved: true });
    expect(getOwnerRun("bridge", "a")?.id).toBe(a.runId);
  });

  it("restores a pending question on reconnect and resumes its saved tab", async () => {
    const first = new Bridge();
    first.start();
    const a = await begin("a");
    await finish(a.runId);
    const { promise, resolve } = Promise.withResolvers<void>();
    new Bridge(undefined, promise).start();
    request("a", "status-reconnected", "sync");
    await vi.advanceTimersByTimeAsync(0);
    expect(
      sent.some(
        (message) => message.type === "response" && message.requestId === "status-reconnected",
      ),
    ).toBe(false);
    parkedChats.add(a.conversationId);
    restorePendingQuestions([
      { conversationId: a.conversationId, runId: a.runId, tabId: 70, question: "Which name?" },
    ]);
    resolve();
    expect((await response("status-reconnected")).result).toMatchObject({
      state: "question",
      runId: a.runId,
    });
    request("a", "answer-reconnected", "answer", { text: "Work" }, a.runId);
    expect((await response("answer-reconnected")).ok).toBe(true);
    expect(getOwnerRun("bridge", "a")?.conversationId).toBe(a.conversationId);
    expect([...runs.values()].find(({ opts }) => opts.task === "Work")?.opts.tabId).toBe(70);
  });

  it("resets only its own stored thread and resumes it across worker restarts", async () => {
    const first = new Bridge();
    first.start();
    const a = await begin("a");
    const b = await begin("b");
    await finish(a.runId);
    await finish(b.runId);
    const restarted = new Bridge();
    restarted.start();
    const resumed = await begin("a", "a-resume");
    expect(resumed.conversationId).toBe(a.conversationId);
    await finish(resumed.runId);
    request("a", "reset", "newConversation", {}, resumed.runId);
    expect((await response("reset")).ok).toBe(true);
    expect(await bridgeThread("b").get()).toBe(b.conversationId);
    expect((await begin("a", "a-reset")).conversationId).not.toBe(a.conversationId);
  });
});

describe("Bridge direct sessions and screenshots", () => {
  it("serializes a direct start/end and refuses delegated work in the same client", async () => {
    const bridge = new Bridge();
    bridge.start();
    request("a", "start", "browserStart", { goal: "read the form", agent: "Editor" });
    const started = await response("start");
    expect(started.ok).toBe(true);
    const direct = started.result as { runId: string; conversationId: string };
    request("a", "run-during-direct", "run", { task: "read elsewhere" });
    expect((await response("run-during-direct")).error?.code).toBe("already-running");
    const b = await begin("b");
    request("b", "wrong-end", "browserEnd", {}, direct.runId);
    expect((await response("wrong-end")).error?.code).toBe("stale-run");
    request("a", "end", "browserEnd", {}, direct.runId);
    expect((await response("end")).ok).toBe(true);
    expect(getOwnerRun("bridge", "b")?.id).toBe(b.runId);
    const resumed = await begin("a", "delegate-after-direct");
    expect(resumed.conversationId).toBe(direct.conversationId);
  });

  it("preserves a closed-tab tool result and frees only that client for another run", async () => {
    const bridge = new Bridge();
    bridge.start();
    request("a", "start", "browserStart", { goal: "read the form", agent: "Editor" });
    const direct = (await response("start")).result as { runId: string; conversationId: string };
    const b = await begin("b");
    vi.spyOn(chrome.tabs, "get").mockRejectedValue(new Error("No tab with id: 20."));
    executeTool.mockResolvedValueOnce({ ok: false, data: { pageContent: "tab closed" } });
    request("a", "closed-tab-action", "browserAct", { tool: "snapshot" }, direct.runId);
    expect(await response("closed-tab-action")).toMatchObject({
      ok: true,
      result: { ok: false, data: { pageContent: "tab closed" } },
    });
    expect(getOwnerRun("bridge", "a")).toBeNull();
    expect(claims.has(20)).toBe(false);
    expect(getOwnerRun("bridge", "b")?.id).toBe(b.runId);
    expect(getOwnerRun("bridge", "b")?.controller.signal.aborted).toBe(false);
    const resumed = await begin("a", "delegate-after-closed-tab");
    expect(resumed.conversationId).toBe(direct.conversationId);
  });

  async function drive(clientId: string) {
    request(clientId, `${clientId}-start`, "browserStart", { goal: "g", url: "https://a.test/" });
    return (await response(`${clientId}-start`)).result as { runId: string };
  }

  it("closes its tab on browser_end, and leaves it open when asked", async () => {
    new Bridge().start();
    const a = await drive("a");
    request("a", "a-end", "browserEnd", {}, a.runId);
    expect((await response("a-end")).result).toEqual({ ok: true, closedTabs: 1 });
    expect(removed).toEqual([20]);

    const b = await drive("b");
    request("b", "b-end", "browserEnd", { keepOpen: true }, b.runId);
    expect((await response("b-end")).result).toEqual({ ok: true, closedTabs: 0 });
    request("b", "b-close", "closeClient");
    await response("b-close");
    expect(removed).toEqual([20]);
  });

  it("leaves an idle session's tab open until browser_end or the client closes", async () => {
    new Bridge().start();
    const a = await drive("a");
    await drive("b");
    for (let i = 0; i < 11; i++) {
      socket.onMessage?.({ type: "ping", clientIds: ["a", "b"] });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(getOwnerRun("bridge", "a")).toBeNull();
    expect(removed).toEqual([]);
    request("a", "late-end", "browserEnd", {}, a.runId);
    expect((await response("late-end")).result).toEqual({ ok: true, closedTabs: 1 });
    request("b", "b-close", "closeClient");
    await response("b-close");
    expect(removed).toEqual([20, 21]);
  });

  it("does not close the page the user stopped", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await drive("a");
    bridge.stopFromPanel(a.runId);
    await vi.advanceTimersByTimeAsync(0);
    request("a", "end-after-stop", "browserEnd", {}, a.runId);
    expect((await response("end-after-stop")).error?.code).toBe("stale-run");
    expect(removed).toEqual([]);
  });

  it("does not hide unrelated Chrome metadata errors", async () => {
    const bridge = new Bridge();
    bridge.start();
    request("a", "start", "browserStart", { goal: "read the form", agent: "Editor" });
    const direct = (await response("start")).result as { runId: string };
    vi.spyOn(chrome.tabs, "get").mockRejectedValueOnce(new Error("Chrome connection failed"));
    request("a", "chrome-error", "browserAct", { tool: "snapshot" }, direct.runId);
    expect((await response("chrome-error")).error?.message).toBe("Chrome connection failed");
    expect(getOwnerRun("bridge", "a")?.id).toBe(direct.runId);
  });

  it("registers bounded external reads on their run and rejects reads once cleanup closes admission", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const run = getOwnerRun("bridge", "a");
    if (!run) throw new Error("missing run");
    claims.set(31, a.runId);
    emit(a.runId, { type: "driving", tabId: 31, windowId: 1, title: "A" });
    capture.mockImplementationOnce(() => new Promise<string>(() => {}));
    request("a", "slow-shot", "screenshot", {}, a.runId);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.pendingReads.size).toBe(1);
    await vi.advanceTimersByTimeAsync(5_001);
    expect((await response("slow-shot")).error?.code).toBe("capture-failed");
    expect(run.pendingReads.size).toBe(0);
    run.readsClosed = true;
    request("a", "closed-shot", "screenshot", {}, a.runId);
    expect((await response("closed-shot")).error?.code).toBe("stale-run");
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("holds a direct session's browser claim while a panel stop drains its external screenshot", async () => {
    const bridge = new Bridge();
    bridge.start();
    request("a", "start", "browserStart", { goal: "read the form", agent: "Editor" });
    const result = (await response("start")).result as { runId: string };
    const run = getOwnerRun("bridge", "a");
    if (!run) throw new Error("missing direct session");
    let resolveCapture!: (data: string) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    request("a", "direct-shot", "screenshot", {}, result.runId);
    await vi.advanceTimersByTimeAsync(0);
    expect(run.pendingReads.size).toBe(1);
    bridge.stopFromPanel(run.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(getOwnerRun("bridge", "a")).toBe(run);
    expect(claims.get(20)).toBe(run.id);
    expect(run.readsClosed).toBe(true);
    resolveCapture("data:image/jpeg;base64,AA==");
    await response("direct-shot");
    await vi.advanceTimersByTimeAsync(0);
    expect(getOwnerRun("bridge", "a")).toBeNull();
    expect(claims.has(20)).toBe(false);
  });

  it("captures only its own claimed and attached tab with no visible-page fallback", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    claims.set(31, a.runId);
    claims.set(32, b.runId);
    emit(a.runId, { type: "driving", tabId: 31, windowId: 1, title: "A" });
    emit(b.runId, { type: "driving", tabId: 32, windowId: 1, title: "B" });
    request("a", "shot-a", "screenshot", {}, a.runId);
    expect((await response("shot-a")).result).toMatchObject({ tabId: 31, driven: true });
    expect(capture).toHaveBeenCalledExactlyOnceWith(31);
    claims.delete(31);
    request("a", "shot-missing", "screenshot", {}, a.runId);
    expect((await response("shot-missing")).ok).toBe(false);
    expect(capture).toHaveBeenCalledTimes(1);
  });
});

describe("Bridge broker leases", () => {
  it("keeps a transient reconnect alive and resyncs each caller independently", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    await vi.advanceTimersByTimeAsync(40_000);
    socket.onDisconnect?.();
    await vi.advanceTimersByTimeAsync(30_000);
    socket.onOpen?.();
    socket.onMessage?.({ type: "ping", clientIds: ["a", "b"] });
    request("a", "a-sync", "sync");
    request("b", "b-sync", "sync");
    expect((await response("a-sync")).result as BridgeStatus).toMatchObject({ runId: a.runId });
    expect((await response("b-sync")).result as BridgeStatus).toMatchObject({ runId: b.runId });
    expect(runs.size).toBe(2);
    expect(listActiveRuns().every((run) => !run.controller.signal.aborted)).toBe(true);
  });

  it("recovers the same client after its owner lease expires without replaying work", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    const queued = await begin("a", "a-before-outage");
    socket.onDisconnect?.();
    await vi.advanceTimersByTimeAsync(40_000);
    socket.onMessage?.({ type: "ping", clientIds: ["b"] });
    await vi.advanceTimersByTimeAsync(20_001);
    expect(getOwnerRun("bridge", "a")?.controller.signal.aborted).toBe(true);
    expect(getOwnerRun("bridge", "b")?.controller.signal.aborted).toBe(false);
    expect(listQueue().some((entry) => entry.id === queued.runId)).toBe(false);
    await finish(a.runId);
    socket.onOpen?.();
    socket.onMessage?.({ type: "ping", clientIds: ["a", "b"] });
    request("a", "a-after-expiry", "sync");
    expect(await response("a-after-expiry")).toMatchObject({
      ok: true,
      result: { runId: null, conversationId: a.conversationId, queue: [] },
    });
    expect(getOwnerRun("bridge", "a")).toBeNull();
    const resumed = await begin("a", "a-new-task");
    expect(resumed.conversationId).toBe(a.conversationId);
    expect(resumed.runId).not.toBe(a.runId);
    expect(runs.has(queued.runId)).toBe(false);
    request("a", "a-old-control", "stop", {}, a.runId);
    expect((await response("a-old-control")).error?.code).toBe("stale-run");
    expect(getOwnerRun("bridge", "a")?.id).toBe(resumed.runId);
    expect(getOwnerRun("bridge", "b")?.id).toBe(b.runId);
    expect(getOwnerRun("bridge", "b")?.controller.signal.aborted).toBe(false);
  });

  it("rejects new work while an expired owner is still draining", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    socket.onDisconnect?.();
    await vi.advanceTimersByTimeAsync(60_001);
    socket.onOpen?.();
    socket.onMessage?.({ type: "ping", clientIds: ["a"] });
    for (const method of ["sync", "providerInfo", "run", "browserStart"]) {
      request("a", `during-drain-${method}`, method, { task: "not yet", goal: "not yet" });
      expect((await response(`during-drain-${method}`)).error?.code).toBe("client-recovering");
    }
    expect(getOwnerRun("bridge", "a")?.id).toBe(a.runId);
    expect(runs.size).toBe(1);
    await finish(a.runId);
    request("a", "drained-sync", "sync");
    expect((await response("drained-sync")).ok).toBe(true);
    request("a", "drained-direct", "browserStart", { goal: "inspect after cleanup" });
    expect((await response("drained-direct")).ok).toBe(true);
    request("a", "close-recovered", "closeClient");
    expect((await response("close-recovered")).ok).toBe(true);
  });

  it("waits for the active task even if saving a queued cancellation fails", async () => {
    new Bridge().start();
    const a = await begin("a");
    const queued = await begin("a", "queued-before-close");
    const save = vi
      .spyOn(conversations, "cancelQueuedTask")
      .mockImplementationOnce(async (entry) => {
        cancelQueued(entry.id);
        throw new Error("storage write failed");
      });
    try {
      request("a", "close-after-storage-failure", "closeClient");
      await vi.advanceTimersByTimeAsync(0);
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: queued.runId }));
      expect(
        sent.some(
          (event) => event.type === "response" && event.requestId === "close-after-storage-failure",
        ),
      ).toBe(false);
      expect(getOwnerRun("bridge", "a")?.id).toBe(a.runId);
      await finish(a.runId);
      expect((await response("close-after-storage-failure")).ok).toBe(true);
    } finally {
      save.mockRestore();
    }
  });

  it("expires only missing bridge owners and sends close receipt after their drain", async () => {
    const bridge = new Bridge();
    bridge.start();
    const a = await begin("a");
    const b = await begin("b");
    const queued = await begin("a", "a-queued");
    const panel = acquireRun("panel-chat", "panel", "panel");
    const schedule = acquireRun("schedule-chat", "schedule", "schedule");
    expect(panel.ok && schedule.ok).toBe(true);
    await vi.advanceTimersByTimeAsync(40_000);
    socket.onMessage?.({ type: "ping", clientIds: ["b"] });
    await vi.advanceTimersByTimeAsync(20_001);
    expect(getOwnerRun("bridge", "a")?.controller.signal.aborted).toBe(true);
    expect(getOwnerRun("bridge", "b")?.controller.signal.aborted).toBe(false);
    expect(getOwnerRun("panel", "panel")?.controller.signal.aborted).toBe(false);
    expect(getOwnerRun("schedule", "schedule")?.controller.signal.aborted).toBe(false);
    expect(listQueue().some((entry) => entry.id === queued.runId)).toBe(false);
    request("a", "close-a", "closeClient");
    await vi.advanceTimersByTimeAsync(0);
    expect(
      sent.some((message) => message.type === "response" && message.requestId === "close-a"),
    ).toBe(false);
    await finish(a.runId);
    expect((await response("close-a")).result).toEqual({ ok: true });
    socket.onOpen?.();
    socket.onMessage?.({ type: "ping", clientIds: ["a", "b"] });
    request("a", "retired-sync", "sync");
    expect((await response("retired-sync")).error?.code).toBe("client-closing");
    request("a", "late-run", "run", { task: "must not restart" });
    expect((await response("late-run")).error?.code).toBe("client-closing");
    expect(getOwnerRun("bridge", "a")).toBeNull();
    expect(getOwnerRun("bridge", "b")?.id).toBe(b.runId);
  });
});

describe("Bridge provider readiness", () => {
  it("reports a signed-in subscription under the current provider name", async () => {
    activeProvider = {
      id: "claude",
      name: "Anthropic",
      shape: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "",
      auth: { accessToken: "at", refreshToken: "rt", expiresAt: 0 },
      createdAt: 0,
    };
    new Bridge().start();
    request("a", "provider", "providerInfo");
    expect((await response("provider")).result).toEqual({
      name: "Claude (Subscription)",
      ready: true,
      auth: "subscription",
      model: null,
    });
  });

  it("reports a provider without a key as not ready", async () => {
    activeProvider = {
      id: "openai",
      name: "OpenAI (API)",
      shape: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-5",
      createdAt: 0,
    };
    new Bridge().start();
    request("a", "provider", "providerInfo");
    expect((await response("provider")).result).toEqual({
      name: "OpenAI (API key)",
      ready: false,
      auth: "key",
      model: "gpt-5",
    });
  });

  it("reports missing configuration without failing the request", async () => {
    new Bridge().start();
    request("a", "provider", "providerInfo");
    expect((await response("provider")).result).toEqual({
      name: null,
      ready: false,
      auth: null,
      model: null,
    });
  });
});
