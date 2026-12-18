import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  type CallToolRequest,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { config } from "./config";
import { discoverBroker, type BrokerMetadata } from "./runtime";
import { BridgeLink, NOT_CONNECTED } from "./link";
import { createBridgeServer } from "./server";
import {
  committable,
  HIDDEN,
  MARKER,
  maskSecrets,
  projectEnvFile,
  readEnv,
  SAVED_META,
  saveToEnv,
  type Secrets,
  secretsFrom,
  SECRETS_META,
} from "./secrets";

interface Upstream {
  client: Client;
  transport: StreamableHTTPClientTransport;
  metadata: BrokerMetadata;
  waitingForExtension: boolean;
}

const SESSION_RESET =
  "The previous MCP session was lost. This client has a new session, so earlier task status and controls are no longer available. No browser actions were replayed. Check the browser before starting the task again.";

/** The SDK owns both MCP hops. Lost calls are failed, never replayed. */
export async function runProxy(): Promise<void> {
  const server = new Server(
    { name: "tabrunner", version: config.version },
    { capabilities: { tools: {} } },
  );
  let upstream: Upstream | null = null;
  let offline: Promise<Client> | undefined;
  const offlineLink = new BridgeLink();
  // Values this client typed or saved. Read and written here, not in the shared broker: only
  // this process runs in the client's project, next to its .env.
  const known: Secrets = {};

  function offlineClient(error: unknown): Promise<Client> {
    offlineLink.problem = error instanceof Error ? error.message : String(error);
    return (offline ??= (async () => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const local = new Client({ name: "tabrunner-local", version: config.version });
      await createBridgeServer(offlineLink.createClient("offline")).connect(serverTransport);
      await local.connect(clientTransport);
      return local;
    })());
  }
  let connecting: Promise<Upstream> | null = null;
  let connectingTransport: StreamableHTTPClientTransport | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let closing = false;
  let pinging = false;
  let needsDiscovery = false;
  let sessionExpired = false;
  let sessionReset = false;

  function failed(current: Upstream, error: unknown): void {
    if (upstream !== current) return;
    needsDiscovery = true;
    sessionExpired ||= error instanceof StreamableHTTPError && error.code === 404;
  }

  function client(checkExtension = false): Promise<Upstream> {
    if (closing) return Promise.reject(new Error("This MCP client is closing."));
    if (connecting) return connecting;
    if (upstream && !needsDiscovery && !(checkExtension && upstream.waitingForExtension))
      return Promise.resolve(upstream);
    connecting = (async () => {
      const metadata = await discoverBroker(upstream ?? undefined);
      if (closing) throw new Error("This MCP client is closing.");
      if (
        upstream &&
        !sessionExpired &&
        metadata.url === upstream.metadata.url &&
        metadata.token === upstream.metadata.token
      ) {
        upstream.waitingForExtension &&= metadata.extensionConnected === false;
        needsDiscovery = false;
        return upstream;
      }
      if (upstream) {
        const previous = upstream;
        upstream = null;
        sessionReset ||= !previous.waitingForExtension;
        await previous.client.close();
      }
      if (closing) throw new Error("This MCP client is closing.");
      const transport = new StreamableHTTPClientTransport(new URL(metadata.url), {
        requestInit: { headers: { authorization: `Bearer ${metadata.token}` }, redirect: "error" },
        reconnectionOptions: {
          maxRetries: 0,
          initialReconnectionDelay: 1000,
          maxReconnectionDelay: 1000,
          reconnectionDelayGrowFactor: 1,
        },
      });
      const connected = new Client(server.getClientVersion() ?? { name: "", version: "" });
      connectingTransport = transport;
      try {
        await connected.connect(transport, { timeout: 5_000 });
        if (closing) throw new Error("This MCP client is closing.");
      } catch (error) {
        needsDiscovery = true;
        await transport.close();
        throw error;
      } finally {
        if (connectingTransport === transport) connectingTransport = null;
      }
      upstream = {
        client: connected,
        transport,
        metadata,
        waitingForExtension: metadata.extensionConnected === false,
      };
      needsDiscovery = false;
      sessionExpired = false;
      return upstream;
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  async function ping(): Promise<void> {
    if (pinging || closing) return;
    pinging = true;
    let current: Upstream | null = null;
    try {
      current = await client();
      if (closing) return;
      await current.client.ping({ timeout: Math.min(config.pingMs, 5_000) });
    } catch (error) {
      if (closing) return;
      if (current) failed(current, error);
      console.error(
        `[tabrunner] ${error instanceof Error ? error.message : String(error)}. The next request will try the shared bridge again. Browser actions are not replayed.`,
      );
    } finally {
      pinging = false;
    }
  }

  server.oninitialized = () => {
    if (closing) return;
    pingTimer = setInterval(() => void ping(), config.pingMs);
    void ping();
  };
  server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    let current: Upstream | undefined;
    try {
      current = await client();
      return await current.client.listTools(request.params, { signal: extra.signal });
    } catch (error) {
      if (current) failed(current, error);
      return (await offlineClient(error)).listTools(request.params, { signal: extra.signal });
    }
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const typed = withSecret(request.params);
    if (typeof typed === "string") return answer(typed, true);
    return masked(saved(await callTool(typed, extra)));
  });

  type TextAnswer = { content: { type: "text"; text: string }[]; isError?: true };
  function answer(text: string, isError?: true): TextAnswer {
    return { content: [{ type: "text", text }], ...(isError ? { isError } : {}) };
  }

  /** The secrets a call asks TabRunner to type: a `secret` argument, or markers in its words. */
  function secretNames(params: CallToolRequest["params"]): string[] {
    const args = params.arguments ?? {};
    if (["browser_type", "browser_fill"].includes(params.name))
      return typeof args.secret === "string" ? [args.secret] : [];
    if (!["run", "steer", "answer"].includes(params.name)) return [];
    const words = [args.task, args.text].filter((v): v is string => typeof v === "string");
    return words.flatMap((text) => [...text.matchAll(MARKER)].map(([, name = ""]) => name));
  }

  /**
   * A name the page did not produce comes from what this client saved, then the project's .env.
   * Its value rides along in `_meta` for the extension to type. hidden-N values never leave it.
   */
  function withSecret(params: CallToolRequest["params"]): CallToolRequest["params"] | string {
    const names = secretNames(params).filter((name) => !HIDDEN.test(name));
    if (!names.length) return params;
    const env = readEnv();
    const values: Secrets = {};
    for (const name of names) {
      const value = known[name] ?? env[name];
      if (value === undefined) return missingSecret(name, Object.keys(env));
      values[name] = value;
    }
    Object.assign(known, values);
    return { ...params, _meta: { ...params._meta, [SECRETS_META]: values } };
  }

  function missingSecret(name: string, envNames: string[]): string {
    const names = [...new Set([...Object.keys(known), ...envNames])];
    return names.length
      ? `There is no secret named "${name}". Use one of these: ${names.join(", ")}. A key a page showed is named hidden-1, hidden-2 and so on.`
      : `There is no secret named "${name}", and ${projectEnvFile()} has none. Save one from a page with save_secret, or ask the user to add it to that .env.`;
  }

  /** A value the extension saved goes into the project's .env, and only its name goes on. */
  function saved<R extends { _meta?: Record<string, unknown> }>(result: R): R | TextAnswer {
    const [entry] = Object.entries(secretsFrom(result._meta, SAVED_META));
    if (!entry) return result;
    const [name, value] = entry;
    const file = projectEnvFile();
    try {
      saveToEnv(name, value, file);
    } catch (error) {
      return answer(
        `${name} was not saved to ${file}: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
    known[name] = value;
    const warning = committable(file)
      ? ` Git would commit ${file}: add .env to .gitignore before the next commit.`
      : "";
    return answer(`Saved ${name} to ${file}. Type it anywhere with secret: "${name}".${warning}`);
  }

  /** No answer leaves this proxy with a secret's value in its text. */
  function masked<T extends object>(result: T): T {
    if (!Object.keys(known).length || !("content" in result) || !Array.isArray(result.content))
      return result;
    return {
      ...result,
      content: result.content.map((block: unknown) =>
        block && typeof block === "object" && "text" in block && typeof block.text === "string"
          ? { ...block, text: maskSecrets(block.text, known) }
          : block,
      ),
    };
  }

  async function callTool(params: CallToolRequest["params"], extra: { signal: AbortSignal }) {
    const reportsStatus = ["health", "get_status"].includes(params.name);
    let current: Upstream;
    try {
      current = await client(true);
      // Only sessions that have never forwarded browser work can change bridges.
      if (current.waitingForExtension && !reportsStatus) throw new Error(NOT_CONNECTED);
    } catch (error) {
      if (params.name === "health") {
        return (await offlineClient(error)).callTool(params);
      }
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
      };
    }
    try {
      const result = await current.client.callTool(params, undefined, {
        signal: extra.signal,
        timeout: 90_000,
      });
      if (sessionReset && reportsStatus) {
        return {
          ...result,
          content: [
            { type: "text", text: SESSION_RESET },
            ...(Array.isArray(result.content) ? result.content : []),
          ],
        };
      }
      if (
        upstream === current &&
        !result.isError &&
        ["run", "browser_start", "new_conversation"].includes(params.name)
      )
        sessionReset = false;
      return result;
    } catch (error) {
      failed(current, error);
      if (params.name === "health") {
        return (
          await offlineClient(
            "The local TabRunner bridge stopped answering. Call health again to reconnect.",
          )
        ).callTool(params);
      }
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "The shared MCP bridge did not answer. It may have disconnected after the browser action started. Call health to reconnect, then check get_status or the browser before repeating an action. No action was replayed.",
          },
        ],
      };
    }
  }

  async function close(): Promise<void> {
    if (closing) return;
    closing = true;
    if (pingTimer) clearInterval(pingTimer);
    await connectingTransport?.close();
    await connecting?.catch(() => undefined);
    if (upstream) {
      try {
        if (upstream.transport.sessionId)
          await Promise.race([upstream.transport.terminateSession(), Bun.sleep(2_000)]);
      } catch {
        // A dead proxy loses its lease. Only its own session is collected.
      }
      await upstream.client.close();
    }
    await (await offline)?.close();
    await server.close();
  }

  server.onclose = () => {
    void close();
  };
  process.once("SIGINT", () => {
    void close();
  });
  process.once("SIGTERM", () => {
    void close();
  });
  process.stdin.once("end", () => {
    void close();
  });
  await server.connect(new StdioServerTransport());
}
