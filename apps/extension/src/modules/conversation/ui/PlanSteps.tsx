import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, ChevronRightIcon, DotIcon, XIcon } from "@/components/Icon";
import { labelCommits } from "@/modules/agent/commit-label";
import type { PlanPayload } from "@/shared/protocol";
import { boardRunHere, bridgeRunHere, type ConversationState } from "./store";

/** The footer owns this one plan. A reopened panel may not have adopted its id yet. */
export function livePlan(state: ConversationState) {
  const started = state.status === "running" ? state.runStartedAt : boardRunHere(state)?.startedAt;
  if (started == null || bridgeRunHere(state)) return;
  return state.messages.findLast(
    (m) => m.role === "plan" && (m.id === state.planMsgId || m.timestamp >= started),
  );
}

/** Only old transcripts used the cursor as a count. Never infer a check from it on new plans. */
export function planRows(plan: Partial<PlanPayload>) {
  const { steps = [], current = 0, completed, declined, deferred, confirm, targets } = plan;
  return steps.map((text, index) => {
    const refused = declined?.includes(index) === true;
    const done = !refused && (completed?.includes(index) ?? index < current);
    const pending = !done && !refused;
    const split = text.indexOf(": ");
    const heading = split > 0 ? text.slice(0, split) : text;
    const words = heading.split(/\s+/u);
    const consequential = confirm?.includes(index) === true;
    const sensitive = consequential || labelCommits(text);
    const long = words.length > 10 && !sensitive;
    const title = long ? `${words.slice(0, 7).join(" ")}…` : heading;
    const detail = long ? text : text.slice(heading.length + 2).trim();
    const target = targets?.find((t) => t.step === index);
    return {
      index,
      title,
      text,
      detail,
      target,
      consequential,
      done,
      refused,
      pending,
      deferred: pending && deferred?.includes(index) === true,
      // The disclosure is for instructions, never a price, destination or consequence.
      pinned: !!target || sensitive || /[@\p{Sc}\d]|\w\.\p{L}{2,}/u.test(detail),
    };
  });
}

type Row = ReturnType<typeof planRows>[number];

function PlanMark({ row, active }: { row: Row; active: boolean }) {
  const { t } = useTranslation();
  if (row.refused) return <XIcon className="text-neutral-600 dark:text-neutral-300" />;
  if (row.done)
    return (
      <>
        <CheckIcon className="text-brand-700 dark:text-brand-400" />
        <span className="sr-only">{t("plan.completed")}</span>
      </>
    );
  if (active) return <ChevronRightIcon className="telemetry" />;
  return <DotIcon filled className="text-neutral-500 dark:text-neutral-400" />;
}

const disclosure =
  "flex min-h-6 cursor-pointer list-none items-center gap-1 rounded text-left transition-colors hover:text-brand-700 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none dark:hover:text-brand-300";
const chevron = "shrink-0 transition-transform motion-reduce:transition-none";

