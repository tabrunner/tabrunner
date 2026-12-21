import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActionMenu } from "@/components/ActionMenu";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { CheckIcon, ChevronRightIcon, Icon, XIcon } from "@/components/Icon";
import { Popover } from "@/components/Popover";
import { TextArea } from "@/components/TextArea";
import { labelCommits } from "@/modules/agent/commit-label";
import type { PendingPlanApproval, PlanPayload } from "@/shared/protocol";
import { useConversationStore } from "./store";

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
    const sensitive = confirm?.includes(index) === true || labelCommits(text);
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
      sensitive,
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
    <span className="size-1.5 rounded-full bg-neutral-400 dark:bg-neutral-500">
      <span className="sr-only">{t("plan.pending")}</span>
    </span>
  );
}

const disclosure =
  "flex min-h-8 cursor-pointer list-none items-center gap-1 rounded text-left pointer-coarse:min-h-11 hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none active:bg-neutral-200 dark:hover:bg-neutral-800 dark:active:bg-neutral-700";
const chevron = "shrink-0 transition-transform motion-reduce:transition-none";

function CommentIcon() {
  return (
    <Icon size={16}>
      <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" />
    </Icon>
  );
}

/**
 * What the run is about to do on the current step: allow the whole step,
 * decline it, or leave a note for the model. The overflow holds broader grants.
 */
function ActionAsk({
  ask,
  otherSensitive,
}: {
  ask: PendingPlanApproval;
  otherSensitive: number[];
}) {
  const { t } = useTranslation();
  const pending = useConversationStore((s) => s.planAnswerPending);
  const failed = useConversationStore((s) => s.planAnswerFailed);
  const approve = useConversationStore((s) => s.approvePlan);
  const reject = useConversationStore((s) => s.rejectPlan);
  const revise = useConversationStore((s) => s.revisePlan);
  const setStepsAllowed = useConversationStore((s) => s.setStepsAllowed);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const origin = ask.actionOrigin || ask.site;
  const allowAll = () => {
    approve();
    if (otherSensitive.length) setStepsAllowed(otherSensitive, true);
  };
  const menu = [
    ...(ask.site
      ? [
          {
            label: t("plan.confirmAllowSite", { site: ask.site }),
            icon: <CheckIcon />,
            onClick: () => approve(true),
          },
        ]
      : []),
    ...(otherSensitive.length
      ? [
          {
            label: t("plan.allowAllSensitive"),
            icon: <CheckIcon />,
            onClick: allowAll,
          },
        ]
      : []),
  ];
  return (
    <div className="flex flex-col gap-1.5 pb-2">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="font-medium whitespace-pre-wrap">{ask.action}</p>
          {origin && <bdi className="text-xs text-neutral-700 dark:text-neutral-200">{origin}</bdi>}
        </div>
        {menu.length > 0 && (
          <ActionMenu label={t("plan.moreActions")} disabled={pending} items={menu} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" className="min-h-8 px-3" disabled={pending} onClick={() => approve()}>
          {t("plan.confirmAllow")}
        </Button>
        <Button
          size="sm"
          className="min-h-8"
          variant="ghost"
          disabled={pending}
          onClick={() => reject()}
        >
          {t("plan.confirmDecline")}
        </Button>
        <Popover
          open={noteOpen}
          onOpenChange={(open) => {
            setNoteOpen(open);
            if (!open) setNote("");
          }}
          trigger={
            <Button
              size="icon"
              variant="ghost"
              disabled={pending}
              title={t("plan.addNote")}
              aria-label={t("plan.addNote")}
            >
              <CommentIcon />
            </Button>
          }
        >
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const text = note.trim();
              if (!text || pending) return;
              revise(text);
              setNoteOpen(false);
              setNote("");
            }}
          >
            <TextArea
              rows={3}
              autoFocus
              aria-label={t("plan.addNote")}
              placeholder={t("plan.notePlaceholder")}
              value={note}
              disabled={pending}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => setNoteOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={pending || !note.trim()}>
                {t("plan.sendNote")}
              </Button>
            </div>
          </form>
        </Popover>
      </div>
      {failed && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {t("plan.answerFailed")}
        </p>
      )}
      {pending && (
        <p role="status" className="text-xs text-neutral-600 dark:text-neutral-300">
          {t("plan.answerPending")}
        </p>
      )}
    </div>
  );
}

/** A step keeps its text, destination and position as the decision becomes progress. */
export function PlanStep({
  row,
  checkbox,
  change,
  approval,
  active = false,
  next = false,
}: {
  row: Row;
  checkbox?: ReactNode;
  change?: string;
  approval?: ReactNode;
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
      className={`flex items-start gap-1.5 px-1.5 text-sm leading-5 [overflow-wrap:anywhere] ${
        active ? "bg-amber-50 dark:bg-amber-950/40" : ""
      }`}
    >
      <span className="flex h-8 w-6 min-w-6 shrink-0 items-center justify-center pointer-coarse:h-11">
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
        {approval}
        {target && !approval && (
          <div className="mb-1 text-xs text-neutral-700 dark:text-neutral-200">
            <bdi className="font-medium">{t("plan.confirmClick", { target: target.label })}</bdi>
            {" · "}
            <bdi>{target.origin}</bdi>
          </div>
        )}
        {refused && <div className="pb-1 text-xs font-medium">{t("plan.declined")}</div>}
        {deferred && (checkbox || next) && (
          <div className="pb-1 text-xs font-medium text-amber-800 dark:text-amber-300">
            {t(next ? "plan.nextPause" : "plan.stepAsks")}
          </div>
        )}
      </div>
    </li>
  );
}

/** The footer follows the current step, never the chat viewport or keyboard focus. */
export function PlanProgress({
  plan,
  live = false,
  parked = false,
  ask = null,
  interactive = live,
}: {
  plan: Partial<PlanPayload>;
  live?: boolean;
  parked?: boolean;
  ask?: PendingPlanApproval | null;
  /** Panel-owned runs can toggle step permissions; a schedule run cannot. */
  interactive?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(live && !parked);
  const list = useRef<HTMLOListElement>(null);
  const setStepsAllowed = useConversationStore((s) => s.setStepsAllowed);
  const rows = planRows(plan);
  const active = live ? rows.find((r) => r.index === plan.current && r.pending) : undefined;
  const next = live && !parked ? rows.find((r) => r.deferred) : undefined;
  const asking = live && ask && ask.action !== undefined ? ask : null;
  const otherSensitive = asking
    ? rows.filter((r) => r.pending && r.sensitive && r.deferred && r !== active).map((r) => r.index)
    : [];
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
      {visible.map((row) => {
        const isActive = row === active;
        const isAsking = isActive && asking !== null;
        return (
          <PlanStep
            key={row.index}
            row={row}
            active={isActive}
            next={row === next}
            checkbox={
              interactive && row.pending && row.sensitive && !isAsking ? (
                <Checkbox
                  checked={!row.deferred}
                  label={t("plan.selectStep", { number: row.index + 1, title: row.title })}
                  onCheckedChange={(selected) => setStepsAllowed([row.index], selected)}
                />
              ) : undefined
            }
            approval={
              isAsking ? <ActionAsk ask={asking} otherSensitive={otherSensitive} /> : undefined
            }
          />
        );
      })}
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
