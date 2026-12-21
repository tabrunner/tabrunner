import { initI18n, i18n } from "@/i18n";
import { seedBuiltinSkills } from "@/modules/skills/builtin";
import { startAgentRun, MEMORY_KEEPALIVE_ALARM } from "@/modules/agent/start-run";
import { recoverInterrupted } from "@/modules/walkthrough";
import {
  getActiveRun,
  getRunById,
  listActiveRuns,
  answerPlanApproval,
  answerElicitation,
  setStepsAllowed,
  type ActiveRun,
} from "@/modules/agent/active-runs";
import {
  currentBoard,
  listQueue,
  onBoardChanged,
  restorePendingQuestions,
  getPendingQuestion,
  runBoardItem,
  submitRun,
} from "@/modules/agent/run-queue";
import type { RunBoard } from "@/modules/agent/run-queue";
import { appendMessageTo, getActiveId, getConversationMeta } from "@/modules/conversation";
import {
  cancelQueuedTask,
  listConversations,
  recordTaskCancellation,
  setActiveConversation,
  watchConversations,
} from "@/modules/conversation/conversations";
import { conversationActivity } from "@/modules/conversation/activity";
import { panelPorts } from "@/modules/conversation/panel-ports";
import { TranscriptWriter } from "@/modules/conversation/transcript";
import {
  focusTab,
  hideAgentIndicator,
  refreshAgentIndicator,
  syncActionBadge,
} from "@/modules/browser";
import {
  reconcileStatusWidgets,
  refreshStatusWidget,
  sweepStatusWidget,
  syncStatusWidget,
} from "@/modules/browser/status-widget";
import type { WidgetState } from "@/modules/browser/status-widget";
import { widgetHidden, widgetResetV1 } from "@/lib/prefs";
import { initProviderOriginStrip } from "@/modules/providers/origin";
import {
  createProvider,
  ensureProviderCredential,
  getProviderFor,
  resolveProviderModel,
} from "@/modules/providers";
import { compactConversation } from "@/modules/agent/compact";
import { createLogger, truncate } from "@/lib/logger";
import type { Command, Event, PanelMessage, PendingPlanApproval } from "@/shared/protocol";
import { PORT_NAME } from "@/shared/protocol";
import { getBridge, startBridge } from "@/modules/bridge";
import { isScheduleAlarm } from "@/modules/schedule";
import { onScheduleAlarm, runScheduleNow, startScheduler } from "@/modules/schedule/scheduler";

const log = createLogger("bg");
/** Wakes the worker through long provider silences while a run is up and the
 *  panel (whose ping does this when open) is closed. */
const KEEPALIVE_ALARM = "tabrunner-run-keepalive";
/** Where each notification's click should land, by notification id. */
const notificationTargets = new Map<string, { conversationId: string; tabId?: number }>();
/** Runs the user stopped themselves — their done is not notification-worthy. */
const stoppedByUser = new Set<string>();
/**
 * Compactions in flight, by conversation — the handle Esc pulls. The worker
 * holds them rather than the panel because the worker owns the call: the panel
 * that asked can close mid-fold, and a second window's Esc has to reach the
 * same controller.
 */
const compactions = new Map<string, AbortController>();
/**
 * A run failed while nobody was watching. The board empties the moment a run
 * ends, so the count badge that carried it is gone one tick later and the
 * toolbar goes back to looking idle — the exact opposite of what happened. This
 * keeps a red "!" up until a panel opens, so a failure you were away for is
 * still on screen when you come back. The OS notification is the other half;
 * it can be dismissed, missed, or switched off at the system level.
 */
let unseenFailure = false;
/** The widget's current content — repaints after navigation read it. */
let widgetState: WidgetState | null = null;
// A pill click can open a panel that does not have a port yet.
const openChatListOnHello = new Map<number, number>();
/** Conversation id → title, kept fresh by the index watch — the ambient pill
 *  names the JOB (the conversation), not the latest message that steered it,
 *  which on a long thread reads as a random thing to have in the corner of
 *  every page. A cold map falls back to the task excerpt until a read lands. */
const conversationTitles = new Map<string, string>();

