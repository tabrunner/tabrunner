import type { BrowserDriver } from "@/modules/browser";
import type { RefTarget } from "@/modules/browser/snapshot";
import type { PlanPayload } from "@/shared/protocol";
import { MCP_TOOL_PREFIX } from "@/modules/mcp";
import { i18n } from "@/i18n";
import { createLogger, truncate } from "@/lib/logger";
import type { ToolCall } from "@/modules/providers/types";
import { labelCommits } from "./commit-label";

const log = createLogger("confirm-step");

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** What an ask says, and the site it can be allowed on (clicks, Enter and scripts). */
export interface ConfirmAsk {
  action: string;
  site?: string;
  target?: RefTarget;
}

/** A plan step the user must allow: the model marked it, or it reads like a commitment. */
export function stepIsSensitive(plan: PlanPayload, index: number): boolean {
  return plan.confirm?.includes(index) === true || labelCommits(plan.steps[index] ?? "");
}

/** The person may have switched pages or edited the target while the ask was open. */
export async function sameTarget(
  driver: BrowserDriver,
  call: ToolCall,
  before: RefTarget,
): Promise<boolean> {
  const now = await driver
    .describeTarget(call.name === "click" ? text(call.args.ref) : null)
    .catch(() => null);
  return (
    !!now &&
    now.pageStart === before.pageStart &&
    now.origin === before.origin &&
    now.host === before.host &&
    now.name === before.name &&
    now.paysByCard === before.paysByCard &&
    now.inForm === before.inForm
  );
}

/**
 * Whether this call must wait for the user's yes, and the line the plan card
 * shows for it. Called before the action runs, so it can only look: one page
 * read for a click, one tab lookup for a script, and never a model call.
 *
 * Three independent reasons, any one is enough:
 * - the model said the action `commits` (its own word, the main signal);
 * - the control reads as a commit in the user's language (`labelCommits`) or
 *   submits a form that takes a card;
 * - the tool is one whose effect we cannot see from here: a remote MCP tool
 *   (self-reported annotations) or `schedule_task` (unattended future work).
 *
 * The label check can only add a card, never remove one the model asked for.
 * A click or Enter on a readable page carries the site it targets, and a script
 * carries the driven tab's host. A remote tool or a schedule has no page to
 * scope an allowance to, so those always ask. A sensitive plan step that the
 * user allowed ahead skips this check: the step is the permission.
 */
export async function confirmAction(
  call: ToolCall,
  driver: BrowserDriver,
  planned = false,
): Promise<ConfirmAsk | null> {
  const { name, args } = call;
  const said = planned || args.commits === true;
  const intent = text(args.intent);

  if (name.startsWith(MCP_TOOL_PREFIX)) {
    const [server = "", ...tool] = name.slice(MCP_TOOL_PREFIX.length).split("__");
    return { action: i18n.t("plan.confirmMcp", { tool: tool.join("__") || name, server }) };
  }
  if (name === "schedule_task") {
    return { action: i18n.t("plan.confirmSchedule", { task: text(args.task) }) };
  }
  if (name === "evaluate") {
    if (!said) return null;
    const site = await driver.pageHost().catch(() => null);
    return {
      action: i18n.t("plan.confirmEvaluate") + (intent ? `: ${intent}` : ""),
      ...(site ? { site } : {}),
    };
  }
  if (name !== "click" && name !== "press_key") return null;
  // Only Enter (alone or with a modifier) submits; Tab and Escape never do, so
  // the page read is skipped for them unless the model said otherwise.
  const enter = name === "press_key" && /^enter$/i.test(text(args.key));
  if (name === "press_key" && !enter && !said) return null;

  let target: Awaited<ReturnType<BrowserDriver["describeTarget"]>> = null;
  try {
    target = await driver.describeTarget(name === "click" ? text(args.ref) : null);
  } catch (e) {
    // A page that cannot be read (restricted, mid-navigation) leaves the model's
    // flag as the only signal. The action itself will fail the same way.
    log.debug("target not readable:", truncate(String(e), 120));
  }
  const targetCommits = target !== null && (labelCommits(target.name) || target.paysByCard);
  // Enter in a plain field is not a commit by its label: the focused field is
  // named "Message", not "Send". Only the card-form signal counts there.
  const readsAsCommit = name === "click" ? targetCommits : enter && target?.paysByCard === true;
  if (!said && !readsAsCommit) return null;

  const action =
    name === "click"
      ? i18n.t("plan.confirmClick", { target: target?.name || intent || text(args.ref) })
      : i18n.t("plan.confirmKey", { key: text(args.key) });
  return { action, site: target?.host || undefined, target: target ?? undefined };
}
