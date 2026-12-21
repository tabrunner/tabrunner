import { describe, it, expect, vi } from "vitest";
import { createProvider } from "../factory";
import { resolveProviderModel } from "../models";
import { PRESETS } from "../presets";
import { ProviderError, isRetryable, type ResolvedProviderConfig } from "../types";

function createOpenAIProvider(config: ResolvedProviderConfig) {
  return createProvider(config);
}

function createAnthropicProvider(config: ResolvedProviderConfig) {
  return createProvider(config);
}

// Storage stand-in and i18n come from src/test-setup.ts (vitest setupFiles).

function makeConfig(shape: "openai" | "anthropic", baseUrl: string): ResolvedProviderConfig {
  return {
    id: "test",
    name: "Test",
    shape,
    baseUrl,
    apiKey: "sk-test",
    model: "test-model",
    createdAt: 0,
  };
}

/** Build a ReadableStream from SSE lines. */
function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line + "\n\n"));
      controller.close();
    },
  });
}

describe("OpenAI provider SSE parsing", () => {
  it("parses text deltas", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: " world" } }] })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "text", text: "Hello" });
    expect(deltas).toContainEqual({ type: "text", text: " world" });
    expect(deltas[deltas.length - 1]).toEqual({ type: "done" });
    vi.restoreAllMocks();
  });

  it("accumulates tool call args across chunks", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "call_1", function: { name: "click", arguments: '{"ref":' } },
                  ],
                },
              },
            ],
          })}`,
          `data: ${JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"e1"}' } }] } }],
          })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    const toolUse = deltas.find((d) => d.type === "tool_use");
    expect(toolUse).toEqual({ type: "tool_use", id: "call_1", name: "click", args: { ref: "e1" } });
    vi.restoreAllMocks();
  });

  it("yields reasoning_content as reasoning, separate from text", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Let me check" } }] })}`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer" } }] })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "reasoning", text: "Let me check" });
    expect(deltas).toContainEqual({ type: "text", text: "Answer" });
    vi.restoreAllMocks();
  });

  it("classifies a 401 as an auth failure and leads the message with the fix", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Unauthorized", { status: 401 }),
    );

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("auth");
    // The provider's own name leads the message, not the wire shape ("OpenAI").
    expect((error as ProviderError).message).toContain("Test rejected the API key");
    // The raw body still rides along for the Details disclosure.
    expect((error as ProviderError).message).toContain("Unauthorized");
    // Retried as a probe — a real bad key says the same thing on every attempt.
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });

  it("turns a request that never left into a network kind, not a provider fault", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    expect(error).toBeInstanceOf(ProviderError);
    // Classified is the whole point: an unclassified failure logs at error
    // level, which is what fills chrome://extensions' Errors page.
    expect((error as ProviderError).kind).toBe("network");
    // No response happened, so there is no status to report.
    expect((error as ProviderError).status).toBe(0);
    // The host is named — the one token that diagnoses a typo'd base URL at a
    // glance. The raw browser string never reaches the user.
    expect((error as ProviderError).message).toContain("api.openai.com");
    expect((error as ProviderError).message).not.toContain("Failed to fetch");
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });

  it("lets a stopped run's own abort through untouched", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);
    const controller = new AbortController();

    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new DOMException("The user aborted a request.", "AbortError"));
    });

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], controller.signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    // Stop is not an error: dressing it as a network failure would put a red
    // bubble on a run the user ended on purpose.
    expect(error).not.toBeInstanceOf(ProviderError);
    expect((error as DOMException).name).toBe("AbortError");
    vi.restoreAllMocks();
  });

  it("classifies a quota-shaped 429 as permanent — never retried", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '{"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}',
        { status: 429 },
      ),
    );

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    expect((error as ProviderError).kind).toBe("quota");
    expect(isRetryable(error)).toBe(false);
    vi.restoreAllMocks();
  });

  it("sends the OpenCode session on Zen turns carrying a conversation", async () => {
    const preset = PRESETS.find((p) => p.id === "opencode");
    const wasDisabled = preset?.disabled;
    if (preset) delete preset.disabled;
    const config: ResolvedProviderConfig = {
      ...makeConfig("openai", "https://opencode.ai/zen/v1"),
      id: "opencode",
      sessionId: "conv-1",
    };
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(sseStream(["data: [DONE]"]), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );
    try {
      for await (const d of createOpenAIProvider(config).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        void d;
      }
      const headers = spy.mock.calls[0]![1]?.headers as Record<string, string>;
      // The free tier checks the id's shape, so the conversation id is forged into it.
      expect(headers["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    } finally {
      if (preset && wasDisabled) preset.disabled = true;
      vi.restoreAllMocks();
    }
  });

  it("words the data-policy gate as consent, never as a rejected key", async () => {
    const config: ResolvedProviderConfig = {
      ...makeConfig("openai", "https://opencode.ai/inference/go/openai/v1"),
      id: "opencode-go",
    };
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '{"type":"error","error":{"type":"DataPolicyError","message":"consentimento explícito: https://opencode.ai/workspace/wrk_abc/go"}}',
        { status: 403 },
      ),
    );

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    const err = error as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    // The fix is opening the consent page, not replacing a working key.
    expect(err.message).toContain("data policy");
    expect(err.message).toContain("https://opencode.ai/workspace/wrk_abc/go");
    expect(err.message).not.toContain("rejected the API key");
    expect(err.kind).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("words Z.ai's plan gate as entitlement, never as a rejected key", async () => {
    const config: ResolvedProviderConfig = {
      ...makeConfig("openai", "https://api.z.ai/api/anthropic"),
      id: "zai",
    };
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '{"type":"error","error":{"type":"api_error","code":"1311","message":"[1311][当前订阅套餐暂未开放GLM-5.3-FlashX权限][20260922193547f2080868bec24d38]"}}',
        { status: 403 },
      ),
    );

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    const err = error as ProviderError;
    expect(err.kind).toBe("entitlement");
    expect(err.message).toContain("your plan does not include");
    expect(err.message).not.toContain("rejected the API key");
    vi.restoreAllMocks();
  });

  it("names Google's key rejection as auth and carves its wait out of RetryInfo", async () => {
    const config = makeConfig("openai", "https://generativelanguage.googleapis.com/v1beta/openai");
    const provider = createOpenAIProvider(config);

    const keySpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response('[{"error":{"code":400,"message":"Please pass a valid API key"}}]', {
        status: 400,
      }),
    );
    const keyError = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();
    expect(keySpy).toHaveBeenCalled();
    expect((keyError as ProviderError).kind).toBe("auth");
    expect((keyError as Error).message).toContain("rejected the API key");
    vi.restoreAllMocks();

    const quotaSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            error: {
              code: 429,
              message: "You exceeded your current quota. Please retry in 3.3s.",
              status: "RESOURCE_EXHAUSTED",
              details: [{ retryDelay: "3s" }],
            },
          },
        ]),
        { status: 429 },
      ),
    );
    const quotaError = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();
    expect(quotaSpy).toHaveBeenCalled();
    expect((quotaError as ProviderError).kind).toBe("quota");
    // The 3-second wait survives on the error, so the loop can sleep it out
    // instead of failing a throttled turn outright.
    expect((quotaError as ProviderError).retryAfterMs).toBe(3000);
    expect(isRetryable(quotaError)).toBe(true);
    vi.restoreAllMocks();
  });

  it("words a multiturn-less model as a model problem, not a malformed request", async () => {
    const config = makeConfig("openai", "https://generativelanguage.googleapis.com/v1beta/openai");
    const provider = createOpenAIProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        '[{"error":{"code":400,"message":"Multiturn chat is not enabled for models/antigravity-preview-latest"}}]',
        { status: 400 },
      ),
    );
    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();
    expect((error as ProviderError).kind).toBe("model");
    vi.restoreAllMocks();
  });

  it("omits the session header without a conversation or off Zen", async () => {
    const preset = PRESETS.find((p) => p.id === "opencode");
    const wasDisabled = preset?.disabled;
    if (preset) delete preset.disabled;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(sseStream(["data: [DONE]"]), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
    );
    try {
      const noSession: ResolvedProviderConfig = {
        ...makeConfig("openai", "https://opencode.ai/zen/v1"),
        id: "opencode",
      };
      for await (const d of createOpenAIProvider(noSession).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        void d;
      }
      const plain = makeConfig("openai", "https://api.openai.com/v1");
      for await (const d of createOpenAIProvider({ ...plain, sessionId: "conv-1" }).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        void d;
      }
      for (const call of spy.mock.calls) {
        const headers = call[1]?.headers as Record<string, string>;
        expect(headers["x-opencode-session"]).toBeUndefined();
      }
    } finally {
      if (preset && wasDisabled) preset.disabled = true;
      vi.restoreAllMocks();
    }
  });
});