export default defineBackground(() => {
  void initI18n();
  // The built-in skill rides the binary: seeded on first install, its words
  // refreshed on every update. Presence in the store is the whole contract —
  // a user who deleted it stays without it.
  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === "install" || details.reason === "update") {
      void seedBuiltinSkills(details.reason);
    }
  });
  // The toolbar click opens the panel from the browser process — never from a
  // listener here. An action.onClicked handler would park the click behind a
  // cold worker start (this whole bundle evaluated before the event even
  // dispatches), which read as "the panel takes seconds to open".
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  // A worker killed mid-extraction leaves its keepalive alarm firing forever —
  // a permanent wake loop. Alarms outlive the worker, so clear a stale one here.
  void chrome.alarms.clear(MEMORY_KEEPALIVE_ALARM);
  // Badges live in the browser process, so they outlive the worker that set
  // one. A restart holds no runs — clear it before anything else paints.
  void syncActionBadge(0);
  // Strip Origin from our own provider calls, or a subscription OAuth token is
  // refused by Anthropic's CORS gate before any model code ever runs.
  initProviderOriginStrip();
  // A walkthrough still marked "recording" outlived the worker that was
  // writing it: its frames are all on disk, so it becomes an honest "partial"
  // rather than a ghost the viewer would draw as still in progress.
  void recoverInterrupted();
  // A restarted worker holds no runs — the ones the stored board names died
  // with the old worker. Reset it, sweep any orphaned widget pills and
  // indicator marks, and say in each waiting thread that its task died with
  // the worker rather than vanishing silently. A parked ask_user is not a run —
  // the answer is still owed across the restart, so its record is restored, not
  // reset, or the ambient "answer needed" would drop exactly when it matters.
  const boardReady = runBoardItem
    .get()
    .then(async (stale) => {
      restorePendingQuestions(stale.pendingQuestions);
      if (stale.running.length === 0 && stale.queue.length === 0) return;
      for (const q of stale.queue) void recordTaskCancellation(q.conversationId, q.id);
      for (const q of stale.running) {
        void appendMessageTo(q.conversationId, {
          id: crypto.randomUUID(),
          role: "step",
          tool: "interrupted",
          content: i18n.t("errors.workerRunInterrupted"),
          timestamp: Date.now(),
        });
      }
      for (const run of stale.running) {
        if (run.tabId !== undefined) await hideAgentIndicator(run.tabId);
      }
      await runBoardItem.set({
        running: [],
        pendingQuestions: stale.pendingQuestions,
        queue: [],
      });
      void sweepStatusWidget();
    })
    .catch((error: unknown) => log.warn("could not restore run board", String(error)));
  // The MCP bridge — a WS client to the local daemon so external AI clients can
  // drive the same loop. Reconnects on its own reconcile alarm; harmless when
  // no daemon is listening. Activity changes are broadcast to open panels: the
  // run is already blinking the driven tab's favicon, the panel just names it.
  startBridge((active) => {
    for (const p of panelPorts.keys()) send(p, { type: "run_active", active });
  }, boardReady);

  // Both ambient surfaces follow the run board. The toolbar badge is the floor
  // — never injected, never suppressed, so "is it still running?" always has an
  // answer. The floating widget is the richer, best-effort one: each window's
  // active tab (never the driven tab, which has the indicator) while TabRunner
  // has work, gone when idle, suppressed by the hide pref. The same transitions
  // drive the keepalive: a run with a closed panel has no ping to hold the
  // worker up through a long provider silence.
  // The pill now defaults ON — under adoption the driven tab is usually yours,
  // so the pill is the primary "is it still running?" marker when you switch
  // away. Reset a stored "hide" ONCE so the new default reaches everyone; the
  // MV3 worker restarts constantly, so gate it behind a versioned flag or the
  // user's setting is wiped on every boot.
  void widgetResetV1.get().then((done) => {
    if (!done) void widgetHidden.remove().then(() => widgetResetV1.set(true));
  });

  onBoardChanged((board) => {
    paintActionBadge(board);
    repaintWidget(board);
    if (board.running.length > 0 || board.queue.length > 0) {
      void chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    } else {
      void chrome.alarms.clear(KEEPALIVE_ALARM);
    }
  });
  // The title cache primes at boot and follows the index; a rename repaints
  // the pill through the same paint a board change uses.
  const learnTitles = (list: { id: string; title: string }[]) => {
    for (const c of list) conversationTitles.set(c.id, c.title);
    repaintWidget(currentBoard());
  };
  void listConversations().then(learnTitles);
  watchConversations(learnTitles);
  widgetHidden.watch((hidden) => {
    void syncStatusWidget(hidden ? null : widgetState);
  });
  // Scheduled tasks: alarms outlive the worker but NOT every extension update,
  // so storage is the truth and this re-arms from it at every boot. The two
  // hooks are the surfaces the scheduler has no business owning — a run that
  // fires at 3am is unwatched by definition, so its ending has to reach out.
  void startScheduler({
    onRunEnded: (conversationId, task, event) => void notifyRunEnded(conversationId, task, event),
    onAskUser: (conversationId, question, choices) =>
      void notifyIfAway("tabrunner-question", question, conversationId, choices),
    onPlanApprovalRequest: (conversationId, ask) => void notifyPlanParked(conversationId, ask),
  });

  // Most alarms exist only to fire — the wake itself resets the MV3 idle timer,
  // which is what the keepalive and bridge-reconcile alarms are for. A schedule
  // alarm is the one that carries work.
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (isScheduleAlarm(alarm.name)) onScheduleAlarm(alarm.name);
  });
  log.debug("background initialized");

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;
    log.debug("side panel connected");
    panelPorts.set(port, undefined);
    // The panel is open: whatever failed while you were away is about to be on
    // screen (the transcript kept it), so the toolbar stops shouting about it.
    if (unseenFailure) {
      unseenFailure = false;
      paintActionBadge();
    }

    port.onMessage.addListener(async (msg: Command) => {
      switch (msg.type) {
        case "hello": {
          panelPorts.set(port, msg.windowId);
          const deadline = openChatListOnHello.get(msg.windowId) ?? 0;
          openChatListOnHello.delete(msg.windowId);
          if (deadline > Date.now()) send(port, { type: "chat_list", open: true });
          break;
        }

        case "run": {
          await boardReady;
          // The panel stored its task message (and adopted the conversation)
          // before the run command left — the id rides the command, so this
          // run's transcript lands exactly where its message did.
          const conversationId = msg.conversationId;
          const runId = msg.runId;
          const question = msg.questionRunId ? getPendingQuestion(conversationId) : undefined;
          const launch = () => {
            // Persistence lives here, not in the panel store: the panel closes
            // itself after submit, and its writer would die with it.
            const writer = new TranscriptWriter(conversationId);
            // submitRun launched this with the slot already free — acquireRun
            // inside startAgentRun is the same synchronous turn, so no
            // already-running branch is reachable here.
            void startAgentRun({
              runId,
              ownerId: "panel",
              conversationId,
              owner: "panel",
              task: msg.task,
              images: msg.images,
              ...(question ? { answerQuestion: true, tabId: question.tabId } : {}),
              // Only a retry after a closed tab names one — it reopens the page
              // the run lost instead of adopting the user's current tab.
              ...(msg.url ? { url: msg.url } : {}),
              emit: (event) => {
                writer.apply(event);
                broadcast(conversationId, event);
                if (event.type === "done" || event.type === "error") {
                  void notifyRunEnded(conversationId, msg.task, event);
                }
              },
              onAskUser: (question, choices) =>
                void notifyIfAway("tabrunner-question", question, conversationId, choices),
              onPlanApprovalRequest: (ask) => void notifyPlanParked(conversationId, ask),
            }).catch((e) => {
              log.error("panel run failed to start:", e instanceof Error ? e.message : String(e));
            });
          };
          const outcome = submitRun({
            id: runId,
            conversationId,
            owner: "panel",
            ownerId: "panel",
            task: msg.task,
            questionRunId: msg.questionRunId,
            launch,
          });
          if ("staleQuestion" in outcome) {
            await recordTaskCancellation(conversationId, runId);
            send(port, {
              type: "error",
              conversationId,
              message: i18n.t("errors.questionAlreadyAnswered"),
            });
          } else if ("queued" in outcome) {
            send(port, {
              type: "run_queued",
              conversationId,
              id: outcome.id,
              position: outcome.queued,
            });
          }
          break;
        }

        case "cancel_queued": {
          // Anything but the bridge's own: an external client owns its runs and
          // has its own stop path, but a scheduled fire waiting behind the
          // user's work is theirs to wave off — skipping one fire leaves the
          // schedule itself standing, already armed for the next.
          const entry = listQueue().find((q) => q.id === msg.id && q.owner !== "bridge");
          if (entry) await cancelQueuedTask(entry);
          break;
        }

        case "inject": {
          // Only meaningful mid-run; the panel routes idle-time input to `run`.
          const run = getRunById(msg.runId);
          if (run?.owner === "panel") {
            run.injectedQueue.push({
              id: msg.id,
              text: msg.text,
              ...(msg.images?.length ? { images: msg.images } : {}),
            });
            sendSteers(run);
          }
          break;
        }

        case "unqueue": {
          const run = getRunById(msg.runId);
          if (run?.owner !== "panel") break;
          const i = run.injectedQueue.findIndex((q) => q.id === msg.id);
          if (i >= 0) run.injectedQueue.splice(i, 1);
          sendSteers(run);
          break;
        }

        case "plan_approval": {
          // The resolver emits the receipt through the run's writer and broadcast.
          // A late answer cannot dismiss the notification for the next question.
          const answering = getRunById(msg.runId);
          if (answering && answerPlanApproval(msg)) {
            chrome.notifications.clear(`tabrunner-plan:${answering.conversationId}`);
            notifiedPlanFor = null;
          }
          break;
        }

        case "set_steps_allowed": {
          const run = getRunById(msg.runId);
          if (run?.owner !== "panel") break;
          setStepsAllowed(msg.runId, msg.steps, msg.allowed);
          break;
        }

        case "elicitation_result": {
          // The user's answer to a parked elicitation. Only panel runs park a
          // server's question (bridge and schedule runs decline it), so nothing
          // here can be theirs. A stale requestId (answered from another window
          // first) resolves nothing and is not echoed: the done event carries
          // the id, so panels clear only the card that was actually settled.
          const answering = getRunById(msg.runId);
          if (!answering || answering.owner !== "panel") break;
          if (answerElicitation(msg.runId, msg.requestId, msg.action, msg.value)) {
            broadcast(answering.conversationId, {
              type: "elicitation_done",
              requestId: msg.requestId,
            });
          }
          break;
        }

        case "stop": {
          const run = getRunById(msg.runId);
          // The panel's Stop on an external run — the same mechanics as the
          // bridge's own stop, routed here so the user can reclaim the browser.
          if (run?.owner === "bridge") getBridge()?.stopFromPanel(run.id);
          else haltRun(run);
          // Flush the partial stream immediately — the loop's own done arrives
          // as it unwinds and is a harmless no-op in the panel. Every panel gets
          // it, not just the one that pressed Stop: the others would otherwise
          // keep a working band up until the unwind lands. Deliberately without
          // `stopped` — the real done carries that, and two flags would push two
          // halt markers.
          if (run) broadcast(run.conversationId, { type: "done" });
          else send(port, { type: "done" });
          break;
        }

        case "query_run": {
          // Answer fresh on connect — the broadcast may have happened while the
          // panel was closed, and stale state must never read as "browser idle".
          send(port, { type: "run_active", active: getBridge()?.activity ?? [] });
          const conversationId = msg.conversationId ?? (await getActiveId());
          if (!conversationId) break;
          // Every reply about a chat carries its id. The panel may already be
          // somewhere else by the time Chrome returns the driven tab.
          await sendDrivingTo(port, conversationId);
          const run = getActiveRun(conversationId);
          if (run?.owner === "panel") {
            if (run.planApproval) {
              send(port, { type: "plan_approval", conversationId, ...run.planApproval.ask });
            }
            send(port, { type: "usage", conversationId, ...run.usage });
            send(port, { type: "queued_steers", conversationId, items: [...run.injectedQueue] });
          }
          break;
        }

        case "compact": {
          // The worker owns transcript writes, so it owns this: the panel can
          // close mid-summarization and the summary still lands.
          const conversationId = msg.conversationId;
          if (!conversationId) {
            send(port, {
              type: "compact_failed",
              message: i18n.t("commands.compact.nothing"),
              nothing: true,
            });
            break;
          }
          // The authoritative busy check — the panel refuses locally too, but it
          // only knows its OWN status: a panel reopened onto a background run of
          // its own reads idle, and a summary appended under a live run lands
          // after messages that run is still writing.
          if (
            getActiveRun(conversationId) ||
            listQueue().some((entry) => entry.conversationId === conversationId)
          ) {
            send(port, {
              type: "compact_failed",
              conversationId,
              message: i18n.t("commands.compact.busy"),
              nothing: true,
            });
            break;
          }
          // Esc's handle for this fold. Registered before the first await so a
          // cancel arriving while the provider is still being resolved still
          // finds something to abort.
          const controller = new AbortController();
          compactions.get(conversationId)?.abort();
          compactions.set(conversationId, controller);
          try {
            // A summary is written into this thread's transcript, so it is
            // written by this thread's engine — not whatever is picked now.
            const config = await getProviderFor(
              (await getConversationMeta(conversationId))?.engine,
            );
            if (!config) throw new Error(i18n.t("chat.hint.noProvider"));
            const resolved = await resolveProviderModel(await ensureProviderCredential(config));
            const result = await compactConversation(
              createProvider({ ...resolved, sessionId: conversationId }),
              conversationId,
              controller.signal,
            );
            // The receipt goes to every panel on this thread, not just the one
            // that asked: a fold with no run in flight is invisible to the
            // others, whose transcript refetch only fires while the board names
            // a run here. The failure stays unicast — it answers one command.
            if (result) broadcast(conversationId, { type: "compacted", ...result });
            else
              send(port, {
                type: "compact_failed",
                conversationId,
                message: i18n.t("commands.compact.nothing"),
                nothing: true,
              });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            // A cancel is an answer, not a failure — same rule as a stopped run,
            // and it wears the quiet note `nothing` marks rather than a red
            // "Couldn't compact — the operation was aborted".
            if (controller.signal.aborted) {
              log.info("compact cancelled");
              send(port, {
                type: "compact_failed",
                conversationId,
                message: i18n.t("commands.compact.cancelled"),
                nothing: true,
              });
            } else {
              log.warn("compact failed:", message);
              send(port, { type: "compact_failed", conversationId, message });
            }
          } finally {
            // Only if it is still ours: a newer fold on this thread owns the slot.
            if (compactions.get(conversationId) === controller) compactions.delete(conversationId);
          }
          break;
        }

        case "cancel_compact": {
          compactions.get(msg.conversationId)?.abort();
          break;
        }

        case "ping": {
          // Heartbeat from the panel — receiving it keeps the worker alive
          // through long provider silences (reasoning models) and slow tools.
          break;
        }
      }
    });

    // Runs survive the panel closing — dispatch-and-forget is the whole point.
    // A run is stopped explicitly (panel, widget, MCP stop, driven-tab close),
    // never by the disconnect.
    port.onDisconnect.addListener(() => {
      panelPorts.delete(port);
      log.debug("side panel disconnected");
      // Closing the panel is one of the two ways to stop watching a parked run
      // — see notifyParkedRun for the other.
      notifyParkedRun();
    });
  });

  // A click on either on-page mark — the floating pill or the driven tab's
  // badge — posted from the page's isolated world ("hide" collapses the pill
  // in-page and never reaches the worker).
  chrome.runtime.onMessage.addListener((msg: unknown, sender, reply) => {
    const m = typeof msg === "object" && msg !== null ? (msg as Record<string, unknown>) : null;
    // Settings' "Run now". Runs live in the worker — the options page is a
    // separate context with no run slot, no driver and no board, so the button
    // asks rather than calls.
    if (m?.type === "tabrunner-run-schedule" && typeof m.id === "string") {
      runScheduleNow(m.id);
      return;
    }
    // Deleting a schedule while its run is in flight. "Delete this" means make
    // it stop — a schedule removed from the list while its run keeps driving
    // the browser is the worst kind of surprise, so the record and the run in
    // progress go together.
    if (m?.type === "tabrunner-stop-run" && typeof m.conversationId === "string") {
      const run = getActiveRun(m.conversationId);
      if (run?.owner === "schedule") haltRun(run);
      return;
    }
    if (m?.type !== "tabrunner-mark") return;
    if (m.action === "chats" || m.action === "conversation") {
      const windowId = sender.tab?.windowId;
      if (windowId === undefined) return;
      // Open on this click, before any await, or Chrome loses its user gesture.
      const opened = openPanelIn({ windowId });
      const showList = m.action === "chats";
      const panel = [...panelPorts].find(([, id]) => id === windowId)?.[0];
      if (!showList) {
        const lead = conversationActivity(currentBoard()).values().next().value;
        if (lead) void setActiveConversation(lead.id);
      }
      if (panel) send(panel, { type: "chat_list", open: showList });
      else if (showList) openChatListOnHello.set(windowId, Date.now() + 30_000);
      void opened.then((ok) => {
        if (!ok) openChatListOnHello.delete(windowId);
        reply(ok);
      });
      return true;
    }
    if (m.action !== "open") return;
    // Land on the work, not on whatever conversation happens to be active —
    // including the question a run just ended on.
    const board = currentBoard();
    const clicked =
      board.running.find((run) => run.tabId === sender.tab?.id) ??
      board.pendingQuestions.find((question) => question.tabId === sender.tab?.id) ??
      board.running[0] ??
      board.pendingQuestions[0];
    const target = clicked?.conversationId ?? board.queue[0]?.conversationId;
    if (target) void setActiveConversation(target);
    void (async () => {
      // Both halves of "back to the run": the panel open beside the work, and
      // the page being worked pulled to the front — in THAT window, so a pill
      // clicked from another window lands page and panel together instead of
      // leaving an orphan panel behind. The panel opens FIRST, on a window the
      // board already names (windowId rides beside tabId; a run that has not
      // resolved its tab yet falls back to the window the pill was clicked
      // in): zero awaits ahead of it, so the click's gesture can never expire
      // on the way — an open() that lost the gesture was a pill that changed
      // the tab and opened nothing. The page pull follows; focusing a tab
      // needs no gesture.
      const runTab = clicked?.tabId;
      const windowId = clicked?.windowId ?? sender.tab?.windowId;
      if (windowId !== undefined) await openPanelIn({ windowId });
      if (runTab !== undefined) void focusTab(runTab, clicked?.windowId);
    })();
  });

  // A load wipes the badge, the favicon dot, and the status widget. The
  // navigate tool repaints itself, but click-triggered navigations have no
  // other hook — any load completing in a marked tab puts its marks back.
  // No-ops for every other tab.
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status !== "complete") return;
    void refreshAgentIndicator(tabId);
    if (widgetState) void refreshStatusWidget(tabId, widgetState);
  });

  // The widget lives on each window's active tab: activation and focus churn
  // move it there and pull it from tabs that lost activation.
  chrome.tabs.onActivated.addListener(() => void reconcileStatusWidgets());
  chrome.windows.onFocusChanged.addListener(() => {
    void reconcileStatusWidgets();
    // Leaving the browser (or moving to a window with no panel) is the other
    // way to stop watching a parked run — see notifyParkedRun.
    notifyParkedRun();
  });
});

