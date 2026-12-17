import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckIcon, ChevronRightIcon, Icon, XIcon } from "@/components/Icon";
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
  if (row.refused) return <XIcon size={16} className="text-neutral-600 dark:text-neutral-300" />;
  if (row.done) {
    return (
      <span className="grid size-4 place-items-center rounded-full border border-current text-brand-700 dark:text-brand-400">
        <CheckIcon size={12} />
        <span className="sr-only">{t("plan.completed")}</span>
      </span>
    );
  }
  if (active) {
    return (
      <Icon size={16} className="telemetry">
        <path d="M3 12h18m-7-7 7 7-7 7" />
      </Icon>
    );
  }
  return (
    <span className="size-3.5 rounded-full border border-neutral-500 dark:border-neutral-400">
      <span className="sr-only">{t("plan.pending")}</span>
    </span>
  );
}

const disclosure =
  "flex min-h-8 cursor-pointer list-none items-center gap-1 rounded text-left pointer-coarse:min-h-11 hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none active:bg-neutral-200 dark:hover:bg-neutral-800 dark:active:bg-neutral-700";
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
    <span className="min-w-0 flex-1 py-1.5">
      <span className="mr-1.5 text-neutral-600 tabular-nums dark:text-neutral-400">
        {index + 1}.
      </span>
      {active && (
        <span className="mr-1.5 inline-block rounded bg-amber-100 px-1.5 text-xs leading-5 font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {t("plan.now")}
        </span>
      )}
      {title}
      {change && (
        <span className="ml-1.5 rounded bg-brand-100 px-1 text-xs font-medium text-brand-800 dark:bg-brand-900 dark:text-brand-200">
          {change}
        </span>
      )}
    </span>
  );
  const instructions = detail && (
    <p className="pb-2 text-[13px] leading-5 font-normal whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
      {detail}
    </p>
  );
  return (
    <li
      aria-current={active ? "step" : undefined}
      className={`flex items-start gap-1.5 text-sm leading-5 [overflow-wrap:anywhere] ${
        active ? "bg-amber-50 dark:bg-amber-950/40" : ""
      } ${checkbox ? "" : "px-2"}`}
    >
      <span className="flex h-8 min-w-4 shrink-0 items-center justify-center pointer-coarse:h-11">
        {checkbox || <PlanMark row={row} active={active} />}
      </span>
      <div
        className={`min-w-0 flex-1 ${done || refused ? "text-neutral-600 dark:text-neutral-400" : "text-neutral-800 dark:text-neutral-100"}`}
      >
        <div className={active ? "font-semibold" : ""}>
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
              <div className="flex min-h-8 items-center pointer-coarse:min-h-11">{label}</div>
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
      {menu && <div className="flex h-8 items-center pointer-coarse:h-11">{menu}</div>}
    </li>
  );
}

/** The footer follows the current step, never the chat viewport or keyboard focus. */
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
  const [open, setOpen] = useState(live && !parked);
  const list = useRef<HTMLOListElement>(null);
  const rows = planRows(plan);
  const working = live && !parked;
  const active = working ? rows.find((r) => r.index === plan.current && r.pending) : undefined;
  const next = working ? rows.find((r) => r.deferred) : undefined;
  const done = rows.filter((r) => r.done).length;

  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!box || !row) return;
    const top = row.offsetTop;
    const room = box.clientHeight - row.offsetHeight;
    if (top < box.scrollTop || top > box.scrollTop + room) {
      box.scrollTop = top - Math.max(0, room / 2);
    }
  }, [active?.index, open]);

  const visible = open ? rows : rows.filter((r) => r === active || r === next);
  const steps = visible.length > 0 && (
    <ol
      ref={list}
      className="relative max-h-[min(26dvh,13rem)] rounded-b-xl divide-y divide-neutral-200 overflow-y-auto overscroll-contain border-t border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800"
    >
      {visible.map((row) => (
        <PlanStep key={row.index} row={row} active={row === active} next={row === next} />
      ))}
    </ol>
  );
  return (
    <div className="min-w-0 rounded-xl border border-neutral-200 bg-neutral-50 text-sm text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">
      <details
        data-plan
        className="group/plan"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className={`${disclosure} rounded-xl px-2 py-1.5`} title={t("plan.peekToggle")}>
          <ChevronRightIcon size={16} className={`${chevron} group-open/plan:rotate-90`} />
          <span
            className="line-clamp-2 min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]"
            title={plan.title}
          >
            {plan.title || t("plan.title")}
          </span>
          <span className="shrink-0 text-xs font-medium text-neutral-600 tabular-nums dark:text-neutral-300">
            {t("plan.progress", { done, total: rows.length })}
          </span>
        </summary>
        {open && steps}
      </details>
      {!open && steps}
    </div>
  );
}
