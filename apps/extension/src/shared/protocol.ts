/**
 * Port protocol — discriminated unions for the chrome.runtime.connect channel.
 * Commands flow side-panel → background; events flow background → side-panel.
 */

import type { TabId } from "./types";
import type { ErrorKind } from "@providerkit/core";
import type { ReasoningEffort } from "@/modules/providers/types";
import type { RecordingStatus } from "@/modules/walkthrough/types";

// ── Commands (side panel → background) ──────────────────────────────

export type Command =
  /** images are data URLs the user attached; the task text references them as "[Image #1]".
   *  Nothing here says foreground or background: every panel run drives the tab the user is
   *  on, and whether the panel stays open to watch it is the panel's own business. */
  | {
      type: "run";
      runId: string;
      /** The conversation the task message was just stored in — the run's home.
       *  Carried, not re-derived worker-side: the shared active slot can be
       *  re-pointed (pill/notification click) between send and handling. */
      conversationId: string;
      task: string;
      images?: string[];
      questionRunId?: string;
      /** Put this page back before starting — a retry after the run's own tab
       *  was closed. Named urls never adopt (see resolveRunTab), which is the
       *  point: the work belongs to that page, not to the tab in front of the
       *  user now. */
      url?: string;
    }
  | { type: "stop"; runId: string }
  /**
   * The panel naming the window it lives in, sent once right after connect.
   * "Is the user watching?" — the test every OS notification is gated on — has
   * to know WHICH window holds an open panel, not merely that one is open
   * somewhere: a panel open in the window behind is as unseen as a closed one.
   */
  | { type: "hello"; windowId: number }
  /**
   * Message typed while a run is in flight — the loop inserts it between tool
   * batches, so the model sees it in order without interrupting the run.
   */
  | ({ type: "inject"; runId: string } & QueuedSteerItem)
  /** The user edited or dropped a queued message before it was consumed. */
  | { type: "unqueue"; runId: string; id: string }
  /** Cancel a run still waiting in the serial run queue (not the active one). */
  | { type: "cancel_queued"; id: string }
  /**
   * The user answered a plan-approval prompt — the loop resumes or ends on it.
   * `feedback` turns a "no" into a revision request: the run stays alive, the
   * model replans with the changes, and the revised plan is asked about again.
   */
  | ({ type: "plan_approval"; runId: string; requestId: string } & PlanApprovalOutcome)
  /**
   * The panel changed which sensitive steps may run without asking while a
   * panel run is live. Allowed steps leave `deferred`; steps the user unchecks
   * go back in and ask once before they start. The run republishes its plan.
   */
  | { type: "set_steps_allowed"; runId: string; steps: number[]; allowed: boolean }
  /**
   * The user answered a remote server's elicitation request mid-tool-call —
   * `value` carries the form fields it asked for, or a bare decline. Resolves
   * the run's parked wait; owner-scoped like plan_approval, since bridge and
   * schedule runs never park (nobody is present to answer).
   */
  | {
      type: "elicitation_result";
      runId: string;
      requestId: string;
      action: "accept" | "decline";
      value?: Record<string, unknown>;
    }
  /**
   * Ask what is live: an external agent in the browser (answered with
   * run_active), and — for the thread this panel is showing — its driven tab,
   * its spend, a parked plan gate and the steers still waiting.
   *
   * `conversationId` is optional because of when this is first sent: `attach()`
   * fires it before `connect()`'s stored-id read has resolved, so at that point
   * the panel does not yet know its own thread. Absent, the worker falls back
   * to the shared slot, which is what a panel opening now is about to load
   * anyway. A conversation switch names it — that is the ask whose answer must
   * be about the thread THIS panel just moved to, not whatever another window
   * pointed the slot at.
   */
  | { type: "query_run"; conversationId?: string }
  /**
   * Summarize the conversation so far and append the summary to its transcript,
   * so later runs replay the summary instead of a budget-trimmed slice of the
   * raw messages. The worker does the work: it owns transcript persistence, and
   * the panel may close before a summarization call comes back.
   *
   * The thread is named, never resolved from the shared slot: which transcript
   * gets folded is routing, and with a panel open in every window that slot is
   * whatever the last one of them opened.
   */
  | { type: "compact"; conversationId: string }
  /**
   * Take the fold back while it is still summarizing. A compaction is a model
   * call over a long transcript — seconds where the panel can do nothing else
   * — so the wait needs the same way out every other wait here has (Esc, the
   * run's Stop). The worker holds the controller: the panel that asked may be
   * gone by the time a second one presses Esc.
   */
  | { type: "cancel_compact"; conversationId: string }
  /** Heartbeat — receiving it resets the worker's idle timer during long silences */
  | { type: "ping" };