describe("Anthropic provider SSE parsing", () => {
  it("sends OpenCode Go's Claude route to its v2 Messages endpoint with the session header", async () => {
    const resolved = await resolveProviderModel({
      id: "opencode-go",
      name: "OpenCode Go",
      shape: "openai",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      apiKey: "go-key",
      model: "claude-sonnet-5-5",
      createdAt: 0,
    });
    expect(resolved.shape).toBe("anthropic");
    expect(resolved.baseUrl).toBe("https://opencode.ai/inference/go/anthropic");
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          sseStream([
            `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } })}`,
            `data: ${JSON.stringify({ type: "message_stop" })}`,
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    for await (const d of createProvider({ ...resolved, sessionId: "conv-1" }).stream(
      [],
      [],
      new AbortController().signal,
    )) {
      void d;
    }

    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-opencode-session"]).toBe("conv-1");
    expect(headers.Authorization).toBe("Bearer go-key");
    vi.restoreAllMocks();
  });

  it("parses text deltas", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } })}`,
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: " world" } })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "text", text: "Hello" });
    expect(deltas).toContainEqual({ type: "text", text: " world" });
    expect(deltas[deltas.length - 1]).toEqual({ type: "done" });
    vi.restoreAllMocks();
  });

  it("counts cached input beside fresh input", async () => {
    // Anthropic's input_tokens is what was NOT cached — reads and writes are
    // reported separately. Take it at face value and the panel's token counter
    // collapses to a fraction of the truth the moment a cache starts hitting.
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            type: "message_start",
            message: {
              usage: {
                input_tokens: 300,
                cache_read_input_tokens: 9000,
                cache_creation_input_tokens: 700,
              },
            },
          })}`,
          `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 42 } })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({
      type: "usage",
      input: 10000,
      output: 42,
      cacheRead: 9000,
      cacheWrite: 700,
    });
    vi.restoreAllMocks();
  });

  it("reports input verbatim when nothing was cached", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1234 } } })}`,
          `data: ${JSON.stringify({ type: "message_delta", usage: { output_tokens: 7 } })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({
      type: "usage",
      input: 1234,
      output: 7,
      cacheRead: 0,
      cacheWrite: 0,
    });
    vi.restoreAllMocks();
  });

  it("takes the input totals from message_delta when the endpoint sends them there", async () => {
    // Z.ai's coding endpoint opens every message at input_tokens 0 and reports
    // the real totals in the closing delta (@providerkit/core measured this
    // live on glm-5.3-flash, 2026-09-13). They are cumulative counters, so a
    // field the delta leaves out keeps the value it had.
    const config = makeConfig("anthropic", "https://api.z.ai/api/anthropic");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            type: "message_start",
            message: { usage: { input_tokens: 0, cache_creation_input_tokens: 300 } },
          })}`,
          `data: ${JSON.stringify({
            type: "message_delta",
            usage: { input_tokens: 1200, cache_read_input_tokens: 800, output_tokens: 50 },
          })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({
      type: "usage",
      input: 2300,
      output: 50,
      cacheRead: 800,
      cacheWrite: 300,
    });
    vi.restoreAllMocks();
  });

  it("parses tool use across content block lifecycle", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ type: "content_block_start", content_block: { type: "tool_use", id: "tu_1", name: "click" } })}`,
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"ref":' } })}`,
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '"e1"}' } })}`,
          `data: ${JSON.stringify({ type: "content_block_stop" })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    const toolUse = deltas.find((d) => d.type === "tool_use");
    expect(toolUse).toEqual({ type: "tool_use", id: "tu_1", name: "click", args: { ref: "e1" } });
    vi.restoreAllMocks();
  });

  it("yields thinking_delta as reasoning, separate from text", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Let me check" } })}`,
          `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Answer" } })}`,
          `data: ${JSON.stringify({ type: "message_stop" })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of provider.stream([], [], new AbortController().signal)) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "reasoning", text: "Let me check" });
    expect(deltas).toContainEqual({ type: "text", text: "Answer" });
    vi.restoreAllMocks();
  });

  it("classifies a plain 429 as rate limiting — still retryable", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    const provider = createAnthropicProvider(config);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("rate limited", { status: 429 }),
    );

    const error = await (async () => {
      try {
        for await (const delta of provider.stream([], [], new AbortController().signal)) {
          void delta;
        }
      } catch (e) {
        return e;
      }
      throw new Error("expected the stream to throw");
    })();

    expect((error as ProviderError).kind).toBe("rate");
    expect((error as ProviderError).message).toContain("limiting requests");
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });
});

/**
 * A provider can fail AFTER it answered 200: the headers are out, so the only
 * place left to say so is a frame in the stream. Dropped, the closed stream
 * reads as a model that said nothing: the loop nudges it again with no backoff,
 * and three of those end the run as "no text and no tool call" when the fix was
 * to wait a second.
 */
describe("a failure reported inside a 200 stream", () => {
  async function failureOf(stream: AsyncIterable<unknown>): Promise<unknown> {
    try {
      for await (const delta of stream) void delta;
    } catch (e) {
      return e;
    }
    return undefined;
  }

  it("OpenAI shape: an error chunk fails the turn, classified from its own code", async () => {
    const config = makeConfig("openai", "https://openrouter.ai/api/v1");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            error: { code: 502, message: "Provider returned error" },
            choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
          })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const error = await failureOf(
      createOpenAIProvider(config).stream([], [], new AbortController().signal),
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("overload");
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });

  it("OpenAI shape: the frame's own HTTP code decides, so a 400 is not retried", async () => {
    // The same body at the 200 that arrived names nothing and would read as
    // overload; the code OpenRouter puts in the frame says it is a bad request.
    const config = makeConfig("openai", "https://openrouter.ai/api/v1");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            error: { code: 400, message: "Provider returned error" },
            choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
          })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const error = await failureOf(
      createOpenAIProvider(config).stream([], [], new AbortController().signal),
    );
    expect((error as ProviderError).status).toBe(400);
    expect(isRetryable(error)).toBe(false);
    vi.restoreAllMocks();
  });

  it("Anthropic shape: an overloaded_error event fails the turn and is retried", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `event: error\ndata: ${JSON.stringify({
            type: "error",
            error: { type: "overloaded_error", message: "Overloaded" },
          })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const error = await failureOf(
      createAnthropicProvider(config).stream([], [], new AbortController().signal),
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("overload");
    expect((error as ProviderError).message).toContain("overloaded");
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });

  it("a frame whose body names nothing still reads as a failed server, not a silent model", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `event: error\ndata: ${JSON.stringify({
            type: "error",
            error: { type: "api_error", message: "Internal server error" },
          })}`,
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const error = await failureOf(
      createAnthropicProvider(config).stream([], [], new AbortController().signal),
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("overload");
    expect((error as ProviderError).message).toContain("Internal server error");
    expect(isRetryable(error)).toBe(true);
    vi.restoreAllMocks();
  });
});

