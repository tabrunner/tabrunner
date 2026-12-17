# TabRunner Privacy Policy

_Last updated: 2026-12-17 · Applies to TabRunner for Chromium browsers (Chrome, Brave, Edge, Arc,
Opera, Vivaldi)._

TabRunner also publishes this document in Portuguese and Spanish. If a translation and this
English text differ, the English text governs.

**The short version:** TabRunner is a browser agent you run. There is no TabRunner server, no
account, no telemetry, and no analytics. Everything you type or configure stays on your device, in
your browser's local storage. The only places your data ever goes are (1) the AI provider **you**
configured, (2) the websites you ask TabRunner to act on, and, only if you use them, (3) a local
MCP bridge on your own machine, (4) the address you import a skill from, (5) the Jev host you
pick, (6) remote MCP servers you add, (7) your own webhook addresses, and (8) GitHub, when you
report a problem.

---

## 1. What TabRunner collects

**Nothing from us.** TabRunner has no backend, no account system, and no telemetry. It does not
contact the developers, a license server, or any analytics service at any time, including when it
runs. The extension works entirely between your browser, your configured provider, and the sites
you point it at.

**What you put in.** TabRunner stores, in your browser's local storage (`chrome.storage.local`,
namespaced `local:tabrunner:*`):

- **Provider configuration**: the providers you add (name, base URL, API shape, optional model
  preference) and the **API key** you paste in, or the **sign-in token** from a subscription you
  sign into. Keys and tokens are stored locally so you only enter them once.
- **Chat history**: your task text, the provider's replies, plans and the actions TabRunner took.
  A plan can include the site, button names and which steps you chose to confirm later or declined.
  TabRunner keeps the 50 most recent chats.
- **Memory documents**: the optional `AGENTS.md` (your standing instructions) and `MEMORY.md`
  (what TabRunner has learned) files shown in the Settings → Memory panel.
- **Skills**: the optional recipes shown in Settings → Skills (name, description, sites,
  instructions), whether written by hand, distilled from a chat, or imported.
- **Connections**: the Jev key, and the address and any auth headers of each remote MCP server
  and webhook you add.
- **Preferences**: your theme, language and whether you want to review every plan in the side panel.

## 2. What TabRunner processes, and where it goes

When a task runs, TabRunner reads the page you're working on and turns it into a **compact
accessibility-tree snapshot** (`[ref=e12] button "Submit"`), not raw HTML, not the page's scripts
or media. That snapshot, your task text, the chat so far, and (when it captures one) a
screenshot of the page are sent **to the provider you configured**, using your own API key or
subscription sign-in, over HTTPS. The provider's replies and its tool calls come back to the
extension, which executes them
in your browser as real user input. When the tree and keystrokes aren't enough, a tool call can
also **run a short script inside the page** (to set a stubborn field's value, or read something
the tree omits) and read the tab's **network and console activity** (addresses and statuses,
never response bodies). Script results are size-bounded and stripped of anything that looks like
a credential before they join the chat, and, like every other action, they run only
inside a task you started.

**Before you review a plan**, TabRunner sends your task and the initial page snapshot to your
provider to prepare the plan. Your provider also sees any changes you request, which steps you want to
confirm later and whether you declined an action.

**TabRunner never uploads your data anywhere else.** The complete list of network recipients is:

1. **Your configured provider**: the model provider (or custom endpoint) you chose. It receives
   the task, the page snapshots, screenshots, and your API key or sign-in token for authentication.
   Your key or token is transmitted only to that provider, over TLS, as part of the provider's own
   API.
2. **The websites you ask it to drive**: navigating, clicking, and typing on a site sends the same
   traffic your own browser session would, with your existing logins. TabRunner does not re-route,
   log, or capture this beyond what the site itself sees.
3. **A local MCP bridge on your own machine, if you run one**: TabRunner can be driven by an AI
   client you run yourself (Claude Code, Claude Desktop) through a daemon listening on
   `127.0.0.1`. Nothing off your machine can reach it, and the daemon stores nothing: it relays
   tasks in and run progress out. It only exists while you run it, and TabRunner connects to
   nothing when you don't. See [docs/mcp.md](docs/mcp.md).
4. **A skill's address, only when you import one**: Settings → Skills → Import fetches the https
   address you typed, at the moment you ask; nothing of yours is attached beyond the request
   itself. If you give a GitHub repository instead of one file, TabRunner first asks GitHub's
   public API for that repository's file list, then fetches every skill file on it (up to 25) so
   you can pick which ones to save. TabRunner never fetches or updates skills on its own.
