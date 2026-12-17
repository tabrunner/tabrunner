import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import type { RunningRun } from "@/modules/agent/run-queue";
import { setI18n } from "react-i18next";
import { i18n } from "@/i18n";
import { RunBoard } from "../ui/RunBoard";
import { useConversationStore } from "../ui/store";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => setI18n(i18n));

const roots: Root[] = [];
async function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const open = vi.fn<(id: string) => void>();
  await act(async () => root.render(<RunBoard onOpen={open} />));
  return { container, open };
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const HERE = "conversation-here";
const ELSEWHERE = "conversation-elsewhere";

function running(id: string, conversationId: string, task: string): RunningRun {
  return {
    id,
    conversationId,
    owner: "panel",
    ownerId: `panel:${conversationId}`,
    task,
    startedAt: 1,
  };
}

function queued(id: string, conversationId: string, task: string) {
  return {
    id,
    conversationId,
    owner: "panel" as const,
    ownerId: `panel:${conversationId}`,
    task,
    enqueuedAt: 0,
  };
}

beforeEach(() => {
  useConversationStore.setState({
    activeId: HERE,
    activeRunId: null,
    conversations: [],
    status: "running",
    board: { running: [], pendingQuestions: [], queue: [] },
    queuedRun: null,
  });
});

describe("run board", () => {
  it("says nothing about the run this chat is already showing", async () => {
    useConversationStore.setState({
      board: {
        running: [running("run-here", HERE, "Book the flight")],
        pendingQuestions: [],
        queue: [],
      },
    });

    const { container } = await render();
    expect(container.querySelector("section")).toBeNull();
  });

  it("names a run driving another conversation", async () => {
    useConversationStore.setState({
      board: {
        running: [running("run-there", ELSEWHERE, "Book the flight")],
        pendingQuestions: [],
        queue: [],
      },
    });

    const { container } = await render();
    expect(container.textContent).toContain("Book the flight");
  });

  it("keeps the queue position when the open chat is hidden", async () => {
    useConversationStore.setState({
      board: {
        running: [],
        pendingQuestions: [],
        queue: [queued("mine", HERE, "My queued task"), queued("theirs", ELSEWHERE, "Their task")],
      },
    });

    const { container, open } = await render();
    expect(container.textContent).not.toContain("My queued task");
    const button = container.querySelector("button");
    expect(button?.textContent).toContain("Their task");
    expect(button?.textContent).toContain("2");
    await act(async () => button?.click());
    expect(open).toHaveBeenCalledExactlyOnceWith(ELSEWHERE);
  });

  it("opens the named conversation while another task runs and puts questions first", async () => {
    useConversationStore.setState({
      conversations: [{ id: ELSEWHERE, title: "Expense reports", createdAt: 0, updatedAt: 0 }],
      board: {
        running: [
          running("run-first", HERE, "Book the flight"),
          running("run-second", ELSEWHERE, "Read the invoice"),
        ],
        pendingQuestions: [{ conversationId: "question", question: "Which client?" }],
        queue: [queued("follow-up", ELSEWHERE, "Finish the invoice")],
      },
    });

    const { container, open } = await render();
    const [question, chat, ...rest] = container.querySelectorAll("button");
    expect(rest).toHaveLength(0);
    expect(question?.textContent).toContain("Which client?");
    expect(question?.textContent).toContain("Needs you");
    expect(chat?.textContent).toContain("Expense reports");
    expect(chat?.textContent).toContain("Working");
    await act(async () => chat?.click());
    expect(open).toHaveBeenCalledExactlyOnceWith(ELSEWHERE);
  });
});
