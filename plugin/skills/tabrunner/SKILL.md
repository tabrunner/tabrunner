---
name: tabrunner
description: |
  TabRunner drives the user's real Chrome (their tabs, their sessions, their logged-in accounts) to get things done on the web. Use this skill whenever the user wants something done in a browser: booking, buying, filling a form, reading a page behind a login, pulling data off a site, checking email, or any task on a site they're signed into. Also use when the user mentions "browser", "my email", "that page", "log in", "open URL", or "screenshot". TabRunner is an agent, not a scraper: give it the goal, not the clicks.
---

# TabRunner

TabRunner is a browser agent with its own model. You don't drive the browser: **you give TabRunner a
task and it drives**. It plans, navigates, reads pages, clicks, types, and reports back.

That distinction shapes everything below. Ask for the outcome ("find the Q3 invoice in my email and
download it"), not the mechanics ("navigate to gmail, click search, type invoice…").

TabRunner is provider-agnostic: any MCP agent can drive it the same way. This file is the one copy
of the skill. It ships in the plugin (`plugin/skills/tabrunner/`), and the repo's
`.agents/skills/tabrunner/` (Codex, Gemini CLI, Cursor, GitHub Copilot, Windsurf) and
`.claude/skills/tabrunner/` (Claude Code) hold symlinks to it. `docs/mcp.md` is the canonical,
human-facing reference.

## Delegate, or drive?

Two ways to use TabRunner. Pick deliberately:

**Delegate with `run`. The default.** You state the goal; TabRunner's own model plans and executes
it. One MCP turn per real event instead of one per click, and it stops to ask the user before
anything consequential. Right for anything long, open-ended, or on a site you'd have to explore.

**Drive with `browser_start` and the `browser_*` tools.** You read the page, click, and type
yourself. Right when the job is small and exact ("open this URL and read me the price"), when you
need one specific element, or when each step decides the next. Costs one MCP turn per action, so it
gets expensive fast on a real task. It also takes TabRunner's own model, and its permission rule,
out of the loop.

When in doubt, `run`. It's the reason this thing exists.

## The tools

| Tool                                        | Use it for                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `health`                                    | First call, and after any connection error. Says whether the browser is reachable and what to fix.             |
| `run(task, ...)`                            | Start a task. Returns immediately: browser work takes minutes.                                                 |
| `get_status(wait?, waitSeconds?)`           | Follow the run. **Blocks until something happens**: this is your wait, not a poll.                             |
| `answer(text?, confirmation_id?, approve?)` | Reply to a question the run stopped on.                                                                        |
| `steer(text)`                               | Correct or constrain a task already running, without restarting it.                                            |
| `stop(runId?)`                              | Stop your current task, or cancel the exact queued run id you pass.                                            |
| `screenshot()`                              | Capture your live task or direct session. It never captures another client's tab or an unrelated visible page. |
| `new_conversation()`                        | Start a fresh thread when the next task is unrelated to the last.                                              |

Driving yourself:

| Tool                                              | Use it for                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `browser_start(goal, ...)`                        | Take the wheel in the chosen tab. Returns the first snapshot; the goal names the history.       |
| `browser_snapshot()`                              | Read the page: an accessibility tree with a `ref` on every interactive element.                 |
| `browser_network_requests(filter?, limit?)`       | What the tab asked the network: method, URL, status, failures. No bodies.                       |
| `browser_console_messages(errors?, limit?)`       | The tab's console output and uncaught exceptions.                                               |
| `browser_navigate(url)`                           | Go somewhere.                                                                                   |
| `browser_click(ref)`                              | Click by ref, as a real trusted event.                                                          |
| `browser_type(text or secret)`                    | Type into whatever is focused. Click the field first.                                           |
| `browser_fill(ref, text or secret)`               | Set a field's value by ref. Lands where typed keystrokes don't; `""` clears.                    |
| `save_secret(name, secret or value)`              | Save a key a page showed to the project's `.env`, by name.                                      |
| `browser_evaluate(js)`                            | Run JS in the page: attributes, shadow DOM, the page's own fetch. Bounded, credential-stripped. |
| `browser_press_key(key)`                          | `Enter`, `Escape`, `Tab`, an arrow.                                                             |
| `browser_scroll(direction, amount?)`              | Below the fold isn't in a snapshot until you scroll to it.                                      |
| `browser_tabs(query?)` / `browser_switch_tab(id)` | Find another tab (filter it with `query`) and re-target every later action at it.               |
| `browser_end(keep_open?)`                         | Hand the browser back and close the tabs TabRunner opened. Always call it when you're done.     |

**Passwords and keys go by name.** Never write a value into `run`, `text` or your reply. Write
`<secret>STAGING_PASSWORD</secret>` in a `run` task, with a name from the project's `.env`, and
TabRunner types the value without its AI seeing it. A key a page created shows as
`<secret>hidden-1</secret>` in the run's answer or a snapshot: save it to the project with
`save_secret(name, secret: "hidden-1")`. Under direct control, type one with
`browser_fill(ref, secret: name)`. When you read a secret that was not hidden, save it with
`value`, so later answers stop showing it.

**Refs belong to the snapshot that made them.** Every action returns the page it produced. Act on
that, never on a ref you read two actions ago. Pass `snapshot: false` to get only the action's
result (far fewer tokens), then call `browser_snapshot` before your next ref.

**Choose a tab.** For `run` and `browser_start`, omit the tab options to reuse the chat's live tab. Use `browser_tabs(query)` and pass `tab_id` to use another open tab without reloading it. Pass `background: false` for the current Chrome tab, `new_tab: true` for a new tab at the start page, or `url` for a new tab at that address.

**Tabs close when the work is done.** TabRunner closes the tabs it opened when a `run` finishes or you call `browser_end`. Pass `keep_open: true` when the user asked to see the page or will carry on in it, or when your next task needs what is on it now (a filled form, a filtered list). Do not pass it by habit: every tab you keep is one the user has to close. The user's own tabs, the one on their screen and a page with unsent text always stay open. After a plain finish, don't tell the user a page is open. Give them the link.

**Driving means the guardrail is yours.** TabRunner stops to ask before paying, sending on the
user's behalf, deleting, or submitting. But that rule lives in _its_ model, which you have just
taken out of the loop. When driving, put those to the user yourself before you click. If you'd
rather not carry that, use `run`.

## The loop

```
run("…")
while state is running:
    get_status()          ← blocks until real progress; never poll in a tight loop
if state is question:     relay it and use answer with the user's reply
if state is done:         report the answer
if state is stopped:      report what stopped and what remains
if state is error:        read the error: it says what to do
```

`get_status` returns as soon as the run does something. One call ≈ one real event, so following a
ten-minute task is cheap. Never sleep-and-poll, and never assume silence means finished.

## Rules that matter

**Questions belong to the user.** TabRunner stops and asks before consequential actions: paying,
sending a message on the user's behalf, deleting, submitting an application. When `get_status`
returns `state: question`, that question is for the **user**. Relay it, wait for a real answer, then
call `answer` with `text` for a normal question. If status shows a `confirmation_id`, use it with `approve: true` only after an explicit yes, or `approve: false` if the user declines. `answer` returns to the same tab; do not start another run to send the reply. If the tab closed, ask the user where to resume instead of opening a copy and repeating the action.

**Start the daemon yourself; don't send the user to do setup.** If `health` says nothing is
connected, read what it tells you and act on it. Only involve the user for things only they can do:
installing the extension, opening the panel, choosing a provider.

**One task per client and conversation.** MCP clients share one local broker. Up to four tasks
can run across MCP clients, the panel and schedules, but panel tasks remain serial. Each task
claims separate tabs; another task cannot use a claimed tab. Extra delegated tasks queue for
this client. End direct control before delegating from the same client. `stop()` affects only
your current task; pass a queued run id to cancel that exact task. Separate tabs still share
cookies, logins and account state, so do not make conflicting changes to the same account.

**Steer instead of restarting.** If the goal is unchanged and you just need to correct course, use
`steer`. It lands between tool calls. Reserve `stop` + `run` for a genuinely different task.

**The thread belongs to this client session.** Direct and delegated tasks share its chat and
remember earlier pages. Follow-ups can say "that invoice". A worker restart keeps the chat for
the same live client; closing and reopening the MCP client starts a new one. Use
`new_conversation` only when the subject changes.

## Reporting back

When a run finishes, `get_status` gives you the answer in TabRunner's own words. Relay the substance
(what it found, what it did), not a play-by-play of the steps. If you need to verify a result with
your own eyes, call `screenshot`.

If a run ends in an error, the error text already says what happened and what to try. Pass that on
rather than guessing at causes.

## Setup, if it isn't working

`health` reports the exact problem and its fix. The usual ones:

- **Not connected**: the extension isn't installed, or its service worker is asleep. The user
  installs TabRunner in Chrome and opens the side panel once; it reconnects within ~30 seconds.
- **No provider, or one that needs a sign-in**: `health` names it and which of the two it wants;
  the user fixes it in TabRunner's settings. TabRunner runs on the user's own model, not yours. But
  direct control (`browser_start` and the `browser_*` verbs) needs no provider at all.
- **A different extension id**: usually an unpacked dev build. `health` names the id to accept.

Full reference: `docs/mcp.md` in the TabRunner repo.
