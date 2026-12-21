import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Command, PanelMessage } from "@/shared/protocol";
import { PORT_NAME } from "@/shared/protocol";
import { fireStorageWatch } from "@/test-setup";
import { runBoardItem } from "@/modules/agent/run-queue";
import type { RunBoard } from "@/modules/agent/run-queue";
import { setActiveConversation } from "../conversations";
import { useConversationStore } from "../ui/store";

/**
 * A run's events now go to EVERY open panel, not just the one that dispatched
 * it — the side panel is per-window, and a second window on the same thread used
 * to sit on the last run's token count with a plan card nobody could dismiss.
 *
 * Two rules make that safe, and both live above the event switch:
 *   - a stamped event belongs to one conversation, and a panel showing another
 *     one drops it;
 *   - a panel that did not dispatch the run adopts the stream, because while it
 *     reads idle the transcript refetch would fight the live rows it is drawing.
 *
 * Same fake-port seam as plan-stop.test.ts.
 */

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  onMessage: { addListener: (fn: (m: PanelMessage) => void) => void; removeListener: () => void };
  onDisconnect: { addListener: (fn: () => void) => void; removeListener: () => void };
  disconnect: () => void;
  name: string;
}

let port: { fake: FakePort; fireMessage: (m: PanelMessage) => void };

function makePort() {
  const message: Array<(m: PanelMessage) => void> = [];
  const fake: FakePort = {
    name: PORT_NAME,
    postMessage: vi.fn<(cmd: Command) => void>(),
    onMessage: { addListener: (fn) => message.push(fn), removeListener: () => {} },
    onDisconnect: { addListener: () => {}, removeListener: () => {} },
    disconnect: () => {},
  };
  return { fake, fireMessage: (m: PanelMessage) => message.forEach((fn) => fn(m)) };
}

/** The board as a watching panel sees it — someone else's run, already going. */
const boardRun = (conversationId: string, owner: "panel" | "schedule" = "panel"): RunBoard => ({
  running: [
    {
      id: `run-${conversationId}`,
      ownerId: `${owner}:${conversationId}`,
      conversationId,
      task: "Get those keys",
      owner,
      startedAt: 1000,
    },
  ],
  pendingQuestions: [],
  queue: [],
});

let panelWindowId: number;

beforeEach(async () => {
  panelWindowId = 1;
  port = makePort();
  (globalThis as Record<string, unknown>).chrome = {
    runtime: { connect: () => port.fake as unknown as chrome.runtime.Port },
    tabs: { query: async () => [] },
    windows: { getCurrent: async () => ({ id: panelWindowId }) },
  };
  useConversationStore.getState().disconnect();
  useConversationStore.setState({
    messages: [],
    activeId: "c1",
    activeRunId: null,
    bridgeActive: [],
    status: "idle",
    streamingText: "",
    reasoningText: "",
    usage: { input: 0, output: 0 },
    usageFromLiveRun: false,
    contextTokens: 0,
    runStartedAt: null,
    runEndedAt: null,
    lastRun: null,
    planApproval: null,
    planAnswerPending: false,
    planAnswerFailed: false,
    pendingSend: null,
    queued: [],
    queuedRun: null,
    draft: "",
    attachments: [],
    board: { running: [], pendingQuestions: [], queue: [] },
  });
  useConversationStore.getState().connect();
  // connect() seeds `board` and `activeId` from storage asynchronously; let
  // those land before a test stages the board it wants.
  await new Promise((r) => setTimeout(r, 0));
  useConversationStore.setState({ activeId: "c1" });
});

afterEach(() => useConversationStore.getState().disconnect());

