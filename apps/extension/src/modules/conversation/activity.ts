import type { RunBoard } from "@/modules/agent/run-queue";

export interface ConversationActivity {
  id: string;
  task: string;
  state: "needsYou" | "working" | "queued";
  position?: number;
}

/** One row per conversation. A queued follow-up must not hide a live task. */
export function conversationActivity(board: RunBoard): Map<string, ConversationActivity> {
  const rows = new Map<string, ConversationActivity>();
  for (const run of board.running) {
    if (run.awaiting) {
      rows.set(run.conversationId, { id: run.conversationId, task: run.task, state: "needsYou" });
    }
  }
  for (const question of board.pendingQuestions) {
    if (!rows.has(question.conversationId)) {
      rows.set(question.conversationId, {
        id: question.conversationId,
        task: question.question,
        state: "needsYou",
      });
    }
  }
  for (const run of board.running) {
    if (!rows.has(run.conversationId)) {
      rows.set(run.conversationId, { id: run.conversationId, task: run.task, state: "working" });
    }
  }
  for (const [index, run] of board.queue.entries()) {
    if (!rows.has(run.conversationId)) {
      rows.set(run.conversationId, {
        id: run.conversationId,
        task: run.task,
        state: "queued",
        position: index + 1,
      });
    }
  }
  return rows;
}
