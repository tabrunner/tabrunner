import { describe, expect, it } from "vitest";
import { hideDeep, hideSecrets, maskSecrets, revealSecrets, secretsParam } from "../secrets";

/** Made up: a generated key's shape with no vendor prefix, so no secret scanner flags it. */
const KEY = "tk_9fQ2bL8kZ3vN9pR4tW7yA0cE6gJ1mU5sDx";
const AWS = "AKIAIOSFODNN7EXAMPLE";
const SHA = "3f786850e387550fdab836ed7e6dc881de23001b";
const UUID = "123e4567-e89b-12d3-a456-426614174000";

describe("bridge secrets", () => {
  it("keeps only names with a text value", () => {
    expect(secretsParam({ TOKEN: "abc", EMPTY: "", COUNT: 3 })).toEqual({ TOKEN: "abc" });
    expect(secretsParam(["abc"])).toEqual({});
  });

  it("masks the longer value first, so no part of it is left", () => {
    expect(maskSecrets("abc-123 and abc", { SHORT: "abc", LONG: "abc-123" })).toBe(
      "<secret>LONG</secret> and <secret>SHORT</secret>",
    );
  });

  it("hides key shapes as hidden-N and gives a repeat the same name", () => {
    const session = new Map<string, string>();
    expect(hideSecrets(`textbox value="${KEY}" ${AWS} again ${KEY}`, session)).toBe(
      'textbox value="<secret>hidden-1</secret>" <secret>hidden-2</secret> again <secret>hidden-1</secret>',
    );
    expect(session.get("hidden-1")).toBe(KEY);
  });

  it("leaves commit hashes and UUIDs readable", () => {
    const text = `commit ${SHA} id ${UUID}`;
    expect(hideSecrets(text, new Map())).toBe(text);
  });

  it("shows a saved key by its name, inside nested results too", () => {
    const session = new Map([["SHOP_KEY", KEY]]);
    expect(hideDeep({ list: [{ note: `key ${KEY}` }], n: 1 }, session)).toEqual({
      list: [{ note: "key <secret>SHOP_KEY</secret>" }],
      n: 1,
    });
  });

  it("puts the real value back where a model typed a marker", () => {
    const session = new Map([["hidden-1", KEY]]);
    expect(revealSecrets("key: <secret>hidden-1</secret> <secret>hidden-9</secret>", session)).toBe(
      `key: ${KEY} <secret>hidden-9</secret>`,
    );
  });
});