/**
 * The official Anthropic and OpenAI SDKs read `x-should-retry` before the
 * status. A `false` means the server already knows the next attempt fails the
 * same way, whatever the status says — a 5xx included.
 */
describe("the server's own retry verdict", () => {
  async function failureWith(status: number, headers: Record<string, string>): Promise<unknown> {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response('{"error":{"type":"api_error","message":"Internal server error"}}', {
        status,
        headers,
      }),
    );
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    try {
      for await (const delta of createAnthropicProvider(config).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        void delta;
      }
    } catch (e) {
      return e;
    } finally {
      vi.restoreAllMocks();
    }
    throw new Error("expected the stream to throw");
  }

  it("does not retry a 5xx the server says will not clear", async () => {
    expect(isRetryable(await failureWith(500, { "x-should-retry": "false" }))).toBe(false);
  });

  it("still retries the same 5xx when the server says nothing, or says yes", async () => {
    expect(isRetryable(await failureWith(500, {}))).toBe(true);
    expect(isRetryable(await failureWith(500, { "x-should-retry": "true" }))).toBe(true);
  });
});

/**
 * OpenRouter prices each call on its last frame. With the caller's own
 * provider key (BYOK), `cost` is only OpenRouter's fee; the inference itself
 * arrives as `cost_details.upstream_inference_cost`.
 */
