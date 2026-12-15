import { useTranslation } from "react-i18next";
import { ActionMenu } from "@/components/ActionMenu";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { ChevronRightIcon, PencilIcon, TrashIcon } from "@/components/Icon";
import { hostnameOf } from "@/lib/format";
import type { PendingPlanApproval } from "@/shared/protocol";
import { COMPOSER_ID } from "./ChatInput";
import { planRows, PlanStep } from "./PlanSteps";
import { useConversationStore } from "./store";

function StepMenu({ number, disabled }: { number: number; disabled: boolean }) {
  const { t } = useTranslation();
  const append = (line: string) => {
    const { draft, setDraft } = useConversationStore.getState();
    setDraft(draft + (draft && !draft.endsWith("\n") ? "\n" : "") + line);
  };
  return (
    <ActionMenu
      label={t("plan.stepMenu", { number })}
      disabled={disabled}
      focusOnSelect={() => document.querySelector<HTMLTextAreaElement>(`#${COMPOSER_ID} textarea`)}
      items={[
        {
          label: t("plan.change"),
          icon: <PencilIcon />,
          onClick: () => append(`${t("plan.changeDraft", { number })} `),
        },
        {
          label: t("common.remove"),
          icon: <TrashIcon />,
          onClick: () => append(t("plan.removeDraft", { number })),
        },
      ]}
    />
  );
}