describe("a stamped event reaches only the thread it names", () => {
  it("drops a run event for a conversation this panel is not showing", () => {
    useConversationStore.setState({ board: boardRun("c2") });
    port.fireMessage({ type: "token", text: "not for you", conversationId: "c2" });
    port.fireMessage({
      type: "plan_approval",
      requestId: "plan",
      steps: ["Open the console"],
      current: 0,
      reapproval: false,
      conversationId: "c2",
    });

    const s = useConversationStore.getState();
    expect(s.streamingText).toBe("");
    expect(s.planApproval).toBeNull();
    expect(s.status).toBe("idle");
  });

  it("applies an event stamped with the open conversation", () => {
    useConversationStore.setState({ board: boardRun("c1") });
    port.fireMessage({ type: "token", text: "on it", conversationId: "c1" });

    expect(useConversationStore.getState().streamingText).toBe("on it");
  });

  it("applies an unstamped reply — it was never broadcast", () => {
    const active = [
      {
        clientId: "client-editor",
        runId: "run-editor",
        conversationId: "c2",
        mode: "run" as const,
        client: "Editor",
      },
    ];
    port.fireMessage({ type: "run_active", active });

    expect(useConversationStore.getState().bridgeActive).toEqual(active);
  });
});

describe("run-targeted controls", () => {
  it("targets the live run instead of the next submission still queued in this chat", () => {
    useConversationStore.setState({
      status: "running",
      activeRunId: "queued-next",
      queued: [],
      queuedRun: { id: "queued-next", position: 1, task: "Check another invoice" },
      board: {
        running: [
          {
            id: "live-first",
            ownerId: "panel:c1",
            conversationId: "c1",
            owner: "panel",
            task: "Read this invoice",
            startedAt: 1000,
          },
        ],
        pendingQuestions: [],
        queue: [
          {
            id: "queued-next",
            ownerId: "panel:c1",
            conversationId: "c1",
            owner: "panel",
            task: "Check another invoice",
            enqueuedAt: 2000,
          },
        ],
      },
      planApproval: { requestId: "plan", steps: ["Read the total"], current: 0, reapproval: false },
    });
    const s = useConversationStore.getState();
    s.approvePlan();
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "plan_approval",
      requestId: "plan",
      runId: "live-first",
      approved: true,
      deferred: [],
    });
    s.queueMessage("read the tax too");
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "inject",
      runId: "live-first",
      id: expect.any(String),
      text: "read the tax too",
    });
    s.stop();
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({ type: "stop", runId: "live-first" });
    expect(port.fake.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ runId: "queued-next" }),
    );
  });

  it("targets this conversation when another run is first on the board", () => {
    useConversationStore.setState({
      board: {
        running: [...boardRun("c2").running, ...boardRun("c1").running],
        pendingQuestions: [],
        queue: [],
      },
      activeRunId: null,
      planApproval: { requestId: "plan", steps: ["Read this page"], current: 0, reapproval: false },
    });
    const s = useConversationStore.getState();
    s.queueMessage("read the total");
    const queued = useConversationStore.getState().queued[0];
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "inject",
      runId: "run-c1",
      id: queued?.id,
      text: "read the total",
    });
    s.unqueueMessage(queued!.id);
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "unqueue",
      runId: "run-c1",
      id: queued?.id,
    });
    s.approvePlan();
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "plan_approval",
      requestId: "plan",
      runId: "run-c1",
      approved: true,
      deferred: [],
    });
    useConversationStore.setState({
      elicitation: { requestId: "server-ask", message: "Allow export?", serverName: "acme" },
    });
    s.answerElicitation("decline");
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({
      type: "elicitation_result",
      runId: "run-c1",
      requestId: "server-ask",
      action: "decline",
    });
    s.stop();
    expect(port.fake.postMessage).toHaveBeenLastCalledWith({ type: "stop", runId: "run-c1" });
  });
});

