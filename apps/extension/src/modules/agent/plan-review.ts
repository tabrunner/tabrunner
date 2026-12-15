import type { PlanPayload } from "@/shared/protocol";

/** A progress update has the same rows. After an edit, only unique, unchanged rows match. */
export function reconcilePlan(plan: PlanPayload, previous: PlanPayload | null) {
  const identical =
    previous?.steps.length === plan.steps.length &&
    plan.steps.every((text, i) => text === previous.steps[i]);
  function match(from: PlanPayload, to: PlanPayload, index: number): number {
    if (identical) return index;
    const text = from.steps[index];
    if (!text || from.steps.indexOf(text) !== from.steps.lastIndexOf(text)) return -1;
    const found = to.steps.indexOf(text);
    return found === to.steps.lastIndexOf(text) ? found : -1;
  }

  // A changed destination matters even when the model kept the step title.
  let review = false;
  for (const i of plan.confirm ?? []) {
    const old = previous ? match(plan, previous, i) : -1;
    const target = plan.targets?.find((t) => t.step === i);
    const before = previous?.targets?.find((t) => t.step === old);
    if (
      !previous?.confirm?.includes(old) ||
      before?.origin !== target?.origin ||
      before?.label !== target?.label
    ) {
      review = true;
    }
  }
  if (previous) {
    const deferred: number[] = [];
    for (const i of previous.deferred ?? []) {
      const next = match(previous, plan, i);
      if (next === -1) review = true;
      else deferred.push(next);
    }
    if (deferred.length) plan.deferred = deferred;
    for (const i of previous.confirm ?? []) {
      const next = match(previous, plan, i);
      if (next !== -1 && !plan.confirm?.includes(next)) {
        // Omitting a mark on a later progress update cannot silently downgrade it.
        (plan.confirm ??= []).push(next);
      }
    }
  }
  if (plan.deferred?.length) {
    plan.completed = plan.completed?.filter((i) => !plan.deferred?.includes(i));
  }
  return review;
}
