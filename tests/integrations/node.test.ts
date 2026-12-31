import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { registerNodeGlobalErrorHandlers } from "../../src/integrations/node";
import type { Provider } from "../../src/SDK";
import { DuckSDK } from "../../src/SDK/DuckSDK";

function createMockProvider(): Provider & { flush: ReturnType<typeof mock> } {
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
  let provider: Provider & { flush: ReturnType<typeof mock> };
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
        message: '{"code":500}',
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
});
