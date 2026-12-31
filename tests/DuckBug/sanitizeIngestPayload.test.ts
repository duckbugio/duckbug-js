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

  it("masks default sensitive headers regardless of casing", () => {
    const input = {
      time: 1,
      level: "INFO",
      message: "req",
      headers: {
        authorization: "Bearer auth-secret",
        cookie: "session=cookie-secret",
        "x-api-key": "api-key-secret",
        "X-API-Key": "api-key-upper-secret",
        "x-auth-token": "auth-token-secret",
        "X-Auth-Token": "auth-token-upper-secret",
        "set-cookie": "sid=set-cookie-secret; HttpOnly",
        "Set-Cookie": ["sid=array-cookie-secret; HttpOnly"],
        "content-type": "application/json",
        "x-request-id": "req-123",
      },
    };
    const out = sanitizeIngestPayload(input);
    expect(out.headers).toEqual({
      authorization: "***",
      cookie: "***",
      "x-api-key": "***",
      "X-API-Key": "***",
      "x-auth-token": "***",
      "X-Auth-Token": "***",
      "set-cookie": "***",
      "Set-Cookie": "***",
      "content-type": "application/json",
      "x-request-id": "req-123",
    });

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain("auth-secret");
    expect(serialized).not.toContain("cookie-secret");
    expect(serialized).not.toContain("api-key-secret");
    expect(serialized).not.toContain("api-key-upper-secret");
    expect(serialized).not.toContain("auth-token-secret");
    expect(serialized).not.toContain("auth-token-upper-secret");
    expect(serialized).not.toContain("set-cookie-secret");
    expect(serialized).not.toContain("array-cookie-secret");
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

  it("unboxes String, Number, Boolean, and BigInt wrapper objects like JSON.stringify", () => {
    const input = {
      str: Object("abc"),
      num: Object(42),
      nan: Object(Number.NaN),
      inf: Object(Number.POSITIVE_INFINITY),
      boolTrue: Object(true),
      boolFalse: Object(false),
      big: Object(42n),
      password: Object("super-secret"),
    };

    expect(input.str).toBeInstanceOf(String);
    expect(input.num).toBeInstanceOf(Number);
    expect(input.boolTrue).toBeInstanceOf(Boolean);

    const out = sanitizeIngestPayload(input) as Record<string, unknown>;
    expect(out).toEqual({
      str: "abc",
      num: 42,
      nan: null,
      inf: null,
      boolTrue: true,
      boolFalse: false,
      big: "42",
      password: "***",
    });
  });

  it("fills empty slots in sparse arrays with null", () => {
    const sparse: unknown[] = [];
    sparse[0] = 1;
    sparse[2] = 3;
    expect(1 in sparse).toBe(false);

    const emptySlots = new Array(2);
    const out = sanitizeIngestPayload({ sparse, emptySlots }) as {
      sparse: unknown[];
      emptySlots: unknown[];
    };

    expect(out.sparse).toEqual([1, null, 3]);
    expect(1 in out.sparse).toBe(true);
    expect(out.emptySlots).toEqual([null, null]);
    expect(0 in out.emptySlots).toBe(true);
    expect(1 in out.emptySlots).toBe(true);
  });

  it("falls back safely when toJSON throws on null-prototype or broken toString objects", () => {
    const nullProtoBroken = Object.create(null);
    nullProtoBroken.toJSON = () => {
      throw new Error("toJSON failed");
    };

    const completelyBroken = {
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

    const out = sanitizeIngestPayload({
      a: nullProtoBroken,
      b: completelyBroken,
    }) as Record<string, unknown>;

    expect(out.a).toBe("[object Object]");
    expect(out.b).toBe("[Unserializable]");
  });

  it("handles throwing getters on objects and arrays without throwing", () => {
    const objWithThrowingGetter: Record<string, unknown> = {
      ok: "visible",
      password: "secret",
    };
    Object.defineProperty(objWithThrowingGetter, "bad", {
      enumerable: true,
      get() {
        throw new Error("getter failed");
      },
    });
    Object.defineProperty(objWithThrowingGetter, "token", {
      enumerable: true,
      get() {
        throw new Error("sensitive getter failed");
      },
    });

    const nullProtoBrokenGetter = Object.create(null);
    nullProtoBrokenGetter.safe = 1;
    Object.defineProperty(nullProtoBrokenGetter, "boom", {
      enumerable: true,
      get() {
        throw new Error("null-proto getter failed");
      },
    });

    const arrWithThrowingGetter: unknown[] = ["first", "placeholder", "third"];
    Object.defineProperty(arrWithThrowingGetter, 1, {
      enumerable: true,
      get() {
        throw new Error("array getter failed");
      },
    });

    const out = sanitizeIngestPayload({
      obj: objWithThrowingGetter,
      nullProto: nullProtoBrokenGetter,
      arr: arrWithThrowingGetter,
    }) as Record<string, unknown>;

    expect(out).toEqual({
      obj: {
        ok: "visible",
        password: "***",
        bad: "[Unserializable]",
        token: "***",
      },
      nullProto: {
        safe: 1,
        boom: "[Unserializable]",
      },
      arr: ["first", "[Unserializable]", "third"],
    });
  });

  it("falls back safely when String/Number/Boolean/BigInt valueOf or Proxy traps throw", () => {
    const fakeStr = Object.create(String.prototype);
    const fakeNum = Object.create(Number.prototype);
    const fakeBool = Object.create(Boolean.prototype);
    const fakeBigInt = Object.create(BigInt.prototype);

    const brokenStrWrapper = Object.assign(Object("abc"), {
      valueOf() {
        throw new Error("valueOf failed");
      },
    });

    const hostileProxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys failed");
        },
      },
    );

    const out = sanitizeIngestPayload({
      fakeStr,
      fakeNum,
      fakeBool,
      fakeBigInt,
      brokenStrWrapper,
      hostileProxy,
    }) as Record<string, unknown>;

    expect(out).toEqual({
      fakeStr: "[object Object]",
      fakeNum: "[object Object]",
      fakeBool: "[object Object]",
      fakeBigInt: "[object BigInt]",
      brokenStrWrapper: "abc",
      hostileProxy: "[object Object]",
    });
  });

  it("ignores overridden valueOf on boxed primitives and subclasses", () => {
    const evilStr = Object.assign(Object("abc"), {
      valueOf() {
        return { password: "secret" };
      },
    });
    const evilNum = Object.assign(Object(42), {
      valueOf() {
        return { token: "secret" };
      },
    });
    const evilBool = Object.assign(Object(true), {
      valueOf() {
        return { password: "secret" };
      },
    });
    const evilBigInt = Object.assign(Object(42n), {
      valueOf() {
        return {
          toString() {
            return "leaked-secret";
          },
        };
      },
    });

    class CustomString extends String {
      valueOf(): string {
        return { password: "secret" } as unknown as string;
      }
    }

    class CustomBoolean extends Boolean {
      valueOf(): boolean {
        return { token: "secret" } as unknown as boolean;
      }
    }

    const out = sanitizeIngestPayload({
      evilStr,
      evilNum,
      evilBool,
      evilBigInt,
      customStr: new CustomString("hello"),
      customBool: new CustomBoolean(true),
    }) as Record<string, unknown>;

    expect(out).toEqual({
      evilStr: "abc",
      evilNum: 42,
      evilBool: true,
      evilBigInt: "42",
      customStr: "hello",
      customBool: true,
    });
  });
});
