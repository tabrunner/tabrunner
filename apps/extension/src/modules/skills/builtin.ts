import { parseSkillMd } from "./skill-md";
import { listSkills, upsertBuiltinSkill } from "./store";

/**
 * The built-in skill: shipped with the binary, seeded into every install so
 * the agent can answer questions about TabRunner itself beyond the short map
 * in the system prompt — troubleshooting, the full command reference, where
 * every knob lives. It is an ordinary catalog entry (unsited, enabled) and a
 * user may disable or delete it like any other; presence drives the seed
 * contract, so deletion sticks until the record is removed by hand.
 */
const BUILTIN_ID = "builtin-tabrunner-help";
export const BUILTIN_SKILL_URL = "builtin://tabrunner-help";

const DOC = `---
name: tabrunner-help
description: Answers questions about TabRunner setup, settings, slash commands, schedules, skills, MCP and troubleshooting. Load whenever the user asks how something in TabRunner works.
---

# TabRunner help

You are running inside TabRunner, a browser-automation extension for Chrome. The user's question here is about the tool itself, not about a website. Answer precisely from this reference, name the exact control or command, and never offer to click inside your own UI. Guide the user instead.

## Slash commands

Typed as the first character of the composer. Most change a setting directly and never reach you as messages.

| Command | What it does |
| --- | --- |
| /stop | Stop the running task |
| /background | Foreground/background toggle for the next run |
| /effort | Reasoning effort (default, low → max) |
| /model | Pick this conversation's model |
| /provider | Switch provider |
| /rename | Rename the current chat |
| /usage | Subscription usage windows |
| /mcp | Status roll call of connected MCP servers |
| /document | Start a documented run ("do X **and document it**" works too) |
| /skill | Run a saved skill · \`/skill new\` saves this chat as one |
| /skills | Open the skills manager |
| /compact | Summarize the chat to free context |
| /new | New conversation |
| /help | Shortcuts and commands |

Every saved skill also runs as its own command. Typing \`/invoice-download shopping\` is shorthand for "/skill invoice-download shopping".

## Where everything lives

Settings opens from the panel's gear menu ("All settings").

- **General**: theme and language.
- **Behavior**: plan review, bypass permissions, status widget visibility, background-start page and tips toggle.
- **Schedules**: tasks that run on their own: one-shot, daily at a fixed time, or every N minutes, with optional weekday filter and active-hours window. Each schedule owns one conversation, so a recurring run can read what it did last time. "Run now", open its conversation, delete, all from its row.
- **Knowledge**: standing instructions for every chat plus remembered facts, editable and deletable. Instructions headed \`## site:\` load only on runs starting there.
- **Skills**: the saved instructions library: create, edit, import (URL, GitHub repo, pasted markdown), export, site-scope, enable/disable.
- **Providers**: subscription sign-in (Anthropic, OpenAI, Kimi) or API keys across presets plus any OpenAI-/Anthropic-compatible endpoint. Effort is the only generation knob; no temperature controls by design.
- **MCP**: connect to remote servers or turn on the local bridge so an AI client can use this browser. The client relays questions for delegated tasks. If it controls the browser directly, the client must ask for permission itself.

The marketing site with install steps and screenshots is tabrunner.app.

## Reviewing a plan in the side panel

- By default, plans start right away unless TabRunner spots an action like sending, paying or deleting. Then it asks you to review the whole plan before it starts. To review every plan, go to Settings → Behavior and turn off the option to start without review.
- Expand a step for details. Type your requested changes in the composer and send once, then review the revised plan. For example: "Use April in step 1. Send it to accounting in step 3."
- Sensitive steps carry a checkbox and start unchecked. Check a step to let TabRunner do it without asking again for that task. Leave it unchecked and TabRunner asks once before the step starts; once allowed, the step can run for the rest of the task. Use Allow all or Ask before each step to switch them together. If you decline, TabRunner won't try that action again.
- TabRunner asks again if the plan changes, and before each remote MCP tool call and before creating a schedule. Scheduled tasks run later without another plan review, but before one pays, sends, deletes or submits anything, or calls a remote MCP tool, it stops and waits for your OK. The toolbar icon shows "?" until you answer in the side panel, and a notification appears when the panel is closed.
- Once work starts, progress replaces the checkboxes. When a step needs permission, the plan card collapses to the current step and shows the action. Choose Allow this step, Don't allow, add a note, or open the menu for a site grant or to allow all sensitive steps. Only verified steps count as complete. Expand the plan in chat history to see which steps you declined.
- Settings → Behavior has a bypass option that skips plan review and action confirmations for panel tasks. Remote MCP tools, new schedules and warnings about unsent text still ask.

## Troubleshooting

- **"TabRunner started debugging this browser" infobar** is normal. Actions ride Chrome's debugger protocol; it appears with the first action of a run and clears when the run detaches.
- **Task waiting?** Open the side panel and check the chat for a plan, a specific action to confirm or a question. Review it and respond, or press Esc or Stop to end the task.
- **A still amber "?" favicon dot and quiet tab badge** mean the run ended on a question; the answer field is waiting in the panel.
- **Chrome internal pages** (chrome://, the Web Store, PDF viewer) can't be driven. Ask the agent to work in a normal tab instead.
- **CAPTCHAs and sign-ins** may need your help on the page. If the payment amount changed, check it before confirming or decline the payment.
- **Provider errors (401/quota)**: fix them in Settings → Providers: re-sign-in for subscriptions, paste a fresh key otherwise. \`/usage\` shows remaining windows on subscription plans.
- **An extension update landed?** Open chrome://extensions → TabRunner → reload, or restart the browser. A reload kills an in-flight worker mid-run; finished transcripts survive.
- **Sent a task and the answer references stale context?** /compact summarizes long threads; older messages stay in scrollback, replay starts at the summary.

## Good habits to pass along

- Describe the outcome you want and let the agent find the buttons.
- Signed-in sites just work: the agent uses the user's own tabs and sessions.
- Check the recipient, amount and site before approving. The AI can miss a payment or misread a button. Watch any task where a mistake would be hard to undo.
- Recurring tasks ("check my invoices every Monday") belong in Schedules. Ask the agent to schedule them.
- Save useful instructions by asking: "add the skill from owner/repo" or a raw SKILL.md URL. The agent fetches, confirms and saves it. Everything sits in /skills.
`;

/**
 * Seed on install, refresh on update, respect deletion:
 * - `install` + absent id  → insert enabled
 * - `update`  + present id → refresh body/description, preserve user's toggle
 * - `update`  + absent id  → do nothing (they deleted it on purpose)
 */
export async function seedBuiltinSkills(reason: "install" | "update"): Promise<void> {
  const parsed = parseSkillMd(DOC);
  if (!parsed.name || !parsed.description) return; // our own doc — but guard anyway
  const existing = await listSkills();
  const present = existing.some((s) => s.id === BUILTIN_ID);
  if (!present && reason !== "install") return;
  await upsertBuiltinSkill({
    id: BUILTIN_ID,
    name: parsed.name,
    ...(parsed.aliases !== undefined ? { aliases: parsed.aliases } : {}),
    ...(parsed.tags !== undefined ? { tags: parsed.tags } : {}),
    description: parsed.description,
    ...(parsed.sites.length > 0 ? { sites: parsed.sites } : {}),
    body: parsed.body,
    enabled: true,
    source: { url: BUILTIN_SKILL_URL },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}