/**
 * End a run the user asked to end. Covers the panel's own and a scheduled one:
 * nobody asked for a schedule's fire just now, so every surface that can see it
 * has to be able to stop it — a run on the board with no way out is the dead end
 * the rest of this file is written to avoid. Stopping a fire never cancels the
 * standing schedule; that is Settings' Delete.
 *
 * A bridge run is not ours to abort (it has its own stop path) and is handled by
 * the caller. Returns whether anything was stopped.
 */
function haltRun(run: ReturnType<typeof getActiveRun>): boolean {
  if (run?.owner !== "panel" && run?.owner !== "schedule") return false;
  // User-initiated — the run's done must not fire a notification.
  stoppedByUser.add(run.conversationId);
  run.controller.abort();
  run.injectedQueue.length = 0;
  return true;
}

function send(port: chrome.runtime.Port, msg: PanelMessage) {
  try {
    port.postMessage(msg);
  } catch {
    // Port closed
  }
}

/**
 * The steers still waiting, to every panel on the thread.
 *
 * The queue lives in the worker but its cards live in the panel, and a steer
 * typed in one window used to show only there — the other windows learned of it
 * a whole tool call later, when the loop consumed it, so their user could
 * neither see nor take back a message already committed. The worker's copy is
 * authoritative and the panel applies it wholesale, so this just has to be sent
 * whenever it moves.
 */
