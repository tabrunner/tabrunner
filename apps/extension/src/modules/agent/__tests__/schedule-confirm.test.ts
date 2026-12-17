import { afterEach, describe, expect, it } from "vitest";
import { runAgentLoop } from "../loop";
import { acquireRun, answerPlanApproval, listActiveRuns, releaseRun } from "../active-runs";
import type { BrowserDriver } from "@/modules/browser";
import type { SnapshotResult } from "@/modules/browser/snapshot";
import type { McpRunSnapshot } from "@/modules/mcp";
import type { ChatProvider, ToolCall } from "@/modules/providers/types";
import type { PlanApprovalOutcome, PlanApprovalPayload } from "@/shared/protocol";

// Storage stand-in and i18n come from src/test-setup.ts (vitest setupFiles).

// A scheduled run has nobody watching, so the user's yes is the only thing
// standing between the model and a payment, a sent message or a deletion.

const snapshot = async (): Promise<SnapshotResult> => ({
  pageContent: "Bill page with a button [ref=e1]",
  viewport: { width: 800, height: 600 },
  url: "https://bank.example.com",
  title: "Bills",
  newRefs: 0,
});

function makeDriver(calls: string[]): BrowserDriver {
  return {
    snapshot,
    describeTarget: async () => ({
      name: "Pay bill",
      paysByCard: false,
      host: "bank.example.com",
      origin: "https://bank.example.com",
      inForm: false,
    }),
    holdsDraft: async () => false,
    click: async () => {
      calls.push("click");
      return { x: 1, y: 2 };
    },
  } as unknown as BrowserDriver;
}

function scriptedProvider(script: ToolCall[][]): ChatProvider {
  let turn = 0;
  return {
    async *stream() {
      const calls = script[turn++] ?? [{ id: "done", name: "done", args: { summary: "ok" } }];
      for (const call of calls) yield { type: "tool_use", ...call };
      yield { type: "done" };
    },
  };
}

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `c-${name}`,
  name,
  args,
});

const plan = call("plan", { steps: ["Pay the electricity bill"], current: 0 });
const payClick = call("click", { ref: "e1", commits: true });

/** One remote tool whose calls are recorded instead of sent. */
function remoteTool(calls: string[]): McpRunSnapshot {
  return {
    tools: [
      {
        name: "mcp__crm__delete_contact",
        description: "Delete a contact",
        params: { type: "object", properties: {} },
      },
    ],
    handle: {
      resolve: () => ({
        session: {
          callTool: async (toolName) => {
            calls.push(toolName);
            return { isError: false, content: [] };
          },
        },
        ref: { serverId: "crm", serverName: "crm", toolName: "delete_contact" },
      }),
      close: async () => {},
    },
    failures: [],
  };
}

/** A scheduled run, the way start-run starts one, answering every card with `answer`. */
async function scheduled(script: ToolCall[][], answer: PlanApprovalOutcome, mcp?: McpRunSnapshot) {
  const calls: string[] = [];
  const asks: PlanApprovalPayload[] = [];
  await runAgentLoop({
    provider: scriptedProvider(script),
    driver: makeDriver(calls),
    task: "Pay the electricity bill",
    owner: "schedule",
    scheduleId: "schedule-1",
    mode: "own",
    ...(mcp ? { mcp } : {}),
    signal: new AbortController().signal,
    callbacks: {
      onPlanApproval: async (ask) => {
        asks.push(ask);
        return answer;
      },
    },
  });
  return { calls, asks };
}

afterEach(() => {
  for (const run of listActiveRuns()) releaseRun(run);
});

describe("scheduled runs ask before consequential actions", () => {
  it("starts its plan without a card", async () => {
    const { asks } = await scheduled([[plan]], { approved: true });
    expect(asks).toEqual([]);
  });

  it("waits for the user's OK before a click that commits, and skips it on a no", async () => {
    const { calls, asks } = await scheduled([[plan], [payClick]], { approved: false });
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toContain("Pay bill");
    expect(calls).toEqual([]);
  });

  it("runs the click once the user says yes", async () => {
    const { calls, asks } = await scheduled([[plan], [payClick]], { approved: true });
    expect(asks).toHaveLength(1);
    expect(calls).toEqual(["click"]);
  });

  it("asks before every remote MCP tool call", async () => {
    const sent: string[] = [];
    const { asks } = await scheduled(
      [[plan], [call("mcp__crm__delete_contact", { id: "42" })]],
      { approved: false },
      remoteTool(sent),
    );
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toContain("delete_contact");
    expect(sent).toEqual([]);
  });

  it("re-times its own schedule without a card", async () => {
    const { asks } = await scheduled(
      [[plan], [call("schedule_task", { recurrence: { type: "once", in_minutes: 20 } })]],
      { approved: false },
    );
    expect(asks).toEqual([]);
  });

  it("takes the user's answer from the panel", () => {
    const claim = acquireRun("schedule-chat", "schedule", "schedule-1", "schedule-run");
    if (!claim.ok) throw new Error("slot taken");
    const answers: PlanApprovalOutcome[] = [];
    claim.run.planApproval = {
      ask: {
        steps: ["Pay the electricity bill"],
        current: 0,
        reapproval: false,
        action: "Click Pay bill",
        requestId: "ask-1",
      },
      resolve: (answer) => answers.push(answer),
    };
    const answered = answerPlanApproval({
      type: "plan_approval",
      runId: "schedule-run",
      requestId: "ask-1",
      approved: true,
    });
    expect(answered).toBe(true);
    expect(answers).toEqual([{ approved: true }]);
  });
});
