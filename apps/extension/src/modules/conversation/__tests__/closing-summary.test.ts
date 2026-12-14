import { describe, it, expect } from "vitest";
import { assistantReply } from "../transcript";

describe("assistantReply", () => {
  it("shows the summary even after mid-run prose", () => {
    const progress = assistantReply(undefined, "Searching now");
    const answer = assistantReply(progress, "Found 3 flights");
    expect(progress?.content).toBe("Searching now");
    expect(answer?.content).toBe("Found 3 flights");
    expect(answer?.id).not.toBe(progress?.id);
  });

  it("skips a repeat despite case, whitespace or trailing punctuation", () => {
    const answer = assistantReply(undefined, "Found 3 flights.");
    expect(assistantReply(answer, "found  3 flights")).toBeUndefined();
    expect(assistantReply(answer, "found 3 flights! ")).toBeUndefined();
  });

  it("trims the summary and skips blank or missing text", () => {
    expect(assistantReply(undefined, "  Found 3 flights  ")?.content).toBe("Found 3 flights");
    expect(assistantReply(undefined)).toBeUndefined();
    expect(assistantReply(undefined, "   ")).toBeUndefined();
  });

  it("updates only the same complete list, not a correction, extra item or note", () => {
    const draft = assistantReply(undefined, "- A\n- B");
    const final = assistantReply(draft, "Results:\n\n- A\n- B");
    expect(final?.id).toBe(draft?.id);
    for (const content of ["- A\n- C", "- A\n- B\n- C", "- A\n- B\nCheck B first."]) {
      const next = assistantReply(draft, content);
      expect(next?.content).toBe(content);
      expect(next?.id).not.toBe(draft?.id);
    }
  });
});
