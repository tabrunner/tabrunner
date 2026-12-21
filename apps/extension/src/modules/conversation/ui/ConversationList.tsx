import { useState } from "react";
import { useTranslation } from "react-i18next";
import { navigationBusy, useConversationStore } from "./store";
import { conversationActivity, type ConversationActivity } from "../activity";
import { ActivityLabel } from "./RunBoard";
import type { ConversationMeta } from "../conversations";
import { describeRecurrence, type Schedule } from "@/modules/schedule";
import { useSchedules } from "@/modules/schedule/ui";
import { Button } from "@/components/Button";
import { CometPose } from "@/components/CometPose";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Icon, PencilIcon, PlusIcon, TrashIcon } from "@/components/Icon";
import { formatMoney } from "@/lib/format";
import { TitleInput } from "./TitleInput";

function BackIcon() {
  return (
    <Icon>
      <path d="M19 12H5m7-7-7 7 7 7" />
    </Icon>
  );
}

/** Chats — a clock with a return arrow; opens the conversation list. */
function HistoryIcon() {
  return (
    <Icon>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </Icon>
  );
}

export function ConversationToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="flex shrink-0 items-center gap-1 px-1.5"
      aria-expanded={open}
      title={t(open ? "history.back" : "history.show")}
      onClick={onToggle}
    >
      {open ? <BackIcon /> : <HistoryIcon />}
      {t(open ? "history.back" : "history.title")}
    </Button>
  );
}

export function NewChatButton({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const busy = useConversationStore(navigationBusy);
  const newConversation = useConversationStore((s) => s.newConversation);
  const fresh = useConversationStore((s) => s.activeId === null);
  const label = t("history.newChat");

  return (
    <Button
      variant="outline"
      size="sm"
      className="flex shrink-0 items-center gap-1 px-1.5"
      disabled={busy || (fresh && !open)}
      title={busy ? t("sidepanel.busySending") : label}
      aria-label={label}
      onClick={() => {
        newConversation();
        onClose();
      }}
    >
      <PlusIcon />
      <span className="hidden min-[520px]:inline">{label}</span>
    </Button>
  );
}

/** "2 hours ago" / "yesterday" — Intl does the locale work, no date library. */
function relativeTime(ts: number, locale: string): string {
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
  ];
  const diff = ts - Date.now();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, ms] of units) {
    if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return rtf.format(0, "second");
}

