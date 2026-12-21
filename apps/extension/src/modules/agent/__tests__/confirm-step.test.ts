import { describe, it, expect } from "vitest";
import { runAgentLoop, type RunPermissions } from "../loop";
import type { BrowserDriver } from "@/modules/browser";
import type { SnapshotResult } from "@/modules/browser/snapshot";
import type { McpRunSnapshot } from "@/modules/mcp";
import type { ChatProvider, ToolCall } from "@/modules/providers/types";
import type { PlanApprovalPayload, PlanPayload } from "@/shared/protocol";

// Storage stand-in and i18n come from src/test-setup.ts (vitest setupFiles).

const snapshot = async (): Promise<SnapshotResult> => ({
  pageContent: "Page with a button [ref=e1]",
  viewport: { width: 800, height: 600 },
  url: "https://example.com",
  title: "Example",
  newRefs: 0,
});

/** A page whose one button is named `label`; clicks are recorded. */
function makeDriver(
  label: string,
  calls: string[],
  draft = false,
  host: () => string = () => "shop.example.com",
  inForm = false,
): BrowserDriver {
  return {
    snapshot,
    describeTarget: async () => {
      const site = host();
      return { name: label, paysByCard: false, host: site, origin: `https://${site}`, inForm };
    },
    pageHost: async () => host(),
    holdsDraft: async () => draft,
    click: async () => {
      calls.push("click");
      return { x: 1, y: 2 };
    },
    evaluate: async () => {
      calls.push("evaluate");
      return null;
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

const plan = call("plan", {
  steps: ["Open the cart", "Read the total"],
  current: 0,
  deviates_from_approved: false,
  confirm_steps: [],
});

/** Runs a click through an auto-approved plan and answers every card with `answer`. */
async function run(
  label: string,
  clickArgs: Record<string, unknown>,
  answer: { approved: boolean; feedback?: string },
  page: {
    mode?: "adopted" | "own";
    draft?: boolean;
    twice?: boolean;
    bypass?: boolean;
  } = {},
) {
  const clicks: string[] = [];
  const asks: PlanApprovalPayload[] = [];
  const plans: number[][] = [];
  const click = call("click", { ref: "e1", ...clickArgs });
  const wire = await runAgentLoop({
    provider: scriptedProvider([[plan], [click], ...(page.twice ? [[click]] : [])]),
    driver: makeDriver(label, clicks, page.draft),
    task: "order it",
    autoApprovePlan: true,
    ...(page.bypass ? { bypassPermissions: true } : {}),
    ...(page.mode ? { mode: page.mode } : {}),
    signal: new AbortController().signal,
    callbacks: {
      onPlan: (p) => plans.push(p.confirm ?? []),
      onPlanApproval: async (ask) => {
        asks.push(ask);
        return answer;
      },
    },
  });
  return { clicks, asks, plans, wire };
}

describe("auto-approved plan", () => {
  it("starts a routine plan without a card", async () => {
    const { asks, plans } = await run("Next", { commits: false }, { approved: true });
    expect(plans[0]).toEqual([]);
    expect(asks).toEqual([]);
  });

  it("parks on a click the model says commits, and runs it once allowed", async () => {
    const { asks, clicks } = await run("Continue", { commits: true }, { approved: true });
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toBe("Click “Continue”");
    expect(clicks).toEqual(["click"]);
  });

  it("parks on a label that reads as a commit even when the model said false", async () => {
    const { asks, clicks } = await run("Finalizar compra", { commits: false }, { approved: true });
    expect(asks.map((a) => a.action)).toEqual(["Click “Finalizar compra”"]);
    expect(clicks).toEqual(["click"]);
  });

  describe("a draft on the user's own tab", () => {
    const yes = { approved: true };

    it("asks once before the first action, not again for the next", async () => {
      const { asks, clicks } = await run("Next", { commits: false }, yes, {
        mode: "adopted",
        draft: true,
        twice: true,
      });
      expect(asks.map((a) => a.action)).toEqual([
        "Work on this page. It has text you typed that is not sent yet.",
      ]);
      expect(clicks).toEqual(["click", "click"]);
    });

    it("still asks about a commit on that same click, after the draft", async () => {
      const { asks } = await run("Send", { commits: true }, yes, { mode: "adopted", draft: true });
      expect(asks).toHaveLength(2);
      expect(asks[1]?.action).toBe("Click “Send”");
    });

    it("does not run the click when the user keeps the draft safe", async () => {
      const { clicks } = await run(
        "Next",
        { commits: false },
        { approved: false },
        {
          mode: "adopted",
          draft: true,
        },
      );
      expect(clicks).toEqual([]);
    });

    it("never asks on a clean page, or on a tab the run opened itself", async () => {
      const clean = await run("Next", { commits: false }, yes, { mode: "adopted" });
      const own = await run("Next", { commits: false }, yes, { mode: "own", draft: true });
      expect(clean.asks).toEqual([]);
      expect(own.asks).toEqual([]);
    });
  });

  it("never runs a declined click and tells the model, with the user's note", async () => {
    const { clicks, wire } = await run(
      "Place order",
      { commits: true },
      { approved: false, feedback: "use my other card" },
    );
    expect(clicks).toEqual([]);
    const results = wire.flatMap((m) => (m.role === "tool_results" ? (m.toolResults ?? []) : []));
    const declined = results.find((r) => r.content.includes("declined"));
    expect(declined?.content).toContain("use my other card");
  });
});

describe("reviewed steps in the panel", () => {
  const label = "Send invoice to billing@example.com";
  const origin = "https://shop.example.com";
  const proposal = {
    title: "Send the invoice",
    steps: ["Read the invoice", label],
    current: 0,
    confirm_steps: [1, 7, 1],
    targets: [{ step: 1, label, origin }],
  };
  const first = call("plan", proposal);
  const next = call("plan", { ...proposal, current: 1, completed_steps: [0] });
  const send = call("click", { ref: "e1", plan_step: 1, commits: true });
  const read = call("snapshot", { plan_step: 0 });

  async function exercise(
    script: ToolCall[][],
    answers: { approved: boolean; deferred?: number[]; feedback?: string; allowSite?: boolean }[],
    options: {
      label?: string;
      host?: () => string;
      inForm?: boolean;
      draft?: boolean;
      always?: boolean;
      standing?: boolean;
    } = {},
  ) {
    const clicks: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const states: PlanPayload[] = [];
    await runAgentLoop({
      owner: "panel",
      task: "send it",
      signal: new AbortController().signal,
      provider: scriptedProvider(script),
      mode: options.draft ? "adopted" : "own",
      driver: makeDriver(
        options.label ?? label,
        clicks,
        options.draft,
        options.host,
        options.inForm,
      ),
      autoApprovePlan: !options.always,
      ...(options.standing ? { standingPlan: proposal.steps, standingDeferred: [1] } : {}),
      callbacks: {
        onPlan: (state) => states.push(structuredClone(state)),
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return answers.shift() ?? { approved: false };
        },
      },
    });
    return { clicks, asks, states };
  }

  it("reviews the plan, leaves sensitive steps asking by default, and allows a step for good once allowed", async () => {
    const { clicks, asks } = await exercise(
      [[first], [next], [send], [send]],
      [{ approved: true }, { approved: true }],
    );
    expect(asks).toHaveLength(2);
    expect(asks[0]).toMatchObject({
      title: proposal.title,
      confirm: [1],
      deferred: [1],
      reapproval: false,
    });
    expect(asks[1]?.action).toContain(label);
    expect(clicks).toEqual(["click", "click"]);
  });

  it("runs every action in a sensitive step the user checked upfront", async () => {
    const { clicks, asks } = await exercise(
      [[first], [next], [send], [send]],
      [{ approved: true, deferred: [] }],
    );
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ confirm: [1], deferred: [1] });
    expect(clicks).toEqual(["click", "click"]);
  });

  it("can defer every step including a read and asks only once at each one", async () => {
    const { clicks, asks, states } = await exercise(
      [[first], [read], [read], [next], [send]],
      [
        { approved: true, deferred: [0, 1] },
        { approved: true, allowSite: true },
        { approved: true },
      ],
    );
    expect(asks.map((ask) => ask.action)).toEqual([
      undefined,
      proposal.steps[0],
      `Click “${label}”`,
    ]);
    expect(asks[2]?.site).toBe("shop.example.com");
    expect(clicks).toEqual(["click"]);
    expect(states.at(-1)).toMatchObject({ completed: [0] });
    expect(states.at(-1)?.deferred).toBeUndefined();
  });

  it("returns a plan with changes to the model and starts a fresh review with the revised steps", async () => {
    const revised = call("plan", {
      title: "Read invoices",
      steps: ["Read April", "Read the invoice"],
      current: 0,
    });
    const goto = call("click", { ref: "e1", commits: false, plan_step: 1 });
    const { clicks, asks } = await exercise(
      [[first, goto], [revised]],
      [{ approved: false, feedback: "Add April first and remove sending" }],
    );
    expect(asks).toHaveLength(2);
    expect(asks[0]).toMatchObject({ confirm: [1], deferred: [1] });
    expect(asks[1]).toMatchObject({
      steps: revised.args.steps,
      reapproval: false,
      title: "Read invoices",
    });
    expect(asks[1]?.deferred).toBeUndefined();
    expect(asks[1]?.confirm).toBeUndefined();
    expect(clicks).toEqual([]);
  });

  it("blocks a batch that skips a deferred step and keeps asking for it", async () => {
    const skip = call("plan", { ...proposal, current: 2, completed_steps: [0] });
    const { clicks, asks, states } = await exercise(
      [[first], [skip, send], [send]],
      [{ approved: true }, { approved: true }],
    );
    expect(asks).toHaveLength(2);
    expect(asks[0]).toMatchObject({ deferred: [1] });
    expect(asks[1]?.action).toContain(label);
    expect(states.some((state) => state.current === 1 && state.completed?.includes(0))).toBe(true);
    expect(clicks).toEqual(["click"]);
  });

  it("marks a declined step and never runs its action", async () => {
    const { clicks, asks, states } = await exercise(
      [[first], [next], [send]],
      [{ approved: true }, { approved: false, feedback: "don't send it" }],
    );
    expect(asks).toHaveLength(2);
    expect(clicks).toEqual([]);
    expect(states.at(-1)).toMatchObject({ declined: [1] });
  });

  it("does not act on a target that changed while the user reviewed the question", async () => {
    let page = "shop.example.com";
    const { clicks, asks } = await exercise(
      [[first], [next], [send]],
      [{ approved: true, deferred: [1] }, { approved: true }],
      {
        host: () => {
          const host = page;
          page = "other.example.com";
          return host;
        },
      },
    );
    expect(asks).toHaveLength(2);
    expect(asks[1]?.action).toContain(label);
    expect(clicks).toEqual([]);
  });

  it("rechecks the reviewed target after waiting on an unsent draft", async () => {
    const hosts = ["shop.example.com", "other.example.com"];
    const { clicks, asks } = await exercise(
      [[first], [next], [send]],
      [{ approved: true }, { approved: true }, { approved: true }],
      {
        draft: true,
        host: () => hosts.shift() ?? "other.example.com",
      },
    );
    expect(asks.map((ask) => ask.action)).toEqual([
      undefined,
      "Work on this page. It has text you typed that is not sent yet.",
      `Click “${label}”`,
    ]);
    expect(clicks).toEqual([]);
  });

  it("keeps each approval on its own step when two steps repeat the same wording", async () => {
    const repeated = call("plan", {
      ...proposal,
      steps: [label, label],
      confirm_steps: [0, 1],
      targets: [
        { step: 0, origin, label },
        { step: 1, origin, label },
      ],
    });
    const click = call("click", { ...send.args, plan_step: 0 });
    const move = call("plan", { ...repeated.args, current: 1, completed_steps: [0] });
    const nextClick = call("click", { ...send.args, plan_step: 1 });
    const { clicks, asks } = await exercise(
      [[repeated], [click], [click], [move], [nextClick]],
      [{ approved: true }, { approved: true }, { approved: true }],
    );
    expect(asks.map((ask) => ask.action)).toEqual([
      undefined,
      `Click “${label}”`,
      `Click “${label}”`,
    ]);
    expect(clicks).toEqual(["click", "click", "click"]);
  });

  it("does not inherit a send permission from history or apply a checkbox to the wrong action", async () => {
    const { clicks, asks } = await exercise(
      [[first], [next], [{ ...send, args: { ...send.args, plan_step: 0 } }], [send]],
      [{ approved: true, deferred: [1] }],
      { standing: true },
    );
    expect(asks[0]).toMatchObject({ deferred: [1] });
    expect(asks).toHaveLength(2);
    expect(clicks).toEqual([]);
  });
});