describe("following the conversation another window opened", () => {
  it("lands on it and asks what is live there", async () => {
    useConversationStore.setState({
      messages: [{ id: "m", role: "user", content: "old", timestamp: 0 }],
    });
    port.fake.postMessage.mockClear();

    useConversationStore.getState().followActive("c9");

    const s = useConversationStore.getState();
    expect(s.activeId).toBe("c9");
    expect(s.messages).toEqual([]);
    await vi.waitFor(() =>
      expect(port.fake.postMessage).toHaveBeenCalledWith({
        type: "query_run",
        conversationId: "c9",
      }),
    );
  });

  it("asks nothing when the other window opened a chat that does not exist yet", () => {
    port.fake.postMessage.mockClear();

    useConversationStore.getState().followActive(null);

    expect(useConversationStore.getState().activeId).toBeNull();
    // An id-less query falls back to the shared slot, which the New Chat behind
    // this may not have cleared yet — the answer could arm the old thread's card.
    expect(port.fake.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "query_run" }),
    );
  });

  it("keeps the half-typed message in its own chat when another window changes the subject", () => {
    useConversationStore.setState({ draft: "check the invoice tot", collapseDisabled: true });

    useConversationStore.getState().followActive("c9");

    const s = useConversationStore.getState();
    expect(s.draft).toBe("");
    expect(s.collapseDisabled).toBe(false);
    s.followActive("c1");
    expect(useConversationStore.getState().draft).toBe("check the invoice tot");
    expect(useConversationStore.getState().collapseDisabled).toBe(true);
    // Everything a switch DOES reset still resets.
    expect(s.planApproval).toBeNull();
    expect(s.status).toBe("idle");
  });

  it("keeps an image paste and ignores a late run reply after switching to another chat", () => {
    const s = useConversationStore.getState();
    const image = { token: "[Image #1]", dataUrl: "data:image/png;base64,AA==" };
    s.openConversation("c9");
    s.addAttachments("c1", [image]); // The paste finished encoding after the click.
    port.fireMessage({ type: "run_queued", id: "wait", position: 1, conversationId: "c1" });
    expect(useConversationStore.getState()).toMatchObject({
      activeId: "c9",
      draft: "",
      attachments: [],
      queuedRun: null,
    });
    s.openConversation("c1");
    expect(useConversationStore.getState()).toMatchObject({
      draft: image.token,
      attachments: [image],
    });
  });

  it("stands aside while a send is in flight", async () => {
    useConversationStore.setState({ runMode: "background" });
    const send = useConversationStore.getState().sendTask("book the flights");
    // The slot moves mid-send — the message must still land where it was aimed.
    useConversationStore.getState().followActive("c9");
    expect(useConversationStore.getState().activeId).toBe("c1");
    await send;
  });
});