function ConversationRow({
  conversation,
  active,
  activity,
  busy,
  schedule,
  onOpen,
  onDelete,
}: {
  conversation: ConversationMeta;
  active: boolean;
  activity?: ConversationActivity;
  busy: boolean;
  /** Set when a schedule writes into this thread — deleting it ends that too. */
  schedule?: Schedule;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const renameConversation = useConversationStore((s) => s.renameConversation);
  const [editing, setEditing] = useState(false);
  const title = conversation.title || t("history.untitled");
  return (
    <div
      className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 ${
        active
          ? "bg-brand-50 dark:bg-brand-950/40"
          : "hover:bg-neutral-100 dark:hover:bg-neutral-800"
      }`}
    >
      {editing ? (
        // Swapped IN for the open button rather than nested inside it — an
        // <input> in a <button> is invalid markup and eats its own clicks.
        <TitleInput
          value={conversation.title}
          placeholder={t("history.renamePlaceholder")}
          aria-label={t("history.rename")}
          onCommit={(next) => {
            renameConversation(conversation.id, next);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
          className="flex-1 text-sm text-neutral-800 dark:text-neutral-100"
        />
      ) : (
        <>
          <button
            type="button"
            onClick={onOpen}
            aria-current={active ? "true" : undefined}
            disabled={busy && !active}
            title={busy && !active ? t("sidepanel.busySending") : title}
            className="min-w-0 flex-1 cursor-pointer rounded text-left disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 focus-visible:ring-offset-white dark:focus-visible:ring-offset-neutral-950"
          >
            <div
              className={`truncate text-sm ${
                active
                  ? "font-medium text-brand-700 dark:text-brand-300"
                  : "text-neutral-800 dark:text-neutral-100"
              }`}
            >
              {title}
            </div>
            <div className="mt-0.5 flex items-center gap-1 truncate text-xs text-neutral-500 dark:text-neutral-400">
              {conversation.agent && (
                <>
                  {/* The chip reads the same either way; the accessible name
                      must not — a scheduled thread never came over MCP. */}
                  <span className="sr-only">
                    {conversation.scheduled
                      ? t("history.ranOnSchedule")
                      : t("history.drivenBy", { agent: conversation.agent })}
                  </span>
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full bg-neutral-300 dark:bg-neutral-600"
                  />
                  <span
                    aria-hidden
                    className="shrink-0 font-medium text-brand-600 dark:text-brand-400"
                  >
                    {conversation.agent}
                  </span>
                  <span aria-hidden>·</span>
                </>
              )}
              <span className="truncate">
                {/* No count on a thread that has none to show (an MCP thread opened
                    but not yet driven, a row written before the count meant tasks) —
                    "0 tasks" says less than the time alone. */}
                {conversation.taskCount
                  ? `${t("history.tasks", { count: conversation.taskCount })} · `
                  : ""}
                {activity ? (
                  <ActivityLabel activity={activity} />
                ) : (
                  relativeTime(conversation.updatedAt, i18n.language)
                )}
              </span>
              {/* The thread's lifetime spend — the one number a history row has
                  that the transcript doesn't. Gold because it measures, and it
                  only lands once a run priced: an unpriced model shows nothing
                  rather than a $0.00 that reads as free. */}
              {conversation.spentTotal !== undefined && conversation.spentTotal > 0 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="telemetry shrink-0" title={t("history.spentTip")}>
                    {formatMoney(conversation.spentTotal)}
                  </span>
                </>
              )}
            </div>
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 px-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            title={t("history.rename")}
            aria-label={t("history.renameAria", { title })}
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
          </Button>
          {!activity && !(active && busy) && (
            <ConfirmDialog
              trigger={
                <Button
                  variant="ghost-danger"
                  size="sm"
                  className="shrink-0 px-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  title={t("history.delete")}
                  aria-label={t("history.deleteAria", { title })}
                >
                  <TrashIcon />
                </Button>
              }
              title={t("history.deleteTitle")}
              // A scheduled thread is not just a transcript — it is the memory its
              // next fire reads back, so deleting it stops the schedule. Say which
              // one, in its own words, before the click that ends it.
              description={
                schedule
                  ? t("history.deleteScheduledBody", {
                      recurrence: describeRecurrence(schedule.recurrence),
                    })
                  : t("history.deleteBody")
              }
              confirmLabel={t("history.delete")}
              onConfirm={onDelete}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Stored transcripts, newest first — opens one in the panel, or starts a fresh one. */
export function ConversationList({
  onOpen,
  onClose,
}: {
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const conversations = useConversationStore((s) => s.conversations);
  const activeId = useConversationStore((s) => s.activeId);
  const board = useConversationStore((s) => s.board);
  const busy = useConversationStore(navigationBusy);
  const activity = conversationActivity(board);
  const ranks = new Map([...activity.keys()].map((id, index) => [id, index]));
  const rank = (id: string) => ranks.get(id) ?? ranks.size;
  const ordered = conversations.toSorted((a, b) => rank(a.id) - rank(b.id));
  const newConversation = useConversationStore((s) => s.newConversation);
  const removeConversation = useConversationStore((s) => s.removeConversation);
  // Keyed by thread, because that is how the rows ask the question. A schedule
  // always owns its own conversation, so one entry per key.
  const scheduleFor = new Map(useSchedules().map((s) => [s.conversationId, s]));

  const startNew = () => {
    newConversation();
    onClose();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="px-4 pt-3 pb-1 text-sm font-semibold text-neutral-900 dark:text-neutral-100">
        {t("history.title")}
      </h1>

      {conversations.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          {/* Parked, not waiting on anything: history is empty because nothing
              has run yet, so the comet has no route to show — just a stub of
              trail from a run that never happened. */}
          <CometPose pose="resting" size={44} className="mb-1" />
          <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
            {t("history.emptyTitle")}
          </div>
          <p className="max-w-[240px] text-xs text-neutral-500 dark:text-neutral-400">
            {t("history.emptyBody")}
          </p>
          <Button size="sm" className="mt-2" onClick={startNew}>
            {t("history.emptyAction")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
          {ordered.map((c) => (
            <ConversationRow
              key={c.id}
              conversation={c}
              active={c.id === activeId}
              activity={activity.get(c.id)}
              busy={busy}
              schedule={scheduleFor.get(c.id)}
              onOpen={() => onOpen(c.id)}
              onDelete={() => removeConversation(c.id)}
            />
          ))}
          <p className="mt-2 px-2 pb-1 text-center text-xs text-neutral-500 dark:text-neutral-400">
            {t("history.storedNote")}
          </p>
        </div>
      )}
    </div>
  );
}
