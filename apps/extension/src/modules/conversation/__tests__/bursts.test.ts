import { describe, it, expect } from "vitest";
import { groupBursts } from "../ui/bursts";
import type { Message, MessageRole } from "../types";

let seq = 0;
const msg = (role: MessageRole, extra: Partial<Message> = {}): Message => ({
  id: `${role}-${seq++}`,
  role,
  content: "",
  timestamp: seq,
  ...extra,
});

describe("groupBursts", () => {
  it("keeps every item in order but counts only actions, including the live one", () => {
    const click = msg("step", { tool: "click", ok: true });
    const thought = msg("reasoning");
    const read = msg("step", { tool: "snapshot", ok: true });
    const live = msg("step", { tool: "fill", live: true });
    const items = [click, thought, read, live];
    expect(groupBursts(items)).toEqual([
      { kind: "burst", id: click.id, items, actions: [click, live] },
    ]);
    expect(groupBursts(items, true)[1]).toEqual({ kind: "message", msg: thought });
    expect(groupBursts([read])).toMatchObject([{ items: [read], actions: [] }]);
  });

  it("never folds away failures, questions, warnings or interruptions between actions", () => {
    for (const boundary of [
      msg("user"),
      msg("assistant"),
      msg("plan"),
      msg("error"),
      msg("step"),
      msg("step", { tool: "ask_user" }),
      msg("step", { tool: "snapshot", ok: false }),
      msg("step", { tool: "warn" }),
      msg("step", { tool: "interrupted" }),
    ]) {
      const before = msg("step", { tool: "navigate" });
      const after = msg("step", { tool: "click" });
      expect(groupBursts([before, boundary, after])).toMatchObject([
        { actions: [before] },
        { kind: "message", msg: boundary },
        { actions: [after] },
      ]);
    }
  });

  it("keeps thought-only replies accessible and does not count retries or legacy done calls", () => {
    const thought = msg("reasoning");
    const first = msg("step", { tool: "retry", content: "Retry 1/5" });
    const second = msg("step", { tool: "retry", content: "Retry 2/5", detail: "offline" });
    const answer = msg("assistant");
    expect(
      groupBursts([thought, first, second, msg("step", { tool: "done", ok: true }), answer]),
    ).toEqual([
      { kind: "message", msg: thought },
      { kind: "message", msg: { ...second, id: first.id } },
      { kind: "message", msg: answer },
    ]);
  });
});