5. **Jev, only if you add a Jev key**: Settings → Providers → Jev. Jev is a low-cost model your
   model can hand a routine stretch of clicking and typing to. For each step of that stretch, the
   host you picked (TypeSafe, OpenRouter, Cloudflare Workers AI, or Vercel AI Gateway) receives
   your Jev key, the page's address and title, a list of its controls (what kind each one is, its
   label, its current value, and the text around it), up to 3,000 characters of the text on
   screen, the goal your model wrote, the values Jev may type, and its last few steps. Password
   and card fields are never on that list. TypeSafe, which makes Jev, doesn't train on this data and keeps
   it only as long as it needs to; OpenRouter and Vercel pass it on to TypeSafe; Cloudflare runs
   Jev itself and keeps none of it. With no key, or with Jev switched off, nothing goes to any of
   them.
6. **Remote MCP servers, only if you add one**: Settings → MCP → Connect to MCP servers. When a
   task starts, and when you press Test connection, TabRunner connects to each server you have
   switched on to list its tools, sending the auth headers you saved for it. In side panel and
   scheduled tasks, TabRunner asks before each remote tool call, even if you approved the plan. Each
   call sends the server the input your model prepared. This can include text from the page or the
   chat. If a server asks you a question, it receives your answer. Whoever runs the server decides
   what to do with this data. If you haven't added any servers or have switched them all off,
   TabRunner contacts none.
7. **Your webhooks, only if you add one**: Settings → Behavior → Webhooks. When the event you
   picked happens (a task starts, finishes, waits for your answer, or hits an error), TabRunner
   sends one POST to the address you gave, with any headers you saved. It carries the event, the
   time, the chat's id and the task text, plus, depending on the event, the summary and how the
   task ended, the question and its choices, or the error message. Each text is cut at 2,000
   characters. It is sent once and never retried. With no webhook added, nothing is sent.
8. **GitHub, only when you report a problem**: "Report an issue", or "Report on GitHub" under an
   error, first shows you the text: a title, and details with your TabRunner version and language,
   your browser's user-agent string, the provider's name, API shape and model, the host of its
   address, and the error, if there is one. Apart from the error, TabRunner adds nothing from the
   chat or the page, and never your API key. In the error, it replaces what looks like a key, an
   email or a path to your files with `[hidden]`, but it can miss one, so read the text first. You
   can edit it or leave the details out. When you press "Open GitHub", the text goes to GitHub
   inside the address of its new-issue page: GitHub receives it, and your browser history keeps it,
   even if you never submit the issue. The text becomes a public issue only if you submit it there.

No other party (no relay, no proxy, no analytics, no developer-owned server) ever receives your
data.

**The tabrunner.app website is separate from the extension.** On its Portuguese pages, the help link
("Ajuda") uses featury, the service that shows our help center. Those pages load featury's script
when they open, and featury receives what you search for or comment on in the help. The extension
does not use featury.

## 3. What stays private

- **Sensitive fields never leave the page.** Password, card-number, and other `password`/sensitive
  inputs are excluded from the accessibility tree, so they are not sent to the model. And before
  any script result can join the chat, values that look like credentials (tokens, API
  keys, cookies) are stripped.
- **Screenshots taken for the model are transient.** A screenshot taken for the model's context is
  compressed (JPEG q80) and is stripped before the transcript is saved to storage. Your own image
  attachments, when the model supports images, are stored as part of that transcript.
- **Walkthrough recordings stay on the device.** If you ask for a task to be documented, the
  screenshots of each step are kept in this browser's own local database. They are never added to
  what is sent to the model, so a recording cannot reach your provider. They are deleted with the
  chat they belong to, and the whole feature can be switched off at Settings → Walkthroughs.
- **Local-only storage.** All configuration and history lives in your browser's local storage on
  this device. Uninstalling the extension removes it.

## 4. Your controls

- **Delete a chat**: History → ⋯ → Delete. Removes that transcript from this device.
- **Clear memory**: Settings → Memory. Delete any remembered fact from its row, or switch off
  "Remember what it learns" to stop new ones being saved. Stops those contents being sent with
  future tasks.
- **Remove a provider**: Settings → Providers → Remove. Deletes the stored API key or sign-in
  token; you can add it again any time.
- **Remove the Jev key**: Settings → Providers → Jev → Remove key. The switch there, or in the
  panel's settings menu, turns Jev off and keeps the key.
- **Delete a skill**: Settings → Skills. The switch pauses one without deleting it; delete
  removes it from every future task.
- **Remove an MCP server or a webhook**: Settings → MCP, or Settings → Behavior → Webhooks. Its
  switch stops it without deleting it; Remove deletes it along with its saved headers.