describe("adopting a run this panel did not dispatch", () => {
  it("goes live on the run's own clock, not on panel-open", () => {
    useConversationStore.setState({ board: boardRun("c1") });
    port.fireMessage({ type: "step_start", tool: "navigate", conversationId: "c1" });

    const s = useConversationStore.getState();
    expect(s.status).toBe("running");
    expect(s.runStartedAt).toBe(1000);
    // Nothing of ours dispatched it — so nothing here may claim it did.
    expect(s.lastRun).toBeNull();
  });

  it("drops the last run's numbers instead of dressing a new run in them", () => {
    useConversationStore.setState({
      board: boardRun("c1"),
      usage: { input: 40_000, output: 900 },
      contextTokens: 24_300,
    });
    port.fireMessage({ type: "step_start", tool: "navigate", conversationId: "c1" });

    const s = useConversationStore.getState();
    expect(s.usage).toEqual({ input: 0, output: 0 });
    expect(s.contextTokens).toBe(0);
  });

  it("leaves a schedule run alone — the transcript refetch is its only sync path", () => {
    useConversationStore.setState({ board: boardRun("c1", "schedule") });
    port.fireMessage({ type: "step_start", tool: "navigate", conversationId: "c1" });

    // Idle keeps the conversation-index watch pulling what the worker writes.
    // Adopting would switch that off and then wait for a `done` a schedule run
    // never sends to a panel.
    expect(useConversationStore.getState().status).toBe("idle");
  });

  it("takes the run's spend from one absolute usage event", () => {
    useConversationStore.setState({
      board: boardRun("c1"),
      // What the LAST run left behind.
      usage: { input: 40_000, output: 900 },
      contextTokens: 24_300,
    });
    // A panel that opened mid-run saw no deltas; query_run answers with totals.
    port.fireMessage({
      type: "usage",
      input: 12_000,
      output: 340,
      contextTokens: 8_100,
      conversationId: "c1",
    });

    const s = useConversationStore.getState();
    // Set, not added to what was already there.
    expect(s.usage).toEqual({ input: 12_000, output: 340 });
    // The window's occupancy is the last turn's input, not the running total.
    expect(s.contextTokens).toBe(8_100);
  });

  it("keeps the totals query_run delivered when the stream is then adopted", () => {
    // query_run's reply lands before the panel knows a run is live (it is
    // unstamped, so it never triggers the adoption itself) — the first stamped
    // event adopts, and the reset that protects against the LAST run's numbers
    // must not throw the JUST-delivered ones away.
    useConversationStore.setState({ board: boardRun("c1") });
    port.fireMessage({ type: "usage", input: 300_000, output: 4_000, contextTokens: 120_000 });
    expect(useConversationStore.getState().usage).toEqual({ input: 300_000, output: 4_000 });

    port.fireMessage({ type: "step_start", tool: "navigate", conversationId: "c1" });

    const s = useConversationStore.getState();
    expect(s.status).toBe("running");
    expect(s.usage).toEqual({ input: 300_000, output: 4_000 });
    expect(s.contextTokens).toBe(120_000);
  });

  it("drops the gate's card when another window answers it", () => {
    useConversationStore.setState({
      board: boardRun("c1"),
      status: "running",
      planApproval: {
        requestId: "plan",
        steps: ["Open the console", "Copy the key"],
        current: 0,
        reapproval: false,
      },
      planApproved: false,
    });
    // Approved in the other window — this panel posted nothing.
    port.fireMessage({
      type: "plan_answered",
      requestId: "plan",
      approved: true,
      conversationId: "c1",
    });

    const s = useConversationStore.getState();
    expect(s.planApproval).toBeNull();
    // The gate is behind the run here too, so the walk-away unlocks.
    expect(s.planApproved).toBe(true);
    expect(s.replanning).toBe(false);
  });

  it("says 'revising' for a revision and stays quiet for a plain rejection", () => {
    useConversationStore.setState({
      board: boardRun("c1"),
      status: "running",
      planApproval: { requestId: "plan", steps: ["a"], current: 0, reapproval: false },
    });
    port.fireMessage({
      type: "plan_answered",
      requestId: "plan",
      approved: false,
      conversationId: "c1",
    });
    // A bare rejection ends the run — promising a revised card would be a lie.
    expect(useConversationStore.getState().replanning).toBe(false);

    useConversationStore.setState({
      planApproval: { requestId: "plan", steps: ["a"], current: 0, reapproval: false },
    });
    port.fireMessage({
      type: "plan_answered",
      requestId: "plan",
      approved: false,
      feedback: "skip step b",
      conversationId: "c1",
    });
    const s = useConversationStore.getState();
    expect(s.replanning).toBe(true);
    expect(s.messages.at(-1)).toMatchObject({ role: "user", content: "skip step b" });
  });

  it("keeps a failed run failed when Stop's ack and a late done arrive", () => {
    // The board still lists a run whose cleanup is stuck; Stop broadcasts a
    // bare done immediately, and a later unwind may send another. Neither may
    // re-adopt the failed run or turn its error band into an idle one.
    useConversationStore.setState({
      board: boardRun("c1"),
      status: "running",
      activeRunId: "run-c1",
      runStartedAt: 1000,
    });
    port.fireMessage({
      type: "error",
      message: "Nenhuma etapa no navegador terminou em 8 minutos.",
      conversationId: "c1",
    });
    expect(useConversationStore.getState().status).toBe("error");

    useConversationStore.getState().stop();
    expect(useConversationStore.getState().status).toBe("error");
    port.fireMessage({ type: "done", conversationId: "c1" });

    const s = useConversationStore.getState();
    expect(s.status).toBe("error");
    expect(s.activeRunId).toBeNull();
    expect(s.messages.at(-1)?.role).toBe("error");
    // No stop marker: a failure's own bubble is its closing word.
    expect(s.messages.some((m) => m.role === "step")).toBe(false);
  });

  it("does not revive a settled panel on a straggler", () => {
    // The board is already clear — the run released its slot.
    port.fireMessage({
      type: "compacted",
      messages: 4,
      before: 900,
      after: 200,
      conversationId: "c1",
    });

    expect(useConversationStore.getState().status).toBe("idle");
  });
});

