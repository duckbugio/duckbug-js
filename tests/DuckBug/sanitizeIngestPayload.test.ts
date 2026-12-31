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

  it("preserves top-level session map and masks keys inside it", () => {
    const input = {
      time: 1,
      level: "INFO",
      message: "x",
      session: {
        region: "eu-west",
        token: "tok-123",
        password: "pw",
        session: "nested-sid",
      },
      context: {
        session: "ctx-sid",
        ok: true,
      },
    };
    const out = sanitizeIngestPayload(input);
    expect(out.session).toEqual({
      region: "eu-west",
      token: "***",
      password: "***",
      session: "***",
    });
    expect(out.context).toEqual({
      session: "***",
      ok: true,
    });
  });

  it("keeps top-level contract fields even with extraSensitiveKeys", () => {
    const input = {
      time: 1,
      level: "INFO",
      message: "x",
      headers: { authorization: "Bearer x", "x-id": "1" },
      user: { id: "u1", secretNote: "hide" },
      context: { headers: "raw-headers", user: "alice" },
    };
    const out = sanitizeIngestPayload(input, [
      "headers",
      "user",
      "secretNote",
      "message",
    ]);
    expect(out.message).toBe("x");
    expect(out.headers).toEqual({ authorization: "***", "x-id": "1" });
    expect(out.user).toEqual({ id: "u1", secretNote: "***" });
    expect(out.context).toEqual({ headers: "***", user: "***" });
  });
});