function sendSteers(run: ActiveRun) {
  broadcast(run.conversationId, { type: "queued_steers", items: [...run.injectedQueue] });
}

/**
 * A run event to every open panel, stamped with the thread it belongs to.
 *
 * The side panel is per-window and Chrome draws one per window, so the panel
 * that dispatched a run is not the only one watching it: a second window on the
 * same conversation used to sit on last run's numbers and a plan card nobody
 * could dismiss. Every panel showing the thread is a live subscriber — identical
 * events in, identical state out — and one showing another thread drops the
 * stamp. Replies to a panel's own command stay unicast and unstamped.
 */
function broadcast(conversationId: string, event: Event) {
  for (const p of panelPorts.keys()) send(p, { ...event, conversationId });
}

/**
 * Tell a freshly connected panel which tab the run it reopened into is driving
 * — the `driving` event it was not around to receive. Only for a run on the
 * panel's own open conversation: the chip belongs to the band, and the band
 * only speaks for the thread on screen.
 */
async function sendDrivingTo(port: chrome.runtime.Port, conversationId: string): Promise<void> {
  const running = currentBoard().running.find((run) => run.conversationId === conversationId);
  if (!running || running.tabId === undefined) return;
  try {
    const tab = await chrome.tabs.get(running.tabId);
    send(port, {
      type: "driving",
      conversationId,
      tabId: running.tabId,
      windowId: tab.windowId,
      title: tab.title ?? "",
      ...(tab.url ? { url: tab.url } : {}),
      ...(tab.favIconUrl ? { favIconUrl: tab.favIconUrl } : {}),
    });
  } catch {
    // The driven tab is gone — the run's own error is on its way.
  }
}

