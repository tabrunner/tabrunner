import type { Message } from "../types";

/** A continuous stretch of work between messages. Details restore the original order. */
export interface Burst {
  kind: "burst";
  id: string;
  items: Message[];
  actions: Message[];
}

export type RenderItem = { kind: "message"; msg: Message } | Burst;

const READS = new Set([
  "snapshot",
  "read_page_text",
  "find",
  "list_tabs",
  "read_history",
  "read_network_requests",
  "read_console_messages",
]);

/** A read still explains a wait while it runs. Only successful reads become details. */
function isAction(msg: Message): boolean {
  return msg.role === "step" && (msg.ok !== true || !msg.tool || !READS.has(msg.tool));
}

export function groupBursts(messages: Message[], showReasoning = false): RenderItem[] {
  const out: RenderItem[] = [];
  let items: Message[] = [];

  function flush() {
    const first = items[0];
    if (!first) return;
    if (items.some((m) => m.role === "step")) {
      out.push({ kind: "burst", id: first.id, items, actions: items.filter(isAction) });
    } else {
      for (const msg of items) out.push({ kind: "message", msg });
    }
    items = [];
  }

  for (const msg of messages) {
    const tool = msg.role === "step" ? msg.tool : undefined;
    // Older runs stored a successful done call as well as the answer itself.
    if (tool === "done" && msg.ok) continue;
    // Questions, failures and notices must never disappear behind earlier actions.
    if (
      (msg.role === "reasoning" && !showReasoning) ||
      (tool && msg.ok !== false && !["ask_user", "retry", "warn", "interrupted"].includes(tool))
    ) {
      items.push(msg);
      continue;
    }
    flush();
    const last = out.at(-1);
    // A retry updates one status. Preserve its key and any open error details.
    if (tool === "retry" && last?.kind === "message" && last.msg.tool === "retry") {
      last.msg = { ...msg, id: last.msg.id };
    } else out.push({ kind: "message", msg });
  }
  flush();
  return out;
}
