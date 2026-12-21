import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setI18n } from "react-i18next";
import { i18n } from "@/i18n";
import type { PendingPlanApproval } from "@/shared/protocol";
import { ChatInput } from "../ui/ChatInput";
import { MessageList } from "../ui/MessageList";
import { RunStatus } from "../ui/RunStatus";
import { useConversationStore } from "../ui/store";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
Element.prototype.scrollTo = function () {};
beforeAll(() => setI18n(i18n));

const STEPS = ["Open the inbox", "Find the invoice", "File it in the report"];
let container: HTMLElement;
let root: Root;

async function renderGate(overrides: Partial<PendingPlanApproval> = {}) {
  const planApproval: PendingPlanApproval = {
    requestId: "review-1",
    steps: STEPS,
    current: 0,
    completed: [],
    reapproval: false,
    ...overrides,
  };
  const approve = vi.fn();
  const revise = vi.fn();
  const reject = vi.fn();
  const started = Date.now();
  useConversationStore.setState({
    messages: [
      { id: "u1", role: "user", content: "file my invoice", timestamp: started },
      { id: "p1", role: "plan", content: "", ...planApproval, timestamp: started + 1 },
    ],
    status: "running",
    runStartedAt: started,
    planApproval,
    approvePlan: approve,
    revisePlan: revise,
    rejectPlan: reject,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <>
        <MessageList />
        <RunStatus />
        <ChatInput />
      </>,
    ),
  );
  return { rows: [...container.querySelectorAll("ol li")], approve, reject, revise };
}

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useConversationStore.setState(useConversationStore.getInitialState(), true);
});

const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text);
const click = (el: HTMLElement | null | undefined) =>
  act(async () => {
    if (!el) throw new Error("Missing control");
    el.click();
  });

describe("the plan approval card", () => {
  it("shows one list with every step selected but none completed on the first ask", async () => {
    const { rows, approve } = await renderGate();
    expect(rows).toHaveLength(3);
    expect(container.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(3);
    expect(container.textContent).not.toContain("Completed");
    expect(container.querySelector('[aria-current="step"]')).toBeNull();
    expect(container.textContent).not.toContain("new");
    expect(container.textContent).toContain("3 checked · 0 to confirm");
    expect(approve).not.toHaveBeenCalled();
  });

  it("marks only verified steps and offers choices for the rest", async () => {
    const { rows } = await renderGate({ current: 2, completed: [0, 1], reapproval: true });
    expect(rows[0]?.textContent).toContain("Completed");
    expect(rows[1]?.textContent).toContain("Completed");
    expect(rows[2]?.textContent).not.toContain("Completed");
    expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(1);
    expect(container.textContent).toContain("2 done · 1 to go");
  });

  it("tags only new steps after an insertion", async () => {
    const { rows } = await renderGate({
      steps: [...STEPS.slice(0, 2), "Ask finance which report", "File it in the report"],
      current: 1,
      completed: [0],
      previous: STEPS,
      reapproval: true,
    });
    const tagged = rows.filter((li) => li.textContent?.endsWith("new"));
    expect(tagged).toHaveLength(1);
    expect(tagged[0]?.textContent).toContain("Ask finance which report");
    expect(container.textContent).not.toContain("Moved");
  });

  it("points out a reorder and ambiguous repeats", async () => {
    const { rows } = await renderGate({
      steps: ["Read", "Open", "Check", "Check"],
      previous: ["Open", "Read", "Check"],
      reapproval: true,
    });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Moved"),
      expect.stringContaining("Moved"),
      expect.stringContaining("Repeated"),
      expect.stringContaining("Repeated"),
    ]);
  });

  it("keeps the recipient, amount and actual button visible and toggles details independently", async () => {
    const { rows, approve } = await renderGate({
      title: "Send the March invoice",
      steps: [
        "Find the invoice: Look in the inbox.",
        "Attach the PDF",
        "Send the invoice: $42 to finance@example.com",
      ],
      confirm: [2],
      targets: [{ step: 2, label: "Send now", origin: "https://mail.example.com" }],
    });
    expect(container.textContent).toContain("Send the March invoice");
    expect(rows[2]?.querySelector("details")).toBeNull();
    expect(container.textContent).not.toContain("Choosing the next step");
    for (const text of [
      "$42 to finance@example.com",
      "Click “Send now”",
      "https://mail.example.com",
    ]) {
      expect(rows[2]?.textContent).toContain(text);
    }
    await click(rows[0]?.querySelector("summary"));
    expect(rows[0]?.querySelector("details")?.open).toBe(true);
    expect(container.textContent).toContain("3 checked · 0 to confirm");
    await click(rows[2]?.querySelector('[role="checkbox"]'));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([2]);
    expect(rows[2]?.textContent).toContain("Ask before this step");
    expect(container.textContent).toContain("2 checked · 1 to confirm");
    await click(button("Uncheck all"));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([0, 1, 2]);
    expect(container.textContent).toContain("0 checked · 3 to confirm");
    expect(button("Approve and start")).toBeUndefined();
    expect(approve).not.toHaveBeenCalled();
    await click(button("Start"));
    expect(approve).toHaveBeenCalledTimes(1);
    await click(button("Check all"));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([]);
    expect(button("Approve and start")).toBeDefined();
  });

  it("collects menu changes in the editable composer and sends them together instead of approving", async () => {
    const { rows, approve, revise } = await renderGate();
    await act(async () => useConversationStore.getState().setDraft("Keep the receipt."));
    const choose = async (index: number, action: string) => {
      await click(rows[index]?.querySelector('[aria-haspopup="menu"]'));
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      await click(items.find((item) => item.textContent === action));
    };
    await choose(0, "Change");
    const area = container.querySelector("textarea")!;
    expect(area.value).toBe("Keep the receipt.\nChange step 1: ");
    await vi.waitFor(() => expect(document.activeElement).toBe(area));
    expect(area.selectionStart).toBe(area.value.length);
    await act(async () => useConversationStore.getState().setDraft(`${area.value}use April.`));
    await choose(2, "Remove");
    const note = "Keep the receipt.\nChange step 1: use April.\nRemove step 3.";
    expect(area.value).toBe(note);
    expect(button("Approve and start")).toBeUndefined();
    expect(revise).not.toHaveBeenCalled();
    await click(button("Send changes"));
    expect(revise).toHaveBeenCalledExactlyOnceWith(note);
    expect(approve).not.toHaveBeenCalled();
    await act(async () => useConversationStore.setState({ planAnswerFailed: true }));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(area.value).toBe(note);
    await click(button("Discard changes"));
    expect(area.value).toBe("");
    expect(button("Approve and start")).toBeDefined();
    expect(approve).not.toHaveBeenCalled();
  });

  it("shows the actual origin without turning it into a site permission", async () => {
    const { reject } = await renderGate({
      steps: ["Send to finance@example.com"],
      action: "Click “Send”",
      actionOrigin: "https://mail.example.com",
    });
    expect(container.textContent).toContain("https://mail.example.com");
    expect(container.textContent).toContain("Send to finance@example.com");
    expect(container.textContent).not.toContain("Allow clicks");
    expect(button("Send now")).toBeDefined();
    await click(button("Don't send"));
    expect(reject).toHaveBeenCalledTimes(1);
  });

  it("only grants access for the task through the separate site button", async () => {
    const { approve } = await renderGate({ action: "Press Enter", site: "mail.example.com" });
    await click(button("Allow once"));
    await click(button("Allow clicks, Enter and scripts on mail.example.com for this task"));
    expect(approve.mock.calls).toEqual([[], [true]]);
  });
});