/** Repaint the pill from a board — shared by board changes and title changes
 *  (a rename reaches the pill through the same paint, not a special case). */
function repaintWidget(board: RunBoard): void {
  widgetState = boardToWidget(board);
  void widgetHidden.get().then((hidden) => syncStatusWidget(hidden ? null : widgetState));
}

/** The same conversations, in the same order, as the panel's quick links. */
function boardToWidget(board: RunBoard): WidgetState | null {
  const activities = conversationActivity(board);
  const lead = activities.values().next().value;
  if (!lead) return null;
  const common = {
    mode: "ambient" as const,
    openFailedText: i18n.t("widget.openFailed"),
    awaiting: lead.state === "needsYou",
    hideLabel: i18n.t("widget.hide"),
    hideHint: i18n.t("widget.hideHint"),
    expandHint: i18n.t("widget.expandHint"),
  };
  if (activities.size > 1) {
    const counts = { needsYou: 0, working: 0, queued: 0 };
    for (const { state } of activities.values()) counts[state]++;
    const summary = [];
    if (counts.needsYou) {
      summary.push({
        label: i18n.t("widget.needsYouCount", { count: counts.needsYou }),
        attention: true,
      });
    }
    if (counts.working)
      summary.push({ label: i18n.t("widget.workingCount", { count: counts.working }) });
    if (counts.queued)
      summary.push({ label: i18n.t("widget.queuedCount", { count: counts.queued }) });
    return {
      ...common,
      task: "",
      awaitingText: "",
      summary,
      openHint: i18n.t("widget.openChats", {
        summary: summary.map(({ label }) => label).join(", "),
      }),
    };
  }
  const excerpt = truncate(lead.task, 120);
  const title = conversationTitles.get(lead.id) || excerpt;
  return {
    ...common,
    task: title,
    ...(title !== excerpt ? { taskTip: excerpt } : {}),
    awaitingText:
      lead.state === "queued" ? i18n.t("board.queued", { position: lead.position }) : "",
    openHint: i18n.t("widget.openChat", { title }),
  };
}

