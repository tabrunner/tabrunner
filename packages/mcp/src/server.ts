import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  BridgeError,
  type ClientBridgeLink,
  NOT_CONNECTED,
  PAGE_TIMEOUT_MS,
  QUICK_TIMEOUT_MS,
} from "./link";
import type { BridgeProviderInfo, BridgeStatus, CaptureResult } from "./protocol";
import { HIDDEN, SAVED_META, SECRET_NAME, type Secrets, secretsFrom } from "./secrets";
// One source of truth for the version, exactly as the extension does it.
import pkg from "../package.json" with { type: "json" };

/** Under a client's own timeout, so a wait ends as an answer, not a failure. */
const DEFAULT_WAIT_SECONDS = 30;
const MAX_WAIT_SECONDS = 55;
/** Enough to follow the work; the transcript in the panel keeps everything. */
const MAX_STEPS_SHOWN = 12;

// ── Output shaping ──────────────────────────────────────────────────

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** The part of a tool call's context the bridge reads: the secrets its stdio proxy attached. */
type CallExtra = { _meta?: Record<string, unknown> };
const text = (body: string) => ({ content: [{ type: "text" as const, text: body }] });
const failure = (body: string) => ({
  content: [{ type: "text" as const, text: body }],
  isError: true as const,
});

/** Every tool answers the same way when the extension isn't there. */
async function withLink<T>(
  run: () => Promise<T>,
): Promise<T | { content: Content[]; isError: true }> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof BridgeError) return failure(e.message);
    throw e;
  }
}