describe("what an OpenRouter call cost", () => {
  async function costOf(usage: Record<string, unknown>): Promise<number | undefined> {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, ...usage } })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const config = makeConfig("openai", "https://openrouter.ai/api/v1");
    let cost: number | undefined;
    for await (const delta of createOpenAIProvider(config).stream(
      [],
      [],
      new AbortController().signal,
    )) {
      if (delta.type === "usage") cost = delta.cost;
    }
    vi.restoreAllMocks();
    return cost;
  }

  it("takes the gateway's price as it is on a call it billed itself", async () => {
    expect(await costOf({ cost: 0.002, is_byok: false })).toBe(0.002);
  });

  it("adds the upstream bill when the call ran on the caller's own key", async () => {
    expect(
      await costOf({
        cost: 0.0001,
        is_byok: true,
        cost_details: { upstream_inference_cost: 0.002 },
      }),
    ).toBeCloseTo(0.0021, 10);
  });

  it("does not pass the fee off as the bill when BYOK sends no upstream figure", async () => {
    expect(await costOf({ cost: 0.0001, is_byok: true })).toBeUndefined();
  });

  // The run adds each call's cost to a running total, so a string would turn
  // the sum into "00.002" and ride into the thread's persisted spend. With no
  // price the run falls back to the table's estimate instead.
  it("prices nothing when the figure is not a usable number", async () => {
    expect(await costOf({ cost: "0.002" })).toBeUndefined();
    expect(await costOf({ cost: null })).toBeUndefined();
    expect(await costOf({ cost: -0.002 })).toBeUndefined();
    expect(
      await costOf({
        cost: 0.0001,
        is_byok: true,
        cost_details: { upstream_inference_cost: "0.002" },
      }),
    ).toBeUndefined();
  });
});

