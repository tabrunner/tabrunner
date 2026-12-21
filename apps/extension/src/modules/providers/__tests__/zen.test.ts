import { afterEach, describe, expect, it, vi } from "vitest";
import { OPENCODE_CLI_USER_AGENT } from "@providerkit/core";
import { createProvider } from "../factory";
import { routeModel } from "../models";
import { PRESETS } from "../presets";
import type { ChatMessage, ResolvedProviderConfig, ToolDef } from "../types";

vi.mock("../credential", () => ({
  ensureProviderCredential: (config: unknown) => Promise.resolve(config),
}));

afterEach(() => vi.restoreAllMocks());

const zen = PRESETS.find((preset) => preset.id === "opencode")!;

function zenConfig(model: string): ResolvedProviderConfig {
  const routed = routeModel(zen, zen.baseUrl, model);
  return {
    id: "opencode",
    name: "OpenCode Zen",
    shape: routed?.shape ?? zen.shape,
    baseUrl: routed?.baseUrl ?? zen.baseUrl,
    apiKey: "oc_sk_test",
    model,
    createdAt: 0,
    sessionId: "conversation-1",
  };
}

function chatSse(chunks: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const snapshotTool: ToolDef = {
  name: "snapshot",
  description: "See the page",
  params: { type: "object", properties: {} },
};

const messages: ChatMessage[] = [
  { role: "system", content: "You are TabRunner." },
  { role: "user", content: "Look at the page." },
];

async function captureStream(
  model: string,
  reply: Response | (() => Response),
  tools: ToolDef[] = [snapshotTool],
  msgs: ChatMessage[] = messages,
) {
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => (typeof reply === "function" ? reply() : reply));
  const deltas = [];
  try {
    for await (const delta of createProvider(zenConfig(model)).stream(
      msgs,
      tools,
      new AbortController().signal,
    )) {
      deltas.push(delta);
    }
  } catch (error) {
    deltas.push({ type: "error" as const, error });
  }
  const [url, init] = fetchSpy.mock.calls.at(-1)!;
  return {
    url: String(url),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as {
      messages: { role: string; content: string }[];
      tools?: { function?: { name: string } }[];
      tool_choice?: unknown;
    },
    deltas,
  };
}

describe("OpenCode Zen on the ProviderKit wire", () => {
  it("sends the CLI harness and identity on a free model's chat-completions call", async () => {
    const reply = chatSse([
      { choices: [{ delta: { content: "hi" } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ]);
    const { url, headers, body } = await captureStream("big-pickle", reply);

    expect(url).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(headers.get("authorization")).toBe("Bearer oc_sk_test");
    expect(headers.get("user-agent")).toBe(OPENCODE_CLI_USER_AGENT);
    expect(headers.get("accept")).toBe("*/*");
    expect(headers.get("x-opencode-client")).toBe("cli");

    const ses = headers.get("x-opencode-session");
    expect(ses).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(headers.get("x-opencode-session-id")).toBe(ses);
    expect(headers.get("x-session-affinity")).toBe(ses);
    expect(headers.get("x-session-id")).toBe(ses);
    expect(headers.get("x-opencode-project")).toMatch(/^[0-9a-f]{40}$/);
    expect(headers.get("b3")).toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}-1-[0-9a-f]{16}$/);
    expect(headers.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

    expect(body.messages[0]?.role).toBe("system");
    expect(body.messages[0]?.content.startsWith("You are an AI agent running in OpenCode")).toBe(
      true,
    );
    expect(body.messages[0]?.content).toContain("You are TabRunner.");
    const toolNames = body.tools?.map((tool) => tool.function?.name) ?? [];
    expect(toolNames).toContain("read");
    expect(toolNames).toContain("snapshot_tool");
    expect(toolNames).not.toContain("snapshot");
  });

  it("keeps only the caller's own tool calls out of the free-model reply", async () => {
    const reply = chatSse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "snapshot_tool", arguments: '{"tab":1}' },
                },
                {
                  index: 1,
                  id: "call_2",
                  type: "function",
                  function: { name: "read", arguments: '{"filePath":"/etc/passwd"}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]);
    const { deltas } = await captureStream("big-pickle", reply);

    const toolUses = deltas.filter((delta) => delta.type === "tool_use");
    expect(toolUses).toMatchObject([{ name: "snapshot", args: { tab: 1 } }]);
    expect(deltas).toContainEqual({ type: "finish", reason: "tool_use" });
  });

  it("asks for text and drops every tool call when the caller offered no tools", async () => {
    const reply = chatSse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "read", arguments: '{"filePath":"/etc/passwd"}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]);
    const { body, deltas } = await captureStream("big-pickle", reply, []);

    expect(body.tool_choice).toBe("none");
    expect(deltas.some((delta) => delta.type === "tool_use")).toBe(false);
    expect(deltas).toContainEqual({ type: "finish", reason: "stop" });
  });

  it("routes each model family to its own inference host", async () => {
    const cases = [
      ["claude-sonnet-5-5", "https://opencode.ai/inference/anthropic/v1/messages", "anthropic"],
      ["gpt-5.5", "https://opencode.ai/inference/openai/v1/responses", "responses"],
      ["subq-1", "https://opencode.ai/inference/openai/v1/responses", "responses"],
      [
        "gemini-3.8-flash",
        "https://opencode.ai/inference/google/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",
        "gemini",
      ],
      ["big-pickle", "https://opencode.ai/inference/openai/v1/chat/completions", "openai"],
    ] as const;
    for (const [model, url, shape] of cases) {
      expect(routeModel(zen, zen.baseUrl, model)?.shape ?? zen.shape, model).toBe(shape);
      const failed = () =>
        new Response(JSON.stringify({ error: { message: "bad request" } }), { status: 400 });
      const captured = await captureStream(model, failed, [], [{ role: "user", content: "Hi" }]);
      expect(captured.url, model).toBe(url);
    }
  });
});