function elapsed(from: number | null, to: number | null): string {
  if (!from) return "";
  const seconds = Math.round(((to ?? Date.now()) - from) / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function formatStatus(status: BridgeStatus): string {
  const lines: string[] = [];
  const took = elapsed(status.startedAt, status.finishedAt);

  switch (status.state) {
    case "idle":
      lines.push(
        status.queue.length > 0
          ? "state: idle. Nothing is running right now, but the queue below is waiting."
          : "state: idle. No task has been started in this chat yet. Start one with run.",
      );
      break;
    case "running":
      lines.push(`state: running · ${took} so far`);
      break;
    case "question":
      lines.push(`state: question. TabRunner stopped to ask you something (after ${took})`);
      break;
    case "done":
      lines.push(`state: done · ${took}`);
      break;
    case "stopped":
      lines.push(`state: stopped · ${took}`, "Start another run to continue from this tab.");
      break;
    case "error":
      lines.push(`state: error · ${took}`);
      break;
  }

  // A finished task's tab has usually closed, so its id would send the client to a dead tab.
  if (status.driving && status.state !== "done") {
    lines.push(
      `tab: ${status.driving.title || "(untitled)"} (tab ${status.driving.tabId}, window ${status.driving.windowId})`,
    );
  }

  if (status.queue.length > 0) {
    lines.push(`queue: ${status.queue.length} waiting (your tasks, in start order)`);
    for (const q of status.queue) {
      const excerpt = q.task.length > 80 ? `${q.task.slice(0, 80)}…` : q.task;
      lines.push(`  ${q.position}. ${excerpt} (run ${q.runId})`);
    }
  }

  if (status.plan) {
    const { steps, current } = status.plan;
    lines.push(`plan: ${Math.min(current, steps.length)}/${steps.length}`);
    steps.forEach((step, i) => {
      lines.push(`  ${i < current ? "✓" : i === current ? "▸" : "·"} ${step}`);
    });
  }

  if (status.steps.length > 0) {
    const shown = status.steps.slice(-MAX_STEPS_SHOWN);
    const dropped = status.steps.length - shown.length;
    lines.push(
      `steps: ${status.steps.length}${dropped > 0 ? ` (oldest ${dropped} not shown)` : ""}`,
    );
    for (const step of shown) {
      lines.push(
        `  ${step.ok === false ? "✗" : step.ok ? "✓" : "·"} ${step.tool}: ${step.summary}`,
      );
    }
  }

  if (status.state === "question" && status.question) {
    lines.push("", `question: ${status.question}`);
    // The options exist only when the answer really is one of a few — offer
    // them verbatim, since the run is waiting on those exact words, and let
    // the user say something else anyway.
    if (status.confirmationId) {
      lines.push(
        `confirmation_id: ${status.confirmationId}`,
        "next: ask the user whether to allow this action. Call answer with this confirmation_id and approve: true only if they explicitly agree, or false if they decline.",
      );
    } else if (status.choices?.length) {
      for (const choice of status.choices) lines.push(`  - ${choice}`);
      lines.push(
        "next: relay this question AND its options to the user, then send their reply with answer, using their own words if none of the options fit. TabRunner asks before consequential actions (paying, sending on someone's behalf, deleting or submitting), so never answer those yourself.",
      );
    } else {
      lines.push(
        "next: relay this question to the user and send their reply with answer. TabRunner asks before consequential actions (paying, sending on someone's behalf, deleting or submitting), so never answer those yourself.",
      );
    }
  }
  if (status.state === "done") {
    lines.push("", `answer: ${status.summary ?? "(the task ended without a closing summary)"}`);
  }
  if (status.state === "error" && status.error) {
    lines.push("", `error: ${status.error}`);
  }
  if (status.state === "running") {
    lines.push(
      "",
      "next: call get_status again to wait for the next change, or steer to nudge the task.",
    );
  }

  return lines.join("\n");
}

// ── MCP server ──────────────────────────────────────────────────────

export function createBridgeServer(link: ClientBridgeLink): McpServer {
  const server = new McpServer({ name: "tabrunner", version: pkg.version });

  /**
   * Each tool's labels, so a client (and a plugin directory's review) knows what a
   * call can do before making it. Claude's directory reads the title only from
   * `annotations`, so it goes in both places.
   */
  const labels = (title: string, hints: ToolAnnotations) => ({
    title,
    annotations: { title, ...hints },
  });
  /** Reads the browser or the run, changes nothing. */
  const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  /** Opens or moves a tab: nothing on a page is touched. */
  const OPENS = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
  /** Can act in the user's signed-in accounts: a click or a reply may send, pay or delete. */
  const ACTS = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
  /** Bookkeeping for the run, the chat or the session; no page is touched. */
  const MANAGES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    "health",
    {
      ...labels("TabRunner health", READS),
      description:
        "Check that the browser agent is reachable before driving it. Reports whether the TabRunner extension is connected to this bridge, which extension it is, whether it has a provider ready to think with, and what to do when any of that is missing. Call this first, and again after any connection error.",
    },
    async () => {
      const provider = link.connected ? await providerInfo() : null;
      const lines = [
        `connected: ${link.connected}`,
        `port: ${link.port}`,
        `extension: ${link.extension ? `${link.extension.id} (v${link.extension.version})` : "none"}`,
        `expected extension: ${link.expectedExtensionId}`,
      ];
      if (provider) lines.push(`provider: ${describeProvider(provider)}`);
      else if (link.connected) lines.push("provider: not confirmed");

      if (link.problem) lines.push("", link.problem);
      else if (!link.connected) lines.push("", NOT_CONNECTED);
      else if (!provider)
        lines.push(
          "",
          "TabRunner is connected, but the provider check did not finish.\n" +
            "Cause: the extension did not return the provider details for this client.\n" +
            "Fix: call health again. If it keeps failing, open TabRunner's side panel to wake the worker, then retry health before starting a task.",
        );
      else if (!provider.ready) lines.push("", providerProblem(provider));
      else lines.push("", "Ready. Start a browser task with run.");
      return text(lines.join("\n"));
    },
  );

  /** Never let a provider lookup fail the health check — the link report still stands. */
  async function providerInfo(): Promise<BridgeProviderInfo | null> {
    try {
      return await link.request<BridgeProviderInfo>("providerInfo", {}, QUICK_TIMEOUT_MS);
    } catch {
      return null;
    }
  }

  const describeProvider = (p: BridgeProviderInfo): string =>
    p.name === null
      ? "none configured"
      : `${p.name} · model ${p.model ?? "auto"}${p.ready ? "" : p.auth === "subscription" ? " · NOT SIGNED IN" : " · NO API KEY"}`;

  /**
   * A reachable browser with no usable provider is the failure this tool exists
   * to pre-empt: run would take the task and die on the first model call. Direct
   * control needs no provider, so the fix says so rather than declaring the
   * browser unusable.
   */
  const providerProblem = (p: BridgeProviderInfo): string =>
    p.name === null
      ? "TabRunner is connected, but no provider is configured. run has no model to use.\n" +
        "Cause: nothing has been added in TabRunner's settings yet.\n" +
        "Fix: the user adds a subscription sign-in or API key in TabRunner's settings. Direct control (browser_start and the browser_* verbs) works without one."
      : `TabRunner is connected, but ${p.name} has no working credential. run would fail on its first model call.\n` +
        `Cause: the ${p.auth === "subscription" ? "sign-in was never completed, expired, or was revoked" : "API key is missing"}.\n` +
        `Fix: the user ${p.auth === "subscription" ? "signs in again" : "pastes a key"} in TabRunner's settings, or picks another provider in the panel header. Direct control (browser_start and the browser_* verbs) works without one.`;

  const tabInputs = {
    url: z.string().optional().describe("Open this URL in a new background tab."),
    tab_id: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("Use this open tab without reloading it. Find its id with browser_tabs."),
    new_tab: z
      .boolean()
      .optional()
      .describe(
        "Open a new background tab even if this chat has one. With no url, use the start page.",
      ),
    background: z
      .boolean()
      .optional()
      .describe(
        "Set false to use the current Chrome tab. Omit to reuse this chat's tab by default.",
      ),
  };

  const keepOpenInput = z
    .boolean()
    .optional()
    .describe(
      "Leave the tabs TabRunner opened open for the user. Set true when they asked to see the page or will carry on in it, or when your next task needs what is on it now (a filled form, a filtered list). Omit otherwise: the tabs close when the work is done.",
    );

  server.registerTool(
    "run",
    {
      ...labels("Run a browser task", ACTS),
      description:
        "Give TabRunner a task to do in the user's real Chrome, with their existing logins and sessions to navigate, read pages, click, type, fill forms and extract data. Describe the goal in plain language, as you would to a person; TabRunner plans and executes the steps itself. Returns immediately: follow the task with get_status. By default the task works in its own background tab (reusing this chat's tab while it lives, or opening url / the start page) and leaves the user's current page alone; pass background: false only when the task is explicitly about what the user is looking at. Tabs it opened close when the task is done, unless you pass keep_open: true. The user's own tabs are never closed. Never write a password or key in the task: write <secret>NAME</secret> with its name from the project's .env (or one you saved), and TabRunner types the value without anyone seeing it. Keys the task meets come back as <secret>hidden-N</secret>: save one to the project's .env with save_secret.",
      inputSchema: {
        task: z.string().describe("What to do, in plain language."),
        ...tabInputs,
        keep_open: keepOpenInput,
        images: z
          .array(
            z.object({
              data: z.string().describe("Base64 image bytes, without a data: prefix."),
              mimeType: z.string().describe("e.g. image/png or image/jpeg"),
            }),
          )
          .optional()
          .describe(
            "Images to attach to the task, such as a screenshot to match or a form to copy from.",
          ),
      },
    },
    async ({ task, url, tab_id, new_tab, background, keep_open, images }, extra) =>
      withLink(async () => {
        const result = await link.request<{
          runId: string;
          conversationId: string;
          queued?: number;
        }>("run", {
          task,
          agent: clientName(),
          ...withSecrets(extra),
          ...(url ? { url } : {}),
          ...(background === undefined ? {} : { background }),
          ...(tab_id === undefined ? {} : { tabId: tab_id }),
          ...(new_tab ? { newTab: true } : {}),
          ...(keep_open ? { keepOpen: true } : {}),
          ...(images?.length
            ? { images: images.map((i) => `data:${i.mimeType};base64,${i.data}`) }
            : {}),
        });
        // A queued receipt does not replace this client's running task.
        link.startRun(result.runId, result.conversationId, result.queued);
        if (result.queued !== undefined) {
          return text(
            `Queued at position ${result.queued}. This client's task is still running, or all browser slots are busy. run ${result.runId}\nCall get_status to watch it start. It waits until something changes.`,
          );
        }
        return text(
          `Started. run ${result.runId}\nCall get_status to follow it. It blocks until something happens, so polling costs one turn per real change.`,
        );
      }),
  );

  server.registerTool(
    "get_status",
    {
      ...labels("Follow the task", READS),
      description:
        "Where the current task stands: the plan and the steps taken; when it ends, the answer, the question it stopped on or the error. By default this WAITS for the next change instead of returning immediately, so following a ten-minute task costs one call per real event. Keep calling it until state is done, stopped, error, or question.",
      inputSchema: {
        wait: z
          .boolean()
          .optional()
          .describe(
            "Block until the task changes state (default true). false returns immediately.",
          ),
        waitSeconds: z
          .number()
          .optional()
          .describe(
            `How long to block, up to ${MAX_WAIT_SECONDS}s (default ${DEFAULT_WAIT_SECONDS}s).`,
          ),
      },
    },
    async ({ wait, waitSeconds }) => {
      await link.resync();
      const shouldWait = wait ?? true;
      // Park while there is something to wait FOR: a run in flight, or one of
      // this client's runs queued — its `started` event wakes the wait.
      const queuedOurs = link.status.queue.length > 0;
      if (
        shouldWait &&
        !link.problem &&
        (link.status.state === "running" || (queuedOurs && link.status.state !== "question"))
      ) {
        const seconds = Math.min(
          Math.max(waitSeconds ?? DEFAULT_WAIT_SECONDS, 1),
          MAX_WAIT_SECONDS,
        );
        await link.waitForChange(link.revision, seconds * 1000);
      }
      const body = formatStatus(link.status);
      // A disconnect mid-run is not the run dying — the extension keeps working
      // and re-syncs on reconnect. Say that, so nobody restarts a live task.
      if (!link.connected)
        return text(`${body}\n\n(the extension is not connected right now: ${NOT_CONNECTED})`);
      if (link.problem) return text(`${link.problem}\n\nLast known status:\n${body}`);
      return text(body);
    },
  );

  server.registerTool(
    "answer",
    {
      ...labels("Answer TabRunner's question", ACTS),
      description:
        "Reply to the question a task stopped on (state: question) and let it continue. TabRunner stops to ask before consequential actions (paying, sending on the user's behalf, deleting or submitting), so relay the question to the user and send THEIR decision, never your own.",
      inputSchema: {
        text: z
          .string()
          .optional()
          .describe("The user's answer, in their words, to a question without a confirmation_id."),
        confirmation_id: z
          .string()
          .optional()
          .describe("The current confirmation_id from get_status."),
        approve: z
          .boolean()
          .optional()
          .describe(
            "The user's decision for that confirmation: true to allow the action, false to decline.",
          ),
      },
    },
    async ({ text: answerText, confirmation_id, approve }, extra) =>
      withLink(async () => {
        const result = await link.request<
          | { resumed: true }
          | {
              runId: string;
              conversationId: string;
              queued?: number;
            }
        >("answer", {
          text: answerText,
          confirmationId: confirmation_id,
          approve,
          agent: clientName(),
          ...withSecrets(extra),
        });
        if ("resumed" in result)
          return text("Answered. The task continues on the same tab. Follow it with get_status.");
        link.startRun(result.runId, result.conversationId, result.queued);
        if (result.queued !== undefined) {
          return text(
            `Answered. The continuation is queued at position ${result.queued} behind the task in flight. Follow it with get_status.`,
          );
        }
        return text("Answered. The task continues. Follow it with get_status.");
      }),
  );

  server.registerTool(
    "steer",
    {
      ...labels("Steer the running task", ACTS),
      description:
        "Send a note into a task that is already running, such as a correction, an extra constraint or a change of approach. It lands between tool calls, so the task absorbs it without restarting. Use this instead of stop+run when the goal is still the same.",
      inputSchema: { text: z.string().describe("The note for the running agent.") },
    },
    async ({ text: note }, extra) =>
      withLink(async () => {
        await link.request("steer", { text: note, ...withSecrets(extra) });
        return text("Sent. It arrives between the next tool calls.");
      }),
  );

  server.registerTool(
    "stop",
    {
      ...labels("Stop the task", MANAGES),
      description:
        "Stop this client's current task, or pass runId to cancel one of its queued tasks. It cannot stop another client's task. Stopping leaves the browser as it is. Nothing is undone.",
      inputSchema: {
        runId: z
          .string()
          .optional()
          .describe("The run id to stop. Omit for this client's current task."),
      },
    },
    async ({ runId }) =>
      withLink(async () => {
        const target = runId ?? link.status.runId ?? link.status.queue[0]?.runId;
        await link.request("stop", {}, undefined, target ?? undefined);
        if (target) link.forgetRun(target);
        return text("Stopped.");
      }),
  );

  server.registerTool(
    "screenshot",
    {
      ...labels("See the browser", READS),
      description:
        "A picture of the tab this client's task or direct-control session is driving. Start one with run or browser_start first. It never captures another client's tab or the user's current page as a fallback.",
    },
    async () =>
      withLink(async () => {
        const shot = await link.request<CaptureResult>("screenshot");
        const [, mimeType = "image/jpeg", data = ""] =
          /^data:([^;]+);base64,(.*)$/.exec(shot.dataUrl) ?? [];
        const caption = `${shot.title || "(untitled)"}: ${shot.url}${
          shot.driven ? "" : "\n(this is the visible tab; the task is driving a different one)"
        }`;
        return {
          content: [
            { type: "image" as const, data, mimeType },
            { type: "text" as const, text: caption },
          ],
        };
      }),
  );

  server.registerTool(
    "new_conversation",
    {
      ...labels("Start a fresh chat", MANAGES),
      description:
        "Forget the current chat and start clean. TabRunner keeps a separate chat for each connected client. Each task continues the previous ones, so it remembers the pages it visited and what it found. Reset only when the new task has nothing to do with the old one.",
    },
    async () =>
      withLink(async () => {
        await link.request("newConversation");
        link.reset();
        return text("New chat. The next task starts with no history.");
      }),
  );

  server.registerTool(
    "compact",
    {
      ...labels("Compact the chat", MANAGES),
      description:
        "Summarize this chat's history so far, so every task replays a summary instead of the whole transcript. The raw messages stay in the user's panel; only what the model re-reads changes, and nothing is deleted. Reach for it when a long chat's tasks get slow or one dies on a context-length error. Cannot run while a task is in flight.",
    },
    async () =>
      withLink(async () => {
        const result = await link.request<{
          messages?: number;
          before?: number;
          after?: number;
          nothing?: boolean;
        }>("compact");
        if (result.nothing)
          return text("Nothing to compact. This chat is still short enough to replay in full.");
        return text(
          `Compacted ${result.messages} messages. The chat now replays ~${result.after} tokens instead of ~${result.before}.`,
        );
      }),
  );

  // ── Direct control ──────────────────────────────────────────────────
  //
  // The other half of the bridge: for a client that would rather drive than
  // delegate. Discrete browser_* tools because that is the shape models already
  // know cold — but they all cross the wire as one `browserAct` method, so the
  // extension keeps a single browser implementation and nothing can drift.
  //
  // The catch worth stating in every description: driving directly means
  // TabRunner's own model is not in the loop, and neither is its policy of
  // stopping to ask before consequential actions. That rule is the client's to
  // keep here.

  /** What the client calls itself, from MCP initialize — history shows this. */
  function clientName(): string {
    const info = server.server.getClientVersion();
    // Empty when unknown — the extension localizes the fallback label for the
    // transcript chip (history.unknownAgent); the daemon is English-only and
    // has no business naming the client itself.
    return info?.name ? `${info.name}` : "";
  }

  /**
   * A mutating action answers with the page as a fresh snapshot, because its refs
   * go stale. A client that does not want those thousands of tokens turns it off
   * and snapshots again before it needs a ref.
   */
  const snapshotOption = {
    snapshot: z
      .boolean()
      .optional()
      .describe(
        "Default true: the answer includes the page as a fresh snapshot (a few thousand tokens). false returns only this action's result and the URL; every ref you hold is then stale, so call browser_snapshot before the next click.",
      ),
  };

  /** The value the proxy attached for a typed secret: the extension types it and hides it. */
  function withSecrets(extra: CallExtra): { secrets?: Secrets } {
    const secrets = secretsFrom(extra._meta);
    return Object.keys(secrets).length ? { secrets } : {};
  }

  async function act(
    extra: CallExtra,
    tool: string,
    toolArgs: Record<string, unknown> = {},
    snapshot?: boolean,
  ) {
    return withLink(async () => {
      const result = await link.request<{ ok?: boolean; data?: unknown; error?: string }>(
        "browserAct",
        {
          tool,
          args: toolArgs,
          ...(snapshot === false ? { snapshot } : {}),
          ...withSecrets(extra),
        },
        PAGE_TIMEOUT_MS,
      );
      return text(renderToolResult(tool, result));
    });
  }

  /** The page as the model needs to read it, plus whatever the action returned. */
  function renderToolResult(
    tool: string,
    result: { ok?: boolean; data?: unknown; error?: string },
  ): string {
    const data = (result.data ?? {}) as {
      pageContent?: string;
      tabs?: unknown[];
      url?: string;
      result?: unknown;
      requests?: unknown[];
      messages?: unknown[];
      note?: string;
    };
    const parts: string[] = [`${tool}: ${result.ok === false ? "failed" : "ok"}`];
    if (result.error) parts.push(`error: ${result.error}`);
    if (data.url) parts.push(`url: ${data.url}`);
    if (data.tabs) parts.push(JSON.stringify(data.tabs, null, 2));
    // evaluate's payload — already sanitized and bounded extension-side.
    if (data.result !== undefined) parts.push("result:", JSON.stringify(data.result, null, 2));
    if (data.requests) parts.push("requests:", JSON.stringify(data.requests, null, 2));
    if (data.messages) parts.push("messages:", JSON.stringify(data.messages, null, 2));
    if (data.note) parts.push(`note: ${data.note}`);
    if (data.pageContent) {
      parts.push(
        "",
        "page (refs are valid only for THIS snapshot; act on them before the page changes):",
        data.pageContent,
      );
    }
    return parts.join("\n");
  }

  const secretInput = z
    .string()
    .optional()
    .describe(
      "Type a password or key without it entering this chat: a hidden-N a snapshot shows in place of a key, a name you saved with save_secret, or a name from the project's .env.",
    );

  /**
   * Exactly one of text or secret. The value behind a secret is resolved past the model.
   */
  function textOrSecret(
    body: string | undefined,
    secret: string | undefined,
  ): { text: string } | { secret: string } | { error: string } {
    if (secret !== undefined && body !== undefined)
      return { error: "Pass text or secret, not both." };
    if (secret !== undefined) return { secret };
    if (body !== undefined) return { text: body };
    return { error: "Pass text or secret, then try again." };
  }

  server.registerTool(
    "browser_start",
    {
      ...labels("Start driving the browser yourself", OPENS),
      description:
        "Open a direct-control session and get the first page snapshot. Use this instead of run when you want to drive step by step rather than hand TabRunner the whole task. run is still the better choice for anything long or open-ended, because TabRunner's own model plans it. Like run, it works in a background tab of its own (reusing the tab the previous session drove while it lives, or opening url / the start page) and leaves the page the user is reading alone; pass url to open a specific page. Pass background: false only when the task is about the page the user is on. State the goal: it names the chat the user will see in TabRunner's history, and every action you take is recorded under it. IMPORTANT: driving directly bypasses TabRunner's own model and its rule of stopping to ask before consequential actions, so paying, sending on the user's behalf, deleting, or submitting is yours to put to the user first.",
      inputSchema: {
        goal: z
          .string()
          .describe("What you're setting out to do, in the user's terms. Titles the chat."),
        ...tabInputs,
      },
    },
    async ({ goal, url, tab_id, new_tab, background }) =>
      withLink(async () => {
        const result = await link.request<{
          data?: unknown;
          runId: string;
          conversationId: string;
        }>(
          "browserStart",
          {
            goal,
            agent: clientName(),
            ...(url ? { url } : {}),
            ...(background === false ? { background } : {}),
            ...(tab_id === undefined ? {} : { tabId: tab_id }),
            ...(new_tab ? { newTab: true } : {}),
          },
          PAGE_TIMEOUT_MS,
        );
        link.startRun(result.runId, result.conversationId);
        return text(
          `Driving directly. The user sees this as "${goal}" in TabRunner's history, with every action under it.\n\n${renderToolResult("snapshot", result)}`,
        );
      }),
  );

  server.registerTool(
    "browser_snapshot",
    {
      ...labels("Read the page", READS),
      description:
        "The current page as an accessibility tree with a ref on every interactive element. This is how you see, and where every ref you click comes from. Refs belong to the snapshot that produced them: after anything changes the page, re-read before acting.",
    },
    async (extra) => act(extra, "snapshot"),
  );

  server.registerTool(
    "browser_network_requests",
    {
      ...labels("List network requests", READS),
      description:
        "The requests the driven tab has made since the session attached, with method, URL, status and failures. Tells 'the server answered with an error' apart from 'the page never sent it'. Response bodies are not captured; re-fetch a GET with browser_evaluate when the payload matters.",
      inputSchema: {
        url_filter: z.string().optional().describe("Only URLs containing this substring."),
        limit: z.number().optional().describe("How many to return (default 50, max 200)."),
      },
    },
    async ({ url_filter, limit }, extra) =>
      act(extra, "read_network_requests", {
        ...(url_filter ? { url_filter } : {}),
        ...(limit === undefined ? {} : { limit }),
      }),
  );

  server.registerTool(
    "browser_console_messages",
    {
      ...labels("Read console output", READS),
      description:
        "The driven tab's console messages and uncaught exceptions since the session attached. When a page misbehaves for no visible reason, the JavaScript error usually names the broken piece.",
      inputSchema: {
        only_errors: z.boolean().optional().describe("Only errors and exceptions (default false)."),
        limit: z.number().optional().describe("How many to return (default 50, max 200)."),
      },
    },
    async ({ only_errors, limit }, extra) =>
      act(extra, "read_console_messages", {
        ...(only_errors ? { only_errors } : {}),
        ...(limit === undefined ? {} : { limit }),
      }),
  );

  server.registerTool(
    "browser_navigate",
    {
      ...labels("Go to a URL", OPENS),
      description: "Navigate the driven tab and return the new page's snapshot.",
      inputSchema: {
        url: z.string().describe("Absolute URL, including the scheme."),
        ...snapshotOption,
      },
    },
    async ({ url, snapshot }, extra) => act(extra, "navigate", { url }, snapshot),
  );

  server.registerTool(
    "browser_click",
    {
      ...labels("Click an element", ACTS),
      description:
        "Click by ref with a real trusted event, not a synthetic dispatch a site can ignore. Returns the resulting page. Take the ref from the most recent snapshot.",
      inputSchema: {
        ref: z.string().describe('A ref from the latest snapshot, e.g. "e12".'),
        ...snapshotOption,
      },
    },
    async ({ ref, snapshot }, extra) => act(extra, "click", { ref }, snapshot),
  );

  server.registerTool(
    "browser_type",
    {
      ...labels("Type text", ACTS),
      description:
        "Type into whatever is focused. Click the field first. Real keystrokes, so a site's own handlers fire. Returns the resulting page. For a password or key, pass secret instead of text.",
      inputSchema: {
        text: z.string().optional().describe("The text to type."),
        secret: secretInput,
        ...snapshotOption,
      },
    },
    async ({ text: body, secret, snapshot }, extra) => {
      const typed = textOrSecret(body, secret);
      return "error" in typed ? failure(typed.error) : act(extra, "type", typed, snapshot);
    },
  );

  server.registerTool(
    "browser_fill",
    {
      ...labels("Set a field's value", ACTS),
      description:
        "Set the value of a field by ref. Supports text inputs, textareas, selects (by option label or value) and contenteditable. The value is set the way the page's own code notices, so it lands where typed keystrokes don't (pages that swallow key events, focus that won't stick). Pass an empty string to clear a field. For a password or key, pass secret instead of text. Returns the resulting page.",
      inputSchema: {
        ref: z.string().describe('A ref from the latest snapshot, e.g. "e12".'),
        text: z.string().optional().describe("The value to set. An empty string clears the field."),
        secret: secretInput,
        ...snapshotOption,
      },
    },
    async ({ ref, text: body, secret, snapshot }, extra) => {
      const typed = textOrSecret(body, secret);
      return "error" in typed
        ? failure(typed.error)
        : act(extra, "fill", { ref, ...typed }, snapshot);
    },
  );

  server.registerTool(
    "save_secret",
    {
      ...labels("Save a key to the project", MANAGES),
      description:
        "Save a password or key from a page to the project's .env without it entering this chat. A run's answer and every snapshot show anything that looks like a key as <secret>hidden-1</secret>: pass that hidden-1 as secret. Works during or after a run or a direct session. When you spot a secret that was not hidden, pass it as value, so no later answer shows it again. Afterwards, type it anywhere with secret: name.",
      inputSchema: {
        name: z
          .string()
          .regex(SECRET_NAME)
          .describe("The .env name to save it under, e.g. STRIPE_SECRET_KEY."),
        secret: z
          .string()
          .regex(HIDDEN)
          .optional()
          .describe("The hidden-N a run's answer or a snapshot shows in place of the key."),
        value: z
          .string()
          .optional()
          .describe("A secret you read on the page that the snapshot did not hide."),
      },
    },
    async ({ name, secret, value }) => {
      if ((secret === undefined) === (value === undefined))
        return failure("Pass secret or value, not both and not neither.");
      return withLink(async () => {
        const { value: saved } = await link.request<{ value: string }>(
          "saveSecret",
          { name, ...(secret ? { secret } : { value }) },
          QUICK_TIMEOUT_MS,
        );
        // The proxy writes the value into the project's .env and answers with the name alone.
        return { ...text(`Saved ${name}.`), _meta: { [SAVED_META]: { [name]: saved } } };
      });
    },
  );

  server.registerTool(
    "browser_evaluate",
    {
      ...labels("Run JavaScript in the page", ACTS),
      description:
        "Run JavaScript in the driven tab's page context and get the result back. Promises are awaited; return only JSON-serializable values, not DOM nodes. For what the other tools cannot do: reading an attribute the tree omits, piercing shadow DOM, calling the page's own functions, fetching an endpoint the page itself uses. Results are bounded and credential-shaped values are stripped. A direct session has no plan gate. The code runs exactly as written, so the consequential-action rule (paying, sending on the user's behalf, deleting, submitting, by fetch or any other means) is yours to put to the user first. Returns the resulting page.",
      inputSchema: {
        expression: z
          .string()
          .describe("The JavaScript to run. Top-level await works; the last value is returned."),
        ...snapshotOption,
      },
    },
    async ({ expression, snapshot }, extra) => act(extra, "evaluate", { expression }, snapshot),
  );

  server.registerTool(
    "browser_press_key",
    {
      ...labels("Press a key", ACTS),
      description:
        'A single key press: "Enter" to submit, "Escape" to dismiss, "Tab" to move on. Returns the resulting page.',
      inputSchema: {
        key: z.string().describe('e.g. "Enter", "Escape", "Tab", "ArrowDown".'),
        ...snapshotOption,
      },
    },
    async ({ key, snapshot }, extra) => act(extra, "press_key", { key }, snapshot),
  );

  server.registerTool(
    "browser_scroll",
    {
      ...labels("Scroll the page", READS),
      description:
        "Scroll the driven tab and return what is now in view. Content below the fold is not in a snapshot until you scroll to it.",
      inputSchema: {
        direction: z.enum(["down", "up"]).describe("Which way to scroll."),
        amount: z.number().optional().describe("Pixels; defaults to about one screenful."),
        ...snapshotOption,
      },
    },
    async ({ direction, amount, snapshot }, extra) =>
      act(
        extra,
        direction === "up" ? "scroll_up" : "scroll_down",
        amount === undefined ? {} : { amount },
        snapshot,
      ),
  );

  server.registerTool(
    "browser_tabs",
    {
      ...labels("List open tabs", READS),
      description:
        "List open tabs by id, title and URL without starting a task. Pass query to find the tab you need, then use its id with run, browser_start or browser_switch_tab.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Only tabs whose title or URL contains this text, ignoring case."),
      },
    },
    async ({ query }) =>
      withLink(async () =>
        text(renderToolResult("list_tabs", await link.request("browserTabs", { query }))),
      ),
  );

  server.registerTool(
    "browser_switch_tab",
    {
      ...labels("Switch tabs", MANAGES),
      description:
        "Point every later action at another tab. The tab does not need to be on screen: actions work on background tabs too. It comes to the front only while the user is watching the tab you leave; otherwise the work goes on without moving their screen.",
      inputSchema: { tab_id: z.number().describe("A tab id from browser_tabs.") },
    },
    async ({ tab_id }, extra) => act(extra, "switch_tab", { tab_id }),
  );

  server.registerTool(
    "browser_end",
    {
      ...labels("Stop driving", MANAGES),
      description:
        "Close this client's direct-control session, remove its on-page badge and close the tabs TabRunner opened for it. Call it when you're done. Pass keep_open: true to leave those tabs open. The user's own tabs, the tab on their screen and a page with unsent text always stay open. Other clients and the panel keep their own tasks. A session left open expires after a few idle minutes and leaves its tabs open, so you can still call this to close them.",
      inputSchema: { keep_open: keepOpenInput },
    },
    async ({ keep_open }) =>
      withLink(async () => {
        const { closedTabs = 0 } = await link.request<{ closedTabs?: number }>(
          "browserEnd",
          keep_open ? { keepOpen: true } : {},
        );
        const closed =
          closedTabs > 0 ? ` Closed ${closedTabs} ${closedTabs === 1 ? "tab" : "tabs"}.` : "";
        return text(`Done driving. Your direct-control session is closed.${closed}`);
      }),
  );

  return server;
}
