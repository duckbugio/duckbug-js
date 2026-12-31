import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { LogProviderConfig, Provider } from "../../src/SDK";
import { Duck, DuckSDK } from "../../src/SDK/DuckSDK";
import { logLevel } from "../../src/SDK/LogLevel";

function createMockProvider(): Provider {
  return {
    sendLog: mock(),
    sendError: mock(),
    log: mock(),
    warn: mock(),
    error: mock(),
  };
}

/** Second argument passed by DuckSDK after core finalize pipeline. */
const SDK_SKIP_PIPELINE = { skipPrivacyPipeline: true as const };

describe("DuckSDK", () => {
  let mockProvider1: Provider;
  let mockProvider2: Provider;
  let providers: Provider[];
  let sdk: DuckSDK;
  let logProviderConfig: LogProviderConfig;

  type DuckSDKInternals = {
    providers: Provider[];
  };

  beforeEach(() => {
    mockProvider1 = createMockProvider();
    mockProvider2 = createMockProvider();
    providers = [mockProvider1, mockProvider2];

    logProviderConfig = {
      logReports: {
        log: true,
        warn: true,
        error: true,
      },
    };
  });

  describe("constructor", () => {
    it("should initialize with providers", () => {
      sdk = new DuckSDK(providers);

      const sdkInternal = sdk as unknown as DuckSDKInternals;
      expect(sdkInternal.providers).toBe(providers);
    });

    it("should initialize with providers and logProviderConfig", () => {
      sdk = new DuckSDK(providers, logProviderConfig);

      const sdkInternal = sdk as unknown as DuckSDKInternals;
      expect(sdkInternal.providers).toBe(providers);
    });

    it("should store providers internally", () => {
      sdk = new DuckSDK(providers);

      const sdkInternal = sdk as unknown as DuckSDKInternals;
      expect(sdkInternal.providers).toBe(providers);
    });
  });

  describe("log", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendLog on all providers with DEBUG level", () => {
      const tag = "LOG_TAG";
      const payload = { data: "test" };

      sdk.log(tag, payload);

      expect(mockProvider1.sendLog).toHaveBeenCalledTimes(1);
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          level: logLevel.DEBUG,
          message: tag,
          context: payload,
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider2.sendLog).toHaveBeenCalledTimes(1);
    });

    it("should work without payload", () => {
      const tag = "LOG_TAG_NO_PAYLOAD";

      sdk.log(tag);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: tag,
          level: logLevel.DEBUG,
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(
        (mockProvider1.sendLog as ReturnType<typeof mock>).mock.calls[0][0]
          .context,
      ).toBeUndefined();
    });
  });

  describe("error", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendLog on all providers with ERROR level", () => {
      const tag = "ERROR_TAG";
      const payload = { error: "details" };

      sdk.error(tag, payload);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          level: logLevel.ERROR,
          message: tag,
          context: payload,
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should work without payload", () => {
      const tag = "ERROR_TAG_NO_PAYLOAD";

      sdk.error(tag);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: tag,
          level: logLevel.ERROR,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("debug", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendLog on all providers with DEBUG level", () => {
      const tag = "DEBUG_TAG";
      const payload = { debug: "info" };

      sdk.debug(tag, payload);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          level: logLevel.DEBUG,
          message: tag,
          context: payload,
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should work without payload", () => {
      const tag = "DEBUG_TAG_NO_PAYLOAD";

      sdk.debug(tag);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: tag,
          level: logLevel.DEBUG,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("warn", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendLog on all providers with WARN level", () => {
      const tag = "WARN_TAG";
      const payload = { warning: "message" };

      sdk.warn(tag, payload);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          level: logLevel.WARN,
          message: tag,
          context: payload,
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should work without payload", () => {
      const tag = "WARN_TAG_NO_PAYLOAD";

      sdk.warn(tag);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: tag,
          level: logLevel.WARN,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("fatal", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendLog on all providers with FATAL level", () => {
      const tag = "FATAL_TAG";
      const payload = { fatal: "error" };

      sdk.fatal(tag, payload);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          level: logLevel.FATAL,
          message: tag,
          context: payload,
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should work without payload", () => {
      const tag = "FATAL_TAG_NO_PAYLOAD";

      sdk.fatal(tag);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: tag,
          level: logLevel.FATAL,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("_duck log payload", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("maps dTags to top level and domain fields to context (ingest curl shape)", () => {
      const spy = spyOn(Date, "now").mockReturnValue(1_704_067_200_000);

      sdk.warn("DUCKBUG_DTAGS_SMOKE_TEST", {
        source: "initDuckBugDeviceContext",
        platform: "ios",
        _duck: { dTags: ["smoke-test", "dtags"] },
      });

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 1_704_067_200_000,
          level: logLevel.WARN,
          message: "DUCKBUG_DTAGS_SMOKE_TEST",
          dTags: ["smoke-test", "dtags"],
          context: {
            source: "initDuckBugDeviceContext",
            platform: "ios",
          },
        }),
        SDK_SKIP_PIPELINE,
      );
      const body = (mockProvider1.sendLog as ReturnType<typeof mock>).mock
        .calls[0][0] as { context?: Record<string, unknown> };
      expect(body.context?._duck).toBeUndefined();
      spy.mockRestore();
    });

    it("uses _duck.scope.context when payload has no other keys", () => {
      sdk.warn("ONLY_SCOPE_CTX", {
        _duck: {
          scope: {
            context: { a: 1 },
            release: "1.0.0",
          },
        },
      });
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "ONLY_SCOPE_CTX",
          context: { a: 1 },
          release: "1.0.0",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("prefers root payload over _duck.scope.context for context", () => {
      sdk.warn("ROOT_WINS", {
        b: 2,
        _duck: {
          scope: {
            context: { a: 1 },
          },
        },
      });
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          context: { b: 2 },
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("applies _duck.scope.platform over default node", () => {
      sdk.warn("PLATFORM", {
        _duck: { scope: { platform: "ios" } },
      });
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: "ios",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("uses dTags from _duck.scope when _duck.dTags omitted", () => {
      sdk.warn("TAG", {
        _duck: { scope: { dTags: ["from-scope"] } },
      });
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          dTags: ["from-scope"],
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("_duck.dTags overrides scope.dTags", () => {
      sdk.warn("TAG", {
        _duck: {
          dTags: ["reserved"],
          scope: { dTags: ["ignored"] },
        },
      });
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          dTags: ["reserved"],
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("treats null payload as context null (typeof null is object)", () => {
      // @ts-expect-error intentional loose call
      sdk.log("NULL_CTX", null);
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "NULL_CTX",
          context: null,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("quack", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should call sendError on all providers with built event", () => {
      const tag = "QUACK_TAG";
      const error = new Error("Test error");

      sdk.quack(tag, error);

      expect(mockProvider1.sendError).toHaveBeenCalledTimes(1);
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Test error",
          dTags: [tag],
          handled: true,
          mechanism: "manual",
          platform: "node",
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider2.sendError).toHaveBeenCalledTimes(1);
    });

    it("should work with different error types", () => {
      const tag = "ERROR_TAG";
      const error = new TypeError("Type error test");

      sdk.quack(tag, error);

      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Type error test",
          dTags: [tag],
          handled: true,
          mechanism: "manual",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should allow overriding handled and mechanism via options", () => {
      const error = new Error("Unhandled crash");

      sdk.quack("crash", error, {
        handled: false,
        mechanism: "uncaughtException",
      });

      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Unhandled crash",
          dTags: ["crash"],
          handled: false,
          mechanism: "uncaughtException",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should support context and extra together with handled and mechanism", () => {
      const error = new Error("Combined options error");

      sdk.quack("combined", error, {
        handled: false,
        mechanism: "unhandledRejection",
        context: { route: "/checkout", token: "secret-token" },
        extra: { attempt: 2, password: "secret-password" },
      });

      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Combined options error",
          dTags: ["combined"],
          handled: false,
          mechanism: "unhandledRejection",
          context: { route: "/checkout", token: "***" },
          extra: { attempt: 2, password: "***" },
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("setScope platform resolution", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("defaults platform to node on logs and errors when unset", () => {
      sdk.log("LOG_DEFAULT");
      sdk.quack("ERR_DEFAULT", new Error("boom"));

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({ platform: "node" }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({ platform: "node" }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("applies setScope platform to logs and errors", () => {
      sdk.setScope({ platform: "browser" });

      sdk.log("BROWSER_LOG");
      sdk.warn("BROWSER_WARN");
      sdk.error("BROWSER_ERR_LOG");
      sdk.quack("BROWSER_ERR", new Error("browser boom"));

      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          message: "BROWSER_LOG",
          platform: "browser",
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          message: "BROWSER_WARN",
          platform: "browser",
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          message: "BROWSER_ERR_LOG",
          platform: "browser",
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "browser boom",
          platform: "browser",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("applies mobile platform from setScope on Duck.captureException", () => {
      const duck = new Duck(providers);
      duck.setScope({ platform: "ios" });

      duck.captureException(new Error("ios crash"));

      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "ios crash",
          platform: "ios",
          handled: true,
          mechanism: "manual",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("prefers per-event _duck.scope.platform over setScope platform", () => {
      sdk.setScope({ platform: "browser" });

      sdk.warn("OVERRIDE_PLATFORM", {
        _duck: { scope: { platform: "ios" } },
      });

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({ platform: "ios" }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("preserves setScope platform when _duck.scope omits or blanks platform", () => {
      sdk.setScope({ platform: "android" });

      sdk.warn("OTHER_SCOPE_FIELD", {
        _duck: { scope: { release: "2.0.0" } },
      });
      sdk.warn("UNDEFINED_PLATFORM", {
        _duck: { scope: { platform: undefined } },
      });
      sdk.warn("EMPTY_PLATFORM", {
        _duck: { scope: { platform: "" } },
      });

      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ platform: "android", release: "2.0.0" }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ platform: "android" }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ platform: "android" }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("falls back to node when setScope clears platform", () => {
      sdk.setScope({ platform: "browser" });
      sdk.setScope({ platform: undefined });

      sdk.log("CLEARED_PLATFORM");
      sdk.quack("CLEARED_ERR", new Error("cleared"));

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({ platform: "node" }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({ platform: "node" }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("passes resolved platform to beforeSend", () => {
      let seenPlatform: string | undefined;
      sdk = new DuckSDK(providers, undefined, {
        beforeSend: (arg) => {
          seenPlatform = arg.event.platform;
          return arg.event;
        },
      });
      sdk.setScope({ platform: "browser" });

      sdk.log("BEFORE_SEND_PLATFORM");

      expect(seenPlatform).toBe("browser");
    });
  });

  describe("emit to providers", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers);
    });

    it("should handle empty providers array", () => {
      const emptySDK = new DuckSDK([]);

      expect(() => emptySDK.log("TEST")).not.toThrow();
    });

    it("should handle single provider", () => {
      const singleProviderSDK = new DuckSDK([mockProvider1]);

      singleProviderSDK.warn("SINGLE_PROVIDER_TAG", { test: true });

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "SINGLE_PROVIDER_TAG",
          level: logLevel.WARN,
          context: { test: true },
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider2.sendLog).not.toHaveBeenCalled();
    });

    it("should handle provider with error", () => {
      (mockProvider1.sendLog as ReturnType<typeof mock>).mockImplementation(
        () => {},
      );

      expect(() => sdk.log("ERROR_TEST")).not.toThrow();
      expect(mockProvider2.sendLog).toHaveBeenCalledWith(
        expect.anything(),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("Duck.captureException", () => {
    it("delegates to quack with default tag", () => {
      const duck = new Duck(providers);
      const err = new Error("cap");
      duck.captureException(err);
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "cap",
          dTags: ["error"],
          handled: true,
          mechanism: "manual",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("passes custom tag to quack", () => {
      const duck = new Duck(providers);
      duck.captureException(new Error("x"), "my_tag");
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          dTags: ["my_tag"],
          handled: true,
          mechanism: "manual",
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("forwards handled and mechanism options to quack", () => {
      const duck = new Duck(providers);
      duck.captureException(new Error("x"), "global", {
        handled: false,
        mechanism: "window.onerror",
        context: { screen: "home" },
        extra: { retries: 1 },
      });
      expect(mockProvider1.sendError).toHaveBeenCalledWith(
        expect.objectContaining({
          dTags: ["global"],
          handled: false,
          mechanism: "window.onerror",
          context: { screen: "home" },
          extra: { retries: 1 },
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });

  describe("beforeSend", () => {
    it("drops event when hook returns null", () => {
      sdk = new DuckSDK(providers, undefined, {
        beforeSend: () => null,
      });
      sdk.log("dropped");
      expect(mockProvider1.sendLog).not.toHaveBeenCalled();
    });

    it("mutates log when hook returns new object", () => {
      sdk = new DuckSDK(providers, undefined, {
        beforeSend: (arg) =>
          arg.kind === "log" ? { ...arg.event, message: "patched" } : arg.event,
      });
      sdk.log("orig");
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: "patched" }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("waits for async beforeSend before flushing providers", async () => {
      const order: string[] = [];
      const flushableProvider: Provider & { flush: () => Promise<void> } = {
        sendLog: mock(() => {
          order.push("sendLog");
        }),
        sendError: mock(() => {
          order.push("sendError");
        }),
        log: mock(),
        warn: mock(),
        error: mock(),
        flush: mock(async () => {
          order.push("provider.flush");
        }),
      };

      sdk = new DuckSDK([flushableProvider], undefined, {
        beforeSend: async (arg) => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return arg.event;
        },
      });

      sdk.log("async-log");
      sdk.quack("async-err", new Error("boom"));

      expect(flushableProvider.sendLog).not.toHaveBeenCalled();
      expect(flushableProvider.sendError).not.toHaveBeenCalled();

      await sdk.flush();

      expect(flushableProvider.sendLog).toHaveBeenCalledTimes(1);
      expect(flushableProvider.sendError).toHaveBeenCalledTimes(1);
      expect(flushableProvider.flush).toHaveBeenCalledTimes(1);
      expect(order.slice(0, 2).sort()).toEqual(["sendError", "sendLog"]);
      expect(order[2]).toBe("provider.flush");
    });

    it("resolves flush when async beforeSend drops or rejects", async () => {
      let call = 0;
      sdk = new DuckSDK(providers, undefined, {
        beforeSend: async (arg) => {
          const currentCall = ++call;
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (currentCall === 1) {
            return null;
          }
          if (currentCall === 2) {
            throw new Error("beforeSend failed");
          }
          return arg.event;
        },
      });

      sdk.log("dropped");
      sdk.quack("rejected", new Error("ignored"));
      sdk.log("kept");

      await sdk.flush();

      expect(mockProvider1.sendLog).toHaveBeenCalledTimes(1);
      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({ message: "kept" }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendError).not.toHaveBeenCalled();
    });
  });

  describe("integration", () => {
    beforeEach(() => {
      sdk = new DuckSDK(providers, logProviderConfig);
    });

    it("should handle multiple method calls", () => {
      sdk.log("LOG_TAG", { log: true });
      sdk.debug("DEBUG_TAG", { debug: true });
      sdk.warn("WARN_TAG", { warn: true });
      sdk.error("ERROR_TAG", { error: true });
      sdk.fatal("FATAL_TAG", { fatal: true });

      expect(mockProvider1.sendLog).toHaveBeenCalledTimes(5);

      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          message: "LOG_TAG",
          level: logLevel.DEBUG,
          context: { log: true },
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          message: "DEBUG_TAG",
          level: logLevel.DEBUG,
          context: { debug: true },
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          message: "WARN_TAG",
          level: logLevel.WARN,
          context: { warn: true },
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        4,
        expect.objectContaining({
          message: "ERROR_TAG",
          level: logLevel.ERROR,
          context: { error: true },
        }),
        SDK_SKIP_PIPELINE,
      );
      expect(mockProvider1.sendLog).toHaveBeenNthCalledWith(
        5,
        expect.objectContaining({
          message: "FATAL_TAG",
          level: logLevel.FATAL,
          context: { fatal: true },
        }),
        SDK_SKIP_PIPELINE,
      );
    });

    it("should work with complex payload objects", () => {
      const complexPayload = {
        user: { id: 123, name: "John" },
        metadata: { timestamp: Date.now(), version: "1.0.0" },
        nested: {
          deep: {
            value: "test",
          },
        },
      };

      sdk.log("COMPLEX_TAG", complexPayload);

      expect(mockProvider1.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "COMPLEX_TAG",
          level: logLevel.DEBUG,
          context: complexPayload,
        }),
        SDK_SKIP_PIPELINE,
      );
    });
  });
});
