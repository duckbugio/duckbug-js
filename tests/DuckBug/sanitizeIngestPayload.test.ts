import { describe, expect, it } from "bun:test";
import { sanitizeIngestPayload } from "../../src/DuckBug/sanitizeIngestPayload";

describe("sanitizeIngestPayload", () => {
  it("masks default sensitive keys in nested context", () => {
    const input = {
      time: 1,
      level: "INFO",
      message: "x",
      context: { user: "a", password: "secret", nested: { token: "t" } },
    };
    const out = sanitizeIngestPayload(input);
    expect(out.context).toEqual({
      user: "a",
      password: "***",
      nested: { token: "***" },
    });
  });

  it("honors extra sensitive key names", () => {
    const input = { a: 1, mySecret: "hide" };
    const out = sanitizeIngestPayload(input, ["mySecret"]);
    expect(out).toEqual({ a: 1, mySecret: "***" });
  });

  it("handles circular refs without throwing and keeps shared refs", () => {
    const shared = { ok: true };
    const circular: Record<string, unknown> = {
      name: "root",
      first: shared,
      second: shared,
    };
    circular.self = circular;

    const out = sanitizeIngestPayload(circular) as Record<string, unknown>;
    expect(out.name).toBe("root");
    expect(out.self).toBe("[Circular]");
    expect(out.first).toEqual({ ok: true });
    expect(out.second).toEqual({ ok: true });
    expect(out.first).not.toBe(shared);
  });

  it("normalizes BigInt, non-finite numbers, undefined, and Date", () => {
    const d = new Date("2025-01-02T03:04:05.000Z");
    const input = {
      id: 42n,
      badNum: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      omitted: undefined,
      arr: [1, undefined, 3],
      when: d,
    };
    const out = sanitizeIngestPayload(input) as Record<string, unknown>;
    expect(out).toEqual({
      id: "42",
      badNum: null,
      inf: null,
      arr: [1, null, 3],
      when: "2025-01-02T03:04:05.000Z",
    });
    expect("omitted" in out).toBe(false);
  });

  it("masks sensitive keys returned from custom toJSON", () => {
    const input = {
      wrapper: {
        toJSON() {
          return { token: "secret-value", safe: "ok" };
        },
      },
    };
    const out = sanitizeIngestPayload(input);
    expect(out).toEqual({
      wrapper: { token: "***", safe: "ok" },
    });
  });
});
