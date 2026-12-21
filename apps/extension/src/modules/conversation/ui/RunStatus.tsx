import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import {
  boardQuestionHere,
  boardRunHere,
  bridgeRunHere,
  livePlan,
  useConversationStore,
} from "./store";
import { DrivenTabChip } from "./DrivenTabChip";
import { PlanProgress } from "./PlanSteps";
import { ContextGauge } from "./ContextGauge";
import { usageParts } from "../usage-parts";
import { useNow, useQueueBusy } from "./hooks";
import { TipLine } from "@/modules/tips/ui";
import { Button } from "@/components/Button";
import type { BridgeActive } from "@/shared/protocol";
import { EFFORT_LABEL_KEYS } from "@/modules/providers/types";
import { formatDuration } from "@/lib/format";

export function RunStatus() {
  const { t } = useTranslation();
  const status = useConversationStore((s) => s.status);
  const runStartedAt = useConversationStore((s) => s.runStartedAt);
  const runEndedAt = useConversationStore((s) => s.runEndedAt);
  const runStopped = useConversationStore((s) => s.runStopped);
  const replanning = useConversationStore((s) => s.replanning);
  const recording = useConversationStore((s) => s.recording);
  const usage = useConversationStore((s) => s.usage);
  const bridgeActive = useConversationStore(bridgeRunHere);
  // Selecting only the plan message (reference-stable until rewritten) keeps
  // this bar from re-rendering on every unrelated message churn mid-run.
  const plan = useConversationStore(livePlan);
  // Parked states: a mid-run plan approval keeps the run open but blocked on
  // the user; an ask_user ends it with the question still open. Both speak
  // "waiting", never the working shimmer/pulse.
  const awaitingApproval = useConversationStore((s) => s.planApproval !== null);
  // Only a plan review carries its own full card in the transcript. An action
  // ask expands the current step inside the footer's plan card.
  const planInCard = useConversationStore(
    (s) => s.planApproval !== null && s.planApproval.action === undefined,
  );
  const actionAsk = useConversationStore((s) =>
    s.planApproval?.action !== undefined ? s.planApproval : null,
  );
  const canAllowSteps = useConversationStore(
    (s) => s.status === "running" || boardRunHere(s)?.owner === "panel",
  );
  const elicitation = useConversationStore((s) => s.elicitation);
  const awaitingAnswer = useConversationStore(boardQuestionHere) !== undefined;
  // A crowded footer (queued lines, a queued run, a stop-redirect in transit)
  // evicts the band's tip — one shared rule, see useQueueBusy.
  const queueBusy = useQueueBusy();
  // A reopened panel holds no run state of its own — these ambient records
  // stand in. The board names a run still in flight on this conversation (its
  // startedAt drives the elapsed clock; the plan peek reads the transcript as
  // of reopen, not a stream); the index row keeps the summary of the run that
  // ended while the panel was away, retired by the next user message.
  const boardRun = useConversationStore(boardRunHere);
  const stop = useConversationStore((s) => s.stop);
  const lastRun = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.lastRun,
  );
  // The last tab a run worked — most recently driven first. The finished band
  // offers the one move left once the work is done: go look at it.
  const lastTab = useConversationStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.tabs?.[0],
  );

  // This panel's own run when it has one; the board's record of the run it
  // reopened into otherwise — but never a bridge session's: that one keeps its
  // own band, which names the client and this one cannot.
  const localLive = status === "running" && runStartedAt !== null;
  const liveStartedAt = localLive
    ? runStartedAt
    : !bridgeActive && boardRun
      ? boardRun.startedAt
      : null;
  const queued = useConversationStore((s) => s.queuedRun !== null);
  const now = useNow(liveStartedAt !== null && !queued);
  // While waiting for a slot, QueueCards owns the status and cancellation.
  if (queued) return null;
  // Parked speaks "waiting": the armed approval card (panel memory, re-armed
  // on reconnect) or the board's mark (a run parked while this panel was away).
  // An unanswered ask_user ends the run — it joins here, never the working verb.
  const awaiting =
    awaitingApproval || boardRun?.awaiting === true || awaitingAnswer || elicitation !== null;

  // A running approximation, not the run's total: this counts the usage events
  // THIS panel received, and mid-run nobody has published the authoritative sum
  // yet (the writer stamps it at the end). A panel that joined a run already in
  // flight therefore counts low until it settles — see the settled band below,
  // which swaps in the writer's complete number the moment the run ends.
  // Money rides the same line, after the tokens it prices. Absent on an
  // unpriced model: no estimate, never a fake $0.00.
  const liveUsage = usageParts(usage).join(" · ");

  // What the last run cost, kept up after it ends: while it streams the numbers
  // move too fast to read, and they are gone by the time you look.
  if (liveStartedAt === null) {
    // An external agent's work outranks the last run's summary — it is
    // happening now, and the browser is not the user's while it does. This is
    // the same run already blinking the driven tab's favicon, named here.
    if (bridgeActive) return <BridgeActiveBand active={bridgeActive} />;
    // This panel watched its run end; otherwise the stored summary of the run
    // that ended while the panel was closed stands in — same band either way.
    // A live error marks the band failed: "Done" over a 429 reads as a lie.
    //
    // The TOKENS come from the writer whenever it has stamped them; `usage`
    // stands in for the tick between the settle and that stamp landing. Both
    // say the same thing now — `usage` is the run's running total, kept on the
    // worker's run slot and re-sent whole on `query_run`, so a panel that
    // joined mid-run (a pill click, a notification, a second window) holds the
    // same figure as the one that dispatched. It used to be this panel's own
    // sum of the deltas it happened to witness, which is how a band could read
    // "3m 25s · 15.9k" for a run whose last turn alone sent 15.6k.
    const finished =
      runStartedAt !== null && runEndedAt !== null
        ? {
            startedAt: runStartedAt,
            endedAt: runEndedAt,
            input: lastRun?.input ?? usage.input,
            output: lastRun?.output ?? usage.output,
            ok: status !== "error",
            stopped: runStopped,
            // The engine rides the writer's stamp, which lands a tick after the
            // settle — same fill-in pattern as the token totals above.
            model: lastRun?.model,
            effort: lastRun?.effort,
            cost: lastRun?.cost ?? usage.cost,
          }
        : lastRun;
    if (!finished) return null;
    const receipt = [
      formatDuration(finished.endedAt - finished.startedAt),
      ...usageParts(finished),
    ];
    const failed = finished.ok === false;
    // The ink is the panel's one quiet-text pair, not its inverse: this band
    // carries the verdict, and at neutral-400/500 it read fainter than the gold
    // measurement beside it — the number out-shouting the outcome.
    return (
      <div className="arrive flex flex-col gap-0.5 border-t border-neutral-100 px-3 py-1.5 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
        {/* Wraps: the receipt is as long as "3.5M de entrada · 5.3k de saída"
            and a 360px panel cannot hold it beside "Interrompido". It breaks
            between its parts only, and the no-break space before each dot
            leaves the dot ending a line instead of starting the next. */}
        <div className="flex flex-wrap items-center gap-x-2">
          {/* Two states earn an accent here, and only these two: red for a run
              that failed, gold for the one outcome still asking something of
              the user. "Done"/"Stopped" want no colour — nothing is owed. */}
          <span
            className={
              awaitingAnswer
                ? "text-amber-700 dark:text-amber-300"
                : failed
                  ? "text-red-600 dark:text-red-400"
                  : undefined
            }
          >
            {awaitingAnswer
              ? t("run.awaitingAnswer")
              : failed
                ? t("run.failed")
                : finished.stopped === true
                  ? t("run.stopped")
                  : t("run.finished")}
          </span>
          {/* What answered — identity, not measurement, so it stays out of the
              gold telemetry AND off this crowded first row: it rides the gauge's
              row below, where a wire id has room to truncate. */}
          <span className="telemetry" title={t("run.usageTip")}>
            {receipt.map((part, i) => (
              <Fragment key={part}>
                {i > 0 && "\u00a0· "}
                <span className="whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </span>
        </div>
        {/* The tab the work happened on, named — same row and same chip the live
            band wears, so the run's target doesn't vanish the moment it ends. */}
        <DrivenTabChip tab={lastTab} />
        {/* Bottom row: what answered on the left (the wire id, honest over a
            marketing name, effort appended when set), the gauge on the right —
            the number is what you read LAST, after the outcome and the
            checklist, when the only question left is whether the next message
            still fits. The band outlives the run, so both are still there when
            you go to type it. The gauge's own wrapper right-aligns, so the
            model's flex-1 just has to yield it. */}
        <div className="flex items-center gap-2">
          {finished.model && (
            <span
              className="min-w-0 flex-1 truncate"
              title={
                finished.effort
                  ? `${finished.model} · ${t(EFFORT_LABEL_KEYS[finished.effort])}`
                  : finished.model
              }
            >
              {finished.model}
              {finished.effort ? ` · ${t(EFFORT_LABEL_KEYS[finished.effort])}` : ""}
            </span>
          )}
          <ContextGauge />
        </div>
      </div>
    );
  }

  const parked = awaiting && !replanning;
  let statusLabel = t("board.working");
  if (replanning) statusLabel = t("run.revisingPlan");
  else if (parked) {
    statusLabel = t(elicitation || awaitingAnswer ? "run.awaitingAnswer" : "run.awaitingApproval");
  }

  return (
    <div className="arrive flex flex-col gap-1 border-t border-neutral-200 bg-white px-3 py-2 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="flex items-center gap-2 text-sm">
        <span aria-hidden className="inline-block size-2 shrink-0 rounded-full bg-amber-400" />
        <span
          role="status"
          className={`min-w-0 flex-1 font-medium ${
            parked ? "text-amber-800 dark:text-amber-300" : "text-neutral-800 dark:text-neutral-100"
          }`}
        >
          {statusLabel}
        </span>
        {recording && (
          <span className="telemetry ml-auto flex shrink-0 items-center gap-1 text-[11px] font-semibold tracking-wide">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400" />
            {t("walkthrough.rec")}
          </span>
        )}
        <span
          className={`shrink-0 text-xs text-neutral-600 tabular-nums dark:text-neutral-400 ${
            recording ? "" : "ml-auto"
          }`}
          aria-hidden="true"
        >
          {formatDuration(now - liveStartedAt)}
        </span>
        {/* The composer's send/stop morphs away the moment a draft exists, so
            the band carries the one Stop that is always there — same control
            the bridge band already wears. */}
        <Button size="sm" variant="quiet-brand" className="-my-1 shrink-0" onClick={stop}>
          {t("chat.stop")}
        </Button>
      </div>
      <DrivenTabChip />
      {/* One list per screen: at the plan gate the approval card right above
          carries the same steps WITH what's done and what changed, and a second
          copy of them 40px below is the clutter that made the ask hard to read.
          The band keeps what only it has — the amber status, the clock, Stop. */}
      {plan?.steps && !planInCard && !replanning && (
        <PlanProgress
          key={`${plan.id}:${parked}`}
          plan={plan}
          live
          parked={parked}
          ask={actionAsk}
          interactive={canAllowSteps}
        />
      )}
      {/* What the run has spent (left) beside how full the chat is (right), one
          row, so the two numbers that look alike are read together: the spend
          counts the chat again on every step. Same corner as the settled
          band's gauge, so it does not move when the run ends. The gauge drops
          to a line of its own, still on the right, before the spend loses its
          price to an ellipsis. The row steps aside while it has neither. */}
      <div className="flex flex-wrap items-center justify-end gap-x-2 text-xs text-neutral-500 empty:hidden dark:text-neutral-400">
        {liveUsage && (
          <span className="mr-auto" title={t("run.usageTip")} aria-hidden="true">
            {liveUsage}
          </span>
        )}
        <ContextGauge />
      </div>
      {/* The working band is the one place the user watches while waiting —
          Claude Code's spinner-tip slot; idle/composer gets the same line. */}
      {!queueBusy && !awaiting && !plan && (
        <TipLine className="text-neutral-600 dark:text-neutral-400" />
      )}
    </div>
  );
}

/**
 * An external client is working in the browser and this panel is not the one
 * doing it — a bridge run or a direct-driving session. The driven tab already
 * carries the mark (blinking favicon dot, on-page badge); this band is the
 * panel's view of the same run: who it is, and that the user can take the
 * browser back.
 */
function BridgeActiveBand({ active }: { active: BridgeActive }) {
  const { t } = useTranslation();
  const stop = useConversationStore((s) => s.stop);
  return (
    <div
      role="status"
      aria-live="polite"
      className="arrive flex items-center gap-2 border-t border-brand-200 bg-brand-50 px-3 py-2 dark:border-brand-900 dark:bg-brand-950/60"
    >
      {/* The one motion — a breathing dot. Nothing is streaming, so the copy is
          still; the dot carries the "alive" signal the live band gives its
          shimmering verb. */}
      <span className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-400 motion-reduce:animate-none" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-neutral-800 dark:text-neutral-100">
        {active.mode === "direct"
          ? t("run.bridgeDriving", { client: active.client })
          : t("run.bridgeTask", { client: active.client })}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0"
        onClick={stop}
        title={t("run.bridgeStopTitle")}
      >
        {t("chat.stop")}
      </Button>
    </div>
  );
}