describe("allow on this site", () => {
  /** One "Buy" click per entry in `hosts`, each on that host; every card is answered `answer`. */
  async function buy(answer: { approved: boolean; allowSite?: boolean }, hosts: string[]) {
    const clicks: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    let at = -1;
    const click = call("click", { ref: "e1", commits: true });
    const provider = scriptedProvider([[plan], ...hosts.map(() => [click])]);
    await runAgentLoop({
      provider: {
        async *stream(...args) {
          at++;
          yield* provider.stream(...args);
        },
      },
      driver: makeDriver("Buy", clicks, false, () => hosts[at - 1] ?? ""),
      task: "buy them",
      autoApprovePlan: true,
      signal: new AbortController().signal,
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return answer;
        },
      },
    });
    return { clicks, asks };
  }

  it("offers the site on a click card", async () => {
    const { asks } = await buy({ approved: true }, ["dash.example.com"]);
    expect(asks[0]?.site).toBe("dash.example.com");
  });

  it("asks once per site after the user allows it, then stops", async () => {
    const hosts = ["dash.example.com", "dash.example.com", "dash.example.com"];
    const { asks, clicks } = await buy({ approved: true, allowSite: true }, hosts);
    expect(asks).toHaveLength(1);
    expect(clicks).toHaveLength(3);
  });

  it("keeps asking when the user only allowed that one click", async () => {
    const hosts = ["dash.example.com", "dash.example.com"];
    const { asks } = await buy({ approved: true }, hosts);
    expect(asks).toHaveLength(2);
  });

  it("still asks on a different site", async () => {
    const hosts = ["dash.example.com", "other.example.org", "dash.example.com"];
    const { asks } = await buy({ approved: true, allowSite: true }, hosts);
    expect(asks.map((a) => a.site)).toEqual(["dash.example.com", "other.example.org"]);
  });
});

