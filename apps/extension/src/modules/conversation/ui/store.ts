import { create } from "zustand";
import { storage } from "wxt/utils/storage";
import { i18n } from "@/i18n";
import type {
  BridgeActive,
  Command,
  DrivingPayload,
  Event,
  PanelMessage,
  ElicitationAsk,
  PendingPlanApproval,
  QueuedSteerItem,
} from "@/shared/protocol";
import { PORT_NAME, validDeferredSteps } from "@/shared/protocol";
import type { Message, AgentStatus } from "../types";
import type { ConversationMeta } from "../conversations";
import { runBoardItem } from "@/modules/agent/run-queue";
import type { RunBoard } from "@/modules/agent/run-queue";
import {
  appendMessageFresh,
  appendMessageTo,
  recordEngine,
  deleteConversation,
  getActiveId,
  getMessages,
  listConversations,
  pruneTranscript,
  renameConversation,
  setActiveConversation,
  watchActiveConversation,
  watchConversations,
} from "../conversations";
import { assistantReply, planMessage } from "../transcript";
import { toolVerbKey } from "./tool-labels";
import { expandText, type PastedText } from "./paste-collapse";
import { isRestrictedUrl } from "@/modules/browser";
import { runModePref } from "@/lib/prefs";
import { createLogger } from "@/lib/logger";
import { engineOf, engineProvider } from "@/modules/providers/engine";
import { useProvidersStore } from "@/modules/providers/ui";
import type { ConversationEngine } from "@/modules/providers/types";
import type { RunMode } from "@/lib/prefs";

const log = createLogger("panel");

const noPlanAsk = { planApproval: null, planAnswerPending: false, planAnswerFailed: false };

// One live panel run, one private draft per window. Never store a yes or a site grant.
interface PlanDraft {
  requestId: string;
  draft: string;
  deferred?: number[];
}

const planDraftSlot = (windowId: number) =>
  storage.defineItem<PlanDraft | null>(`session:tabrunner:plan-draft:${windowId}`, {
    fallback: null,
  });

interface Attachment {
  token: string;
  dataUrl: string;
}

interface ComposerDraft {
  draft: string;
  pastedTexts: PastedText[];
  attachments: Attachment[];
  collapseDisabled: boolean;
  draftEngine: ConversationEngine | null;
}

const emptyDraft: ComposerDraft = {
  draft: "",
  pastedTexts: [],
  attachments: [],
  collapseDisabled: false,
  draftEngine: null,
};

export interface ConversationState extends ComposerDraft {
  messages: Message[];
  /** Keep the destination fixed until a submitted message has been saved. */
  sending: boolean;
  transcriptLoading: boolean;
  chatListOpen: boolean;
  setChatListOpen: (open: boolean) => void;
  /** Stored transcripts, most recently touched first — powers the history list */
  conversations: ConversationMeta[];
  /** Open conversation; null until the first message of a fresh one is stored */
  activeId: string | null;
  activeRunId: string | null;
  /**
   * The open conversation's first read has landed (or failed) — `messages` is
   * now the truth rather than the empty array every panel starts on. What holds
   * the boot cover up: an empty transcript and a not-yet-read one look
   * identical from here, and MessageList draws the "nothing here yet" hero for
   * both. Never flips back — a conversation SWITCH swaps a known transcript for
   * another, which is a different thing from a panel that has never read one.
   */
  hydrated: boolean;
  status: AgentStatus;
  streamingText: string;
  /** Model reasoning stream for the current run (display-only, flushed at the next step or turn end) */
  reasoningText: string;
  /** Epoch ms when the open reasoning segment began — powers its "for 3m 48s" clock */
  reasoningStartedAt: number | null;
  /** Cumulative token usage for the current/last run. `cost` is the running
   *  dollar estimate — absent until a call prices, absent forever when the
   *  model isn't in the pricing table (unknown is not free). */
  usage: { input: number; output: number; cost?: number };
  /** The held `usage` belongs to the run in flight — a `usage` event set it and
   *  no run end has cleared it. What lets adopting a stream tell "these are the
   *  last run's numbers, drop them" from "query_run just handed me this run's
   *  totals, keep them" — the two arrive in either order. */
  usageFromLiveRun: boolean;
  /** Epoch ms when the current run started (drives the elapsed display) */
  runStartedAt: number | null;
  /** Epoch ms when it finished — keeps the summary line up after the run ends */
  runEndedAt: number | null;
  /** The last run ended on a user halt — the settled band says "Stopped", never "Done". */
  runStopped: boolean;
  /** A plan revision was just sent and the revised plan has not arrived — the
   *  band names the gap ("Revising the plan…") instead of a generic verb, so a
   *  note that takes a minute to redraft never reads as unsent. */
  replanning: boolean;
  /** This panel's own last dispatch — labels the queued chip, and tells a
   *  dispatch-and-forget approval (panel auto-closes) from a hand-opened one. */
  lastRun: { task: string; images?: string[]; background?: boolean } | null;
  /** Where the next submitted task drives — background tab or this page. */
  runMode: RunMode;
  /** Id of the in-flight tool's live row (never persisted) */
  pendingStepId: string | null;
  /** Id of this run's plan card — updates rewrite it rather than stacking copies */
  planMsgId: string | null;
  /** The running task is documenting itself — the band shows REC while it is. */
  recording: boolean;
  /** A proposed plan parked on the user's answer — the run resumes on approve, ends on reject. */
  planApproval: PendingPlanApproval | null;
  planAnswerPending: boolean;
  planAnswerFailed: boolean;
  /** Check or uncheck a sensitive step in the live plan: allow it upfront or make it ask. */
  setStepsAllowed: (steps: number[], allowed: boolean) => void;
  setPlanDeferred: (indices: number[]) => void;
  /** A remote MCP server asking for input mid-tool-call — the plan card's twin. */
  elicitation: ElicitationAsk | null;
  /** This run's plan has the user's yes — the handover a dispatched background
   *  run auto-closes the panel on. */
  planApproved: boolean;
  /** Messages typed mid-run, waiting for the next tool boundary. */
  queued: QueuedSteerItem[];
  /** Queued text (with its images) waiting to auto-run once the current run fully unwinds (a stop redirect). */
  pendingSend: { text: string; images?: string[] } | null;
  /** The tab the current run is driving; null when idle. */
  drivingTab: DrivingPayload | null;
  /** An external client working in the browser (a bridge run or direct session) */
  bridgeActive: BridgeActive[];
  /** The ambient run state — what runs/queues anywhere, widget-fed. */
  board: RunBoard;
  /** This panel's own submission waiting in the serial queue. */
  queuedRun: { id: string; position: number; task: string } | null;
  /** When the compaction in flight started, null when none is — a second
   *  /compact while one runs is a no-op. The timestamp, not a flag: the live
   *  row counts the wait out loud, the way the run band does. */
  compactingSince: number | null;
  /** A slash command parked until this conversation goes quiet — the one class
   *  of command that cannot just fire, because it costs a model call and writes
   *  the transcript a live run is still writing. The composer card is its
   *  receipt; the drain fires it the moment nothing here is running. */
  deferred: { name: string; run: () => void } | null;
  /** The conversation's full token usage — everything its runs have spent,
   *  less what folds freed — straight from the worker's usage events. Always at
   *  least the run band's own total: the thread's number can never read
   *  smaller than one run's. */
  contextTokens: number;

  connect: () => void;
  disconnect: () => void;
  sendTask: (task: string, images?: string[], questionRunId?: string) => void;
  /** A local, display-only note (slash-command results) — rendered in the
   *  transcript, never persisted, never part of the model's history. */
  note: (content: string) => void;
  /** Summarize the conversation so far — /compact, and the context-error CTA.
   *  `resume` re-runs the failed task once the summary lands: the CTA's promise
   *  is "compact and carry on", one click. */
  compact: (opts?: { resume?: boolean }) => void;
  /** Take back the fold while it is still summarizing — Esc, and the live row's
   *  own control. The worker holds the abort handle; this only asks. */
  cancelCompact: () => void;
  /**
   * Land on a conversation somebody else opened — the shared slot moved. Same
   * switch as `openConversation` without the write that caused it.
   */
  followActive: (id: string | null) => void;
  /** Park a command until nothing is running here (see `deferred`). */
  deferCommand: (name: string, run: () => void) => void;
  /** Drop the parked command — the card's ×. */
  cancelDeferred: () => void;
  queueMessage: (text: string, images?: string[]) => void;
  unqueueMessage: (id: string) => void;
  cancelQueuedRun: () => void;
  /** ↑-arrow recall: the whole queue comes back to the composer as one draft. */
  recallQueued: () => void;
  /**
   * Point this conversation at a provider / model / effort. One patch at a
   * time, as the picker and the slash commands issue them: naming a provider
   * adopts that provider's own defaults, naming a model or effort refines the
   * pick in force.
   *
   * Writes through to the stored default as well, so "default" always means
   * your last deliberate pick — unless `thisChatOnly`, the ⌥ gesture, which
   * scopes it to this thread and leaves every future one alone.
   */
  setEngine: (patch: Partial<ConversationEngine>, thisChatOnly?: boolean) => void;
  setDraft: (text: string) => void;
  addAttachments: (id: string | null, attachments: Attachment[]) => void;
  setAttachments: (attachments: Attachment[]) => void;
  setRunMode: (target: RunMode) => void;
  /** Stash a collapsed paste's content behind its token. */
  addPastedText: (entry: PastedText) => void;
  /** Fresh draft after a send — the fold is fair game again. */
  clearPastedTexts: () => void;
  retry: () => void;
  stop: () => void;
  /** Answer a parked plan prompt — the loop resumes on approve, unwinds on reject. */
  /** `allowSite` also stops asking about the card's site for the rest of the task. */
  approvePlan: (allowSite?: boolean) => void;
  rejectPlan: () => void;
  /** Answer a parked elicitation — accept with the form's values, or decline. */
  answerElicitation: (action: "accept" | "decline", value?: Record<string, unknown>) => void;
  /** Send a parked plan back with changes — the model replans and asks again. */
  revisePlan: (feedback: string) => void;
  /** Start a fresh transcript — the current one stays in history */
  newConversation: () => void;
  openConversation: (id: string) => void;
  removeConversation: (id: string) => void;
  /** Names a conversation by hand — clearing it lets the next message re-derive one. */
  renameConversation: (id: string, title: string) => void;
}

