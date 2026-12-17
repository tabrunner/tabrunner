import { i18n } from "@/i18n";
import { truncateTo } from "@/lib/format";
import { scopeHostOf } from "@/lib/host";
import { stepHint } from "../step-hint";
import type { Message } from "../types";

/** Present tense fallback when the action has no readable target. */
const TOOL_VERB_KEYS = {
  navigate: "run.tool.navigate",
  go_back: "run.tool.go_back",
  open_tab: "run.tool.open_tab",
  close_tab: "run.tool.close_tab",
  list_tabs: "run.tool.list_tabs",
  switch_tab: "run.tool.switch_tab",
  group_tab: "run.tool.group_tab",
  snapshot: "run.tool.snapshot",
  read_page_text: "run.tool.read_page_text",
  find: "run.tool.find",
  click: "run.tool.click",
  type: "run.tool.type",
  fill: "run.tool.fill",
  evaluate: "run.tool.evaluate",
  press_key: "run.tool.press_key",
  scroll_down: "run.tool.scroll",
  scroll_up: "run.tool.scroll",
  screenshot: "run.tool.screenshot",
  read_history: "run.tool.read_history",
  read_network_requests: "run.tool.read_network_requests",
  read_console_messages: "run.tool.read_console_messages",
  remember: "run.tool.remember",
  skill: "run.tool.skill",
  save_skill: "run.tool.save_skill",
  ask_user: "run.tool.ask_user",
  done: "run.tool.done",
  retry: "run.tool.retry",
  warn: "run.tool.warn",
  interrupted: "run.tool.interrupted",
  document: "run.tool.document",
} as const;

/** Literal union, not `string` — the i18n catalog is typed and rejects widened keys. */
export type ToolVerbKey = (typeof TOOL_VERB_KEYS)[keyof typeof TOOL_VERB_KEYS];

export function toolVerbKey(tool: string | undefined): ToolVerbKey | undefined {
  if (!tool) return undefined;
  return TOOL_VERB_KEYS[tool as keyof typeof TOOL_VERB_KEYS];
}

/** Only the target belongs in the sentence, never the typed value, script or locator. */
export function toolHint(tool: string | undefined, args?: Message["args"]): string | undefined {
  if (!args) return;
  switch (tool) {
    case "navigate":
    case "open_tab":
      return typeof args.url === "string" ? (scopeHostOf(args.url) ?? undefined) : undefined;
    case "press_key":
      return stepHint(tool, args);
    case "click":
    case "fill":
    case "type":
    case "evaluate": {
      const name = typeof args.intent === "string" ? args.intent.trim() : "";
      if (
        !name ||
        /^e\d+$/i.test(name) ||
        /https?:\/\/\S*\?/i.test(name) ||
        name === args.ref ||
        name === args.text ||
        name === args.expression
      )
        return;
      return truncateTo(name, 120);
    }
  }
}

/** A successful click proves a click, not the effect its label promises. */
export function actionLabel({ tool, args, live, ok, content }: Message): string {
  if (!tool || (!live && ok !== true)) return content;
  const target = toolHint(tool, args);
  const t = i18n.t;
  if (tool === "fill" && args?.text === "") {
    if (target) return t(live ? "run.clearing" : "run.cleared", { target });
    return t(live ? "run.clearingField" : "run.clearedField");
  }
  if (target) {
    switch (tool) {
      case "navigate":
      case "open_tab":
        return live ? t("run.opening", { target }) : t("errors.openedTabAt", { host: target });
      case "click":
        return t(live ? "run.clicking" : "run.clicked", { target });
      case "type":
        return t(live ? "run.typing" : "run.typedIn", { target });
      case "fill":
        return t(live ? "run.filling" : "run.filled", { target });
      case "press_key":
        return t(live ? "run.pressing" : "run.pressed", { target });
      case "evaluate":
        return t(live ? "run.runningScript" : "run.ranScript", { target });
    }
  }
  if (live) {
    const key = toolVerbKey(tool);
    return key ? t(key) : t("chat.working");
  }
  // These calls otherwise return a generic "Finished <tool>". Tab changes and
  // other tools already have a result that names the actual destination.
  switch (tool) {
    case "type":
      return t("run.typed");
    case "scroll_up":
      return t("run.scrolledUp");
    case "scroll_down":
      return t("run.scrolledDown");
    case "navigate":
    case "open_tab":
      if (args?.url) return t(tool === "navigate" ? "errors.navigatedBare" : "errors.openedTab");
  }
  return content;
}
