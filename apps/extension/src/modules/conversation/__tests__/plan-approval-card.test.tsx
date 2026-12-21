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

async function mount() {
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
}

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
  const setStepsAllowed = vi.fn();
  const started = Date.now();
  const planMsg = {
    id: "p1",
    role: "plan" as const,
    content: "",
    ...(planApproval.title ? { title: planApproval.title } : {}),
    steps: planApproval.steps,
    current: planApproval.current,
    ...(planApproval.completed ? { completed: planApproval.completed } : {}),
    ...(planApproval.confirm ? { confirm: planApproval.confirm } : {}),
    ...(planApproval.targets ? { targets: planApproval.targets } : {}),
    ...(planApproval.deferred ? { deferred: planApproval.deferred } : {}),
    timestamp: started + 1,
  };
  useConversationStore.setState({
    messages: [{ id: "u1", role: "user", content: "file my invoice", timestamp: started }, planMsg],
    status: "running",
    runStartedAt: started,
    planMsgId: "p1",
    planApproval,
    approvePlan: approve,
    revisePlan: revise,
    rejectPlan: reject,
    setStepsAllowed,
  });
  await mount();
  return {
    rows: [...container.querySelectorAll("ol li")],
    approve,
    reject,
    revise,
    setStepsAllowed,
  };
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
const togglePlan = async () =>
  act(async () => {
    container.querySelector<HTMLElement>("[data-plan] summary")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function renderActionAsk(overrides: Partial<PendingPlanApproval> = {}) {
  return renderGate({
    title: "Resubmit the application",
    steps: ["Open the form", "Run the script", "Send the form"],
    current: 1,
    completed: [0],
    confirm: [1, 2],
    deferred: [1, 2],
    action: "Run a script on the page: read the terms",
    actionOrigin: "https://elevenlabs.io",
    site: "elevenlabs.io",
    ...overrides,
  });
}

describe("the plan approval card", () => {
  it("shows a checkbox only on sensitive steps, unchecked by default", async () => {
    const { rows } = await renderGate({
      steps: ["Find the invoice", "Attach the PDF", "Send the invoice"],
      confirm: [2],
      deferred: [2],
    });
    expect(rows).toHaveLength(3);
    const boxes = container.querySelectorAll<HTMLElement>('[role="checkbox"]');
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).not.toContain("Completed");
    expect(container.textContent).toContain(
      "Sensitive steps ask before they run. Check one to allow it upfront.",
    );
    expect(container.textContent).toContain("1 step will ask before it runs");
    expect(button("Allow all")).toBeDefined();
    expect(button("Start")).toBeDefined();
  });

  it("starts a plan with no sensitive steps without checkboxes", async () => {
    const { rows, approve } = await renderGate();
    expect(rows).toHaveLength(3);
    expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    expect(container.textContent).not.toContain("Sensitive steps ask");
    expect(container.textContent).not.toContain("All sensitive steps allowed");
    expect(container.textContent).not.toContain("Completed");
    expect(button("Start")).toBeDefined();
    await click(button("Start"));
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it("toggles sensitive steps individually and with Allow all", async () => {
    const { rows, approve } = await renderGate({
      steps: ["Find the invoice", "Send the invoice", "Delete the draft"],
      confirm: [1, 2],
      deferred: [1, 2],
    });
    expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(2);
    expect(container.textContent).toContain("2 steps will ask before they run");
    await click(rows[1]?.querySelector('[role="checkbox"]'));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([2]);
    expect(container.textContent).toContain("1 step will ask before it runs");
    await click(button("Allow all"));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([]);
    expect(container.textContent).toContain("All sensitive steps allowed");
    expect(button("Ask before each step")).toBeDefined();
    await click(button("Ask before each step"));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([1, 2]);
    await click(button("Allow all"));
    expect(button("Approve and start")).toBeDefined();
    await click(button("Approve and start"));
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it("marks only verified steps and offers choices for the rest", async () => {
    const { rows } = await renderGate({
      steps: ["Open the inbox", "Find the invoice", "Send the invoice"],
      current: 2,
      completed: [0, 1],
      confirm: [2],
      deferred: [2],
      reapproval: true,
    });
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
      deferred: [2],
      targets: [{ step: 2, label: "Send now", origin: "https://mail.example.com" }],
    });
    expect(container.textContent).toContain("Send the March invoice");
    expect(rows[2]?.querySelector("details")).toBeNull();
    for (const text of [
      "$42 to finance@example.com",
      "Click “Send now”",
      "https://mail.example.com",
    ]) {
      expect(rows[2]?.textContent).toContain(text);
    }
    await click(rows[0]?.querySelector("summary"));
    expect(rows[0]?.querySelector("details")?.open).toBe(true);
    expect(rows[2]?.textContent).toContain("Ask before this step");
    expect(button("Start")).toBeDefined();
    await click(rows[2]?.querySelector('[role="checkbox"]'));
    expect(useConversationStore.getState().planApproval?.deferred).toEqual([]);
    expect(rows[2]?.textContent).not.toContain("Ask before this step");
    expect(button("Approve and start")).toBeDefined();
    expect(approve).not.toHaveBeenCalled();
  });

  it("sends typed changes together instead of approving", async () => {
    const { approve, revise } = await renderGate();
    expect(container.querySelector('[aria-haspopup="menu"]')).toBeNull();
    await act(async () => useConversationStore.getState().setDraft("Keep the receipt."));
    const area = container.querySelector("textarea")!;
    expect(area.value).toBe("Keep the receipt.");
    expect(button("Start")).toBeUndefined();
    expect(button("Send changes")).toBeDefined();
    const note = "Keep the receipt.\nChange step 1: use April.";
    await act(async () => useConversationStore.getState().setDraft(note));
    await click(button("Send changes"));
    expect(revise).toHaveBeenCalledExactlyOnceWith(note);
    expect(approve).not.toHaveBeenCalled();
    await act(async () => useConversationStore.setState({ planAnswerFailed: true }));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(area.value).toBe(note);
    await click(button("Discard changes"));
    expect(area.value).toBe("");
    expect(button("Start")).toBeDefined();
    expect(approve).not.toHaveBeenCalled();
  });
});

describe("an action ask on the live plan card", () => {
  it("shows the ask on the current step and keeps the card collapsed to it", async () => {
    const { rows, approve } = await renderActionAsk();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Run the script");
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain(
      "Run the script",
    );
    expect(container.textContent).toContain("Run a script on the page: read the terms");
    expect(container.textContent).toContain("https://elevenlabs.io");
    expect(container.textContent).not.toContain("Open the form");
    expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    expect(container.querySelector('[aria-label="Add a note"]')).toBeDefined();
    await click(button("Allow this step"));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve.mock.calls[0]).toEqual([]);
  });

  it("declines the current step without ending the run", async () => {
    const { reject } = await renderActionAsk();
    await click(button("Don't allow"));
    expect(reject).toHaveBeenCalledTimes(1);
  });

  it("expands to let the user pre-approve another sensitive step", async () => {
    const { rows, setStepsAllowed } = await renderActionAsk();
    await togglePlan();
    const all = [...container.querySelectorAll("ol li")];
    expect(all).toHaveLength(3);
    const other = all[2]!;
    expect(other.textContent).toContain("Send the form");
    await click(other.querySelector('[role="checkbox"]'));
    expect(setStepsAllowed).toHaveBeenCalledExactlyOnceWith([2], true);
    expect(rows).toHaveLength(1);
  });

  it("grants the site for the task from the overflow menu", async () => {
    const { approve } = await renderActionAsk();
    const trigger = container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    await click(trigger);
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Allow clicks, Enter and scripts on elevenlabs.io for this task",
      "Allow all sensitive steps",
    ]);
    await click(items[0]);
    expect(approve).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("allows the current step and every remaining sensitive step from the menu", async () => {
    const { approve, setStepsAllowed } = await renderActionAsk();
    const trigger = container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    await click(trigger);
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await click(items.find((item) => item.textContent === "Allow all sensitive steps"));
    expect(approve).toHaveBeenCalledTimes(1);
    expect(approve.mock.calls[0]).toEqual([]);
    expect(setStepsAllowed).toHaveBeenCalledExactlyOnceWith([2], true);
  });

  it("declines with a note typed in the comment popover", async () => {
    const { revise } = await renderActionAsk();
    await click(container.querySelector<HTMLElement>('[aria-label="Add a note"]'));
    const area = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Add a note"]');
    if (!area) throw new Error("Missing note field");
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setValue.call(area, "click the next button instead");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = [...document.querySelectorAll("button")].find((b) => b.textContent === "Send");
    await click(send);
    expect(revise).toHaveBeenCalledExactlyOnceWith("click the next button instead");
  });
});

describe("live plan checkboxes", () => {
  it("lets the user allow a sensitive step before it starts", async () => {
    const started = Date.now();
    const setStepsAllowed = vi.fn();
    useConversationStore.setState({
      messages: [
        { id: "u1", role: "user", content: "send it", timestamp: started },
        {
          id: "p1",
          role: "plan",
          content: "",
          title: "Send the invoice",
          steps: ["Open the form", "Send the invoice"],
          current: 0,
          completed: [],
          confirm: [1],
          deferred: [1],
          timestamp: started + 1,
        },
      ],
      status: "running",
      runStartedAt: started,
      planMsgId: "p1",
      setStepsAllowed,
    });
    await mount();
    const boxes = container.querySelectorAll<HTMLElement>('[role="checkbox"]');
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.getAttribute("aria-label")).toBe("Allow step 2: Send the invoice");
    expect(boxes[0]?.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("Next confirmation");
    await click(boxes[0]);
    expect(setStepsAllowed).toHaveBeenCalledExactlyOnceWith([1], true);
  });
});
