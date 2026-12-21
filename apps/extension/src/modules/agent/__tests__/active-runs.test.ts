import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireRun,
  answerElicitation,
  answerPlanApproval,
  canStartRun,
  getActiveRun,
  getOwnerRun,
  getRunById,
  listActiveRuns,
  MAX_ACTIVE_RUNS,
  releaseRun,
  setStepsAllowed,
} from "../active-runs";
import type { RunOwner } from "../active-runs";

function claim(conversationId: string, owner: RunOwner, ownerId: string, id?: string) {
  const result = acquireRun(conversationId, owner, ownerId, id);
  if (!result.ok) throw new Error(`Run rejected: ${conversationId}`);
  return result.run;
}

afterEach(() => {
  for (const run of listActiveRuns()) releaseRun(run);
});

describe("run admission", () => {
  it("allows distinct owners to overlap up to the four-run limit", () => {
    const panel = claim("panel-chat", "panel", "panel");
    const first = claim("first-chat", "bridge", "first-client");
    claim("second-chat", "bridge", "second-client");
    claim("schedule-chat", "schedule", "schedule-id");

    expect(listActiveRuns()).toHaveLength(MAX_ACTIVE_RUNS);
    expect(MAX_ACTIVE_RUNS).toBe(4);
    expect(getActiveRun("first-chat")).toBe(first);
    expect(getOwnerRun("panel", "panel")).toBe(panel);
    expect(getRunById(first.id)).toBe(first);
    expect(canStartRun("fifth-chat", "bridge", "third-client")).toBe(false);
    expect(acquireRun("fifth-chat", "bridge", "third-client").ok).toBe(false);
    releaseRun(panel);
    expect(canStartRun("fifth-chat", "bridge", "third-client")).toBe(true);
  });

  it("serializes the same owner or the same conversation, not the owner category", () => {
    const first = claim("shared-chat", "bridge", "client-a");
    expect(acquireRun("other-chat", "bridge", "client-a")).toEqual({ ok: false, active: first });
    expect(acquireRun("shared-chat", "bridge", "client-b")).toEqual({ ok: false, active: first });
    expect(acquireRun("other-chat", "bridge", "client-b").ok).toBe(true);
    expect(canStartRun("third-chat", "schedule", "client-a")).toBe(true);
  });

  it("keeps an aborted run admitted until its cleanup releases it", () => {
    const run = claim("chat", "bridge", "client");
    run.controller.abort();
    expect(getRunById(run.id)).toBe(run);
    expect(canStartRun("next-chat", "bridge", "client")).toBe(false);
    releaseRun(run);
    expect(canStartRun("next-chat", "bridge", "client")).toBe(true);
  });

  it("does not let a stale handle release the run that reused its ID", () => {
    const stale = claim("old-chat", "bridge", "client", "stable-id");
    releaseRun(stale);
    const current = claim("next-chat", "bridge", "client", "stable-id");
    releaseRun(stale);
    expect(getRunById("stable-id")).toBe(current);
    expect(acquireRun("third-chat", "bridge", "other-client", "stable-id")).toEqual({
      ok: false,
      active: current,
    });
  });

  it("starts external read admission open with a separate drain set for each run", () => {
    const a = claim("a-chat", "bridge", "a");
    const b = claim("b-chat", "bridge", "b");
    a.pendingReads.add(Promise.resolve());
    a.readsClosed = true;
    expect(b.pendingReads.size).toBe(0);
    expect(b.readsClosed).toBe(false);
  });
});