/**
 * The engine pick in force for the thread the panel is showing: what that
 * conversation is pinned to, or — before its first message gives it an id —
 * what the picker chose while waiting. Undefined means nothing is pinned and
 * the stored default answers.
 *
 * A selector over stored values only: it must never build a fresh object, or
 * every consumer would re-render on every unrelated store change.
 */
export function pinOf(s: ConversationState): ConversationEngine | undefined {
  if (s.activeId === null) return s.draftEngine ?? undefined;
  return s.conversations.find((c) => c.id === s.activeId)?.engine;
}

/**
 * The board's record of a run live on the thread this panel is showing — the
 * run that is HERE without being ours to stream. `status` cannot answer this:
 * a panel that reopened onto its own background run reads idle, and so does
 * every panel showing a schedule's or the bridge's run, which broadcast to no
 * panel at all. Four surfaces asked it in the same breath (the walk-away, the
 * band, the composer, Esc-to-stop) and each kept its own copy of the question.
 *
 * A selector over stored values only: it hands back the board's own entry or
 * nothing — never a fresh object, which would re-render every consumer on
 * every unrelated store change.
 */
export function boardRunHere(s: ConversationState): RunBoard["running"][number] | undefined {
  return s.board.running.find((run) => run.conversationId === s.activeId);
}

export function boardQuestionHere(
  s: ConversationState,
): RunBoard["pendingQuestions"][number] | undefined {
  return s.board.pendingQuestions.find((question) => question.conversationId === s.activeId);
}

export function boardQueueHere(s: ConversationState): RunBoard["queue"][number] | undefined {
  return s.board.queue.find((run) => run.conversationId === s.activeId);
}

export function navigationBusy(s: ConversationState): boolean {
  return s.sending || s.pendingSend !== null || s.planAnswerPending;
}

export function bridgeRunHere(s: ConversationState): BridgeActive | undefined {
  return s.bridgeActive.find((run) => run.conversationId === s.activeId);
}

/** Is a run working on THIS conversation, including a reopened panel's run. */
export function runsHere(s: ConversationState): boolean {
  return s.status === "running" || boardRunHere(s) !== undefined;
}

/** The footer owns this one plan. A reopened panel may not have adopted its id yet. */
export function livePlan(state: ConversationState) {
  const started = state.status === "running" ? state.runStartedAt : boardRunHere(state)?.startedAt;
  if (started == null || bridgeRunHere(state)) return;
  return state.messages.findLast(
    (m) => m.role === "plan" && (m.id === state.planMsgId || m.timestamp >= started),
  );
}

let port: chrome.runtime.Port | null = null;
/** Distinguishes "panel closed on purpose" from the worker dropping the port. */
let intentionalDisconnect = false;
/** Panel → worker heartbeat: any port traffic resets the MV3 worker's idle timer,
 *  so long tool calls and slow reasoning streams can't kill it mid-run. */
let pingTimer: ReturnType<typeof setInterval> | null = null;
/** The scheduled re-attach after an unintentional port drop (a worker restart).
 *  Cleared by the attach it triggers, and by an intentional disconnect. */
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
/** Storage watch on the conversation index — background appends land here too. */
let unwatchConversations: (() => void) | null = null;
/** Storage watch on the run board — the widget's state, mirrored here. */
let unwatchBoard: (() => void) | null = null;
let unwatchActive: (() => void) | null = null;
/** The user flipped the run mode already — the stored read must not land on
 *  top of a choice made while it was still in flight. */
let runModeTouched = false;
/** Dispatch-and-forget's close handshake: the panel closes on the first event
 *  back (proof the command landed), with a fallback if none ever comes. */
let closeOnFirstEvent = false;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePanelClose(): void {
  closeOnFirstEvent = true;
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => window.close(), 1500);
}