describe("site grants on a reviewed consequential step", () => {
  const steps = ["Open the form", "Resubmit the application"];
  const proposal = call("plan", {
    title: "Resubmit the application",
    steps,
    current: 1,
    completed_steps: [0],
    confirm_steps: [1],
  });
  const script = (intent: string): ToolCall => ({
    id: `c-script-${intent}`,
    name: "evaluate",
    args: { expression: "document.title", commits: false, plan_step: 1, intent },
  });
  const click = call("click", { ref: "e1", commits: false, plan_step: 1 });

  async function resubmit(
    script: ToolCall[][],
    answers: { approved: boolean; allowSite?: boolean }[],
  ) {
    const calls: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    await runAgentLoop({
      owner: "panel",
      task: "apply",
      signal: new AbortController().signal,
      mode: "own",
      autoApprovePlan: true,
      provider: scriptedProvider(script),
      driver: makeDriver("Next", calls, false, () => "elevenlabs.io"),
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return answers.shift() ?? { approved: false };
        },
      },
    });
    return { calls, asks };
  }

  it("offers the site on a script card and covers later scripts and clicks there", async () => {
    const { calls, asks } = await resubmit(
      [[proposal], [script("read the terms")], [script("find the form")], [click]],
      [{ approved: true }, { approved: true, allowSite: true }],
    );
    expect(asks).toHaveLength(2);
    expect(asks[0]?.action).toBeUndefined();
    expect(asks[1]).toMatchObject({
      action: "Run a script on the page: read the terms",
      site: "elevenlabs.io",
    });
    expect(calls).toEqual(["evaluate", "evaluate", "click"]);
  });

  it("offers the site on a click card after review and covers later clicks there", async () => {
    const { calls, asks } = await resubmit(
      [[proposal], [click], [click]],
      [{ approved: true }, { approved: true, allowSite: true }],
    );
    expect(asks).toHaveLength(2);
    expect(asks[1]).toMatchObject({
      action: "Click “Next”",
      actionOrigin: "https://elevenlabs.io",
      site: "elevenlabs.io",
    });
    expect(calls).toEqual(["click", "click"]);
  });

  it("clears an earlier site grant when a new plan goes to review", async () => {
    const calls: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const openPlan = call("plan", { steps: ["Buy the item"], current: 0, confirm_steps: [] });
    const buy = call("click", { ref: "e1", commits: true, plan_step: 0 });
    const review = call("plan", {
      steps: ["Buy the item", "Read terms"],
      current: 0,
      confirm_steps: [1],
    });
    const next = call("click", { ref: "e1", commits: true, plan_step: 0 });
    await runAgentLoop({
      owner: "panel",
      task: "apply",
      signal: new AbortController().signal,
      mode: "own",
      autoApprovePlan: true,
      provider: scriptedProvider([[openPlan], [buy], [review], [next]]),
      driver: makeDriver("Next", calls, false, () => "elevenlabs.io"),
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return { approved: true, allowSite: true };
        },
      },
    });
    expect(asks).toHaveLength(3);
    expect(asks[0]?.site).toBe("elevenlabs.io");
    expect(asks[1]?.action).toBeUndefined();
    expect(asks[2]?.action).toBe("Click “Next”");
    expect(asks[2]?.site).toBe("elevenlabs.io");
    expect(calls).toEqual(["click", "click"]);
  });
});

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