describe("post-finish socket drops and finish reasons", () => {
  function droppingStream(lines: string[], dropError: Error): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let idx = 0;
    return new ReadableStream({
      pull(controller) {
        if (idx < lines.length) {
          controller.enqueue(encoder.encode(lines[idx++]! + "\n\n"));
        } else {
          controller.error(dropError);
        }
      },
    });
  }

  it("keeps an OpenAI turn when the socket drops after finish_reason", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        droppingStream(
          [
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer" }, finish_reason: "stop" }] })}`,
          ],
          new TypeError("network error"),
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of createOpenAIProvider(config).stream(
      [],
      [],
      new AbortController().signal,
    )) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "text", text: "Answer" });
    expect(deltas).toContainEqual({ type: "finish", reason: "stop" });
    expect(deltas[deltas.length - 1]).toEqual({ type: "done" });
    vi.restoreAllMocks();
  });

  it("still throws on a post-finish read failure when the caller aborted", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    const controller = new AbortController();
    const encoder = new TextEncoder();
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (step++ === 0) {
          ctrl.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] })}\n\n`,
            ),
          );
        } else {
          controller.abort();
          ctrl.error(new DOMException("Aborted", "AbortError"));
        }
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );

    await expect(async () => {
      for await (const d of createOpenAIProvider(config).stream([], [], controller.signal)) {
        void d;
      }
    }).rejects.toThrow("Aborted");
    vi.restoreAllMocks();
  });

  it("keeps an Anthropic turn when the socket drops after message_delta", async () => {
    const config = makeConfig("anthropic", "https://api.anthropic.com");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        droppingStream(
          [
            `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Done" } })}`,
            `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } })}`,
          ],
          new TypeError("terminated"),
        ),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    const deltas = [];
    for await (const d of createAnthropicProvider(config).stream(
      [],
      [],
      new AbortController().signal,
    )) {
      deltas.push(d);
    }

    expect(deltas).toContainEqual({ type: "text", text: "Done" });
    expect(deltas).toContainEqual({ type: "finish", reason: "stop" });
    expect(deltas[deltas.length - 1]).toEqual({ type: "done" });
    vi.restoreAllMocks();
  });

  it("maps natural-end and context-window finish aliases and promotes stop on tool calls", async () => {
    const config = makeConfig("openai", "https://api.openai.com/v1");
    for (const alias of ["eos", "eos_token", "stop_sequence"]) {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          sseStream([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: alias }] })}`,
            "data: [DONE]",
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
      const deltas = [];
      for await (const d of createOpenAIProvider(config).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        deltas.push(d);
      }
      expect(deltas).toContainEqual({ type: "finish", reason: "stop" });
    }

    for (const alias of ["model_context_window_exceeded", "model_length"]) {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          sseStream([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "cut" }, finish_reason: alias }] })}`,
            "data: [DONE]",
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
      const deltas = [];
      for await (const d of createOpenAIProvider(config).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        deltas.push(d);
      }
      expect(deltas).toContainEqual({ type: "finish", reason: "length" });
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "c1", function: { name: "click", arguments: "{}" } },
                  ],
                },
                finish_reason: "stop",
              },
            ],
          })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );
    const toolDeltas = [];
    for await (const d of createOpenAIProvider(config).stream(
      [],
      [],
      new AbortController().signal,
    )) {
      toolDeltas.push(d);
    }
    expect(toolDeltas).toContainEqual({ type: "finish", reason: "tool_use" });
    vi.restoreAllMocks();
  });

  it("throws a retryable overload on an unknown finish reason", async () => {
    const config = makeConfig("openai", "https://api.deepseek.com/v1");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        sseStream([
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "insufficient_system_resource" }] })}`,
          "data: [DONE]",
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    );

    let caught: unknown;
    try {
      for await (const d of createOpenAIProvider(config).stream(
        [],
        [],
        new AbortController().signal,
      )) {
        void d;
      }
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ProviderError);
    expect((caught as ProviderError).kind).toBe("overload");
    expect(isRetryable(caught)).toBe(true);
    vi.restoreAllMocks();
  });
});
