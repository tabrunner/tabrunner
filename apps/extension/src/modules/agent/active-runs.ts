import { createLogger } from "@/lib/logger";
import {
  validDeferredSteps,
  type Command,
  type PendingPlanApproval,
  type PlanApprovalOutcome,
  type QueuedSteerItem,
} from "@/shared/protocol";

const log = createLogger("runs");

export const BRIDGE_DISCONNECTED = "bridge-disconnected";

export type RunOwner = "panel" | "bridge" | "schedule";

/** Browser work is bounded separately from each provider's stream gate. */
export const MAX_ACTIVE_RUNS = 4;

/** Each live task keeps its controls until its final cleanup has finished. */
export interface ActiveRun {
  id: string;
  conversationId: string;
  owner: RunOwner;
  ownerId: string;
  controller: AbortController;
  readsClosed: boolean;
  pendingReads: Set<Promise<unknown>>;
  /** Messages typed mid-run, drained by the loop at each tool boundary. */
  injectedQueue: QueuedSteerItem[];
  /** Spend accumulates; contextTokens is the latest turn's input size. */
  usage: { input: number; output: number; contextTokens: number; cost?: number };
  planApproval?: {
    ask: PendingPlanApproval;
    resolve: (answer: PlanApprovalOutcome) => void;
  };
  /** Changed by the panel's live plan checkboxes while the loop is running. */
  setStepsAllowed?: (steps: number[], allowed: boolean) => boolean;
  elicitation?: {
    requestId: string;
    resolve: (result: { action: "accept" | "decline"; value?: Record<string, unknown> }) => void;
  };
}

const active = new Map<string, ActiveRun>();
const releaseListeners = new Set<(run: ActiveRun) => void>();

export function onRunReleased(cb: (run: ActiveRun) => void): () => void {
  releaseListeners.add(cb);
  return () => releaseListeners.delete(cb);
}

export function listActiveRuns(): ActiveRun[] {
  return [...active.values()];
}

export function getRunById(id: string): ActiveRun | null {
  return active.get(id) ?? null;
}

export function getActiveRun(conversationId: string): ActiveRun | null {
  return listActiveRuns().find((run) => run.conversationId === conversationId) ?? null;
}

export function getOwnerRun(owner: RunOwner, ownerId: string): ActiveRun | null {
  return listActiveRuns().find((run) => run.owner === owner && run.ownerId === ownerId) ?? null;
}

function conflict(conversationId: string, owner: RunOwner, ownerId: string): ActiveRun | null {
  return (
    getActiveRun(conversationId) ??
    getOwnerRun(owner, ownerId) ??
    (active.size >= MAX_ACTIVE_RUNS ? (active.values().next().value ?? null) : null)
  );
}

export function canStartRun(conversationId: string, owner: RunOwner, ownerId: string): boolean {
  return conflict(conversationId, owner, ownerId) === null;
}

export type AcquireResult = { ok: true; run: ActiveRun } | { ok: false; active: ActiveRun };

/** Admission is synchronous: no other task can acquire between the check and claim. */
export function acquireRun(
  conversationId: string,
  owner: RunOwner,
  ownerId: string,
  id: string = crypto.randomUUID(),
): AcquireResult {
  const holder = active.get(id) ?? conflict(conversationId, owner, ownerId);
  if (holder) return { ok: false, active: holder };
  const run: ActiveRun = {
    id,
    conversationId,
    owner,
    ownerId,
    controller: new AbortController(),
    readsClosed: false,
    pendingReads: new Set(),
    injectedQueue: [],
    usage: { input: 0, output: 0, contextTokens: 0 },
  };
  active.set(id, run);
  log.debug("run acquired", { conversationId, owner });
  return { ok: true, run };
}

/** Call only after draining work and releasing this run's browser resources. */
export function releaseRun(run: ActiveRun): void {
  if (active.get(run.id) !== run) return;
  active.delete(run.id);
  for (const cb of releaseListeners) cb(run);
}

/** A late reply from another window must never answer the next ask in the same run. */
export function answerPlanApproval({
  runId,
  requestId,
  approved,
  feedback,
  allowSite,
  deferred,
}: Extract<Command, { type: "plan_approval" }>): boolean {
  const run = active.get(runId);
  // Panel and scheduled runs wait for the panel. The bridge relays its own.
  if (!run || run.owner === "bridge" || run.controller.signal.aborted || !run.planApproval)
    return false;
  const { ask, resolve } = run.planApproval;
  if (
    typeof runId !== "string" ||
    !runId ||
    typeof requestId !== "string" ||
    !requestId ||
    ask.requestId !== requestId ||
    typeof approved !== "boolean" ||
    (feedback !== undefined && (approved || typeof feedback !== "string" || !feedback.trim())) ||
    (allowSite !== undefined && typeof allowSite !== "boolean") ||
    (allowSite && (!approved || ask.action === undefined || !ask.site)) ||
    (deferred !== undefined && ((!approved && !feedback) || !validDeferredSteps(deferred, ask)))
  )
    return false;

  run.planApproval = undefined;
  resolve({
    approved,
    ...(feedback ? { feedback: feedback.trim() } : {}),
    ...(allowSite ? { allowSite } : {}),
    ...(ask.action === undefined && (approved || feedback)
      ? { deferred: deferred ?? ask.deferred }
      : {}),
  });
  return true;
}

function validStepIndexes(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((i) => typeof i === "number" && Number.isInteger(i) && i >= 0)
  );
}

/** Panel-only: allow or ask again for sensitive steps while a run is live. */
export function setStepsAllowed(runId: string, steps: unknown, allowed: unknown): boolean {
  const run = active.get(runId);
  if (
    !run ||
    run.owner !== "panel" ||
    run.controller.signal.aborted ||
    !run.setStepsAllowed ||
    typeof runId !== "string" ||
    !runId ||
    typeof allowed !== "boolean" ||
    !validStepIndexes(steps)
  )
    return false;
  return run.setStepsAllowed([...new Set(steps)], allowed);
}

export function answerElicitation(
  runId: string,
  requestId: string,
  action: "accept" | "decline",
  value?: Record<string, unknown>,
): boolean {
  const run = active.get(runId);
  if (
    run?.owner !== "panel" ||
    run.controller.signal.aborted ||
    run.elicitation?.requestId !== requestId
  ) {
    return false;
  }
  const elicitation = run.elicitation;
  run.elicitation = undefined;
  elicitation.resolve({ action, ...(action === "accept" && value ? { value } : {}) });
  return true;
}