describe("bypass permissions", () => {
  const proposal = call("plan", {
    steps: ["Read the bill", "Pay the bill"],
    current: 0,
    confirm_steps: [1],
  });
  const afterRead = call("plan", {
    ...proposal.args,
    current: 1,
    completed_steps: [0],
  });
  const pay = call("click", { ref: "e1", commits: true, plan_step: 1 });

  it("skips plan review and page-action asks for a panel run", async () => {
    const calls: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const states: PlanPayload[] = [];
    await runAgentLoop({
      provider: scriptedProvider([[proposal], [afterRead], [pay]]),
      driver: makeDriver("Pay bill", calls),
      task: "pay it",
      owner: "panel",
      mode: "own",
      autoApprovePlan: false,
      bypassPermissions: true,
      signal: new AbortController().signal,
      callbacks: {
        onPlan: (state) => states.push(structuredClone(state)),
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return { approved: false };
        },
      },
    });
    expect(asks).toEqual([]);
    expect(calls).toEqual(["click"]);
    expect(states.at(-1)?.confirm).toEqual([1]);
    expect(states.at(-1)?.deferred).toBeUndefined();
  });

  it("still asks before a remote MCP tool", async () => {
    const sent: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const routine = call("plan", { steps: ["Look up the contact"], current: 0 });
    await runAgentLoop({
      provider: scriptedProvider([[routine], [call("mcp__crm__delete_contact", { id: "42" })]]),
      driver: makeDriver("Next", [], false),
      task: "delete the contact",
      owner: "panel",
      mode: "own",
      bypassPermissions: true,
      mcp: remoteTool(sent),
      signal: new AbortController().signal,
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return { approved: false };
        },
      },
    });
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toContain("delete_contact");
    expect(sent).toEqual([]);
  });

  it("still asks before creating a schedule", async () => {
    const calls: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const routine = call("plan", { steps: ["Schedule the check"], current: 0 });
    await runAgentLoop({
      provider: scriptedProvider([[routine], [call("schedule_task", { task: "Check inbox" })]]),
      driver: makeDriver("Next", calls),
      task: "check my inbox at 9",
      owner: "panel",
      mode: "own",
      bypassPermissions: true,
      signal: new AbortController().signal,
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return { approved: false };
        },
      },
    });
    expect(asks).toHaveLength(1);
    expect(asks[0]?.action).toBe("Schedule this task: Check inbox");
  });

  it("still warns before touching a page with an unsent draft", async () => {
    const { asks, clicks } = await run(
      "Next",
      { commits: false },
      { approved: true },
      {
        mode: "adopted",
        draft: true,
        bypass: true,
      },
    );
    expect(asks.map((ask) => ask.action)).toEqual([
      "Work on this page. It has text you typed that is not sent yet.",
    ]);
    expect(clicks).toEqual(["click"]);
  });

  it("does not turn off asks for scheduled runs", async () => {
    const calls: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const routine = call("plan", { steps: ["Pay the bill"], current: 0 });
    await runAgentLoop({
      provider: scriptedProvider([[routine], [call("click", { ref: "e1", commits: true })]]),
      driver: makeDriver("Pay bill", calls),
      task: "pay it",
      owner: "schedule",
      mode: "own",
      bypassPermissions: true,
      signal: new AbortController().signal,
      callbacks: {
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return { approved: false };
        },
      },
    });
    expect(asks).toHaveLength(1);
    expect(calls).toEqual([]);
  });
});