/** The toolbar's one line: what is running, what failed, or what still needs an answer. */
function paintActionBadge(board: RunBoard = currentBoard()): void {
  void syncActionBadge(board.running.length + board.queue.length + board.pendingQuestions.length, {
    awaiting: board.running.some((run) => run.awaiting) || board.pendingQuestions.length > 0,
    failed: unseenFailure,
    recording: board.running.some((run) => run.recording),
  });
}

/**
 * Is the user actually looking at TabRunner? An open panel is not enough: a
 * side panel behind the editor you are working in is as unseen as a closed one,
 * and "it errored an hour ago" is the thing dispatch-and-forget must never say.
 * So the browser has to be the frontmost app too — and the panel has to be open
 * in the window that has focus. Those last two are separate facts: a panel open
 * in window A while you work in window B is on nobody's screen, and taking "a
 * panel exists" for "you can see it" drops the notification silently.
 */
async function userIsWatching(): Promise<boolean> {
  if (panelPorts.size === 0) return false;
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win.focused !== true) return false;
    // A port that has not said hello yet counts as watching: the gap is one
    // message wide, and over-suppressing costs a late notification while
    // under-suppressing buzzes about something already on screen.
    return [...panelPorts.values()].some((id) => id === undefined || id === win.id);
  } catch {
    // Can't tell — an open panel is the better guess than a duplicate ping.
    return true;
  }
}