// ── Events (background → side panel) ────────────────────────────────

/**
 * Payload shapes named once here — the agent loop and the panel store import
 * them instead of maintaining their own field-for-field copies.
 */

/** A remote MCP server's question, wire-shaped — any panel showing the thread
 *  renders it, and the answer routes back through elicitation_result. */
export interface ElicitationAsk {
  requestId: string;
  message: string;
  /** Which configured server asked — the card names it, so the question has a face. */
  serverName: string;
  /** JSON Schema for the fields wanted; absent/empty means accept carries {}. */
  requestedSchema?: Record<string, unknown>;
}

/** One finished tool call, as the panel renders it. */
export interface StepPayload {
  tool: string;
  summary: string;
  /** true = tool succeeded, false = tool failed, absent = neutral note (retry, warn) */
  ok?: boolean;
  /** Model-supplied arguments — the row's hint line and drill-down */
  args?: Record<string, unknown>;
  /** Result payload, truncated at the source. Behind a disclosure, never inline. */
  detail?: string;
  /** Screenshot data URLs — shown in the drill-down, dropped before storage */
  images?: string[];
}

/**
 * Which tab this run is driving — the panel is window-scoped and stays open
 * on every tab, so the run names its target instead of leaving it a mystery.
 */
export interface DrivingPayload {
  tabId: TabId;
  windowId: number;
  title: string;
  /** Hostname fallback for tabs that never set a title (PDFs, some file://). */
  url?: string;
  favIconUrl?: string;
}

/** The agent's checklist — replaces the previous one rather than appending. */
export interface PlanPayload {
  title?: string;
  steps: string[];
  /** Zero-based cursor, not evidence that earlier steps succeeded. */
  current: number;
  /** Verified results. Only old transcripts infer progress from the cursor. */
  completed?: number[];
  /** Sensitive steps the user reviews first. A checked step is allowed upfront. */
  confirm?: number[];
  /** Exact controls the user can inspect and approve in the plan. */
  targets?: { step: number; origin: string; label: string }[];
  /** Sensitive steps that ask once before they start. User choices, never model output. */
  deferred?: number[];
  declined?: number[];
}

/**
 * A plan parked on the user's yes. A re-ask is the hard case: the run is already
 * mid-list, so the card has to show what is done (`completed`) and what changed
 * (`previous`) — without both it reads as a restart of work the user watched
 * happen.
 */
export interface PlanApprovalPayload extends PlanPayload {
  /** A mid-run change big enough to need a fresh yes, not the first ask. */
  reapproval: boolean;
  /** The steps of the last plan the user was shown at a gate — absent on the
   *  first ask, when there is nothing to diff against. */
  previous?: string[];
  /** The model's own one-line "what's new that costs" — set only on a re-ask it
   *  flagged, so the card can say WHY instead of leaving the user to diff the
   *  two lists. Absent when the model sent none (the diff still carries it). */
  deviationReason?: string;
  /** Set when the run is parked on one action that commits the user, not on a
   *  plan. The plan card shows it on the current step, asking for that step. */
  action?: string;
  /** Displayed with the action so the user sees where it runs. */
  actionOrigin?: string;
  /** The site the action is on, when "allow on this site" is on offer. */
  site?: string;
}

