import { describe, it, expect } from "vitest";
import { toolHint, actionLabel } from "../ui/tool-labels";
import { stepHint } from "../step-hint";
import { fitScale } from "../ui/image";

describe("visible action labels", () => {
  function label(tool: string, args: Record<string, unknown>, content: string, live = false) {
    return actionLabel({
      role: "step",
      id: "action",
      timestamp: 1,
      tool,
      args,
      content,
      live,
      ok: !live,
    });
  }

  it("uses the site, not the path, query or model's description of the destination", () => {
    const args = { url: "https://www.example.com/a/b?token=secret", intent: "a different site" };
    for (const tool of ["navigate", "open_tab"]) {
      expect(label(tool, args, "", true)).toBe("Opening example.com");
      expect(label(tool, args, "")).toBe("Opened example.com");
      expect(
        label(tool, { url: "example.com/?secret" }, "Opened example.com/?secret"),
      ).not.toContain("secret");
    }
  });

  it("names the control or field, never a locator, typed value or script", () => {
    expect(label("click", { ref: "e27", intent: "Send" }, "Clicked")).toBe("Clicked Send");
    for (const intent of [undefined, "   ", "e27", 42]) {
      expect(label("click", { ref: "e27", intent }, "Clicked")).toBe("Clicked");
    }
    expect(label("fill", { intent: "the ZIP code", text: "secret" }, "")).toBe(
      "Filled in the ZIP code",
    );
    expect(label("type", { intent: "the search box", text: "secret" }, "")).toBe(
      "Typed in the search box",
    );
    expect(label("type", { text: "secret" }, "Finished type")).toBe("Entered text");
    expect(label("evaluate", { expression: "document.title" }, "Ran the script")).toBe(
      "Ran the script",
    );
  });

  it("distinguishes clearing a field from filling it", () => {
    const args = { intent: "the address", text: "" };
    expect(label("fill", args, "", true)).toBe("Clearing the address");
    expect(label("fill", args, "Filled the field")).toBe("Cleared the address");
    expect(label("fill", { text: "" }, "Filled the field")).toBe("Cleared the field");
  });

  it("names a tab from the result and a key from the actual chord", () => {
    const args = { tab_id: 42 };
    expect(label("switch_tab", args, "Switched to Orders")).toBe("Switched to Orders");
    expect(stepHint("switch_tab", args)).toBe("#42");
    expect(label("press_key", { key: "Enter", modifiers: ["Shift"], intent: "submit" }, "")).toBe(
      "Pressed Shift+Enter",
    );
    expect(label("scroll_down", { amount: 600 }, "Finished scroll_down")).toBe("Scrolled down");
    expect(toolHint("press_key", { key: 1 })).toBeUndefined();
  });

  it("does not turn an attempt, decline or failure into a success", () => {
    const message = {
      role: "step",
      id: "1",
      timestamp: 1,
      tool: "click",
      args: { intent: "Send" },
      content: "Not confirmed",
    } as const;
    expect(actionLabel(message)).toBe("Not confirmed");
    expect(actionLabel({ ...message, ok: false })).toBe("Not confirmed");
  });
});

describe("fitScale", () => {
  it("shrinks by the longest edge", () => {
    expect(fitScale(3000, 1500, 1500)).toBe(0.5);
    expect(fitScale(1500, 3000, 1500)).toBe(0.5);
  });

  it("never upscales a small image", () => {
    expect(fitScale(400, 300, 1500)).toBe(1);
  });
});