/**
 * Dispatch-and-forget means the panel is usually closed when a run ends — say
 * so where the user actually is. The question/plan notifications have their own
 * flow (notifyIfAway); this covers the otherwise-silent finishes. Skipped for
 * endings that were the user's own doing (stop, driven-tab close) and for
 * question endings, which already fired their own notification. Per-run ids,
 * so a second finishing run never replaces the first's notification.
 */
async function notifyRunEnded(conversationId: string, task: string, event: Event): Promise<void> {
  // The plan gate died with the run, so its notification must not outlive it —
  // clicking a stale "Approve this plan?" opens the panel on a conversation
  // with no card to answer, the dead end every error state here is written to
  // avoid. Cleared ahead of the early returns below on purpose: a silent error
  // (the driven tab closed under a parked plan) and a user stop are exactly the
  // endings that leave one behind.
  chrome.notifications.clear(`tabrunner-plan:${conversationId}`);
  notifiedPlanFor = null;
  if (event.type === "done" && event.question) return;
  if (event.type === "error" && event.silent) return;
  if (stoppedByUser.delete(conversationId)) return;
  // Read before the first await: the run releases its slot moments after this
  // event, and the board's tab id goes with it.
  const tabId = currentBoard().running.find((run) => run.conversationId === conversationId)?.tabId;
  const done = event.type === "done";
  const watching = await userIsWatching();
  // A failure nobody saw outlives its notification — the toolbar holds it.
  // "Nobody saw it" is about the CONVERSATION, not the app: a panel open on
  // another chat is as blind to a run failing over here as a closed one, and a
  // scheduled run is on another chat by construction. Without this, the one
  // ending the user most needs to know about is also the quietest.
  if (!done && !(watching && (await getActiveId()) === conversationId)) {
    unseenFailure = true;
    paintActionBadge();
  }
  // The OS notification stays gated on the app itself — buzzing the desktop of
  // someone already using TabRunner is noise the toolbar mark covers better.
  if (watching) return;
  const id = `tabrunner-run-${conversationId}`;
  notificationTargets.set(id, { conversationId, ...(tabId !== undefined ? { tabId } : {}) });
  // The title names the THREAD, not this run's message: on a "continue" run
  // the header would otherwise read "continue", which answers nothing. The
  // conversation title is the first message's, so it still names the task.
  const title = (await getConversationMeta(conversationId))?.title || truncate(task, 80);
  try {
    void chrome.notifications.create(id, {
      type: "basic",
      iconUrl: "icon/128.png",
      title,
      message: truncate(
        done
          ? (event.summary ?? i18n.t("notify.doneFallback"))
          : event.type === "error"
            ? event.message
            : "",
        256,
      ),
    });
  } catch {
    // Notifications can fail silently — the widget still carries the signal.
  }
}

/**
 * Fires an OS notification when a run needs the user and nobody is watching a
 * panel that could show it — an unanswered ask_user or a parked plan approval
 * stalls silently otherwise, and the strip mark is invisible from another app.
 * A question's choices ride in the message so the ask is actionable even from
 * here. Returns whether it actually fired, so a caller holding a one-buzz-per-
 * ask latch only arms it when there is something out there to be seen.
 */
async function notifyIfAway(
  id: string,
  message: string,
  conversationId?: string,
  choices?: string[],
  planRequestId?: string,
): Promise<boolean> {
  id = conversationId ? `${id}:${conversationId}` : id;
  if (await userIsWatching()) return false;
  if (conversationId) {
    // The tab this run is on, captured now: the click that answers this
    // notification has to open the panel without awaiting anything, and a
    // lookup there would be exactly the await that loses the gesture.
    const running = currentBoard().running.find((run) => run.conversationId === conversationId);
    // Focus lookup can outlive the question, even across a replan in the same run.
    if (planRequestId && running?.approval?.requestId !== planRequestId) return false;
    const tabId = running?.tabId;
    notificationTargets.set(id, { conversationId, ...(tabId !== undefined ? { tabId } : {}) });
  }
  const body = choices?.length ? `${message}: ${choices.join(" · ")}` : message;
  try {
    void chrome.notifications.create(id, {
      type: "basic",
      iconUrl: "icon/128.png",
      title: "TabRunner",
      message: truncate(body, 256),
    });
    return true;
  } catch {
    // Notifications can fail silently — the strip mark still carries the signal.
    return false;
  }
}