export interface PlanApprovalOutcome {
  approved: boolean;
  feedback?: string;
  deferred?: number[];
  /** Only available on an action asking for a site grant. */
  allowSite?: boolean;
}

/** A run may ask more than once, including several times on the same step. */
export interface PendingPlanApproval extends PlanApprovalPayload {
  requestId: string;
}

export function validDeferredSteps(
  indices: unknown,
  ask: PendingPlanApproval,
): indices is number[] {
  if (ask.action !== undefined || !Array.isArray(indices) || indices.length > ask.steps.length)
    return false;
  const unique = new Set<unknown>(indices);
  return (
    unique.size === indices.length &&
    [...unique].every(
      (i) =>
        typeof i === "number" &&
        Number.isInteger(i) &&
        i >= 0 &&
        i < ask.steps.length &&
        !ask.completed?.includes(i) &&
        !ask.declined?.includes(i),
    )
  );
}

/**
 * An external client working in the browser — the bridge's delegated run, or a
 * direct-driving session. The panel shows this as a status band, because the
 * run it represents is already blinking the driven tab's favicon.
 */
export interface BridgeActive {
  clientId: string;
  runId: string;
  conversationId: string;
  /** run = a delegated task; direct = the client clicking through itself. */
  mode: "run" | "direct";
  /** The MCP client's name — the same label history shows on the thread. */
  client: string;
}

/**
 * The walkthrough a documented run left behind. Only the handle crosses the
 * wire — the frames are blobs in IndexedDB, which every extension context reads
 * for itself.
 */
export interface ArtifactPayload {
  recordingId: string;
  title: string;
  /** Documented steps, gaps included — what the card counts. */
  frames: number;
  status: RecordingStatus;
  sites: string[];
}

/** A message typed mid-run, waiting for the next tool boundary — its text and
 *  the same data-URL images a run carries. */
export interface QueuedSteerItem {
  id: string;
  text: string;
  images?: string[];
}