function Review({
  plan,
  pending,
  rows,
}: {
  plan: PendingPlanApproval;
  pending: boolean;
  rows: ReturnType<typeof planRows>;
}) {
  const { t } = useTranslation();
  const setDeferred = useConversationStore((s) => s.setPlanDeferred);
  const url = useConversationStore((s) => s.drivingTab?.url);
  const { steps, previous, deviationReason, reapproval } = plan;
  const remaining = rows.filter((r) => r.pending);
  const done = rows.filter((r) => r.done).length;
  const checked = remaining.filter((r) => !r.deferred).length;
  const removed = previous?.filter((step) => !steps.includes(step)) ?? [];
  // Compare the order of shared steps, so one insertion doesn't flag the entire tail.
  const before = previous?.filter((step) => steps.includes(step));
  const after = steps.filter((step) => previous?.includes(step));
  const change = (text: string) => {
    if (!before) return;
    if (
      steps.indexOf(text) !== steps.lastIndexOf(text) ||
      before.indexOf(text) !== before.lastIndexOf(text)
    )
      return t("plan.repeated");
    if (!before.includes(text)) return t("plan.stepNew");
    if (before.indexOf(text) !== after.indexOf(text)) return t("plan.moved");
  };
  return (
    <>
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h3 className="min-w-0 text-sm font-semibold text-pretty">
            {plan.title || t("plan.approvalTitle")}
          </h3>
          <span className="shrink-0 text-xs tabular-nums text-neutral-600 dark:text-neutral-300">
            {done > 0
              ? t("plan.peekMore", { done, pending: remaining.length })
              : t("plan.count", { count: steps.length })}
          </span>
        </div>
        {url && (
          <p className="text-xs text-neutral-600 dark:text-neutral-300">
            {t("plan.currentTab", { site: hostnameOf(url) })}
          </p>
        )}
      </div>
      {reapproval && <p className="text-xs font-medium">{t("plan.reapprovalTitle")}</p>}
      {deviationReason && (
        <p className="text-xs text-neutral-600 dark:text-neutral-300">
          <span className="font-medium">{t("plan.deviationWhy")}</span> {deviationReason}
        </p>
      )}
      <p className="text-xs text-neutral-600 dark:text-neutral-300">
        {t("plan.reviewHint")}
        {remaining.some((r) => !r.deferred && r.consequential) && ` ${t("plan.verifyHint")}`}
      </p>
      <div className="max-h-[40dvh] overflow-y-auto overscroll-contain border-y border-neutral-200 dark:border-neutral-700">
        <ol className="divide-y divide-neutral-100 px-0.5 text-[13px] leading-5 dark:divide-neutral-800 [&>li]:py-1.5">
          {rows.map((row) => (
            <PlanStep
              key={row.index}
              row={row}
              change={row.pending ? change(row.text) : undefined}
              checkbox={
                row.pending && (
                  <Checkbox
                    checked={!row.deferred}
                    disabled={pending}
                    label={t("plan.selectStep", { number: row.index + 1, title: row.title })}
                    onCheckedChange={(selected) =>
                      setDeferred(
                        remaining
                          .filter((r) => (r === row ? !selected : r.deferred))
                          .map((r) => r.index),
                      )
                    }
                  />
                )
              }
              menu={row.pending && <StepMenu number={row.index + 1} disabled={pending} />}
            />
          ))}
        </ol>
        {removed.length > 0 && (
          <details className="group pb-1 text-xs text-neutral-600 dark:text-neutral-300">
            <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1 rounded focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none">
              <ChevronRightIcon className="group-open:rotate-90" />
              {t("plan.removed", { count: removed.length })}
            </summary>
            {removed.map((step, index) => (
              <p key={index} className="py-0.5 pl-5">
                {step}
              </p>
            ))}
          </details>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
        <span role="status" className="tabular-nums text-neutral-700 dark:text-neutral-200">
          {t("plan.checked", { count: checked })}
          {" · "}
          {t("plan.toConfirm", { count: remaining.length - checked })}
        </span>
        {remaining.length > 1 && (
          <Button
            size="sm"
            variant="quiet-brand"
            disabled={pending}
            onClick={() => setDeferred(checked ? remaining.map((r) => r.index) : [])}
          >
            {t(checked ? "plan.uncheckAll" : "plan.checkAll")}
          </Button>
        )}
      </div>
    </>
  );
}

/** A typed reply and approval are mutually exclusive. Only the worker can settle the reply. */
export function PlanApprovalCard({ plan }: { plan: PendingPlanApproval }) {
  const { t } = useTranslation();
  const pending = useConversationStore((s) => s.planAnswerPending);
  const failed = useConversationStore((s) => s.planAnswerFailed);
  const hasDraft = useConversationStore((s) => !!s.draft.trim());
  const setDraft = useConversationStore((s) => s.setDraft);
  const approve = useConversationStore((s) => s.approvePlan);
  const reject = useConversationStore((s) => s.rejectPlan);
  const { action, actionOrigin, site, steps, current } = plan;
  const step = steps[current];
  const origin = actionOrigin || site;
  const single = action !== undefined;
  // Only name a send when the actual operation says so. A step title alone isn't evidence.
  const sending =
    single &&
    (/^(?:send|enviar)\b/i.test(action) ||
      action === t("plan.confirmClick", { target: t("chat.send") }));
  const rows = planRows(plan);
  const selected = rows.some((r) => r.pending && !r.deferred);
  const resume = rows.some((r) => !r.pending);
  let accept = t(selected ? "plan.approve" : "plan.start");
  let decline = t("common.cancel");
  if (single) {
    accept = t(sending ? "plan.sendNow" : "plan.confirmAllow");
    decline = t(sending ? "plan.doNotSend" : "plan.confirmDecline");
  } else if (resume) {
    accept = t(selected ? "plan.approveResume" : "plan.resume");
  }
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-neutral-300 bg-white px-3 py-3 text-sm [overflow-wrap:anywhere] text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">
      {single ? (
        <>
          <h3 className="font-semibold">{t("plan.confirmTitle")}</h3>
          <div>
            <p className="font-medium whitespace-pre-wrap">{action}</p>
            {origin && (
              <bdi className="text-xs text-neutral-700 dark:text-neutral-200">{origin}</bdi>
            )}
          </div>
          {step && step !== action && (
            <p className="text-xs text-neutral-600 dark:text-neutral-300">
              {t("plan.confirmStep", { step })}
            </p>
          )}
        </>
      ) : (
        <Review plan={plan} pending={pending} rows={rows} />
      )}
      {failed && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {t("plan.answerFailed")}
        </p>
      )}
      {pending && (
        <p role="status" className="text-xs">
          {t("plan.answerPending")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {hasDraft ? (
          <>
            <Button
              size="sm"
              className="min-h-8"
              disabled={pending}
              type="submit"
              form={COMPOSER_ID}
            >
              {t(single ? "chat.confirmSendTitle" : "chat.planSendTitle")}
            </Button>
            <Button
              size="sm"
              className="min-h-8"
              variant="ghost"
              disabled={pending}
              onClick={() => setDraft("")}
            >
              {t(single ? "plan.discardNote" : "plan.discardChanges")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" className="min-h-8 px-3" disabled={pending} onClick={() => approve()}>
              {accept}
            </Button>
            <Button
              size="sm"
              className="min-h-8"
              variant="ghost"
              disabled={pending}
              onClick={reject}
            >
              {decline}
            </Button>
            {single && site && (
              <Button
                size="sm"
                className="min-h-8"
                variant="outline"
                disabled={pending}
                onClick={() => approve(true)}
              >
                {t("plan.confirmAllowSite", { site })}
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
