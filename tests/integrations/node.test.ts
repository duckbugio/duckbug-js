import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { DuckBugErrorEvent } from "../../src/contract";
import { registerNodeGlobalErrorHandlers } from "../../src/integrations/node";
import type { Provider } from "../../src/SDK";
import { DuckSDK } from "../../src/SDK/DuckSDK";

function createMockProvider(): Provider & {
  sendError: ReturnType<typeof mock>;
} {
  return {
    sendLog: mock(),
    sendError: mock(),
    log: mock(),
    warn: mock(),
    error: mock(),
  };
}

describe("registerNodeGlobalErrorHandlers", () => {
  const restoreFns: Array<() => void> = [];

  afterEach(() => {
    while (restoreFns.length > 0) {
      restoreFns.pop()?.();
    }
  });

  function setupHandlers(sdk: DuckSDK) {
    let onRejection: ((reason: unknown) => void) | undefined;
    let onException: ((err: Error) => void) | undefined;

    function mockOn(event: string, listener: (...args: unknown[]) => void) {
      if (event === "unhandledRejection") {
        onRejection = listener as (reason: unknown) => void;
      } else if (event === "uncaughtException") {
        onException = listener as (err: Error) => void;
      }
      return process;
    }

    const onSpy = spyOn(process, "on").mockImplementation(
      mockOn as typeof process.on,
    );
    const offSpy = spyOn(process, "off").mockImplementation(
      (() => process) as typeof process.off,
    );

    restoreFns.push(() => {
      onSpy.mockRestore();
      offSpy.mockRestore();
    });

    const unregister = registerNodeGlobalErrorHandlers({ duck: sdk });
    return {
      onRejection: onRejection as (reason: unknown) => void,
      onException: onException as (err: Error) => void,
      unregister,
      offSpy,
    };
  }

  it("sanitizes sensitive fields in object rejection reasons and never leaks them into message/exception/stacktrace", () => {
    const provider = createMockProvider();
    const sdk = new DuckSDK([provider], undefined, {
      extraSensitiveKeys: ["custom_secret"],
    });
    const { onRejection, unregister, offSpy } = setupHandlers(sdk);

    onRejection({
      authorization: "Bearer super-secret-token",
      password: "plain-text-password",
      custom_secret: "extra-secret-value",
      code: 503,
      detail: "upstream failed",
    });

    expect(provider.sendError).toHaveBeenCalledTimes(1);
    const sent = provider.sendError.mock.calls[0][0] as DuckBugErrorEvent;

    expect(sent.dTags).toEqual(["unhandledRejection"]);
    expect(sent.message).toBe("[object Object]");
    expect(sent.extra).toEqual({
      authorization: "***",
      password: "***",
      custom_secret: "***",
      code: 503,
      detail: "upstream failed",
    });

    const serialized = JSON.stringify(sent);
    expect(serialized).not.toContain("Bearer super-secret-token");
    expect(serialized).not.toContain("plain-text-password");
    expect(serialized).not.toContain("extra-secret-value");

    unregister();
    expect(offSpy).toHaveBeenCalledWith("unhandledRejection", onRejection);
  });

  it("handles circular objects and throwing getters in rejection reasons without throwing", () => {
    const provider = createMockProvider();
    const sdk = new DuckSDK([provider]);
    const { onRejection } = setupHandlers(sdk);

    const reason: Record<string, unknown> = {
      password: "hidden",
      ok: true,
    };
    reason.self = reason;
    Object.defineProperty(reason, "broken", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });

    expect(() => onRejection(reason)).not.toThrow();
    expect(provider.sendError).toHaveBeenCalledTimes(1);
    const sent = provider.sendError.mock.calls[0][0] as DuckBugErrorEvent;

    expect(sent.message).toBe("[object Object]");
    expect(sent.extra).toEqual({
      password: "***",
      ok: true,
      self: "[Circular]",
      broken: "[Unserializable]",
    });
    expect(JSON.stringify(sent)).not.toContain("hidden");
  });

  it("passes Error instances and primitive rejection reasons cleanly", () => {
    const provider = createMockProvider();
    const sdk = new DuckSDK([provider]);
    const { onRejection, onException } = setupHandlers(sdk);

    onRejection(new TypeError("boom"));
    const errEvent = provider.sendError.mock.calls[0][0] as DuckBugErrorEvent;
    expect(errEvent.message).toBe("boom");
    expect(errEvent.dTags).toEqual(["unhandledRejection"]);
    expect(errEvent.extra).toBeUndefined();

    onRejection("string failure");
    const strEvent = provider.sendError.mock.calls[1][0] as DuckBugErrorEvent;
    expect(strEvent.message).toBe("string failure");
    expect(strEvent.extra).toBeUndefined();

    onException(new Error("fatal crash"));
    const excEvent = provider.sendError.mock.calls[2][0] as DuckBugErrorEvent;
    expect(excEvent.message).toBe("fatal crash");
    expect(excEvent.dTags).toEqual(["uncaughtException"]);
  });
});
