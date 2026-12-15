import { describe, it, expect } from "vitest";
import { executeTool } from "../tools";
import type { BrowserDriver } from "@/modules/browser";

// Storage stand-in and i18n come from src/test-setup.ts (vitest setupFiles).

// `plan` is pure bookkeeping — it never reaches the driver, so an empty stub is
// enough and a real one would only hide that fact.
const noDriver = {} as unknown as BrowserDriver;

function plan(args: Record<string, unknown>) {
  return executeTool({ id: "t1", name: "plan", args }, noDriver);
}

describe("plan tool", () => {
  it("keeps the steps and the cursor as given", async () => {
    const result = await plan({ steps: ["Open the page", "Read it"], current: 1 });
    expect(result).toEqual({
      ok: true,
      data: { completed: [], steps: ["Open the page", "Read it"], current: 1 },
    });
  });

  it("clamps a cursor past the end instead of rejecting the plan", async () => {
    // The end cursor cannot authorize another action.
    const result = await plan({ steps: ["a", "b"], current: 7 });
    expect(result.data).toEqual({ completed: [], steps: ["a", "b"], current: 2 });
  });

  it("clamps a negative or unparseable cursor to the first step", async () => {
    expect((await plan({ steps: ["a"], current: -3 })).data).toEqual({
      completed: [],
      steps: ["a"],
      current: 0,
    });
    expect((await plan({ steps: ["a"], current: "soon" })).data).toEqual({
      completed: [],
      steps: ["a"],
      current: 0,
    });
  });

  it("drops blank and non-string entries", async () => {
    const result = await plan({ steps: ["real", "   ", 42, null, "also real"], current: 0 });
    expect(result.data).toEqual({ completed: [], steps: ["real", "also real"], current: 0 });
  });

  it("keeps original indexes aligned and ignores user decisions claimed by the model", async () => {
    const result = await plan({
      title: "  Send the report  ",
      steps: ["Open", null, "Send report.pdf"],
      current: 2,
      completed_steps: [0, 1],
      confirm_steps: [1, 2, 2, 8],
      deferred: [0],
      declined: [1],
      targets: [
        { step: 0, origin: "https://example.com/fake", label: "Open" },
        { step: 2, origin: "https://example.com", label: "Send report.pdf" },
      ],
    });
    expect(result.data).toEqual({
      title: "Send the report",
      steps: ["Open", "Send report.pdf"],
      current: 1,
      completed: [0],
      confirm: [0, 1],
      targets: [{ step: 1, origin: "https://example.com", label: "Send report.pdf" }],
    });
  });

  it("fails with an actionable message when no step survives", async () => {
    const result = await plan({ steps: ["", "  "], current: 0 });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("at least one step");
  });

  it("caps a runaway plan rather than flooding the card", async () => {
    const steps = Array.from({ length: 40 }, (_, i) => `step ${i}`);
    const result = await plan({ steps, current: 39 });
    expect((result.data as { steps: string[] }).steps).toHaveLength(20);
    // The cursor clamps to the truncated length, never past it.
    expect((result.data as { current: number }).current).toBe(20);
  });
});
