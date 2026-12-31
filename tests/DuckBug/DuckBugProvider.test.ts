import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import type { DuckBugConfig } from "../../src/DuckBug/DuckBugConfig";
import { DuckBugProvider } from "../../src/DuckBug/DuckBugProvider";
import { logLevel } from "../../src/SDK/LogLevel";

describe("DuckBugProvider", () => {
  let provider: DuckBugProvider;
  let config: DuckBugConfig;
  let mockService: {
    sendLog: ReturnType<typeof mock>;
    sendError: ReturnType<typeof mock>;
  };

  beforeEach(() => {
    config = {
      dsn: "https://api.duckbug.com/ingest/my-project:my-key",
    };

    mockService = {
      sendLog: mock(() => {}),
      sendError: mock(() => {}),
    };

    // Create provider and replace service with mock
    provider = new DuckBugProvider(config);
    provider.service = mockService as unknown as DuckBugProvider["service"];
  });

  describe("constructor", () => {
    it("should create a DuckBugService instance with the provided config", () => {
      expect(provider.service.sendLog).toBe(mockService.sendLog);
      expect(provider.service.sendError).toBe(mockService.sendError);
    });
  });

  describe("warn", () => {
    it("should send warn log with correct parameters", () => {
      const message = "Warning message";
      const context1 = "Context 1";
      const context2 = { key: "value" };

      spyOn(Date, "now").mockReturnValue(12345);

      provider.warn(message, context1, context2);

      expect(mockService.sendLog).toHaveBeenCalledTimes(1);
      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 12345,
          level: logLevel.WARN,
          message: "Warning message",
          context: { args: [context1, context2] },
        }),
      );
    });

    it("should handle single argument", () => {
      spyOn(Date, "now").mockReturnValue(12345);

      provider.warn("Single warning");

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 12345,
          level: logLevel.WARN,
          message: "Single warning",
        }),
      );
    });

    it("should handle no arguments", () => {
      spyOn(Date, "now").mockReturnValue(12345);

      provider.warn();

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 12345,
          level: logLevel.WARN,
          message: "undefined",
        }),
      );
    });
  });

  describe("error", () => {
    it("should send error log with correct parameters", () => {
      const message = "Error message";
      const context1 = "Error context";
      const context2 = { error: "details" };

      spyOn(Date, "now").mockReturnValue(54321);

      provider.error(message, context1, context2);

      expect(mockService.sendLog).toHaveBeenCalledTimes(1);
      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "Error message",
          context: { args: [context1, context2] },
        }),
      );
    });

    it("should move object first argument into structured context instead of JSON-stringifying message", () => {
      const errorObj = { type: "TypeError", message: "Cannot read property" };

      spyOn(Date, "now").mockReturnValue(54321);

      provider.error(errorObj);

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "[Object]",
          context: errorObj,
        }),
      );
    });

    it("should sanitize sensitive fields inside object arguments and never leak them in message", () => {
      spyOn(Date, "now").mockReturnValue(54321);

      const providerWithExtra = new DuckBugProvider({
        dsn: config.dsn,
        extraSensitiveKeys: ["custom_secret"],
      });
      providerWithExtra.service =
        mockService as unknown as DuckBugProvider["service"];

      providerWithExtra.error({
        password: "secret-password",
        token: "secret-token",
        custom_secret: "extra-secret",
        safe: "visible",
      });

      const sent = mockService.sendLog.mock.calls[0][0];
      expect(sent.message).toBe("[Object]");
      expect(sent.message).not.toContain("secret-password");
      expect(sent.message).not.toContain("secret-token");
      expect(sent.message).not.toContain("extra-secret");
      expect(sent.context).toEqual({
        password: "***",
        token: "***",
        custom_secret: "***",
        safe: "visible",
      });
    });

    it("should extract variadic console args into message and sanitized context", () => {
      spyOn(Date, "now").mockReturnValue(54321);

      provider.log("Login attempt", { password: "secret", user: "alice" });
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "Login attempt",
          context: { password: "***", user: "alice" },
        }),
      );

      provider.warn({ api_key: "key-123" }, "Rate limited");
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.WARN,
          message: "Rate limited",
          context: { api_key: "***" },
        }),
      );

      provider.error({ token: "tok-123" });
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "[Object]",
          context: { token: "***" },
        }),
      );

      provider.log(["a", "b"]);
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "[Array]",
          context: ["a", "b"],
        }),
      );

      provider.error([{ token: "tok-in-array" }]);
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "[Array]",
          context: [{ token: "***" }],
        }),
      );
    });

    it("should mask x-api-key, x-auth-token, and set-cookie headers before sending", () => {
      provider.sendLog({
        time: 54321,
        level: logLevel.INFO,
        message: "HTTP request",
        headers: {
          "x-api-key": "secret-api-key",
          "X-Auth-Token": "secret-auth-token",
          "Set-Cookie": "sid=secret-cookie",
          "content-type": "application/json",
        },
      });

      const sent = mockService.sendLog.mock.calls.at(-1)?.[0];
      expect(sent.headers).toEqual({
        "x-api-key": "***",
        "X-Auth-Token": "***",
        "Set-Cookie": "***",
        "content-type": "application/json",
      });
      const serialized = JSON.stringify(sent);
      expect(serialized).not.toContain("secret-api-key");
      expect(serialized).not.toContain("secret-auth-token");
      expect(serialized).not.toContain("secret-cookie");
    });

    it("should handle circular objects, null-prototype objects, and Error instances safely", () => {
      spyOn(Date, "now").mockReturnValue(54321);

      const circular: Record<string, unknown> = { a: 1 };
      circular.self = circular;
      provider.error(circular);

      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "[Object]",
          context: { a: 1, self: "[Circular]" },
        }),
      );

      const nullProto = Object.create(null);
      nullProto.password = "hidden";
      nullProto.ok = true;
      provider.error(nullProto);

      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "[Object]",
          context: { password: "***", ok: true },
        }),
      );

      provider.error(new Error("boom"));

      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "Error: boom",
        }),
      );
    });

    it("should never emit empty message when first argument is an empty string", () => {
      spyOn(Date, "now").mockReturnValue(54321);

      provider.log("");
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "[Empty]",
        }),
      );
      const emptyCall = mockService.sendLog.mock.calls.at(-1)?.[0];
      expect(emptyCall.context).toBeUndefined();

      provider.log("", "details");
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "details",
        }),
      );
      const detailsCall = mockService.sendLog.mock.calls.at(-1)?.[0];
      expect(detailsCall.context).toBeUndefined();

      provider.log("", "details", { a: 1 });
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "details",
          context: { a: 1 },
        }),
      );

      provider.log("", { a: 1, password: "secret" });
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.INFO,
          message: "[Empty]",
          context: { a: 1, password: "***" },
        }),
      );

      provider.error("", new Error("boom"), { code: 500 });
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          time: 54321,
          level: logLevel.ERROR,
          message: "Error: boom",
          context: { code: 500 },
        }),
      );
    });

    it("should not throw synchronously when logging objects or arrays with throwing getters", () => {
      spyOn(Date, "now").mockReturnValue(54321);

      const brokenObj = Object.create(null);
      brokenObj.safe = "ok";
      brokenObj.password = "secret";
      Object.defineProperty(brokenObj, "bad", {
        enumerable: true,
        get() {
          throw new Error("getter failed");
        },
      });

      expect(() => provider.error(brokenObj)).not.toThrow();
      expect(mockService.sendLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: "[Object]",
          context: {
            safe: "ok",
            password: "***",
            bad: "[Unserializable]",
          },
        }),
      );
    });
  });

  describe("log", () => {
    it("should send info log with correct parameters", () => {
      const message = "Info message";
      const context1 = "Info context";
      const context2 = { info: "data" };

      spyOn(Date, "now").mockReturnValue(67890);

      provider.log(message, context1, context2);

      expect(mockService.sendLog).toHaveBeenCalledTimes(1);
      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 67890,
          level: logLevel.INFO,
          message: "Info message",
          context: { args: [context1, context2] },
        }),
      );
    });

    it("should handle multiple string arguments", () => {
      spyOn(Date, "now").mockReturnValue(67890);

      provider.log("Message", "arg1", "arg2", "arg3");

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 67890,
          level: logLevel.INFO,
          message: "Message",
          context: { args: ["arg1", "arg2", "arg3"] },
        }),
      );
    });
  });

  describe("report", () => {
    it("should send report with correct parameters", () => {
      const tag = "CUSTOM_TAG";
      const payload = { userId: 123, action: "click" };

      spyOn(Date, "now").mockReturnValue(11111);

      provider.report(tag, logLevel.DEBUG, payload);

      expect(mockService.sendLog).toHaveBeenCalledTimes(1);
      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 11111,
          level: logLevel.DEBUG,
          message: tag,
          context: payload,
        }),
      );
    });

    it("should handle report without payload", () => {
      const tag = "NO_PAYLOAD_TAG";

      spyOn(Date, "now").mockReturnValue(22222);

      provider.report(tag, logLevel.FATAL);

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 22222,
          level: logLevel.FATAL,
          message: tag,
        }),
      );
      expect(
        (mockService.sendLog as ReturnType<typeof mock>).mock.calls[0][0]
          .context,
      ).toBeUndefined();
    });

    it("should work with all log levels", () => {
      const levels = [
        logLevel.DEBUG,
        logLevel.INFO,
        logLevel.WARN,
        logLevel.ERROR,
        logLevel.FATAL,
      ];

      spyOn(Date, "now").mockReturnValue(33333);

      levels.forEach((level, index) => {
        provider.report(`TAG_${index}`, level, { index });
      });

      expect(mockService.sendLog).toHaveBeenCalledTimes(levels.length);
      levels.forEach((level, index) => {
        expect(mockService.sendLog).toHaveBeenNthCalledWith(
          index + 1,
          expect.objectContaining({
            time: 33333,
            level,
            message: `TAG_${index}`,
            context: { index },
          }),
        );
      });
    });
  });

  describe("quack", () => {
    it("should send error with correct parameters", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      const tag = "QUACK_ERROR";
      const error = new Error("Something went wrong");
      error.stack = "Error: Something went wrong\n    at test.js:42:10";

      provider.quack(tag, error);

      expect(mockService.sendError).toHaveBeenCalledTimes(1);
      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs).toHaveProperty("time", 1234567890);
      expect(callArgs).toHaveProperty("message", "Something went wrong");
      expect(callArgs).toHaveProperty("dTags", [tag]);
      expect(callArgs).toHaveProperty("stacktrace");
      expect(callArgs.stacktrace).toHaveProperty("raw", error.stack);
      expect(callArgs.stacktrace).toHaveProperty("frames");
      expect(callArgs).toHaveProperty("file", "test.js");
      expect(callArgs).toHaveProperty("line", 42);
      expect(callArgs.exception).toEqual({
        type: "Error",
        message: "Something went wrong",
      });
      expect(callArgs).toHaveProperty("handled", true);
      expect(callArgs).toHaveProperty("mechanism", "manual");
      expect(callArgs).toHaveProperty("platform", "node");
    });

    it("should forward explicit handled and mechanism options", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      provider.quack("CRASH", new Error("Fatal crash"), {
        handled: false,
        mechanism: "uncaughtException",
      });

      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs).toHaveProperty("handled", false);
      expect(callArgs).toHaveProperty("mechanism", "uncaughtException");
      expect(callArgs).toHaveProperty("platform", "node");
    });

    it("should forward and sanitize context and extra options alongside handled and mechanism", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      provider.quack("CRASH", new Error("Fatal crash"), {
        handled: false,
        mechanism: "unhandledRejection",
        context: { feature: "billing", api_key: "secret-key" },
        extra: { password: "secret-password", code: 503 },
      });

      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs).toHaveProperty("handled", false);
      expect(callArgs).toHaveProperty("mechanism", "unhandledRejection");
      expect(callArgs.context).toEqual({ feature: "billing", api_key: "***" });
      expect(callArgs.extra).toEqual({ password: "***", code: 503 });
    });

    it("should handle error without stack trace", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      const tag = "NO_STACK_ERROR";
      const error = new Error("Error without stack");
      error.stack = undefined;

      provider.quack(tag, error);

      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs).toHaveProperty("time", 1234567890);
      expect(callArgs).toHaveProperty("message", "Error without stack");
      expect(callArgs).toHaveProperty("dTags", [tag]);
      expect(callArgs).toHaveProperty("stacktrace");
      expect(callArgs.stacktrace).toEqual({ raw: "", frames: [] });
      expect(callArgs).toHaveProperty("file", "unknown");
      expect(callArgs).toHaveProperty("line", 0);
    });

    it("should handle custom error messages", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      const tag = "CUSTOM_ERROR";
      const error = new Error("Custom error message");
      error.stack = "Error: Custom error message\n    at main (index.js:100:5)";

      provider.quack(tag, error);

      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs).toHaveProperty("time", 1234567890);
      expect(callArgs).toHaveProperty("message", "Custom error message");
      expect(callArgs).toHaveProperty("dTags", [tag]);
      expect(callArgs).toHaveProperty("stacktrace");
      expect(callArgs.stacktrace).toHaveProperty("raw", error.stack);
      expect(callArgs).toHaveProperty("file");
      expect(callArgs).toHaveProperty("line");
    });

    it("should extract file and line from stack trace correctly", () => {
      spyOn(Date, "now").mockReturnValue(1234567890);

      const tag = "FILE_LINE_TEST";
      const error = new Error("Test error");
      error.stack =
        "Error: Test error\n    at Object.foo (src/utils.ts:25:10)\n    at main (index.js:10:5)";

      provider.quack(tag, error);

      const callArgs = mockService.sendError.mock.calls[0][0];
      expect(callArgs.file).toBe("src/utils.ts");
      expect(callArgs.line).toBe(25);
      expect(callArgs.stacktrace.frames.length).toBeGreaterThan(0);
    });
  });

  describe("convertArgsToString (private method behavior)", () => {
    it("should convert mixed arguments correctly through public methods", () => {
      spyOn(Date, "now").mockReturnValue(99999);

      provider.log("String", 123, true, null, undefined, { obj: "value" }, [
        "array",
        "item",
      ]);

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: 99999,
          level: logLevel.INFO,
          message: "String",
          context: {
            args: [123, true, null, null, { obj: "value" }, ["array", "item"]],
          },
        }),
      );
    });
  });

  describe("getTimeStamp (private method behavior)", () => {
    it("should use current timestamp", () => {
      const mockTime = 1640995200000; // Fixed timestamp
      spyOn(Date, "now").mockReturnValue(mockTime);

      provider.log("Test timestamp");

      expect(mockService.sendLog).toHaveBeenCalledWith(
        expect.objectContaining({
          time: mockTime,
        }),
      );
    });

    it("should get fresh timestamp for each call", () => {
      const times = [1000, 2000, 3000];
      const mockNow = spyOn(Date, "now");

      times.forEach((time, index) => {
        mockNow.mockReturnValueOnce(time);
        provider.log(`Message ${index}`);
      });

      times.forEach((time, index) => {
        expect(mockService.sendLog).toHaveBeenNthCalledWith(
          index + 1,
          expect.objectContaining({
            time,
          }),
        );
      });
    });
  });

  describe("integration", () => {
    it("should handle multiple method calls", () => {
      spyOn(Date, "now").mockReturnValue(88888);

      provider.log("Log message");
      provider.warn("Warning message");
      provider.error("Error message");
      provider.report("REPORT_TAG", logLevel.DEBUG, { data: "test" });
      provider.quack("QUACK_TAG", new Error("Quack error"));

      expect(mockService.sendLog).toHaveBeenCalledTimes(4);
      expect(mockService.sendError).toHaveBeenCalledTimes(1);
    });
  });
});