export type Event =
  /**
   * The resolved engine for this run — the concrete model id ("auto" is
   * already resolved) plus the effort when one is set. Emitted once, right
   * after provider setup, so the writer can stamp the run's summary with what
   * answered; the panel's display path ignores it (the composer chip shows the
   * live selection). The bridge's compact mirror drops it via its default case.
   */
  | { type: "engine"; model: string; effort?: ReasoningEffort }
  | ({ type: "driving" } & DrivingPayload)
  | { type: "token"; text: string }
  | { type: "reasoning"; text: string }
  /** A tool call is about to execute — the panel shows it as a live (spinning) row */
  | { type: "step_start"; tool: string; args?: Record<string, unknown> }
  | ({ type: "step" } & StepPayload)
  | ({ type: "plan" } & PlanPayload)
  | ({ type: "plan_approval" } & PendingPlanApproval)
  /**
   * The gate was answered — by whichever panel clicked. The card is armed in
   * every panel showing the thread, so the answer has to reach every one of
   * them too: without this the windows that did not click keep a prompt for a
   * question already settled, which is what a second window used to show for
   * the rest of the run. The worker records accepted feedback once and each
   * panel draws it in place of the question.
   */
  | { type: "plan_answered"; requestId: string; approved: boolean; feedback?: string }
  /** A remote MCP server asked the user for input mid-tool-call. Parked until
   *  an elicitation_result — the twin of the plan-approval card. */
  | ({ type: "elicitation" } & ElicitationAsk)
  /** Answered somewhere — every panel showing the thread disarms its card. */
  | { type: "elicitation_done"; requestId: string }
  /** A queued message was inserted into the conversation at a tool boundary */
  | ({ type: "injected" } & QueuedSteerItem)
  /**
   * The steering messages still waiting at a tool boundary, answered on
   * `query_run`. The queue lives in the worker, but its cards live in the
   * panel — a panel that closed and came back would otherwise show none of
   * them while the worker still delivers every one, leaving the user with a
   * committed message they can no longer take back.
   */
  | { type: "queued_steers"; items: QueuedSteerItem[] }
  /** The submitted run is waiting in the serial queue — position is 1-based. */
  | { type: "run_queued"; id: string; position: number }
  /**
   * The run's token spend SO FAR — running totals, not this turn's delta.
   * Absolute because a panel that opened mid-run has missed every delta and
   * would otherwise dress a live run in the last one's numbers; one of these
   * answers it completely, which is what `query_run` re-sends. `contextTokens`
   * is a different quantity riding along, not a slice of these: the size of the
   * conversation's context as the provider measured it on the newest turn.
   * Every turn re-sends the whole thread, so it is routinely far SMALLER than
   * this event's `input` — spend accumulates, a context does not. `cost` is
   * the running dollar estimate at list price — absent until a call prices,
   * and absent forever on a model the pricing table doesn't know (unknown is
   * not zero).
   */
  | { type: "usage"; input: number; output: number; contextTokens: number; cost?: number }
  /** kind is the classified provider failure — the bubble then shows its own lead line, no generic hint */
  | {
      type: "error";
      message: string;
      kind?: ErrorKind;
      /** user-initiated ending (driven tab closed) — no notification */ silent?: boolean;
      /**
       * The page the run lost, when losing it is what ended the run. It is the
       * error's own fix: Retry reopens this url instead of adopting whatever
       * tab the user has moved to since, so the task picks up on the page it
       * was actually about.
       */
      tab?: { title: string; url: string };
      /**
       * Nobody wrote copy for this one: a raw exception, or a provider failure
       * the classifier couldn't read — the same line loop.ts draws between
       * `log.warn` and `log.error`. Opt-in, so an anticipated condition added
       * later (a blocked page, a closed tab) never inherits it by default.
       * The bubble turns it into the "Report on GitHub" affordance.
       */
      unexpected?: boolean;
    }
  /** summary is the done tool's final answer — present when the model ends on a tool-only turn;
   *  question marks a run that ended on ask_user — its own notification already fired;
   *  stopped marks a user halt, so the settled band says "Stopped" and never claims "Done" */
  | { type: "done"; summary?: string; question?: boolean; stopped?: boolean }
  /** Who an external agent is in the browser — null when the browser is yours again */
  | { type: "run_active"; active: BridgeActive[] }
  /**
   * The run is documenting itself. Drives the REC state everywhere it shows —
   * the panel's run band, the driven tab's badge, the toolbar badge. Emitted
   * the moment the `document` tool arms, not at run start.
   */
  | { type: "recording"; on: boolean }
  /** A finished walkthrough — the run's deliverable, rendered as a card. */
  | ({ type: "artifact" } & ArtifactPayload)
  /**
   * A compaction finished. The summary message is already in storage (the panel
   * sees it through the transcript watch); these are the receipt's numbers, in
   * estimated tokens — `nothing` marks a conversation that was already short
   * enough, which is an answer, not a failure.
   */
  | { type: "compacted"; messages: number; before: number; after: number }
  | { type: "compact_failed"; message: string; nothing?: boolean };

/**
 * What actually crosses the port. The side panel is per-window, so a run's
 * events go to every open panel — `conversationId` says which thread they are
 * about, and a panel showing another one drops them. Absent means "for the
 * panel that asked": a reply to that panel's own command, which cannot be
 * misrouted because it was never broadcast.
 *
 * A stamp rather than an envelope, so an unstamped event still reads as a plain
 * `Event` at every handler.
 */
export type PanelMessage = (Event | { type: "chat_list"; open: boolean }) & {
  conversationId?: string;
};

// ── Port name ────────────────────────────────────────────────────────

export const PORT_NAME = "tabrunner";