/**
 * The parked gate's ask rides the run board, so the card no longer depends on
 * the plan_approval broadcast landing in every panel. The board is the channel
 * that already tells every surface "Aguardando sua aprovação" — arming the card
 * from it closes the gap where one window showed the question and another
 * showed the waiting band with no way to answer it.
 */
describe("the parked gate's card, mirrored off the board", () => {
  const ask = {
    requestId: "plan",
    steps: ["Open the console", "Copy the key"],
    current: 0,
    reapproval: false,
  };
  const parkedBoard: RunBoard = {
    running: [
      {
        id: "run-c1",
        ownerId: "panel:c1",
        conversationId: "c1",
        task: "Get those keys",
        owner: "panel",
        startedAt: 1000,
        awaiting: true,
        approval: ask,
      },
    ],
    pendingQuestions: [],
    queue: [],
  };

  it("arms the card from the board alone — no plan_approval event required", async () => {
    useConversationStore.getState().disconnect();
    await setActiveConversation("c1");
    await runBoardItem.set(parkedBoard);
    useConversationStore.getState().connect();
    await new Promise((r) => setTimeout(r, 0));

    const s = useConversationStore.getState();
    expect(s.planApproval).toEqual(ask);
    expect(s.planApproved).toBe(false);
  });

  it("comes back clean on connect when the board no longer holds the ask", async () => {
    // A card this panel kept because the plan_answered broadcast never arrived.
    useConversationStore.setState({ planApproval: { ...ask } });
    useConversationStore.getState().disconnect();
    await setActiveConversation("c1");
    await runBoardItem.set({ running: [], pendingQuestions: [], queue: [] });
    useConversationStore.getState().connect();
    await new Promise((r) => setTimeout(r, 0));

    expect(useConversationStore.getState().planApproval).toBeNull();
  });

  it("arms it again on switching back to the parked thread", async () => {
    useConversationStore.setState({ board: parkedBoard, planApproval: null });

    useConversationStore.getState().followActive("c2");
    expect(useConversationStore.getState().planApproval).toBeNull();

    useConversationStore.getState().followActive("c1");
    expect(useConversationStore.getState().planApproval).toEqual(ask);
  });

  it("restores edits on reopen only in the window and request that made them", async () => {
    const reopen = async (windowId: number, board: RunBoard) => {
      useConversationStore.getState().disconnect();
      await runBoardItem.set(board);
      panelWindowId = windowId;
      port = makePort();
      useConversationStore.setState({ activeId: "c1", planApproval: null, draft: "" });
      useConversationStore.getState().connect();
      await new Promise((r) => setTimeout(r, 0));
    };
    fireStorageWatch("run-board-v2", parkedBoard);
    const s = useConversationStore.getState();
    s.setDraft("Use the work account");
    s.setPlanDeferred([1]);
    s.followActive("c2");
    expect(useConversationStore.getState().draft).toBe("");

    await reopen(2, parkedBoard);
    expect(useConversationStore.getState().draft).toBe("");
    expect(useConversationStore.getState().planApproval).toEqual(ask);
    await reopen(1, parkedBoard);
    expect(useConversationStore.getState()).toMatchObject({
      draft: "Use the work account",
      planApproval: { ...ask, deferred: [1] },
    });
    port.fireMessage({ type: "plan_approval", ...ask, conversationId: "c1" });
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([1]);

    const replacement = { ...ask, requestId: "next" };
    await reopen(1, {
      ...parkedBoard,
      running: parkedBoard.running.map((run) => ({ ...run, approval: replacement })),
    });
    expect(useConversationStore.getState().draft).toBe("");
    expect(useConversationStore.getState().planApproval).toEqual(replacement);
  });

  it("waits for the receipt even when the board takes down the card first", () => {
    fireStorageWatch("run-board-v2", parkedBoard);
    const s = useConversationStore.getState();
    s.setDraft("Skip the copy");
    s.revisePlan("Skip the copy");
    fireStorageWatch("run-board-v2", boardRun("c1"));
    expect(useConversationStore.getState()).toMatchObject({
      planApproval: ask,
      planAnswerPending: true,
      draft: "Skip the copy",
    });
    port.fireMessage({
      type: "plan_answered",
      requestId: ask.requestId,
      approved: false,
      feedback: "Skip the copy",
      conversationId: "c1",
    });
    expect(useConversationStore.getState()).toMatchObject({
      planApproval: null,
      planAnswerPending: false,
      draft: "",
    });
  });

  it("does not let a stale receipt or board copy replace a newer question", () => {
    fireStorageWatch("run-board-v2", parkedBoard);
    const next = {
      ...ask,
      requestId: "next",
      action: "Submit",
      actionOrigin: "https://mail.example",
    };
    port.fireMessage({ type: "plan_approval", ...next, conversationId: "c1" });
    port.fireMessage({
      type: "plan_answered",
      requestId: "plan",
      approved: false,
      feedback: "old",
      conversationId: "c1",
    });
    fireStorageWatch("run-board-v2", parkedBoard);
    expect(useConversationStore.getState().planApproval).toEqual(next);
    expect(useConversationStore.getState().messages).toEqual([]);
    port.fireMessage({
      type: "plan_answered",
      requestId: "next",
      approved: true,
      conversationId: "c1",
    });
    fireStorageWatch("run-board-v2", {
      ...parkedBoard,
      running: parkedBoard.running.map((run) => ({ ...run, approval: next })),
    });
    expect(useConversationStore.getState().planApproval).toBeNull();
  });

  it("arms a parked server question from the board alone — its twin", async () => {
    // The elicitation broadcast never had ANY reconnect path: a panel that
    // reopened onto a parked question showed nothing while the run hung. The
    // board is that path now, same as the plan card.
    const serverAsk = { requestId: "r1", message: "Allow export?", serverName: "acme" };
    useConversationStore.getState().disconnect();
    await setActiveConversation("c1");
    await runBoardItem.set({
      running: [
        {
          id: "run-c1",
          ownerId: "panel:c1",
          conversationId: "c1",
          task: "Get those keys",
          owner: "panel",
          startedAt: 1000,
          awaiting: true,
          elicitation: serverAsk,
        },
      ],
      pendingQuestions: [],
      queue: [],
    });
    useConversationStore.getState().connect();
    await new Promise((r) => setTimeout(r, 0));

    expect(useConversationStore.getState().elicitation).toEqual(serverAsk);

    // The answer takes the ask off the board; a panel that missed the
    // elicitation_done broadcast settles from storage alone.
    useConversationStore.getState().disconnect();
    await runBoardItem.set({
      running: [
        {
          id: "run-c1",
          ownerId: "panel:c1",
          conversationId: "c1",
          task: "Get those keys",
          owner: "panel",
          startedAt: 1000,
          awaiting: false,
        },
      ],
      pendingQuestions: [],
      queue: [],
    });
    useConversationStore.getState().connect();
    await new Promise((r) => setTimeout(r, 0));

    expect(useConversationStore.getState().elicitation).toBeNull();
  });

  it("delivers an answer posted with the port dead by reconnecting first", () => {
    // A board-armed card in a panel whose port died used to post into the
    // void: the card cleared locally while the run stayed parked forever.
    useConversationStore.getState().disconnect();
    useConversationStore.setState({ planApproval: { ...ask }, activeRunId: "run-c1" });

    useConversationStore.getState().approvePlan();

    expect(port.fake.postMessage).toHaveBeenCalledWith({
      type: "plan_approval",
      requestId: "plan",
      runId: "run-c1",
      approved: true,
      deferred: [],
    });
    // The reconnect fired its own fresh query_run on the way back up.
    expect(port.fake.postMessage).toHaveBeenCalledWith({ type: "query_run" });
  });
});
