import { describe, expect, it } from "vitest";
import { maskArgs, maskSecrets, secretsParam } from "../secrets";

describe("bridge secrets", () => {
  const secrets = secretsParam({ TOKEN: "abc", LONG_TOKEN: "abc-123", EMPTY: "", COUNT: 3 });

  it("keeps only names with a text value", () => {
    expect(secrets).toEqual({ TOKEN: "abc", LONG_TOKEN: "abc-123" });
    expect(secretsParam(["abc"])).toEqual({});
  });

  it("masks the longer value first, so no part of it is left", () => {
    expect(maskSecrets('value="abc-123" and abc', secrets)).toBe(
      'value="<secret>LONG_TOKEN</secret>" and <secret>TOKEN</secret>',
    );
  });

  it("masks values nested in a step's args", () => {
    expect(maskArgs({ text: "abc", list: [{ note: "x abc" }], n: 1 }, secrets)).toEqual({
      text: "<secret>TOKEN</secret>",
      list: [{ note: "x <secret>TOKEN</secret>" }],
      n: 1,
    });
  });
});
