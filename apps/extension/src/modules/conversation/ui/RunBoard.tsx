import { useTranslation } from "react-i18next";
import { conversationActivity, type ConversationActivity } from "../activity";
import { Button } from "@/components/Button";
import { ChevronRightIcon, DotIcon } from "@/components/Icon";
import { navigationBusy, useConversationStore } from "./store";

export function ActivityLabel({ activity }: { activity: ConversationActivity }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-xs ${
        activity.state === "needsYou"
          ? "font-medium text-amber-800 dark:text-amber-300"
          : "text-neutral-600 dark:text-neutral-300"
      }`}
    >
      {activity.state === "working" && <DotIcon filled size={10} className="telemetry" />}
      {t(`board.${activity.state}`, { position: activity.position })}
    </span>
  );
}

export function RunBoard({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const board = useConversationStore((s) => s.board);
  const conversations = useConversationStore((s) => s.conversations);
  const activeId = useConversationStore((s) => s.activeId);
  const busy = useConversationStore(navigationBusy);
  const rows = [...conversationActivity(board).values()].filter((row) => row.id !== activeId);
  if (rows.length === 0) return null;

  return (
    <section
      aria-labelledby="other-conversations"
      className="shrink-0 border-b border-neutral-200 px-2 py-1.5 dark:border-neutral-800"
    >
      <h2
        id="other-conversations"
        className="px-2 pb-0.5 text-xs text-neutral-600 dark:text-neutral-400"
      >
        {t("board.title")}
      </h2>
      <div className="max-h-28 overflow-y-auto p-0.5">
        {rows.map((row) => {
          const title = conversations.find((c) => c.id === row.id)?.title || row.task;
          return (
            <Button
              key={row.id}
              variant="ghost"
              size="sm"
              disabled={busy}
              title={busy ? t("sidepanel.busySending") : title}
              className="flex w-full items-center gap-2 px-2 text-left"
              onClick={() => onOpen(row.id)}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
              <ActivityLabel activity={row} />
              <ChevronRightIcon size={14} className="shrink-0" />
            </Button>
          );
        })}
      </div>
    </section>
  );
}
