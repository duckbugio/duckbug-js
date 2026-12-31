import { describe, expect, it } from "bun:test";
import {
  formatUnknownValue,
  safeJsonStringify,
  safeToString,
} from "../../src/DuckBug/safeJsonStringify";

describe("safeJsonStringify", () => {
  it("serializes plain objects, BigInt, circular refs, and preserves shared refs", () => {
    const shared = { ok: true };
    const circular: Record<string, unknown> = {
      id: 42n,
      first: shared,
      second: shared,
    };
    circular.self = circular;

    expect(JSON.parse(safeJsonStringify(circular))).toEqual({
      id: "42",
      first: { ok: true },
      second: { ok: true },
      self: "[Circular]",
    });
  });

  it("throws TypeError when JSON.stringify produces undefined", () => {
    expect(() => safeJsonStringify(undefined)).toThrow(TypeError);
    expect(() => safeJsonStringify(() => {})).toThrow(TypeError);
    expect(() => safeJsonStringify(Symbol("s"))).toThrow(TypeError);
    expect(() =>
      safeJsonStringify({
        toJSON() {
          return undefined;
        },
      }),
    ).toThrow(TypeError);
  });
});

describe("safeToString", () => {
  it("falls back safely on null-prototype objects and broken toString/Symbol.toPrimitive/Symbol.toStringTag", () => {
    const nullProto = Object.create(null);
    expect(safeToString(nullProto)).toBe("[object Object]");

    const brokenToPrimitive = {
      [Symbol.toPrimitive]() {
        throw new Error("toPrimitive failed");
      },
      toString() {
        throw new Error("toString failed");
      },
    };
    expect(safeToString(brokenToPrimitive)).toBe("[object Object]");

    const completelyBroken = {
      [Symbol.toPrimitive]() {
        throw new Error("toPrimitive failed");
      },
      get [Symbol.toStringTag]() {
        throw new Error("toStringTag failed");
      },
    };
    expect(safeToString(completelyBroken)).toBe("[Unserializable]");
  });
});

describe("formatUnknownValue", () => {
  it("formats strings, errors, and primitives including undefined", () => {
    expect(formatUnknownValue("hello")).toBe("hello");
    expect(formatUnknownValue(new Error("boom"))).toBe("Error: boom");
    const emptyErr = new Error("");
    emptyErr.name = "";
    expect(formatUnknownValue(emptyErr)).toBe("[Error]");
    expect(formatUnknownValue(undefined)).toBe("undefined");
    expect(formatUnknownValue(null)).toBe("null");
    expect(formatUnknownValue(42n)).toBe("42");
    expect(formatUnknownValue(Symbol("tag"))).toBe("Symbol(tag)");
  });

  it("summarizes objects and arrays without JSON-stringifying or leaking sensitive properties", () => {
    const withSecrets = {
      authorization: "Bearer top-secret",
      password: "my-password",
      nested: { token: "tok-123" },
    };
    const formattedObj = formatUnknownValue(withSecrets);
    expect(formattedObj).toBe("[object Object]");
    expect(formattedObj).not.toContain("Bearer top-secret");
    expect(formattedObj).not.toContain("my-password");
    expect(formattedObj).not.toContain("tok-123");

    const formattedArr = formatUnknownValue(["secret-item", withSecrets]);
    expect(formattedArr).toBe("[object Array]");
    expect(formattedArr).not.toContain("secret-item");
    expect(formattedArr).not.toContain("my-password");
  });

  it("never throws on null-prototype objects with broken getters/toJSON or broken toString", () => {
    const nullProtoBrokenGetter = Object.create(null);
    Object.defineProperty(nullProtoBrokenGetter, "bad", {
      enumerable: true,
      get() {
        throw new Error("getter failed");
      },
    });
    expect(formatUnknownValue(nullProtoBrokenGetter)).toBe("[object Object]");

    const nullProtoBrokenToJson = Object.create(null);
    nullProtoBrokenToJson.toJSON = () => {
      throw new Error("toJSON failed");
    };
    expect(formatUnknownValue(nullProtoBrokenToJson)).toBe("[object Object]");

    const unserializable = {
      toJSON() {
        throw new Error("toJSON failed");
      },
      [Symbol.toPrimitive]() {
        throw new Error("toPrimitive failed");
      },
      get [Symbol.toStringTag]() {
        throw new Error("toStringTag failed");
      },
    };
    expect(formatUnknownValue(unserializable)).toBe("[Unserializable]");

    const undefinedToJson = {
      toJSON() {
        return undefined;
      },
    };
    expect(formatUnknownValue(undefinedToJson)).toBe("[object Object]");
  });
});