/**
 * The plan gate's ask, fired at most once per park. A run parked while the user
 * was watching sends nothing — the approval card is right there — so the ask
 * has to be re-offered the moment they stop watching, or the run sits blocked
 * behind a panel nobody is looking at with only a "?" on the tab strip to say
 * so. `notifiedPlanFor` is what keeps "re-offered" from meaning "buzzed on
 * every window switch"; the gate being answered or the run ending releases it.
 */
let notifiedPlanFor: string | null = null;

async function notifyPlanParked(conversationId: string, ask: PendingPlanApproval): Promise<void> {
  if (notifiedPlanFor === ask.requestId) return;
  // One action waiting on a yes: the action is the whole message.
  let title = ask.reapproval ? i18n.t("plan.reapprovalTitle") : i18n.t("plan.approvalTitle");
  if (ask.action !== undefined) title = i18n.t("plan.confirmTitle");
  // A flagged re-ask leads with the model's own "what changed" line — the one
  // sentence the user needs to gauge it from the lock screen; the step list can
  // wait for the card. Every other gate shows only what is still ahead: on a
  // re-ask the finished steps would read as work the run wants to redo, in the
  // one place with no room to mark them done.
  const ahead =
    ask.action ??
    ask.deviationReason ??
    ask.steps
      .filter((_, i) => !ask.completed?.includes(i) && !ask.declined?.includes(i))
      .join(" · ");
  if (
    await notifyIfAway(
      "tabrunner-plan",
      `${title} ${ahead}`,
      conversationId,
      undefined,
      ask.requestId,
    )
  ) {
    notifiedPlanFor = ask.requestId;
  }
}

/**
 * Re-offer the parked ask after the fact — called on every window-focus change
 * and when a panel closes, the two ways a watched park becomes an unwatched
 * one. No-op unless a panel or scheduled run is actually sitting at the gate.
 * ponytail: one latch, so with two runs parked only the first is re-offered
 * until it is answered; a latch per request is the upgrade path.
 */
function notifyParkedRun(): void {
  const run = listActiveRuns().find((r) => r.planApproval);
  if (!run?.planApproval) return;
  void notifyPlanParked(run.conversationId, run.planApproval.ask);
}

/**
 * Open the side panel, or don't — never throw. `sidePanel.open()` rejects
 * whenever Chrome judges the call not to be carrying a user gesture, and in a
 * service worker that means any call that crossed an await. The rejection is a
 * panel that stayed shut, not a failure worth an uncaught stack in the console
 * of a click that otherwise did its job.
 */
function openPanelIn(where: { tabId: number } | { windowId: number }): Promise<boolean> {
  return chrome.sidePanel.open(where).then(
    () => true,
    (e: unknown) => {
      log.debug("panel open skipped:", e instanceof Error ? e.message : String(e));
      return false;
    },
  );
}

// Notification click opens the panel at the right conversation so the user can
// answer — for a finished run, with its tab in front as well.
chrome.notifications.onClicked.addListener((id) => {
  if (
    !id.startsWith("tabrunner-question:") &&
    !id.startsWith("tabrunner-plan:") &&
    !id.startsWith("tabrunner-run-")
  )
    return;
  chrome.notifications.clear(id);
  const target = notificationTargets.get(id) ?? null;
  notificationTargets.delete(id);
  // Nothing is awaited ahead of the open, the same rule the pill's click
  // follows: a worker's gesture does not survive one await, and this handler
  // used to spend two — a storage write and a window lookup — before asking for
  // the panel. It asked, Chrome refused, and the refusal surfaced as an
  // uncaught promise error while the click half-worked. The run's tab rides on
  // the notification precisely so there is nothing to look up here.
  if (target?.conversationId) void setActiveConversation(target.conversationId);
  if (target?.tabId !== undefined) void openPanelIn({ tabId: target.tabId });
  void (async () => {
    // No tab rode along — a notification with no run behind it, or a worker
    // that died between firing it and the click, which takes the targets with
    // it. Ask Chrome where to put the panel; too late for the gesture, so it
    // usually stays shut, and the toolbar button is one click away.
    if (target?.tabId === undefined) {
      const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
      if (win.id !== undefined) await openPanelIn({ windowId: win.id });
      return;
    }
    // Page and panel together, window included — the pill's click lands them
    // the same way, and a notification is answered from wherever the user is.
    // A tab that died since takes nothing with it: the panel carries the answer.
    await focusTab(target.tabId);
  })();
});
