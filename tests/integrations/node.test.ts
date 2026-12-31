import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import type { DuckBugErrorEvent } from "../../src/contract";
import { registerNodeGlobalErrorHandlers } from "../../src/integrations/node";
import type { Provider } from "../../src/SDK";
import { DuckSDK } from "../../src/SDK/DuckSDK";

function createMockProvider(): Provider & {
  sendError: ReturnType<typeof mock>;
  flush: ReturnType<typeof mock>;
} {
  return {
    sendLog: mock(),
    sendError: mock(),
    log: mock(),
    warn: mock(),
    error: mock(),
    flush: mock(() => Promise.resolve()),
  };
}

describe("registerNodeGlobalErrorHandlers", () => {
  let provider: Provider & {
    sendError: ReturnType<typeof mock>;
    flush: ReturnType<typeof mock>;
  };
  let duck: DuckSDK;
  let onSpy: { mockRestore: () => void };
  let offSpy: { mockRestore: () => void };
  const listeners = new Map<string, (...args: unknown[]) => void>();

  beforeEach(() => {
    provider = createMockProvider();
    duck = new DuckSDK([provider]);
    listeners.clear();

    onSpy = spyOn(process, "on").mockImplementation(((
      event: string | symbol,
      listener: (...args: unknown[]) => void,
    ) => {
      listeners.set(String(event), listener);
      return process;
    }) as unknown as typeof process.on);

    offSpy = spyOn(process, "off").mockImplementation(((
      event: string | symbol,
      listener: (...args: unknown[]) => void,
    ) => {
      if (listeners.get(String(event)) === listener) {
        listeners.delete(String(event));
      }
      return process;
    }) as unknown as typeof process.off);
  });

  afterEach(() => {
    onSpy.mockRestore();
    offSpy.mockRestore();
  });

  it("reports unhandledRejection with handled=false and mechanism=unhandledRejection", () => {
    const unregister = registerNodeGlobalErrorHandlers({ duck });
    const onRejection = listeners.get("unhandledRejection");
    expect(onRejection).toBeDefined();

    onRejection?.(new Error("rejected promise"));

    expect(provider.sendError).toHaveBeenCalledTimes(1);
    expect(provider.sendError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "rejected promise",
        dTags: ["unhandledRejection"],
        handled: false,
        mechanism: "unhandledRejection",
        platform: "node",
      }),
      { skipPrivacyPipeline: true },
    );
    expect(provider.flush).toHaveBeenCalledTimes(1);

    unregister();
    expect(listeners.has("unhandledRejection")).toBe(false);
    expect(listeners.has("uncaughtException")).toBe(false);
  });

  it("reports uncaughtException with handled=false and mechanism=uncaughtException", () => {
    const unregister = registerNodeGlobalErrorHandlers({ duck });
    const onException = listeners.get("uncaughtException");
    expect(onException).toBeDefined();

    onException?.(new Error("fatal boom"));

    expect(provider.sendError).toHaveBeenCalledTimes(1);
    expect(provider.sendError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "fatal boom",
        dTags: ["uncaughtException"],
        handled: false,
        mechanism: "uncaughtException",
        platform: "node",
      }),
      { skipPrivacyPipeline: true },
    );
    expect(provider.flush).toHaveBeenCalledTimes(1);

    unregister();
  });

  it("keeps distinct crash mechanisms even when custom tags are configured", () => {
    const unregister = registerNodeGlobalErrorHandlers({
      duck,
      rejectionTag: "custom_rej",
      exceptionTag: "custom_exc",
    });

    listeners.get("unhandledRejection")?.(new Error("rej"));
    listeners.get("uncaughtException")?.(new Error("exc"));

    expect(provider.sendError).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        dTags: ["custom_rej"],
        handled: false,
        mechanism: "unhandledRejection",
      }),
      { skipPrivacyPipeline: true },
    );
    expect(provider.sendError).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        dTags: ["custom_exc"],
        handled: false,
        mechanism: "uncaughtException",
      }),
      { skipPrivacyPipeline: true },
    );

    unregister();
  });

  it("wraps non-Error rejection reasons and preserves handled=false", () => {
    const unregister = registerNodeGlobalErrorHandlers({ duck });

    listeners.get("unhandledRejection")?.("plain string reason");
    listeners.get("unhandledRejection")?.({ code: 500 });

    expect(provider.sendError).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        message: "plain string reason",
        handled: false,
        mechanism: "unhandledRejection",
      }),
      { skipPrivacyPipeline: true },
    );
    expect(provider.sendError).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        message: "[object Object]",
        extra: { code: 500 },
        handled: false,
        mechanism: "unhandledRejection",
      }),
      { skipPrivacyPipeline: true },
    );

    unregister();
  });

  it("respects platform from setScope on global crash events", () => {
    duck.setScope({ platform: "bun" });
    const unregister = registerNodeGlobalErrorHandlers({ duck });

    listeners.get("uncaughtException")?.(new Error("bun crash"));

    expect(provider.sendError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "bun crash",
        platform: "bun",
        handled: false,
        mechanism: "uncaughtException",
      }),
      { skipPrivacyPipeline: true },
    );

    unregister();
  });

  it("sanitizes sensitive fields in object rejection reasons and never leaks them into message/exception/stacktrace", () => {
    const customProvider = createMockProvider();
    const sdk = new DuckSDK([customProvider], undefined, {
      extraSensitiveKeys: ["custom_secret"],
    });
    const unregister = registerNodeGlobalErrorHandlers({ duck: sdk });
    const onRejection = listeners.get("unhandledRejection");
    expect(onRejection).toBeDefined();

    onRejection?.({
      authorization: "Bearer super-secret-token",
      password: "plain-text-password",
      custom_secret: "extra-secret-value",
      code: 503,
      detail: "upstream failed",
    });

    expect(customProvider.sendError).toHaveBeenCalledTimes(1);
    const sent = customProvider.sendError.mock.calls[0][0] as DuckBugErrorEvent;

    expect(sent.dTags).toEqual(["unhandledRejection"]);
    expect(sent.message).toBe("[object Object]");
    expect(sent.handled).toBe(false);
    expect(sent.mechanism).toBe("unhandledRejection");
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
    const unregister = registerNodeGlobalErrorHandlers({ duck });
    const onRejection = listeners.get("unhandledRejection");
    expect(onRejection).toBeDefined();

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

    expect(() => onRejection?.(reason)).not.toThrow();
    expect(provider.sendError).toHaveBeenCalledTimes(1);
    const sent = provider.sendError.mock.calls[0][0] as DuckBugErrorEvent;

    expect(sent.message).toBe("[object Object]");
    expect(sent.handled).toBe(false);
    expect(sent.mechanism).toBe("unhandledRejection");
    expect(sent.extra).toEqual({
      password: "***",
      ok: true,
      self: "[Circular]",
      broken: "[Unserializable]",
    });
    expect(JSON.stringify(sent)).not.toContain("hidden");

    unregister();
  });

  it("passes Error instances and primitive rejection reasons cleanly", () => {
    const unregister = registerNodeGlobalErrorHandlers({ duck });
    const onRejection = listeners.get("unhandledRejection");
    const onException = listeners.get("uncaughtException");

    onRejection?.(new TypeError("boom"));
    const errEvent = provider.sendError.mock.calls[0][0] as DuckBugErrorEvent;
    expect(errEvent.message).toBe("boom");
    expect(errEvent.dTags).toEqual(["unhandledRejection"]);
    expect(errEvent.handled).toBe(false);
    expect(errEvent.mechanism).toBe("unhandledRejection");
    expect(errEvent.extra).toBeUndefined();

    onRejection?.("string failure");
    const strEvent = provider.sendError.mock.calls[1][0] as DuckBugErrorEvent;
    expect(strEvent.message).toBe("string failure");
    expect(strEvent.handled).toBe(false);
    expect(strEvent.mechanism).toBe("unhandledRejection");
    expect(strEvent.extra).toBeUndefined();

    onException?.(new Error("fatal crash"));
    const excEvent = provider.sendError.mock.calls[2][0] as DuckBugErrorEvent;
    expect(excEvent.message).toBe("fatal crash");
    expect(excEvent.dTags).toEqual(["uncaughtException"]);
    expect(excEvent.handled).toBe(false);
    expect(excEvent.mechanism).toBe("uncaughtException");

    unregister();
  });
});