describe("run-scoped answers", () => {
  it("answers only the named panel approval and consumes it once", () => {
    const a = claim("a-chat", "panel", "panel-a");
    const b = claim("b-chat", "panel", "panel-b");
    const answerA = vi.fn();
    const answerB = vi.fn();
    const ask = {
      requestId: "request-a",
      steps: ["Send the invoice"],
      current: 0,
      reapproval: false,
    };
    a.planApproval = { ask, resolve: answerA };
    b.planApproval = { ask: { ...ask, requestId: "request-b" }, resolve: answerB };
    const reply = {
      type: "plan_approval",
      runId: a.id,
      requestId: ask.requestId,
      approved: true,
    } as const;
    expect(answerPlanApproval({ ...reply, runId: "missing" })).toBe(false);
    expect(answerPlanApproval({ ...reply, runId: a.conversationId })).toBe(false);
    expect(answerPlanApproval({ ...reply, runId: b.id })).toBe(false);
    expect(
      answerPlanApproval({
        ...reply,
        approved: false,
        feedback: " Use the work account ",
        deferred: [0],
      }),
    ).toBe(true);
    expect(answerA).toHaveBeenCalledExactlyOnceWith({
      approved: false,
      feedback: "Use the work account",
      deferred: [0],
    });
    expect(answerB).not.toHaveBeenCalled();
    expect(answerPlanApproval(reply)).toBe(false);
    expect(b.planApproval).toBeDefined();

    // The next question can even have the same steps. The old yes is still spent.
    a.planApproval = { ask: { ...ask, requestId: "next" }, resolve: answerA };
    expect(answerPlanApproval(reply)).toBe(false);
    expect(answerPlanApproval({ ...reply, requestId: "next", deferred: [0] })).toBe(true);
    expect(answerA).toHaveBeenLastCalledWith({ approved: true, deferred: [0] });
  });

  it("leaves the question open on malformed and conflicting panel answers", () => {
    const panel = claim("chat", "panel", "panel");
    const resolve = vi.fn();
    const ask = {
      requestId: "ask",
      steps: ["Open", "Send", "Close"],
      current: 1,
      completed: [0],
      declined: [2],
      reapproval: false,
    };
    panel.planApproval = { ask, resolve };
    const reply = {
      type: "plan_approval",
      runId: panel.id,
      requestId: ask.requestId,
      approved: true,
    } as const;
    for (const deferred of [[-1], [0.5], [0], [2], [3], [1, 1]]) {
      expect(answerPlanApproval({ ...reply, deferred })).toBe(false);
    }
    // @ts-expect-error A malformed port command must not turn a string into a yes.
    expect(answerPlanApproval({ ...reply, approved: "false" })).toBe(false);
    // @ts-expect-error An untyped sender can supply a malformed list.
    expect(answerPlanApproval({ ...reply, deferred: "0" })).toBe(false);
    // @ts-expect-error Invalid feedback must not become a rejection or throw.
    expect(answerPlanApproval({ ...reply, approved: false, feedback: 42 })).toBe(false);
    expect(answerPlanApproval({ ...reply, feedback: "Actually, no" })).toBe(false);
    expect(answerPlanApproval({ ...reply, allowSite: true })).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    expect(panel.planApproval?.ask).toBe(ask);
  });

  it("does not treat a displayed origin as a site-wide offer or accept plan choices on one action", () => {
    const panel = claim("chat", "panel", "panel");
    const resolve = vi.fn();
    const ask = {
      requestId: "ask",
      steps: ["Send"],
      current: 0,
      reapproval: false,
      action: "Send",
      actionOrigin: "https://mail.example",
    };
    panel.planApproval = { ask, resolve };
    const reply = {
      type: "plan_approval",
      runId: panel.id,
      requestId: ask.requestId,
      approved: true,
    } as const;
    expect(answerPlanApproval({ ...reply, deferred: [0] })).toBe(false);
    expect(answerPlanApproval({ ...reply, allowSite: true })).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    panel.planApproval = { ask: { ...ask, site: "mail.example" }, resolve };
    expect(answerPlanApproval({ ...reply, allowSite: true })).toBe(true);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ approved: true, allowSite: true });
  });

  it("rejects approval answers after abort or from a non-panel owner", () => {
    const panel = claim("panel-chat", "panel", "panel");
    const bridge = claim("bridge-chat", "bridge", "client");
    const resolve = vi.fn();
    const ask = { requestId: "ask", steps: ["Send"], current: 0, reapproval: false };
    panel.planApproval = { ask, resolve };
    bridge.planApproval = { ask, resolve };
    panel.controller.abort();
    const reply = { type: "plan_approval", requestId: ask.requestId, approved: true } as const;
    expect(answerPlanApproval({ ...reply, runId: panel.id })).toBe(false);
    expect(answerPlanApproval({ ...reply, runId: bridge.id })).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("routes live step permissions only to a panel run with a control", () => {
    const panel = claim("panel-chat", "panel", "panel");
    const bridge = claim("bridge-chat", "bridge", "client");
    const schedule = claim("schedule-chat", "schedule", "schedule");
    const update = vi.fn(() => true);
    panel.setStepsAllowed = update;
    bridge.setStepsAllowed = update;
    schedule.setStepsAllowed = update;
    expect(setStepsAllowed(panel.id, [1, 1, 2], true)).toBe(true);
    expect(update).toHaveBeenCalledExactlyOnceWith([1, 2], true);
    expect(setStepsAllowed(bridge.id, [1], true)).toBe(false);
    expect(setStepsAllowed(schedule.id, [1], true)).toBe(false);
    expect(setStepsAllowed("missing", [1], true)).toBe(false);
    for (const steps of [[], [-1], [0.5], ["1"], "1"]) {
      expect(setStepsAllowed(panel.id, steps, true)).toBe(false);
    }
    expect(setStepsAllowed(panel.id, [1], "true")).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    panel.controller.abort();
    expect(setStepsAllowed(panel.id, [1], true)).toBe(false);
    panel.setStepsAllowed = undefined;
    expect(setStepsAllowed(panel.id, [1], true)).toBe(false);
  });

  it("requires the run and request IDs to match an elicitation", () => {
    const a = claim("a-chat", "panel", "a");
    const b = claim("b-chat", "panel", "b");
    const answerA = vi.fn();
    const answerB = vi.fn();
    a.elicitation = { requestId: "request-a", resolve: answerA };
    b.elicitation = { requestId: "request-b", resolve: answerB };
    expect(answerElicitation(a.id, "request-b", "accept", { account: "work" })).toBe(false);
    expect(answerElicitation(b.id, "request-a", "accept")).toBe(false);
    expect(answerElicitation(a.id, "request-a", "accept", { account: "work" })).toBe(true);
    expect(answerA).toHaveBeenCalledExactlyOnceWith({
      action: "accept",
      value: { account: "work" },
    });
    expect(answerB).not.toHaveBeenCalled();
    expect(answerElicitation(a.id, "request-a", "accept")).toBe(false);
    expect(answerElicitation(b.id, "request-b", "decline", { ignored: true })).toBe(true);
    expect(answerB).toHaveBeenCalledExactlyOnceWith({ action: "decline" });
  });

  it("rejects elicitation answers after abort or from a non-panel owner", () => {
    const panel = claim("panel-chat", "panel", "panel");
    const bridge = claim("bridge-chat", "bridge", "client");
    const resolve = vi.fn();
    panel.elicitation = { requestId: "request", resolve };
    bridge.elicitation = { requestId: "request", resolve };
    panel.controller.abort();
    expect(answerElicitation(panel.id, "request", "accept")).toBe(false);
    expect(answerElicitation(bridge.id, "request", "accept")).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });
});