- **Stop anytime**: Esc or the Stop button in the panel, the stop in the Tasks band's list,
  or closing the tab a task is driving stops that task. Closing the panel does NOT stop a task:
  a task adopts your current tab (or opens its own when there's no page to work) and keeps
  working after the panel closes. That's the point of dispatch-and-forget. Nothing is sent
  after a task stops.
- **Uninstall**: removing the extension from `chrome://extensions` deletes all of its local
  storage.

## 5. Permissions, explained

| Permission                            | What it's for                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `debugger`                            | Real trusted input: clicks and keystrokes are dispatched over the Chrome DevTools Protocol so sites can't ignore them. Also the channel for the in-page script tool and the network/console log, all inside a task you started.                                                                                                                                                                                                   |
| `scripting`                           | Injects the accessibility-tree snapshot script into the tab TabRunner reads, and the one that sets a field's value when keystrokes don't land.                                                                                                                                                                                                                                                                                    |
| `sidePanel`                           | Hosts the chat UI where you write tasks and watch the run.                                                                                                                                                                                                                                                                                                                                                                        |
| `tabs`                                | Adopts your current tab or opens a task's own tab, reads URL/title, and switches tabs when a task references another open tab.                                                                                                                                                                                                                                                                                                    |
| `activeTab`                           | Grants access to the tab you submit a task from, per action.                                                                                                                                                                                                                                                                                                                                                                      |
| `tabGroups`                           | Groups each task's tab and labels the group with the task (✓/✗/? when it finishes, then collapses it).                                                                                                                                                                                                                                                                                                                            |
| `storage`                             | Persists provider configs, history, and memory locally.                                                                                                                                                                                                                                                                                                                                                                           |
| `unlimitedStorage`                    | Keeps walkthrough recordings from being evicted. A documented task saves a screenshot of each step in this browser's local database, and one recording can run to tens of megabytes. The frames stay on the device and are never sent to the model.                                                                                                                                                                               |
| `notifications`                       | Tells you when a background task finishes, errs, or stops to ask you something while the panel is closed.                                                                                                                                                                                                                                                                                                                         |
| `alarms`                              | Starts tasks you scheduled, reconnects the local MCP bridge and keeps long tasks running while the panel is closed.                                                                                                                                                                                                                                                                |
| `declarativeNetRequestWithHostAccess` | Removes the `Origin` header from TabRunner's own calls to the provider you configured. A subscription sign-in (as opposed to a pasted API key) is refused when the request arrives with a browser origin. The rule matches a fixed list of provider API hostnames and changes only request headers on those hosts, never on pages you visit or the site being automated. It blocks nothing, redirects nothing, and reads no page. |
| Host permissions (`<all_urls>`)       | TabRunner must be able to navigate, read, and interact with any site you ask it to use. It uses this only when a task is running.                                                                                                                                                                                                                                                                                                 |

## 6. Guardrails

- **Side panel.** By default, plans start right away unless TabRunner spots an action like
  sending a message, paying a bill or deleting a file. In that case, it waits for you to review
  the whole plan. To review every plan, go to Settings → Behavior and turn off the option to
  start without review.
- **Your approval.** All steps start checked. Approving the plan authorizes the checked steps
  for this task. Uncheck a step to have TabRunner ask when it gets there. Check the site and
  button name before approving a click. If the action matches what you approved, TabRunner
  can click once without asking again. It asks if it spots a different recipient, an unexpected
  payment or a similar change, or if it can't verify the match. The AI can misread a button.
- **Scheduled tasks.** The panel asks for separate confirmation before creating a schedule.
  Scheduled tasks run without another plan review. Before a scheduled task pays, sends, deletes
  or submits anything, or calls a remote MCP tool, it stops and waits for your OK.
- **MCP clients.** Tasks delegated through a client skip the panel's plan review. The client must
  show you TabRunner's questions and relay your answers. If it controls the browser directly,
  it bypasses TabRunner's model and confirmation checks. The client must ask for permission
  itself. TabRunner marks the controlled tab and records the actions in your chat history under
  the client's name.
- **No background surveillance.** TabRunner reads and acts on pages only while a task you started is
  running, and only on the tabs that task touches.

## 7. Changes to this policy

If TabRunner's data handling changes in a way that affects this policy, this document is updated and
the version bump is noted in the changelog of the release. Material changes will be called out in
the extension's release notes.

## 8. Company and contact

TabRunner is published by **OPENWINGS AUTOMACAO COMERCIAL LTDA.** (Openwings), a Brazilian
company with CNPJ **63.852.648/0001-06** (Brazil's company tax ID).

Registered address: Rua Padre João Wislinski, 441, Santa Cândida, Curitiba, PR, 82630-494, Brazil.

Questions about this policy: email [contato@openwings.com.br](mailto:contato@openwings.com.br).