describe("live step permissions", () => {
  const label = "Send invoice to billing@example.com";
  const proposal = call("plan", {
    steps: ["Read the cart", label],
    current: 0,
    confirm_steps: [1],
  });
  const afterRead = call("plan", {
    ...proposal.args,
    current: 1,
    completed_steps: [0],
  });
  const send = call("click", { ref: "e1", commits: true, plan_step: 1 });

  async function live(
    answerFor: (ask: PlanApprovalPayload) => { approved: boolean; deferred?: number[] },
    beforeSend: (control: RunPermissions) => boolean[],
  ) {
    const clicks: string[] = [];
    const asks: PlanApprovalPayload[] = [];
    const states: PlanPayload[] = [];
    const results: boolean[] = [];
    let control: RunPermissions | undefined;
    const inner = scriptedProvider([[proposal], [afterRead], [send]]);
    let turn = 0;
    const provider: ChatProvider = {
      async *stream(...args) {
        turn++;
        if (turn === 3 && control) results.push(...beforeSend(control));
        yield* inner.stream(...args);
      },
    };
    await runAgentLoop({
      provider,
      driver: makeDriver(label, clicks),
      task: "send it",
      owner: "panel",
      mode: "own",
      autoApprovePlan: true,
      signal: new AbortController().signal,
      onPermissions: (permissions) => {
        control = permissions;
      },
      callbacks: {
        onPlan: (state) => states.push(structuredClone(state)),
        onPlanApproval: async (ask) => {
          asks.push(ask);
          return answerFor(ask);
        },
      },
    });
    return { clicks, asks, states, results };
  }

  it("allows a sensitive step before it starts and ignores non-sensitive steps", async () => {
    const { clicks, asks, states, results } = await live(
      () => ({ approved: true }),
      (control) => [
        control.setStepsAllowed([0], true),
        control.setStepsAllowed([1], true),
        control.setStepsAllowed([1], true),
      ],
    );
    expect(results).toEqual([false, true, false]);
    expect(asks).toHaveLength(1);
    expect(clicks).toEqual(["click"]);
    expect(states.at(-1)?.deferred).toBeUndefined();
  });

  it("makes an allowed step ask again when it is unchecked before it starts", async () => {
    const { clicks, asks, states } = await live(
      (ask) => (ask.action === undefined ? { approved: true, deferred: [] } : { approved: true }),
      (control) => [control.setStepsAllowed([1], false)],
    );
    expect(asks).toHaveLength(2);
    expect(asks[0]).toMatchObject({ deferred: [1] });
    expect(asks[0]?.action).toBeUndefined();
    expect(asks[1]?.action).toContain(`Click “${label}”`);
    expect(clicks).toEqual(["click"]);
    expect(states.at(-1)?.deferred).toBeUndefined();
  });
});