/** A step keeps its text, destination and position as the decision becomes progress. */
export function PlanStep({
  row,
  checkbox,
  menu,
  change,
  active = false,
  next = false,
}: {
  row: Row;
  checkbox?: ReactNode;
  menu?: ReactNode;
  change?: string;
  active?: boolean;
  next?: boolean;
}) {
  const { t } = useTranslation();
  const { index, title, detail, target, done, refused, deferred, pinned } = row;
  const label = (
    <span className={`min-w-0 flex-1 ${done ? "line-through" : ""}`}>
      <span className="mr-1 tabular-nums">{index + 1}.</span>
      {title}
      {change && (
        <span className="ml-1.5 rounded bg-brand-100 px-1 text-xs font-medium text-brand-800 dark:bg-brand-900 dark:text-brand-200">
          {change}
        </span>
      )}
    </span>
  );
  const instructions = detail && (
    <p className="pb-1 text-xs whitespace-pre-wrap text-neutral-600 dark:text-neutral-300">
      {detail}
    </p>
  );
  return (
    <li
      aria-current={active ? "step" : undefined}
      className="flex items-start gap-1.5 [overflow-wrap:anywhere]"
    >
      {checkbox || (
        <span className="flex h-6 shrink-0 items-center">
          <PlanMark row={row} active={active} />
        </span>
      )}
      <div
        className={`min-w-0 flex-1 ${done || refused ? "text-neutral-600 dark:text-neutral-400" : "text-neutral-800 dark:text-neutral-100"}`}
      >
        <div className={active || checkbox ? "font-medium" : ""}>
          {detail && !pinned ? (
            <details className="group/step">
              <summary className={disclosure}>
                {label}
                <ChevronRightIcon className={`${chevron} group-open/step:rotate-90`} />
              </summary>
              {instructions}
            </details>
          ) : (
            <>
              <div className="flex min-h-6 items-center">{label}</div>
              {instructions}
            </>
          )}
        </div>
        {target && (
          <div className="mb-1 text-xs text-neutral-700 dark:text-neutral-200">
            <bdi className="font-medium">{t("plan.confirmClick", { target: target.label })}</bdi>
            {" · "}
            <bdi>{target.origin}</bdi>
          </div>
        )}
        {refused && <div className="pb-1 text-xs font-medium">{t("plan.declined")}</div>}
        {checkbox && row.consequential && !deferred && (
          <div className="pb-1 text-xs font-medium text-neutral-600 dark:text-neutral-300">
            {t("plan.onYourBehalf")}
          </div>
        )}
        {deferred && (checkbox || next) && (
          <div className="pb-1 text-xs font-medium text-amber-800 dark:text-amber-300">
            {t(next ? "plan.nextPause" : "plan.stepAsks")}
          </div>
        )}
      </div>
      {menu}
    </li>
  );
}

/** Closed in history. While running, keep just the current step and the next pause in view. */
export function PlanProgress({
  plan,
  live = false,
  parked = false,
}: {
  plan: Partial<PlanPayload>;
  live?: boolean;
  parked?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rows = planRows(plan);
  const active =
    live && !parked ? rows.find((r) => r.index === plan.current && r.pending) : undefined;
  const next = live && !parked ? rows.find((r) => r.deferred) : undefined;
  const peek = rows.filter((r) => r === active || r === next);
  const done = rows.filter((r) => r.done).length;
  const list = (visible: Row[]) => (
    <ol className="max-h-[min(28dvh,14rem)] overflow-y-auto px-1">
      {visible.map((row) => (
        <PlanStep key={row.index} row={row} active={row === active} next={row === next} />
      ))}
    </ol>
  );
  if (peek.length === rows.length)
    return (
      <div className="text-xs">
        {plan.title && (
          <h3 className="px-1 font-semibold [overflow-wrap:anywhere] text-neutral-700 dark:text-neutral-200">
            {plan.title}
          </h3>
        )}
        {list(peek)}
      </div>
    );
  return (
    <div
      className={
        live
          ? "text-xs"
          : "rounded-lg border border-neutral-200 px-2 py-1 text-xs dark:border-neutral-700"
      }
    >
      <details
        data-plan
        className="group/plan"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary
          className={`${disclosure} px-1 text-neutral-700 dark:text-neutral-200`}
          title={t("plan.peekToggle")}
        >
          <ChevronRightIcon className={`${chevron} group-open/plan:rotate-90`} />
          <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
            {plan.title || t("plan.title")}
          </span>
          <span className="shrink-0 tabular-nums text-neutral-600 dark:text-neutral-300">
            {live && !plan.title
              ? t("plan.peekMore", { done, pending: rows.filter((r) => r.pending).length })
              : t("plan.progress", { done, total: rows.length })}
          </span>
        </summary>
        {open && list(rows)}
      </details>
      {!open && peek.length > 0 && list(peek)}
    </div>
  );
}