function cancelPanelClose(): void {
  closeOnFirstEvent = false;
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function makeMsg(role: Message["role"], content: string, extra?: Partial<Message>): Message {
  return { id: crypto.randomUUID(), role, content, timestamp: Date.now(), ...extra };
}

/**
 * What Retry resends: the transcript's newest user message — the failed task
 * sits right above the error it ended in. Read from the transcript rather than
 * panel state, so a reopened panel still offers it (lastRun dies with the
 * close, and the "rate limit resets in 4 hours" retry happens after one).
 * Where it runs is answered fresh, exactly like an ordinary send — the user
 * message's own tab stamp is history, not a mode to restore. The one exception
 * is the run that died BECAUSE its page went away: there is no tab to work and
 * no answer to find, so the closed page comes back with the retry (`url`).
 */
export function retryTargetFrom(
  messages: Message[],
): { task: string; images?: string[]; url?: string } | null {
  const last = messages.findLast((m) => m.role === "user" && !m.cancelled);
  if (!last) return null;
  // A run its tab outlived cannot simply be re-sent: the page has to come back
  // first, or the retry adopts whatever the user is looking at now. The closed
  // page rides on the error that ended the run — newest wins, and only errors
  // since the user's own message count (an older one is settled history).
  const failedSince = messages.slice(messages.lastIndexOf(last) + 1);
  const url = failedSince.findLast((m) => m.role === "error" && m.tab?.url)?.tab?.url;
  return {
    task: last.content,
    ...(last.images?.length ? { images: last.images } : {}),
    ...(url ? { url } : {}),
  };
}

/**
 * Screenshots the panel is still holding. Storage strips them outright
 * (stripTransientImages) — the panel keeps a few so a just-finished step's
 * drill-down can show what the agent saw, but a base64 screenshot decodes to
 * megabytes of bitmap and a long run takes dozens. Past this the thumbnail
 * goes and the row keeps its summary, which is exactly what a reopened
 * conversation shows anyway.
 */
const MAX_PANEL_IMAGES = 6;

/**
 * The panel's own copy of the transcript, bounded the way storage already
 * bounds its own.
 *
 * Without this the live list grew without limit while a run worked — every
 * step, every thought, every screenshot — so a long run made the panel heavier
 * than the very same conversation reopened, which loads a pruned transcript and
 * no images at all. The prune is shared with storage so the two agree; the
 * screenshot sweep is the panel's alone, since storage keeps none.
 */
export function capMessages(list: Message[]): Message[] {
  const capped = pruneTranscript(list);
  let budget = MAX_PANEL_IMAGES;
  let stripped: Message[] | null = null;
  for (let i = capped.length - 1; i >= 0; i--) {
    const msg = capped[i];
    // A user's own attachment is the subject of their task and always stays —
    // the same rule the wire's image pruning follows.
    if (!msg?.images?.length || msg.role === "user") continue;
    if (budget > 0) {
      budget -= msg.images.length;
      continue;
    }
    stripped ??= [...capped];
    const withoutImages = { ...msg };
    delete withoutImages.images;
    stripped[i] = withoutImages;
  }
  return stripped ?? capped;
}

export const useConversationStore = create<ConversationState>((set, get) => {
  /**
   * Resolves with the message's conversation id once stored — awaited only
   * where ordering matters. Where the message lands is the conversation the
   * panel is SHOWING, never the shared active slot: between "New conversation"
   * (slot → null) and this write, a pill or notification click can re-point
   * that slot at another thread, and a read here would file the message under
   * it — the panel would adopt the id, keep rendering the live stream, and the
   * other thread's transcript would materialize at run end.
   */
  const pushMsg = (msg: Message): Promise<string> => {
    set({ messages: capMessages([...get().messages, msg]) });
    // A fresh conversation is created by the first append — adopt its id.
    const activeId = get().activeId;
    const write = activeId === null ? appendMessageFresh(msg) : appendMessageTo(activeId, msg);
    return write.then((id) => {
      if (get().activeId !== id) set({ activeId: id });
      // The thread now exists, so a pick that was waiting for it can land —
      // before the run that this same message is about to start reads it.
      const draftEngine = get().draftEngine;
      if (draftEngine) {
        set({ draftEngine: null });
        return recordEngine(id, draftEngine).then(() => id);
      }
      return id;
    });
  };

  /** Display-only append — run events persist through the shared writer. */
  const pushDisplay = (msg: Message): void => {
    set({ messages: capMessages([...get().messages, msg]) });
  };

  /** A compaction armed to re-run the failed task on success — the id of the
   *  user message it would resend, so a newer message disarms it. */
  let resumeAfterCompact: string | null = null;

  let draftSlot: Promise<ReturnType<typeof planDraftSlot> | undefined> | undefined;
  let settledPlanId: string | undefined;

  type ParkedDraft = ComposerDraft & Pick<ConversationState, "queued" | "deferred">;
  const savedDrafts = new Map<string | null, ParkedDraft>();
  const blankParkedDraft: ParkedDraft = { ...emptyDraft, queued: [], deferred: null };
  let conversationRead = 0;

  const savePlanDraft = () => {
    const { planApproval, draft, pastedTexts } = get();
    if (!planApproval) return;
    const saved: PlanDraft = {
      requestId: planApproval.requestId,
      draft: expandText(draft, pastedTexts),
      deferred: planApproval.deferred,
    };
    void draftSlot
      ?.then((slot) => slot?.setValue(saved))
      .catch(() => log.debug("plan draft not saved"));
  };

  const retirePlanAsk = () => {
    const ask = get().planApproval;
    if (!ask) return;
    settledPlanId = ask.requestId;
    void draftSlot
      ?.then((slot) => slot?.removeValue())
      .catch(() => log.debug("plan draft not removed"));
  };

  function armPlanAsk({ type: _type, ...ask }: PendingPlanApproval & { type?: "plan_approval" }) {
    // The port and board can arrive in either order. A replay must not reset
    // the local choices, unlock a second submit or revive an answered card.
    if (
      typeof ask.requestId !== "string" ||
      !ask.requestId ||
      settledPlanId === ask.requestId ||
      get().planApproval?.requestId === ask.requestId
    )
      return;
    cancelPanelClose();
    const replacing = get().planApproval !== null;
    if (replacing) retirePlanAsk();
    set({
      ...noPlanAsk,
      planApproval: ask,
      planApproved: false,
      replanning: false,
      ...(replacing ? { draft: "", pastedTexts: [], collapseDisabled: false } : {}),
    });
    void draftSlot
      ?.then(async (slot) => {
        const saved = await slot?.getValue();
        const s = get();
        if (saved?.requestId !== ask.requestId || s.planApproval !== ask || s.planAnswerPending)
          return;
        set({
          ...(!s.draft && typeof saved.draft === "string" ? { draft: saved.draft } : {}),
          ...(validDeferredSteps(saved.deferred, ask)
            ? { planApproval: { ...ask, deferred: saved.deferred } }
            : {}),
        });
      })
      .catch(() => log.debug("plan draft not restored"));
  }

  /** Transcript-independent state — reset whenever the panel switches transcripts. */
  const resetRun = () => ({
    activeRunId: null,
    streamingText: "",
    reasoningText: "",
    reasoningStartedAt: null,
    status: "idle" as AgentStatus,
    usage: { input: 0, output: 0 },
    usageFromLiveRun: false,
    runStartedAt: null,
    runEndedAt: null,
    runStopped: false,
    replanning: false,
    lastRun: null,
    pendingStepId: null,
    planMsgId: null,
    ...noPlanAsk,
    elicitation: null,
    planApproved: false,
    recording: false,
    queued: [],
    pendingSend: null,
    ...emptyDraft,
    queuedRun: null,
    drivingTab: null,
    // A deferral is scoped to the conversation it was typed in — /compact folds
    // whatever is open when it fires, so it must not survive a switch.
    deferred: null,
    // Per-conversation measurements: another chat's fill is not this chat's.
    compactingSince: null,
    contextTokens: 0,
  });

  /**
   * Thinking, prose and tool calls are three kinds of segment, and each closes
   * the ones already open — so a run reads in the order it happened: think,
   * say, act, say again. Holding prose across the whole run instead put every
   * aside the model made into one block under every row it was said between:
   * the work stacked at the top, the narration at the bottom, and neither
   * explaining the other.
   *
   * Because each flushes the other, at most one is ever non-empty — which is
   * why the flush pairs below can run in either order.
   */
  const flushReasoning = () => {
    const reasoning = get().reasoningText.trim();
    const startedAt = get().reasoningStartedAt;
    if (reasoning) {
      pushDisplay(
        makeMsg(
          "reasoning",
          reasoning,
          startedAt ? { elapsed: Date.now() - startedAt } : undefined,
        ),
      );
    }
    set({ reasoningText: "", reasoningStartedAt: null });
  };

  let lastAssistantId: string | undefined;
  /**
   * The id of the run that already settled as an error in this panel. Its
   * `done` (a late unwind, or the worker's stop ack) must not flip the failure
   * back to idle, and a board still listing it must not re-adopt it as live.
   */
  let endedInError: string | null = null;
  const showReply = (text?: string) => {
    if (!text) return;
    const messages = get().messages;
    const previous = lastAssistantId
      ? messages.findLast((m) => m.id === lastAssistantId)
      : undefined;
    const reply = assistantReply(previous, text);
    if (!reply) return;
    if (previous?.id === reply.id) {
      set({ messages: messages.map((m) => (m.id === reply.id ? reply : m)) });
    } else pushDisplay(reply);
    lastAssistantId = reply.id;
  };

  const flushStreaming = () => {
    showReply(get().streamingText);
    set({ streamingText: "" });
  };

  /** A run that ends with a tool in flight must not leave its row spinning. */
  const settleLive = (msgs: Message[]) => msgs.map((m) => (m.live ? { ...m, live: false } : m));

  /**
   * The one run-end transition — error, done, and a lost port all land here.
   * runStartedAt survives so the summary line can still say how long it went.
   */
  const settleRun = (status: AgentStatus, portLost = false) => {
    if (!portLost) retirePlanAsk();
    set((st) => ({
      messages: settleLive(st.messages),
      activeRunId: portLost && st.planApproval ? st.activeRunId : null,
      streamingText: "",
      reasoningText: "",
      reasoningStartedAt: null,
      status,
      // The run's totals die with it: whatever a later run shows starts at zero
      // (or at what its own query_run hands over), never at this run's sum.
      usageFromLiveRun: false,
      runEndedAt: Date.now(),
      // "Did THIS panel dispatch the run in flight?" is a question two callers
      // need now that every panel sees every run — the port-lost write and
      // approvePlan's auto-close both key on it. Kept past its run it answers
      // yes for a run somebody else started. Nothing reads it after the end:
      // the queued chip and the auto-close are both mid-run, and Retry reads
      // the transcript on purpose (see retryTargetFrom).
      lastRun: null,
      pendingStepId: null,
      planMsgId: null,
      ...(portLost && st.planApproval
        ? {
            planAnswerPending: false,
            planAnswerFailed: st.planAnswerPending || st.planAnswerFailed,
          }
        : noPlanAsk),
      elicitation: null,
      drivingTab: null,
      queuedRun: null,
      planApproved: false,
      // The worker clears this too; doing it here covers a panel that
      // reconnected mid-run and never saw the recording event.
      recording: false,
      replanning: false,
    }));
  };

  /** Recall a text into the composer, preserving anything already there. */
  const mergeIntoDraft = (text: string) => {
    const draft = get().draft.trimEnd();
    return [draft, text].filter(Boolean).join("\n");
  };

  /** Rebuild composer attachments from the [Image #N] tokens still in a
   *  queued message — the message's images ride in paste order, so sorting
   *  the surviving tokens by number pairs each one back with its picture. */
  const queuedAttachments = (text: string, images: string[] | undefined): Attachment[] => {
    if (!images?.length) return [];
    const tokens = [...new Set(text.match(/\[Image #\d+\]/g) ?? [])].sort((a, b) => {
      const aNum = Number(a.match(/\d+/)?.[0] ?? 0);
      const bNum = Number(b.match(/\d+/)?.[0] ?? 0);
      return aNum - bNum;
    });
    return tokens.flatMap((token, i) => {
      const dataUrl = images[i];
      return dataUrl ? [{ token, dataUrl }] : [];
    });
  };

  /** Unconsumed queue returns to the composer — an ending run must not eat typed text. */
  const recallQueue = () => {
    const q = get().queued;
    if (q.length === 0) return;
    const recalled = q.flatMap((x) => queuedAttachments(x.text, x.images));
    set({
      queued: [],
      draft: mergeIntoDraft(q.map((x) => x.text).join("\n")),
      ...(recalled.length > 0 ? { attachments: [...get().attachments, ...recalled] } : {}),
      collapseDisabled: false,
    });
  };

  /**
   * Fire the parked command once this conversation is quiet. "Quiet" is stricter
   * than "the run ended": a stop redirect and a queued run are both a next run
   * already committed — and `pendingSend` alone misses the moment that redirect
   * commits, since the done handler clears it before sendTask starts; while
   * `sending` holds, the next run is mid-commit and the slot's release may be
   * firing this very drain. A /compact landing there would summarize a story
   * about to continue. The card just stays up until they clear.
   */
  const drainDeferred = () => {
    const s = get();
    if (
      !s.deferred ||
      runsHere(s) ||
      s.pendingSend !== null ||
      s.queuedRun ||
      boardQueueHere(s) ||
      s.sending
    )
      return;
    const { run } = s.deferred;
    set({ deferred: null });
    run();
  };

  /** A stop's pending redirect that errored instead of unwinding cleanly returns to the composer. */
  const returnPending = () => {
    const pending = get().pendingSend;
    if (pending === null) return;
    const recalled = queuedAttachments(pending.text, pending.images);
    set({
      pendingSend: null,
      draft: mergeIntoDraft(pending.text),
      ...(recalled.length > 0 ? { attachments: [...get().attachments, ...recalled] } : {}),
      collapseDisabled: false,
    });
  };

  const startRun = (
    p: chrome.runtime.Port,
    conversationId: string,
    task: string,
    images?: string[],
    url?: string,
    runId: string = crypto.randomUUID(),
    questionRunId?: string,
  ) => {
    lastAssistantId = undefined;
    endedInError = null;
    set({
      activeRunId: runId,
      status: "running",
      streamingText: "",
      reasoningText: "",
      reasoningStartedAt: null,
      usage: { input: 0, output: 0 },
      usageFromLiveRun: false,
      runStartedAt: Date.now(),
      runEndedAt: null,
      runStopped: false,
      replanning: false,
      // Walking away is the user's mode, not the run's — the worker is never
      // told, because it changes nothing about how the run works. It is kept
      // here for the one thing it decides: whether approving the plan takes the
      // panel with it (see approvePlan).
      lastRun: {
        task,
        ...(images?.length ? { images } : {}),
        ...(get().runMode === "background" ? { background: true } : {}),
      },
      pendingStepId: null,
      // A new run draws its own card — never revives the last run's checklist.
      planMsgId: null,
      ...noPlanAsk,
      elicitation: null,
      planApproved: false,
      recording: false,
    });
    const dispatch: Command = {
      type: "run",
      runId,
      // The run's home is where its task message just landed — carried here so
      // the worker never re-derives it from the shared active slot, which a
      // pill or notification click can re-point mid-flight.
      conversationId,
      task,
      ...(images?.length ? { images } : {}),
      ...(url ? { url } : {}),
      ...(questionRunId ? { questionRunId } : {}),
    };
    try {
      p.postMessage(dispatch);
    } catch {
      // The worker died inside the handoff: every await above ran against a
      // live port, then teardown landed before this post (MV3 idle kill, dev
      // reload, an update). The port-drop recovery cannot cover it —
      // onDisconnect fired while this panel was still idle with lastRun null,
      // and it had nothing to say yet. The message is already stored (pushMsg
      // wrote it before startRun ran), so keep both sides honest: try once on
      // a fresh connection (connecting starts a stopped worker), and failing
      // that, own the loss with an oriented bubble instead of pinning this
      // panel on a run nobody ever received. A throw here is pre-delivery —
      // postMessage on a dead port rejects synchronously — so the resend can
      // never double-send.
      port = null;
      try {
        attach().postMessage(dispatch);
      } catch {
        pushMsg(makeMsg("error", i18n.t("chat.reloaded")));
        settleRun("idle");
      }
    }
  };

  /**
   * Does THIS panel own the live view right now: a run streams here (status),
   * or one of its own sends is mid-flight (`sending` — see the flag). The one
   * gate every storage-based repaint of `messages` consults; painting storage
   * over an owned view would erase rows the panel holds that storage has
   * never heard of.
   */
  const ownsLiveView = (): boolean => {
    const s = get();
    return s.status === "running" || s.sending || s.transcriptLoading;
  };

  /**
   * Send a task. It is stamped with the panel's active tab — the tab the run
   * adopts, watched or not. Guarded against the stop redirect: while
   * pendingSend is set, a user's Enter must not start a third run mid-handoff —
   * the pending send fires from the done handler.
   */
  const sendTask = async (task: string, images?: string[], askedBy?: string) => {
    if (get().sending || get().pendingSend !== null || get().transcriptLoading) return;
    // A run in flight steers instead (ChatInput routes there) — but when our
    // own submission is only waiting in the queue, a new one joins the line.
    if (get().status === "running" && !get().queuedRun) return;
    // The port dies with the worker — reconnect lazily instead of eating the task.
    let p: chrome.runtime.Port;
    try {
      p = attach();
    } catch {
      pushMsg(makeMsg("error", i18n.t("chat.reloaded")));
      return;
    }
    // From here to the stored message this panel's thread is fixed: the tab
    // query below is an await, and a slot moved in another window during it
    // would file the user's message under the thread they just left — the
    // "conversation switched itself" bug, now remotely triggerable.
    set({ sending: true });
    const questionRunId = askedBy ?? boardQuestionHere(get())?.runId;
    // The message is anchored to the tab it was sent from — the run adopts that
    // same tab in either mode. The panel queries its own window here (the
    // send-time fact), while the background's own query stays the authority on
    // what the run actually drives. No stamp for a page Chrome forbids: the run
    // opens a tab of its own there, and a chrome:// chip under the message
    // would name a tab nothing ever drove.
    let tab: Message["tab"];
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (active?.url && !isRestrictedUrl(active.url)) {
        tab = {
          title: active.title ?? "",
          url: active.url,
          ...(active.favIconUrl ? { favIconUrl: active.favIconUrl } : {}),
        };
      }
    } catch {
      // No stamp — the run still gets its tab from the background.
    }
    try {
      // Stored BEFORE the run starts: the worker builds this run's history by
      // reading the transcript, so a fire-and-forget write would race it and
      // cost the model the exchange it is being asked to continue.
      const message = makeMsg("user", task, {
        ...(images?.length ? { images } : {}),
        ...(tab ? { tab } : {}),
      });
      const conversationId = await pushMsg(message);
      startRun(p, conversationId, task, images, undefined, message.id, questionRunId);
    } finally {
      // Every caller is fire-and-forget, so a rejected store would otherwise
      // leave the latch stuck and ownLiveView() would defer refetches forever.
      set({ sending: false });
    }
    // The panel stays up through the plan: a background run's FIRST act is to
    // read the page and ask you to approve what it intends to do, and closing
    // before that turns the approval into an OS notification you have to click
    // your way back from. Dispatch-and-forget starts at approvePlan, where the
    // work actually becomes unattended.
  };

  const handleEvent = (event: Event) => {
    if (closeOnFirstEvent) {
      // Never close on something the user still has to see: an immediate
      // failure, or a replan that re-opens the gate before the panel is gone.
      if (event.type === "error" || event.type === "plan_approval") cancelPanelClose();
      else if (
        event.type === "run_queued" ||
        event.type === "driving" ||
        event.type === "step_start"
      ) {
        cancelPanelClose();
        window.close();
        return;
      }
    }
    switch (event.type) {
      case "driving":
        // The event payload IS the chip's data — see DrivingPayload in protocol.
        // A queued run's first driving event means the wait is over.
        set({ drivingTab: event, queuedRun: null });
        break;

      case "run_queued":
        // The submission is waiting in the serial queue — ChatInput says where.
        set({
          queuedRun: { id: event.id, position: event.position, task: get().lastRun?.task ?? "" },
        });
        break;

      case "run_active":
        set({ bridgeActive: event.active });
        break;

      case "recording":
        // Arming happens mid-run, whenever the model gets to the `document`
        // call — so the band cannot infer it from the run starting.
        set({ recording: event.on });
        break;

      case "artifact": {
        flushReasoning();
        flushStreaming();
        // The run's deliverable. Display-only here: the worker owns persistence,
        // and this is the same message it is writing to the transcript.
        pushDisplay(
          makeMsg("artifact", event.title, {
            artifact: {
              recordingId: event.recordingId,
              title: event.title,
              frames: event.frames,
              status: event.status,
              sites: event.sites,
            },
          }),
        );
        break;
      }

      case "token":
        flushReasoning();
        set({ streamingText: get().streamingText + event.text });
        break;

      case "reasoning":
        flushStreaming();
        set({
          reasoningText: get().reasoningText + event.text,
          // The first delta of a segment starts its clock.
          reasoningStartedAt: get().reasoningStartedAt ?? Date.now(),
        });
        break;

      case "step_start": {
        flushReasoning();
        flushStreaming();
        const key = toolVerbKey(event.tool);
        const msg = makeMsg("step", key ? `${i18n.t(key)}…` : "…", {
          tool: event.tool,
          args: event.args,
          live: true,
        });
        // Live rows are in-memory only — persisted once the tool finishes.
        set({ messages: capMessages([...get().messages, msg]), pendingStepId: msg.id });
        break;
      }

      case "step": {
        flushReasoning();
        flushStreaming();
        if (event.tool !== "retry" && event.tool !== "done") lastAssistantId = undefined;
        const settled: Partial<Message> = {
          content: event.summary,
          ok: event.ok,
          args: event.args,
          detail: event.detail,
          images: event.images,
          live: false,
        };
        const pending = get().pendingStepId;
        if (pending) {
          // Settle the live row in place — persistence is the writer's job now.
          set({
            messages: get().messages.map((m) => (m.id === pending ? { ...m, ...settled } : m)),
            pendingStepId: null,
          });
        } else {
          pushDisplay(makeMsg("step", event.summary, { tool: event.tool, ...settled }));
        }
        break;
      }

      case "plan": {
        flushReasoning();
        flushStreaming();
        lastAssistantId = undefined;
        const { planMsgId, messages, runStartedAt } = get();
        // A panel that adopted the stream can already have the stored card.
        // Never revive a previous run's checklist.
        const previous = messages.findLast((m) =>
          planMsgId
            ? m.id === planMsgId
            : m.role === "plan" && m.timestamp >= (runStartedAt ?? Infinity),
        );
        const message = planMessage(event, previous);
        set({
          planMsgId: message.id,
          messages: previous
            ? messages.map((m) => (m.id === message.id ? message : m))
            : capMessages([...messages, message]),
        });
        break;
      }

      case "queued_steers":
        // The worker's answer on reconnect — its queue is the authority, so this
        // replaces rather than merges. Any card the panel still shows is in it.
        set({ queued: event.items });
        break;

      case "injected":
        // The loop consumed a queued message at a tool boundary — the pending
        // line becomes a real transcript entry in the order the model saw it.
        flushReasoning();
        flushStreaming();
        lastAssistantId = undefined;
        set({ queued: get().queued.filter((q) => q.id !== event.id) });
        pushDisplay(
          makeMsg("user", event.text, {
            ...(event.images?.length ? { images: event.images } : {}),
          }),
        );
        break;

      case "plan_approval":
        armPlanAsk(event);
        break;

      case "plan_answered": {
        const s = get();
        if (!s.planApproval || s.planApproval.requestId !== event.requestId) break;
        retirePlanAsk();
        // Another window can win the race. Never erase unsent text or an edit
        // the user made while this panel was waiting for its receipt.
        const sentDraft =
          s.planAnswerPending &&
          event.feedback !== undefined &&
          expandText(s.draft, s.pastedTexts).trim() === event.feedback;
        set({
          ...noPlanAsk,
          planApproved: event.approved,
          replanning: s.planApproval.action === undefined && !event.approved && !!event.feedback,
          ...(sentDraft ? { draft: "", pastedTexts: [], collapseDisabled: false } : {}),
        });
        if (event.feedback) {
          flushReasoning();
          flushStreaming();
          lastAssistantId = undefined;
          pushDisplay(makeMsg("user", event.feedback));
        }
        // Only walk away after this panel's background approval actually landed.
        if (event.approved && s.planAnswerPending && !s.draft.trim() && s.lastRun?.background)
          schedulePanelClose();
        break;
      }

      case "elicitation":
        // A remote server asked a question mid-tool-call — the plan card's
        // twin. Parked like a gate: blocked-on-you, not working, so the same
        // walk-away release applies.
        cancelPanelClose();
        set({
          elicitation: {
            requestId: event.requestId,
            message: event.message,
            serverName: event.serverName,
            ...(event.requestedSchema ? { requestedSchema: event.requestedSchema } : {}),
          },
        });
        break;

      case "elicitation_done":
        // Settled here or in another window; only the matching card disarms.
        if (get().elicitation?.requestId === event.requestId) set({ elicitation: null });
        break;

      case "usage":
        // Running totals, so this sets rather than adds — which is also what
        // lets one of these bring a panel that joined mid-run fully up to date.
        // Marked live so a following adoption keeps them: these are the run in
        // flight's numbers, not the last run's.
        set({
          usage: {
            input: event.input,
            output: event.output,
            ...(event.cost !== undefined ? { cost: event.cost } : {}),
          },
          usageFromLiveRun: true,
          // A different quantity, not a slice of the one above: how big the
          // conversation IS, as the provider measured it on the newest turn —
          // routinely far smaller than the run's spend beside it, because every
          // turn re-sends the same history. A fold moves it down early.
          ...(event.contextTokens > 0 ? { contextTokens: event.contextTokens } : {}),
        });
        break;

      case "compacted": {
        set({
          compactingSince: null,
          // The fold shrank the replay by exactly this much, so the gauge moves
          // the moment the work lands instead of sitting on a number describing
          // a request that will never be sent again. An estimate until the next
          // turn reports real usage and overwrites it — the run's own overhead
          // (system prompt, tools, the page snapshot) is untouched by a fold.
          contextTokens: Math.max(0, get().contextTokens - (event.before - event.after)),
        });
        // The summary lands in STORAGE, written by the worker — and the panel
        // watches the run board, not the transcript, so with no run in flight
        // nothing would tell it to look. Without this the card only appeared
        // once the next message started a run. This event is that signal.
        const conversationId = get().activeId;
        if (conversationId) {
          void getMessages(conversationId).then((messages) => {
            // Same owner rule as the watches — a fold landing mid-stream (the
            // busy check at receipt cannot cover the fold's own await window)
            // would erase live rows storage has never heard of.
            if (get().activeId === conversationId && !ownsLiveView())
              set({ messages: capMessages(messages) });
            // The context-error CTA armed this: compact, then carry on. Fires
            // only when the failed task is still the newest thing said and
            // nothing has started since — otherwise the user moved on while
            // the summarizer ran. Resumed after the refetch so the resumed run
            // builds its history from the transcript the summary is now in.
            const resumeId = resumeAfterCompact;
            resumeAfterCompact = null;
            if (
              resumeId !== null &&
              get().activeId === conversationId &&
              get().status !== "running" &&
              get().messages.findLast((m) => m.role === "user")?.id === resumeId
            ) {
              get().retry();
            }
          });
        }
        break;
      }

      case "compact_failed":
        set({ compactingSince: null });
        // No summary, no resume — retrying into the same wall helps no one.
        resumeAfterCompact = null;
        // "Nothing to compact" is an answer, not a failure — it arrives as the
        // same quiet note every other command result does.
        pushDisplay(
          makeMsg(
            "step",
            event.nothing === true
              ? event.message
              : i18n.t("commands.compact.failed", { message: event.message }),
          ),
        );
        break;

      case "error": {
        endedInError = get().activeRunId ?? boardRunHere(get())?.id ?? null;
        // Flush any partial stream first — it must not dangle as a ghost bubble.
        flushReasoning();
        flushStreaming();
        recallQueue();
        // A stop redirect must never auto-fire into an error — hand it back.
        returnPending();
        pushDisplay(
          makeMsg("error", event.message, {
            kind: event.kind,
            unexpected: event.unexpected,
            tab: event.tab,
          }),
        );
        settleRun("error");
        // A failed run is a finished one — and a context overflow is the very
        // case where the parked /compact is what the user needs next.
        drainDeferred();
        break;
      }

      case "done": {
        flushReasoning();
        flushStreaming();
        // A failure already settled with its own bubble: a late `done` from
        // the unwind is its closing handshake, not a reason to call the run a
        // success or a user stop.
        const failed = get().status === "error";
        // Same marker the writer persists — the halt is part of the transcript,
        // so it must appear now and still be there on reopen. A failure aborts
        // the controller too, and that one already settled as an error: its
        // bubble is the closing word, not a stop the user never made.
        if (event.stopped === true && !failed) {
          pushDisplay(makeMsg("step", i18n.t("chat.runStopped")));
        }
        showReply(event.summary);
        recallQueue();
        set({ runStopped: event.stopped === true });
        settleRun(failed ? "error" : "idle");
        // The stop was a redirect, not just a halt: the queued text runs as the
        // next task now that the old run has fully unwound.
        const pending = get().pendingSend;
        if (pending !== null) {
          // Clear BEFORE sendTask — the guard above would otherwise bail. The
          // parked command sits this one out: sendTask only reaches `running`
          // after an await, so a drain here would land in the gap and fold a
          // conversation whose next run is already committed.
          set({ pendingSend: null });
          void sendTask(pending.text, pending.images);
        } else {
          drainDeferred();
        }
        break;
      }
    }
  };

  /**
   * Everything the worker sends, before `handleEvent` sees it.
   *
   * The panel is per-window, so a run's events now reach every open panel. Two
   * jobs here, and both have to happen outside the switch:
   *
   * 1. **Drop what is not ours.** A stamped event belongs to one conversation;
   *    a panel showing another one ignores it. Unstamped means a reply to this
   *    panel's own command, which was never broadcast and cannot be misrouted.
   *    Filtering out here also keeps a foreign event away from the
   *    dispatch-and-forget close handshake at the top of `handleEvent`.
   * 2. **Adopt the stream.** A panel that did not dispatch the run still renders
   *    it, so it has to say so: while `status` reads idle the conversation-index
   *    watch keeps refetching the transcript, and storage holds none of the live
   *    rows this panel is now drawing — the two would fight and the transcript
   *    would double up.
   */
  const handleMessage = (msg: PanelMessage) => {
    if (msg.type === "chat_list") {
      cancelPanelClose();
      set({ chatListOpen: msg.open });
      return;
    }
    const { conversationId, ...event } = msg;
    if (conversationId !== undefined && conversationId !== get().activeId) {
      const saved = savedDrafts.get(conversationId);
      if (saved?.queued.length) {
        if (event.type === "injected") saved.queued = saved.queued.filter((q) => q.id !== event.id);
        else if (event.type === "queued_steers") saved.queued = event.items;
        else if (event.type === "done" || event.type === "error") {
          const recalled = saved.queued.flatMap((q) => queuedAttachments(q.text, q.images));
          saved.draft = [saved.draft.trimEnd(), ...saved.queued.map((q) => q.text)]
            .filter(Boolean)
            .join("\n");
          if (recalled.length > 0) saved.attachments = [...saved.attachments, ...recalled];
          saved.queued = [];
        }
      }
      return;
    }
    if (
      event.type === "plan_answered" &&
      (!event.requestId ||
        event.requestId !== get().planApproval?.requestId ||
        typeof event.approved !== "boolean" ||
        (event.feedback !== undefined && (event.approved || typeof event.feedback !== "string")))
    )
      return;
    const live = boardRunHere(get());
    if (
      conversationId !== undefined &&
      live?.conversationId === conversationId &&
      live.owner === "panel" &&
      live.id !== endedInError &&
      get().status !== "running"
    ) {
      // The board, not the event type: it is the authoritative "a run is live
      // here", so a stamped straggler that means the opposite — a compaction
      // receipt, the artifact a finished run emits last — can never revive a
      // settled panel. It lags the first events by a tick, but so does the
      // refetch this guards against: both read the same board.
      //
      // Panel-owned only. A schedule or bridge run sends this panel nothing (it
      // follows along through the transcript refetch), so adopting one would
      // switch off its only sync path and wait forever for a `done` that is not
      // coming — and a bridge run adopted as our own would hide the band naming
      // the client that actually holds it.
      //
      // The numbers reset with it — when they are the LAST run's. They belong
      // to a run, not to a panel, and left standing they put a finished run's
      // 40k on a run six seconds old. But query_run may have handed this panel
      // THIS run's totals seconds before the first stamped event arrived, and
      // an unconditional reset throws them away, leaving the band reading zero
      // until the next usage tick. `usageFromLiveRun` tells the two apart.
      lastAssistantId = undefined;
      set({
        status: "running",
        activeRunId: live.id,
        runStartedAt: live.startedAt,
        runEndedAt: null,
        runStopped: false,
        ...(get().usageFromLiveRun
          ? {}
          : {
              usage: { input: 0, output: 0 },
              // Back to the stored fallback (`ConversationMeta.contextTokens`) until
              // this run reports its own — the same thing a reopened panel shows.
              contextTokens: 0,
            }),
        // Nothing of ours is in flight: this run's rows and cards are arriving.
        pendingStepId: null,
        planMsgId: null,
        planApproved: false,
        replanning: false,
      });
    }
    handleEvent(event);
  };

  /**
   * Send, and when the port is dead bring it back first. A command posted into
   * a dead port is an answer nobody hears — a plan gate "approved" nowhere, a
   * stop that stops nothing — and since the board now arms the card in panels
   * that never saw the broadcast, a deaf panel holding the card is a case that
   * actually happens. Reconnect is the same lazy attach a send uses; the
   * query_run it fires re-syncs whatever the drop missed.
   */
  const post = (cmd: Command): boolean => {
    try {
      attach().postMessage(cmd);
      return true;
    } catch {
      return false;
    }
  };

  const currentRunId = (): string | null => boardRunHere(get())?.id ?? get().activeRunId ?? null;

  const answerPlan = (approved: boolean, feedback?: string, allowSite?: boolean) => {
    const { planApproval: ask, planAnswerPending } = get();
    if (!ask || planAnswerPending) return;
    const runId = currentRunId();
    set({ planAnswerPending: true, planAnswerFailed: false });
    if (
      !runId ||
      !post({
        type: "plan_approval",
        runId,
        requestId: ask.requestId,
        approved,
        ...(feedback ? { feedback } : {}),
        ...(allowSite && ask.site && ask.action !== undefined ? { allowSite } : {}),
        ...(ask.action === undefined && (approved || feedback)
          ? { deferred: ask.deferred ?? [] }
          : {}),
      })
    ) {
      set({ planAnswerPending: false, planAnswerFailed: true });
    }
  };

  const attach = (): chrome.runtime.Port => {
    if (port) return port;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    intentionalDisconnect = false;
    const p = chrome.runtime.connect({ name: PORT_NAME });
    port = p;
    p.onMessage.addListener(handleMessage);
    p.onDisconnect.addListener(() => {
      port = null;
      // The worker died with its state — nothing can be in the browser now; the
      // next connect re-asks and gets the fresh answer.
      set({ bridgeActive: [] });
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (intentionalDisconnect) {
        intentionalDisconnect = false;
        return;
      }
      // The worker dropped us (dev hot-reload, update, crash) — never silent.
      // Written by the panel that DISPATCHED the run, not by every panel that
      // was watching it: this one persists, and one worker death across three
      // open windows would otherwise leave three copies of the same line in the
      // transcript. The others settle quietly; the run is equally dead for them.
      // A parked card is recoverable from the board. Keep its retry in the
      // card rather than writing a failure into a potentially live transcript.
      if (get().status === "running" && get().lastRun && !get().planApproval) {
        pushMsg(makeMsg("error", i18n.t("chat.portLost")));
      }
      // A compaction in flight died with the worker, and no `compacted` event is
      // ever coming — without this the shimmer row keeps promising a fold that
      // nobody is doing. The worker owns the write, so the summary may have
      // landed anyway: refetch rather than assume either way.
      if (get().compactingSince !== null) {
        set({ compactingSince: null });
        resumeAfterCompact = null;
        const activeId = get().activeId;
        const note = makeMsg(
          "step",
          i18n.t("commands.compact.failed", { message: i18n.t("chat.reloaded") }),
        );
        // The note goes on AFTER the refetch, never before: it is display-only,
        // and a storage read landing on top of it would wipe the one line
        // saying why the row it replaced went away.
        if (activeId) {
          void getMessages(activeId).then((messages) => {
            if (get().activeId !== activeId) return;
            set({ messages: capMessages(messages) });
            pushDisplay(note);
          });
        } else {
          pushDisplay(note);
        }
      }
      recallQueue();
      // A stop redirect must survive a mid-handoff port drop — back to the composer.
      returnPending();
      settleRun("idle", true);
      // Come back on our own. Everything this panel renders from the port — the
      // stream, the tab chip, the steers, the usage — died with it, and the
      // board fallback can only stand in for so much. A beat for the restart
      // to land, then the same attach a send uses: its query_run re-arms what
      // the drop missed, the board re-arms a parked card, and the next stamped
      // event re-adopts a run that is somehow still going. If the context
      // itself is gone the connect throws and this panel is dead anyway.
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        try {
          attach();
        } catch {
          // Context invalidated — nothing left to reconnect to.
        }
      }, 2_000);
    });
    pingTimer ??= setInterval(() => post({ type: "ping" }), 25_000);
    // Ask on connect: the broadcast may have happened while the panel was
    // closed, and a stale state must never read as "the browser is idle".
    post({ type: "query_run" });
    // Name our window, so the worker's "is the user watching?" test can tell an
    // open panel in the focused window from one sitting behind another window.
    // A beat later than the connect — there is no synchronous way to ask — and
    // the worker treats a port that has not said hello yet as watching, so the
    // gap costs at most a suppressed notification, never a duplicate one.
    draftSlot = chrome.windows.getCurrent().then(
      (w) => {
        if (w.id === undefined || port !== p) return;
        post({ type: "hello", windowId: w.id });
        return planDraftSlot(w.id);
      },
      () => undefined,
    );
    return p;
  };

  /**
   * The parked cards, mirrored off the board. The plan_approval / elicitation
   * broadcasts arm the panels that hear them; this arms — and settles — the
   * rest from storage: a panel that opened, switched threads, or lost the port
   * after the park reads the same board the band's "Aguardando" already comes
   * from, so "waiting for your approval" can never render without the card
   * that answers it, and a server's question can never park a run with no card
   * anywhere. Runs on every board change, on connect's first read, and on a
   * conversation switch (the watch only fires on writes).
   */
  const reconcileParkedAsks = (board: RunBoard, previous?: RunBoard) => {
    const s = get();
    const running = board.running.find((run) => run.conversationId === s.activeId);
    const parked = running?.owner === "panel";
    // A scheduled run parks only on an action card, and sends no panel any
    // events, so the board is both its card and its receipt.
    const answerable = parked || running?.owner === "schedule";
    const ask = answerable ? running.approval : undefined;
    if (ask) armPlanAsk(ask);
    else if (s.planApproval) {
      // A board write for an earlier question may trail a fresh port event.
      // Wait for the receipt when this window has an answer in flight.
      const prior = previous?.running.find((run) => run.conversationId === s.activeId);
      const cleared = !previous || prior?.approval?.requestId === s.planApproval.requestId;
      if (!running || (cleared && (!s.planAnswerPending || !parked))) {
        retirePlanAsk();
        set(noPlanAsk);
      }
    }
    // The twin. The worker's slot holds at most one request; the requestId
    // check keeps a card this panel already drew from being rebuilt mid-render.
    const serverAsk = parked ? (running.elicitation ?? null) : null;
    if (serverAsk && s.elicitation?.requestId !== serverAsk.requestId) {
      set({ elicitation: serverAsk });
    } else if (!serverAsk && s.elicitation !== null) {
      set({ elicitation: null });
    }
  };

  /** Switch the view, not the run. Unsent work stays in its own chat. */
  const showConversation = (id: string | null) => {
    const {
      activeId,
      draft,
      pastedTexts,
      attachments,
      collapseDisabled,
      draftEngine,
      planApproval,
      queued,
      deferred,
    } = get();
    savedDrafts.set(activeId, {
      // Reviews already have a draft keyed by the request, not the chat.
      ...(planApproval
        ? emptyDraft
        : { draft, pastedTexts, attachments, collapseDisabled, draftEngine }),
      queued,
      deferred,
    });
    const saved = savedDrafts.get(id);
    savedDrafts.delete(id);
    const read = ++conversationRead;
    cancelPanelClose();
    lastAssistantId = undefined;
    endedInError = null;
    resumeAfterCompact = null;
    set({
      ...resetRun(),
      ...saved,
      messages: [],
      activeId: id,
      transcriptLoading: id !== null,
    });
    if (id === null) return;
    reconcileParkedAsks(get().board);
    const running = boardRunHere(get());
    if (running) set({ runStartedAt: running.startedAt, recording: running.recording === true });
    void getMessages(id).then(
      (messages) => {
        if (read !== conversationRead || get().activeId !== id) return;
        // Preserve new events that arrived while storage was reading.
        set((s) => ({
          messages: capMessages([...messages, ...s.messages]),
          transcriptLoading: false,
        }));
        post({ type: "query_run", conversationId: id });
        drainDeferred();
      },
      () => {
        if (read !== conversationRead || get().activeId !== id) return;
        set({ transcriptLoading: false });
        pushDisplay(makeMsg("error", i18n.t("history.loadFailed")));
        post({ type: "query_run", conversationId: id });
      },
    );
  };

  return {
    ...resetRun(),
    messages: [],
    conversations: [],
    activeId: null,
    hydrated: false,
    transcriptLoading: false,
    sending: false,
    chatListOpen: false,
    setChatListOpen: (chatListOpen) => set({ chatListOpen }),
    runMode: runModePref.fallback,
    bridgeActive: [],
    board: runBoardItem.fallback,

    connect: () => {
      if (port) return;
      void runModePref.get().then((runMode) => {
        if (!runModeTouched) set({ runMode });
      });
      void listConversations().then((conversations) => set({ conversations }));
      unwatchConversations ??= watchConversations((conversations) => {
        set({ conversations });
        // A panel WATCHING a run rather than streaming it — reopened onto one,
        // or a second window on the same thread — gets no port events, so its
        // transcript would sit frozen for the length of the run. Every append
        // re-heads the index, so this watch is already the signal: pull what
        // the worker just wrote. Never while we own the stream — storage holds
        // no live rows, and adopting it would wipe the one in flight.
        const s = get();
        const id = s.activeId;
        // Never over an owned view — see ownsLiveView.
        if (id === null || ownsLiveView()) return;
        if (!boardRunHere(s)) return;
        void getMessages(id).then((messages) => {
          const now = get();
          if (now.activeId === id && !ownsLiveView()) {
            set({ messages: capMessages(messages) });
          }
        });
      });
      void runBoardItem.get().then((board) => {
        set({ board });
        // Mounting into a run already in flight: the live band's clock would
        // otherwise start at panel-open and call the run younger than it is.
        const running = boardRunHere(get());
        if (running) set({ runStartedAt: running.startedAt });
        // A panel opened onto a parked gate arms its card here — the ask is on
        // the board, no port event required. activeId may still be resolving;
        // its own load below reconciles again, so either order lands.
        reconcileParkedAsks(board);
      });
      // Chrome draws one panel per window and they share the open-conversation
      // slot, so a thread opened anywhere is the thread every window is on.
      unwatchActive ??= watchActiveConversation((id) => get().followActive(id));
      unwatchBoard ??= runBoardItem.watch((board) => {
        const prev = get().board;
        set({ board });
        // The gate's card follows the board: parked with the ask, settled when
        // the ask comes down — including for a panel the plan_answered
        // broadcast never reached.
        reconcileParkedAsks(board, prev);
        // A worker restart resets the board to empty — drop the queued chip
        // the dead queue can never fulfill.
        if (board.running.length === 0 && board.queue.length === 0 && get().queuedRun) {
          set({ queuedRun: null });
        }
        // The frozen reopened panel: this conversation's run moved (started,
        // retargeted, finished) — pull the transcript the worker has been
        // writing so completion lands in the open panel. A question landing on
        // this conversation moves it the same way (running → pendingQuestion).
        const activeId = get().activeId;
        if (!activeId) return;
        const wasHere = [...prev.running, ...prev.queue].some(
          (run) => run.conversationId === activeId,
        );
        const isHere =
          board.running.some((run) => run.conversationId === activeId) ||
          board.pendingQuestions.some((question) => question.conversationId === activeId);
        if (!isHere && !wasHere) return;
        // The live band's clock reads runStartedAt; a panel that reconnects
        // into a run already in flight would otherwise start it at panel-open
        // and call the run younger than it is. Anchor it to the run's real
        // start. Status stays the stream's — the board fallback in RunStatus
        // covers the close/has-none cases already.
        const running = boardRunHere(get());
        if (running) set({ runStartedAt: running.startedAt });
        // A run this panel only watches (reopened onto its own background run)
        // ends here, not on a `done` event — this is that run's settle point.
        drainDeferred();
        void getMessages(activeId).then((messages) => {
          // Never over an owned view — see ownsLiveView. Storage holds no live
          // rows, so a mid-run board write (a tab switch, the plan gate
          // parking, the recorder arming) would replace the tool row still
          // spinning. Safe at the end: `done` settles this panel to idle
          // before start-run's finally releases the slot and writes the board,
          // so the settle refetch this watch exists for still lands.
          if (get().activeId === activeId && !ownsLiveView())
            set({ messages: capMessages(messages) });
        });
      });
      void (async () => {
        try {
          const activeId = await getActiveId();
          const messages = activeId ? capMessages(await getMessages(activeId)) : [];
          // Never over an owned view — see ownsLiveView, the gate every other
          // storage repaint of `messages` already consults. A send that beat
          // this read (the panel is typeable the moment it paints, and this
          // read is at its slowest on the first open of the day) has already
          // put the user's message on screen and minted the thread it belongs
          // to; storage has not heard of either yet, so painting yesterday's
          // transcript here erased the message the user just sent. A moved slot
          // is the same story from the other side: whatever set `activeId`
          // while this was in flight is fresher than what it just read.
          if (!ownsLiveView() && get().activeId === null) {
            // One commit, not two: `hydrated` is what lifts the boot cover, and
            // it must not lift onto a frame the transcript hasn't reached yet.
            set({ activeId, messages, hydrated: true });
            // The board read may have landed before the open conversation was
            // known — reconcile again now that both halves of "is the gate
            // parked HERE" are on hand. Whichever load resolves second arms the
            // card.
            reconcileParkedAsks(get().board);
            if (activeId) post({ type: "query_run", conversationId: activeId });
            return;
          }
          set({ hydrated: true });
        } catch (e) {
          // A transcript we cannot read is a panel that shows its empty state —
          // never a cover that never lifts.
          log.error("could not read the open conversation:", e);
          set({ hydrated: true });
        }
      })();
      attach();
    },

    disconnect: () => {
      conversationRead++;
      savedDrafts.clear();
      settledPlanId = undefined;
      if (get().planAnswerPending) set({ planAnswerPending: false, planAnswerFailed: true });
      unwatchConversations?.();
      unwatchConversations = null;
      unwatchBoard?.();
      unwatchBoard = null;
      unwatchActive?.();
      unwatchActive = null;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (!port) return;
      intentionalDisconnect = true;
      port.disconnect();
      port = null;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    },

    sendTask,

    // A tool-less step row is the note: quiet, neutral, and gone on reopen.
    note: (content) => pushDisplay(makeMsg("step", content)),

    compact: (opts) => {
      if (get().compactingSince !== null) return;
      // Mid-run the wire conversation is the run's, not the transcript's — the
      // loop folds its own turns when it needs to (see compactRunMessages), and
      // a transcript summary landing under a live run would summarize a story
      // still being written. So it waits rather than refusing: "come back later"
      // makes the user remember and retype the one command they already typed.
      // Both callers park here — /compact routes through runSlash, but the
      // context-error CTA can be clicked long after a fresh run has started.
      if (runsHere(get())) {
        get().deferCommand("compact", () => get().compact(opts));
        return;
      }
      // No progress note: `compactingSince` draws a live shimmer row at the tail,
      // the same way a running step does, and the summary card replaces it
      // in place when the fold lands.
      set({ compactingSince: Date.now() });
      // Arm the resume against the task as it stands now: on success it fires
      // only if this is still the newest thing said — anything fresher (typed
      // while the summarizer ran, or a conversation switch, whose ids differ)
      // means the user has moved on.
      resumeAfterCompact = opts?.resume
        ? (get().messages.findLast((m) => m.role === "user")?.id ?? null)
        : null;
      // Which transcript to fold is named, not left to the shared slot: with a
      // panel open in every window that slot is whatever the last one opened,
      // and the wrong conversation would get summarized.
      const target = get().activeId;
      if (target === null) {
        // A thread with no first message yet has nothing to fold — the same
        // answer the worker gave when it resolved this from the slot itself.
        set({ compactingSince: null });
        pushDisplay(makeMsg("step", i18n.t("commands.compact.nothing")));
        return;
      }
      post({ type: "compact", conversationId: target });
    },

    cancelCompact: () => {
      const target = get().activeId;
      if (get().compactingSince === null || target === null) return;
      // Asked, not assumed: the worker answers with the quiet note that takes
      // the live row down, exactly as it does for a fold that finished. A local
      // settle here would race the summary — an abort that lost by a
      // millisecond would leave a summary in storage no panel went to fetch.
      post({ type: "cancel_compact", conversationId: target });
      // The resume the context-error CTA armed dies with the fold it was
      // waiting on — retrying into the same full window helps no one.
      resumeAfterCompact = null;
    },

    // One slot: a command parked twice is still one thing waiting, and the
    // second ask is the same ask.
    deferCommand: (name, run) => set({ deferred: { name, run } }),

    cancelDeferred: () => set({ deferred: null }),

    cancelQueuedRun: () => {
      const local = get().queuedRun;
      const queued = local ?? boardQueueHere(get());
      if (!queued || ("owner" in queued && queued.owner === "bridge")) return;
      if (!post({ type: "cancel_queued", id: queued.id }) || !local) return;
      // Optimistic settle — if the run raced ahead and started, its events
      // land next and the store recovers through them.
      settleRun("idle");
    },

    queueMessage: (text, images) => {
      const runId = currentRunId();
      if (!runId) return;
      const item: QueuedSteerItem = {
        id: crypto.randomUUID(),
        text,
        ...(images?.length ? { images } : {}),
      };
      set({ queued: [...get().queued, item] });
      post({ type: "inject", runId, ...item });
    },

    unqueueMessage: (id) => {
      const runId = currentRunId();
      if (!runId) return;
      set({ queued: get().queued.filter((q) => q.id !== id) });
      post({ type: "unqueue", runId, id });
    },

    recallQueued: () => {
      // The WHOLE queue, not just the newest. Popping one at a time made every
      // line below the last unreachable: the recall filled the composer, and
      // from a filled composer ↑ is the sent-history walk — so the first thing
      // you queued could only be edited by emptying the box between presses.
      // They are consecutive steers on one task anyway; merged, they are one
      // message you can rewrite whole, and the ✕ on each bubble is still there
      // when you only meant to drop one.
      const queued = get().queued;
      recallQueue();
      // The loop holds its own copy — recallQueue is the run-end path, where
      // the worker's queue is already going away and posting would only wake a
      // dead port. This one happens mid-run, so the wire has to hear it.
      const runId = currentRunId();
      if (runId) for (const q of queued) post({ type: "unqueue", runId, id: q.id });
    },

    setEngine: (patch, thisChatOnly) => {
      const { providers, activeId: storedId, update, activate } = useProvidersStore.getState();
      const inForce = engineProvider(providers, storedId, pinOf(get()));
      // Naming a provider adopts what THAT provider is set to run; refining a
      // model or effort keeps the rest of the pick in force. Either way the
      // result is a whole pick, never a half-applied one.
      const target = patch.providerId ? providers.find((p) => p.id === patch.providerId) : inForce;
      if (!target) return;
      const next: ConversationEngine = engineOf(target);
      if ("model" in patch) {
        if (patch.model) next.model = patch.model;
        else delete next.model;
      }
      if ("effort" in patch) {
        if (patch.effort) next.effort = patch.effort;
        else delete next.effort;
      }

      const activeId = get().activeId;
      if (activeId) void recordEngine(activeId, next);
      else set({ draftEngine: next });

      // The stored default follows your last deliberate pick — that is what a
      // new conversation starts on. ⌥ is the opt-out, and the only reason this
      // is a choice at all: retuning one old thread should not re-point every
      // thread you open tomorrow.
      if (thisChatOnly) return;
      void update(next.providerId, { model: next.model, reasoningEffort: next.effort });
      if (next.providerId !== storedId) void activate(next.providerId);
    },

    // The single user-edit writer (ChatInput routes every edit here): a collapse
    // whose token left the text drops its content, and the removal disarms the
    // fold for this draft just as folding itself does. Store-side draft writers
    // re-arm it — a recalled text is a fresh draft.
    setDraft: (text) => {
      set((st) => {
        const kept = st.pastedTexts.filter((p) => text.includes(p.token));
        const dropped = kept.length < st.pastedTexts.length;
        return { draft: text, pastedTexts: kept, collapseDisabled: dropped || st.collapseDisabled };
      });
      savePlanDraft();
    },
    addAttachments: (id, added) => {
      const append = (s: ComposerDraft) => ({
        attachments: [...s.attachments, ...added],
        draft: [s.draft.trimEnd(), ...added.map((a) => a.token)].filter(Boolean).join(" "),
      });
      if (get().activeId === id) set(append(get()));
      else {
        const saved = savedDrafts.get(id) ?? blankParkedDraft;
        savedDrafts.set(id, { ...saved, ...append(saved) });
      }
    },
    setAttachments: (attachments) => set({ attachments }),
    // Folding disarms the fold: the note is a surprise the first time and an
    // obstacle after that. You have seen what a long paste does, so the second
    // one in the same draft is deliberate — it lands in full, and the note
    // opens up to its text beside it (ChatInput's onPaste).
    addPastedText: (entry) =>
      set((st) => ({ pastedTexts: [...st.pastedTexts, entry], collapseDisabled: true })),
    clearPastedTexts: () => set({ pastedTexts: [], collapseDisabled: false }),
    // Stored, not just held: the panel closes itself on every background
    // dispatch, and a mode that reset on each reopen made "in background" a
    // choice you had to re-make all afternoon.
    setRunMode: (target) => {
      runModeTouched = true;
      set({ runMode: target });
      void runModePref.set(target);
    },

    retry: () => {
      const target = retryTargetFrom(get().messages);
      const conversationId = get().activeId;
      if (!target || get().status === "running" || conversationId === null) return;
      // No duplicate user row — the failed attempt sits right above.
      let p: chrome.runtime.Port;
      try {
        p = attach();
      } catch {
        pushMsg(makeMsg("error", i18n.t("chat.reloaded")));
        return;
      }
      // Same as sendTask: the retry goes back through the plan gate, and the
      // panel leaves with the approval.
      // The reopen rides with the retry: an error that ate its own tab hands
      // back the page it was working, and the run puts it up again.
      startRun(p, conversationId, target.task, target.images, target.url);
    },

    stop: () => {
      const runId = currentRunId();
      if (!runId) return;
      // A queued message turns the halt into a redirect: the queue is sent as the
      // next task once the current run has fully unwound (its done event). A second
      // stop during the unwind must preserve the pending text, not wipe it.
      const queue = get().queued;
      const pending =
        queue.length > 0
          ? {
              text: queue.map((x) => x.text).join("\n"),
              ...(queue.some((x) => x.images?.length)
                ? { images: queue.flatMap((x) => x.images ?? []) }
                : {}),
            }
          : get().pendingSend;
      post({ type: "stop", runId });
      retirePlanAsk();
      // Deliberately NOT settleRun: the loop's done event arrives as the worker
      // unwinds and flushes any partial stream into the transcript first.
      set((st) => ({
        messages: settleLive(st.messages),
        // Stop after a run already settled as an error must not wipe the
        // failure (a board still listing the run would otherwise read idle).
        status: st.status === "running" ? "idle" : st.status,
        runEndedAt: Date.now(),
        pendingStepId: null,
        ...noPlanAsk,
        elicitation: null,
        queued: [],
        pendingSend: pending,
      }));
    },

    setPlanDeferred: (indices) => {
      const { planApproval, planAnswerPending } = get();
      if (!planApproval || planAnswerPending || !validDeferredSteps(indices, planApproval)) return;
      set({ planApproval: { ...planApproval, deferred: [...indices] } });
      savePlanDraft();
    },

    setStepsAllowed: (steps, allowed) => {
      const unique = [...new Set(steps)].filter((i) => Number.isInteger(i) && i >= 0);
      const runId = currentRunId();
      if (!unique.length || !runId) return;
      const plan = livePlan(get());
      if (plan) {
        const deferred = new Set(plan.deferred ?? []);
        for (const i of unique) {
          if (allowed) deferred.delete(i);
          else deferred.add(i);
        }
        const next = [...deferred].sort((a, b) => a - b);
        set({
          messages: get().messages.map((m) => {
            if (m.id !== plan.id) return m;
            const copy = { ...m };
            if (next.length) copy.deferred = next;
            else delete copy.deferred;
            return copy;
          }),
        });
      }
      post({ type: "set_steps_allowed", runId, steps: unique, allowed });
    },

    approvePlan: (allowSite) => answerPlan(true, undefined, allowSite),
    rejectPlan: () => answerPlan(false),
    revisePlan: (feedback) => {
      const note = feedback.trim();
      if (note) answerPlan(false, note);
    },

    answerElicitation: (action, value) => {
      const current = get().elicitation;
      const runId = currentRunId();
      if (!current || !runId) return;
      // The panel that clicked disarms its own card here; every other panel
      // showing the thread learns from the elicitation_done broadcast.
      post({
        type: "elicitation_result",
        runId,
        requestId: current.requestId,
        action,
        ...(action === "accept" && value ? { value } : {}),
      });
      set({ elicitation: null });
    },

    newConversation: () => {
      if (navigationBusy(get()) || get().activeId === null) return;
      void setActiveConversation(null);
      showConversation(null);
    },

    followActive: (id) => {
      // Another panel, a notification or the on-page widget moved the slot.
      if (!navigationBusy(get()) && get().activeId !== id) showConversation(id);
    },

    openConversation: (id) => {
      if (navigationBusy(get()) || get().activeId === id) return;
      void setActiveConversation(id);
      showConversation(id);
    },

    // No optimistic set: the index watch already feeds `conversations`, and one
    // write's echo repaints both the header and the row that raised it.
    renameConversation: (id, title) => {
      void renameConversation(id, title);
    },

    removeConversation: (id) => {
      savedDrafts.delete(id);
      void deleteConversation(id);
      set((st) => ({
        conversations: st.conversations.filter((c) => c.id !== id),
        // Deleting the open one drops you into a fresh transcript, not a void.
        ...(st.activeId === id
          ? { ...resetRun(), messages: [], activeId: null, transcriptLoading: false }
          : {}),
      }));
    },
  };
});
