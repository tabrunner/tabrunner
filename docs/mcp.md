# MCP bridge

```text
run("Find the latest invoice in my email")
```

TabRunner opens a task in your logged-in Chrome and returns a run id. Call `get_status()`
to follow its progress. It uses the same agent as the side panel, with its own model and
rules about asking before consequential actions.

The bridge connects MCP clients such as Claude Code, Claude Desktop and Codex to your
browser. Several clients can connect at once. Each gets its own chat, task controls and
driven tabs. Up to four tasks can run at once across MCP clients, the panel and schedules;
the panel itself still runs one task at a time.

For a small, exact job, your client can use [direct browser tools](#driving-it-yourself)
instead of delegating to TabRunner's model. Direct control records the work in the same
client chat, but the external client must ask you before paying, sending or deleting.

## How it fits together

```text
MCP client A → stdio proxy A ─┐
                            ├→ shared local broker ← WebSocket ← TabRunner extension
MCP client B → stdio proxy B ─┘                                      │
                                                                  ▼
                                                         your Chrome tabs
```

Each client starts a small local process. Those processes share one broker, the local
process that routes their requests to the extension. You do not need separate ports for
each client. The extension dials out because its background worker cannot listen on a socket.

The extension and MCP clients try the same four local ports, starting at `17836`. If an old or unrelated process uses one, they can meet on another without stopping it. The broker asks the operating system for a free HTTP port and saves that address and its access token in a private local file. MCP clients read that file automatically.

## Setup

**1. Install the extension** and add a provider if you want to delegate tasks (a subscription
sign-in or an API key). A new client chat starts with your default provider and keeps its engine
once it runs. `health` reports the saved provider and credential state; it does not test a model
request or validate a key. Direct browser tools need no provider.

**2. Enable the bridge** in Settings → MCP. It's off by default. An extension that never uses MCP
never dials the port at all.

**3. Install the plugin.** In Claude Code:

```bash
claude plugin install tabrunner --marketplace tabrunner/tabrunner
```

On Claude Code older than 2.1.275, add the marketplace first:

```bash
claude plugin marketplace add tabrunner/tabrunner
claude plugin install tabrunner@tabrunner
```

In Codex:

```bash
codex plugin marketplace add tabrunner/tabrunner
codex plugin add tabrunner@tabrunner
```

The plugin brings two things. The daemon, which it starts with `bunx tabrunner-mcp@<version>` at
the plugin's own version, so you need [bun](https://bun.sh), and updating the plugin brings each
release. And a skill that tells the
model when to hand a task to TabRunner and how to follow it.

**4. Check the link** by calling `health`. It reports whether the extension is connected, and tells
you exactly what to do if it isn't.

The bridge starts with the first client. Later clients share it. After the last client closes,
it finishes that client's cleanup and exits after a 10-second idle grace by default.

### Without the plugin

Any MCP client can run the daemon from npm. In Claude Code, `--scope user` makes it work in every
project. Without it, Claude Code registers it for the current folder only:

```bash
claude mcp add --scope user tabrunner -- bunx tabrunner-mcp@latest
```

To keep a copy of your own instead, fetch the single file each release attaches, and bun runs it
as-is. Re-run the curl to update it:

```bash
curl -fsSL https://github.com/tabrunner/tabrunner/releases/latest/download/tabrunner-latest-mcp.js -o ~/.tabrunner-mcp.js
claude mcp add --scope user tabrunner -- bun ~/.tabrunner-mcp.js
```

Register TabRunner once in each MCP client so its tools do not appear twice. Different clients
can use the same port and broker. To remove a registration you added by hand, use the scope
you added it with:

```bash
claude mcp remove --scope user tabrunner
```

The file stays at `~/.tabrunner-mcp.js` until you delete it. The plugin comes out with
`claude plugin uninstall tabrunner`.

Developing on the repo instead? The root `.mcp.json` points at `packages/mcp/src/index.ts`.
Enable that server in your client's MCP settings. No download is needed. To run it by hand and
watch its log, use `bun run bridge` from the repository root.

### Configuration

| Variable                                 | Default                            | What it does                                                                                                                                              |
| ---------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TABRUNNER_BRIDGE_PORT`                  | `17836`                            | The first of up to four local WebSocket ports. Settings → MCP in the extension must match if you change this. Leave it alone for normal use.              |
| `TABRUNNER_BRIDGE_EXPECTED_EXTENSION_ID` | `ilnohobdcigbmlikjbkdpbkhciephdle` | The extension id accepted by the WebSocket handshake. Store, website zip and normal dev builds share this id. Set your custom build's id when it differs. |
| `TABRUNNER_BRIDGE_RUNTIME_DIR`           | `~/.tabrunner/mcp`                 | The private folder for local broker discovery and its access token. Keep it owned by your user and unreadable by other users.                             |

Clients share a broker when their bridge protocol matches. Their package versions can differ. If all four ports are blocked, the MCP server still starts and `health` explains what to do. TabRunner does not stop another broker or program to free a port.

### Passwords and keys

There is nothing to set up. Your client works with names, and the values stay on your computer:
they never show up in its chat, in TabRunner's chat or in its history.

To have TabRunner sign in or paste a key, write the name from your project's `.env` in the task:

```text
run(task: "Sign in to staging as admin with <secret>STAGING_PASSWORD</secret>")
```

TabRunner types the real password. Its AI only ever sees the name.

When a site shows a new key, TabRunner's answer shows `<secret>hidden-1</secret>` in its place.
Save it to your project:

```text
save_secret(name: "STRIPE_SECRET_KEY", secret: "hidden-1")
```

TabRunner adds `STRIPE_SECRET_KEY` to the `.env` in the folder your client runs in, which is your
project. If git would commit that file, the answer says so.

Direct control works the same way. Pass the name instead of the text:

```text
browser_fill(ref: "e12", secret: "STAGING_PASSWORD")
```

The name can be a `hidden-N` from a page, a name you saved, or a name in the project's `.env`.
`steer` and `answer` take `<secret>NAME</secret>` too.

- TabRunner spots keys by their shape: long strings that mix upper case, lower case and digits,
  plus AWS key ids, JWTs and a few vendor formats. A short password shown as plain text can slip
  through. When you read one, save it with `value` instead of `secret`, and later answers show its
  name instead.
- A long mixed-case id, like a document id in a link, can get hidden too. Click its link by ref.
- `hidden-N` names last until your client disconnects.
- A screenshot is a picture, so it shows what is on screen.
- Your client can still open `.env` with its own tools. Block that file in its permissions if you
  want the values kept away from its model entirely.

## The tools

| Tool                                        | What it does                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `health`                                    | Is TabRunner reachable? Reports the connection, the extension id and version, and the fix when something's off. Call it first.                                                                                                                               |
| `run(task, ...)`                            | Give TabRunner a task and get a run id. Choose the tab with the options below. Its tabs close when it finishes, unless you pass `keep_open: true`. Extra tasks queue when this client is busy or all four task slots are taken. Images are base64 data URLs. |
| `get_status(wait?, waitSeconds?)`           | Follow this client's task and queue. Blocks until something changes by default, so you do not need to poll on a timer. Other clients' steps, questions and queued tasks are not included.                                                                    |
| `answer(text?, confirmation_id?, approve?)` | Reply on the same tab. Use `text` for a question or `confirmation_id` and `approve` for a specific action.                                                                                                                                                   |
| `steer(text)`                               | Drop a note into a running task, such as a correction or an extra constraint. It lands between tool calls; the run doesn't restart.                                                                                                                          |
| `stop(runId?)`                              | Stop this client's current task, or pass one of its queued run ids to cancel that exact task. Later queued tasks are kept. Other clients, panel tasks and schedules are untouched.                                                                           |
| `screenshot()`                              | Capture this client's live task or direct session, even in a background tab. Fails if it has no claimed, attached page. It never captures another client's page or an unrelated visible tab.                                                                 |
| `new_conversation()`                        | Start a fresh chat for this client. Closes its direct session and the tabs TabRunner opened for the old chat, but refuses while its delegated work is active or queued. Stop those tasks first. Other clients' chats are unchanged.                          |
| `compact()`                                 | Summarize this client's chat for later tasks. Nothing is deleted from history. Refuses while this chat has active or queued work.                                                                                                                            |

### Driving it yourself

Delegating is the better path for anything long or open-ended because TabRunner's own model plans it, and
you pay one MCP turn instead of one per click. But sometimes you want the clicks. `browser_start`
opens a direct-control session, and every `browser_*` tool drives the real tab:

| Tool                                                  | What it does                                                                                                                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_start(goal, ...)`                            | Start direct control on this client's earlier page or a new background tab, and get its first snapshot. Adds the goal to this client's chat and returns the session's run id. |
| `browser_snapshot()`                                  | The page as an accessibility tree, with a `ref` on every interactive element.                                                                                                 |
| `browser_network_requests(url_filter?, limit?)`       | What the tab asked the network, with method, URL, status and failures. No bodies.                                                                                             |
| `browser_console_messages(only_errors?, limit?)`      | The tab's console output and uncaught exceptions.                                                                                                                             |
| `browser_navigate(url)`                               | Go somewhere.                                                                                                                                                                 |
| `browser_click(ref)`                                  | Click by ref with a real trusted event, not a synthetic dispatch.                                                                                                             |
| `browser_type(text or secret)`                        | Type into whatever is focused (click the field first). `secret` types a [password by name](#passwords-and-keys).                                                              |
| `browser_fill(ref, text or secret)`                   | Set a field's value by ref. Works where typed keystrokes don't; `""` clears. `secret` fills a [password by name](#passwords-and-keys).                                        |
| `save_secret(name, secret or value)`                  | Save a key a page showed to the project's `.env`, [by name](#passwords-and-keys).                                                                                             |
| `browser_evaluate(expression)`                        | Run JS in the page for attributes, shadow DOM and the page's own fetch. Bounded, credential-stripped.                                                                         |
| `browser_press_key(key)`                              | `Enter`, `Escape`, `Tab`, an arrow.                                                                                                                                           |
| `browser_scroll(direction, amount?)`                  | Content below the fold isn't in a snapshot until you scroll to it.                                                                                                            |
| `browser_tabs(query?)` / `browser_switch_tab(tab_id)` | Find another tab (`query` keeps only titles and URLs that contain it), re-target every later action at it.                                                                    |
| `browser_end(keep_open?)`                             | Hand the browser back and close the tabs TabRunner opened. `keep_open: true` leaves them.                                                                                     |

Direct actions use the same browser tools as the agent. `browser_tabs` can list tabs before a task or direct session starts.

**Refs belong to the snapshot that produced them.** Anything that changes the page invalidates
them, so every mutating action returns the fresh snapshot alongside its result. Act on that, never
on a ref you read two actions ago. A snapshot costs a few thousand tokens; pass `snapshot: false` to
`browser_navigate`, `browser_click`, `browser_type`, `browser_fill`, `browser_evaluate`,
`browser_press_key` or `browser_scroll` to get only the action's result, then call `browser_snapshot`
before your next ref.

### Choose the tab

`run` and `browser_start` use the same options:

- Omit the tab options to keep using this chat's open tab. A new chat starts in a background tab.
- Pass `tab_id` to use a specific open tab without reloading it. Find its id with `browser_tabs`.
- Pass `background: false` to use the current Chrome tab.
- Pass `new_tab: true` to open the start page in a new background tab, or `url` to open a specific page in one.

Use one target at a time. If another task owns the tab, stop that task or choose a different tab.

### When tabs close

TabRunner closes the tabs it opened once the work is done: when a `run` finishes, or when you call
`browser_end()`. A follow-up in the same chat opens the last page again, but filters, scroll and
half-filled forms are gone.

Pass `keep_open: true` to `run` or `browser_end` when the user wants to see the page, or when your
next task needs what is on it now. Those tabs then belong to the user, and TabRunner never closes them.

These tabs stay open without asking:

- Every tab the user opened, even if a task worked in it.
- The tab on the user's screen.
- A page with text that was typed and not sent.
- The page of a task that failed, was stopped or is waiting for an answer.
- The page of a direct session that expired. Call `browser_end()` to close it.

When the MCP client closes, TabRunner also closes what is left from failed, stopped or expired work.
A page waiting for an answer stays. A tab that a page opens with its own script, not with a link, is
not tracked and stays open too.

**Direct control has no ask_user.** TabRunner's policy of stopping before consequential actions
lives in its system prompt, and driving directly takes that prompt out of the loop. Paying, sending
on the user's behalf, deleting and submitting become **yours** to put to the user first.
TabRunner doesn't hide that this is happening: the badge and the tab dot stay up for the whole
session, and every action is recorded in a conversation labelled with your client's name.

**One task per client.** End direct control with `browser_end()` before calling `run` from the
same client. A direct session refuses to start while that client's delegated work is active or
queued. Other clients can work at the same time, up to the four-task limit. A direct session
expires after five idle minutes, but not during an action. Ending or stopping waits for its
in-flight browser work to finish before another task can claim those tabs.

### The shape of a session

```
run("find the Q3 invoice in my email and download it")
  → get_status()        blocks… returns: plan drawn, 2 steps done
  → get_status()        blocks… returns: state: question
                        "Download invoice-q3.pdf to your Downloads folder?"
  → (relay to the user, get their decision)
  → answer({ text: "yes" })
  → get_status()        blocks… returns: state: done + the answer
```

`get_status` is the wait primitive. Call it in a loop until the state is `done`, `stopped`, `error` or `question`. Each call returns as soon as something real happens.

### Questions are the user's to answer

TabRunner stops and asks before consequential actions: paying, sending on someone's behalf,
deleting and submitting. When `get_status` comes back with `state: question`, that question is for the
**user**, not for the model driving the bridge. Relay it, get a real answer, then call `answer`.

If the question asks for a value or offers choices, send the user's words in `answer({ text })`.
TabRunner returns to the exact tab where it asked. If that tab closed, it tells you instead of opening another copy. Follow-up tasks wait until the question is answered or stopped.

If the question includes a `confirmation_id`, relay the action to the user. Send `answer({ confirmation_id, approve: true })` only with the user's explicit yes. Use `approve: false` if they say no. This resumes the same task. If a connection loss ends the task, check the tab before retrying and get a new confirmation if needed.

## The conversation model

Each MCP session keeps its own chat, separate from the panel and every other client. Both
`run` and `browser_start` continue that chat, so a follow-up can refer to an earlier page or
invoice. `new_conversation` starts over for that client only. Chats appear in panel history
with the client's name.

The chat id survives an extension worker restart while the MCP client session remains alive.
Closing and reopening an MCP client creates a fresh session and a new chat. Two sessions
with the same display name are still separate clients.

A client and a chat can each have only one live task. Extra delegated tasks wait in order for
that client. Unrelated clients can start while one client is waiting, provided fewer than four
tasks are active. The panel still has one task at a time; this does not add independent panel
agents.

Each task claims the tabs it drives. A second task is refused if it tries to use a claimed tab.
Separate tabs are not separate accounts: they share the profile's cookies and logins, and
changes to an account can affect work in another tab. Do not run conflicting changes to the
same account just because the tasks use different tabs.

## When things go wrong

Every failure comes back as text that says what happened, why, and what to do next.

| Situation                                       | What to do                                                                                                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension not connected                         | Enable Settings → MCP and open the side panel once to wake its worker. Call `health` again after about 30 seconds.                                                                |
| Extension id or protocol mismatch               | Update the extension and MCP clients. A custom build must use its id in `TABRUNNER_BRIDGE_EXPECTED_EXTENSION_ID`. Normal store, zip and dev builds share the default id.          |
| No provider configured, or no saved sign-in/key | Add a provider in TabRunner's settings. Direct browser tools can work without one. `health` checks saved state, not whether the provider will accept the next request.            |
| This client is busy, or four tasks are active   | Delegated tasks queue. `get_status` shows this client's waiting tasks. End a direct session before submitting delegated work from that client.                                    |
| The target tab is in use                        | Use another tab, or end the task that owns it before switching onto it.                                                                                                           |
| A request times out or the link drops           | The action may already have happened. Restore the link, inspect `get_status` or `browser_snapshot`, then decide whether to retry. Browser actions are not replayed automatically. |
| No browser step finishes for eight minutes      | The task stops unless it is waiting for your answer. Check the tab before trying again.                                                                                           |
| A short extension link outage                   | The same client's task can keep running during a 60-second reconnect grace. Reconnect resyncs its status. Longer outages abort and drain only the missing clients' work.          |
| Chrome restarts the worker                      | A lost task is reported as interrupted. Its chat survives for the same live MCP session. Check the page before sending it again.                                                  |
| Different MCP package versions                  | Update all clients sharing the broker to the same version, close them and reconnect. The existing broker is left alone.                                                           |
| Another program owns the port                   | Close that program yourself, or choose a free `TABRUNNER_BRIDGE_PORT` and set the same port in the extension. TabRunner does not stop unknown listeners.                          |

A client that stops responding loses its lease after 60 seconds by default. Closing a client
starts cleanup without waiting for that lease: its queued tasks are cancelled and its active
task is aborted, then cleaned up. Other clients, panel work and schedules keep running.
Reopening the client starts a fresh session, not a replay of the old one.

## Security

The broker listens only on `127.0.0.1`. Its HTTP endpoint requires a bearer token from a
private runtime file, rejects unexpected Host/Origin headers and uses a separate MCP session
for each client. The extension WebSocket checks the configured extension Origin, extension id
and bridge protocol v3. The default id is the store extension's id; custom builds must
configure theirs.

These checks do not protect you from software running as your own operating-system user.
That software can read your local files. Only connect MCP clients you trust with your
logged-in browser.

Tasks, page snapshots, screenshots and run events pass through the local bridge. It keeps
per-client status in memory, not page content or provider credentials on disk. Its runtime
file stores only the local address, token and version/process details. Provider requests
still go from the extension to the provider you chose.

## Connecting out to remote MCP servers

Everything above lets other AI clients drive TabRunner. The reverse direction also exists:
**TabRunner itself can be an MCP client**, connecting to remote servers and adding their tools to
its own toolkit.

Add a server under Settings → MCP → "Connect to MCP servers": a name, an `https://` URL (plain
`http://` works for localhost only), and optional auth headers, a bearer token or API key sent
verbatim with every request. "Test connection" runs the same handshake a run will, so what it
reports is what the run would see.

What a server buys you:

- **Its tools join every run**, namespaced `mcp__<server>__<tool>`, listed for the model alongside
  the built-ins, executed over the wire when the model calls them.
- **Each call needs your permission.** In the panel and in scheduled tasks, TabRunner asks before
  calling a remote tool, even after you approve the plan. A scheduled task stops and waits for your
  answer in the panel. A server cannot skip this check by calling its own tool read-only.
- **Elicitation reaches you.** A server that asks questions mid-task (`elicitation/create`) gets a
  card in the panel; answer it or decline. On runs nobody watches (scheduled, bridge) questions are
  declined automatically. Declining is the safe direction.
- **Failures stay small.** A dead server costs one connect timeout per run start, contributes zero
  tools, and shows one quiet line in the transcript. It never blocks or breaks the run.

Sessions live only while a run lives. Nothing connects between runs, so a server's push
notifications go unseen, the trade for not holding a socket open in a browser worker.

On security: a remote MCP server receives whatever the agent sends it, and returns whatever it
returns. Treat its tools as third-party code with network access. Auth header values stay in this
browser's storage and are never logged. The same lifecycle events can be mirrored outward by
webhooks: Settings → Behavior → Webhooks POSTs run started/finished/errored/question events to a
URL you control (fire-and-forget; one attempt, no retries).

## Developing on it

```bash
bun run bridge        # start a stdio client; it discovers or starts the shared local broker
bun run bridge:check  # check broker/client wiring without Chrome
bun run bridge:bundle # build the single-file daemon releases ship → dist/tabrunner-<version>-mcp.js
```

What ships, and where from:

- `packages/mcp/` is also the npm package `tabrunner-mcp`. Each release tag publishes it (its `prepack`
  builds the same bundle), then its MCP Registry entry, `packages/mcp/server.json`
  (`app.tabrunner/tabrunner`).
- `plugin/` is the plugin: both manifests (`.claude-plugin/plugin.json` for Claude, `plugin.json`
  for the Agent Plugins clients), the server config, the skill, and the logo `bun run icons`
  writes. The skill exists once: `.claude/skills/tabrunner/` and `.agents/skills/tabrunner/` link
  to it. `.claude-plugin/marketplace.json` at the root makes this repo its marketplace.
- `bun run release` moves every version in step: the extension, the package, the registry entry
  and both plugin manifests.

`bridge:check` is the fastest way to know the wiring is intact. It exercises the hello/sync
handshake, request correlation, the long-poll, and the ask_user round trip without needing Chrome.

The wire protocol is declared twice on purpose: `apps/extension/src/modules/bridge/protocol.ts` (the extension's
copy, and the source of truth) and `packages/mcp/src/protocol.ts`. The daemon is a standalone bun package
and must not import from the extension bundle. Change them together.
