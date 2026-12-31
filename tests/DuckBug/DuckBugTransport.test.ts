import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { DuckBugConfig } from "../../src/DuckBug/DuckBugConfig";
import { DuckBugProvider } from "../../src/DuckBug/DuckBugProvider";
import {
  DEFAULT_TRANSPORT_TIMEOUT_MS,
  DuckBugService,
} from "../../src/DuckBug/DuckBugService";
import type { TransportFailureInfo } from "../../src/DuckBug/transportTypes";
import { logLevel } from "../../src/SDK/LogLevel";

const DSN = "https://api.test/ingest/p:k";
const LOGS_BATCH = "https://api.test/ingest/p:k/logs/batch";

describe("DuckBugService batch and retry", () => {
  let fetchMock: ReturnType<typeof mock>;

  beforeEach(() => {
    fetchMock = mock(() => Promise.resolve(new Response("", { status: 201 })));
  });

  it("posts JSON array to logs batch when maxBatchSize>1", async () => {
    const config: DuckBugConfig = {
      dsn: DSN,
      transport: {
        maxBatchSize: 2,
        maxRetries: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    };
    const svc = new DuckBugService(config);
    svc.sendLog({ time: 1, level: logLevel.INFO, message: "a" });
    svc.sendLog({ time: 2, level: logLevel.INFO, message: "b" });
    await svc.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(LOGS_BATCH);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toHaveLength(2);
  });

  it("reuses same eventId across retried single-log requests", async () => {
    let n = 0;
    fetchMock.mockImplementation(() => {
      n++;
      if (n === 1) {
        return Promise.resolve(new Response("", { status: 503 }));
      }
      return Promise.resolve(new Response("", { status: 201 }));
    });
    const config: DuckBugConfig = {
      dsn: DSN,
      transport: {
        maxBatchSize: 1,
        maxRetries: 2,
        retryDelayMs: 1,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    };
    const svc = new DuckBugService(config);
    const ev = {
      time: 1,
      level: logLevel.INFO,
      message: "x",
      eventId: "aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee",
    };
    svc.sendLog(ev);
    await svc.flush();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    const first = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const second = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(first.eventId).toBe(ev.eventId);
    expect(second.eventId).toBe(ev.eventId);
  });

  it("passes AbortSignal by default and exposes default timeout", async () => {
    expect(DEFAULT_TRANSPORT_TIMEOUT_MS).toBe(5000);
    const svc = new DuckBugService({
      dsn: DSN,
      transport: {
        maxRetries: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    });
    svc.sendLog({ time: 1, level: logLevel.INFO, message: "default-timeout" });
    await svc.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts and retries requests exceeding timeoutMs", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let failure: TransportFailureInfo | undefined;

    const hangingFetch = ((_url: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;

    const svc = new DuckBugService({
      dsn: DSN,
      transport: {
        maxRetries: 1,
        retryDelayMs: 1,
        timeoutMs: 15,
        fetchImpl: hangingFetch,
      },
      onTransportError: (info) => {
        failure = info;
      },
    });

    svc.sendLog({ time: 1, level: logLevel.INFO, message: "hang" });
    await svc.flush();

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(true);
    expect(failure?.attempts).toBe(2);
    expect(failure?.message).toContain("timed out after 15ms");
  });

  it("disables request timeout when timeoutMs is 0", async () => {
    const svc = new DuckBugService({
      dsn: DSN,
      transport: {
        maxRetries: 0,
        timeoutMs: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    });

    svc.sendLog({ time: 1, level: logLevel.INFO, message: "no-timeout" });
    await svc.flush();

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeUndefined();
  });

  it("rejects invalid timeoutMs values", () => {
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        () =>
          new DuckBugService({
            dsn: DSN,
            transport: { timeoutMs: invalid },
          }),
      ).toThrow(RangeError);
    }
  });

  it("forwards timeout options via DuckBugProvider.fromDSN", async () => {
    let failure: TransportFailureInfo | undefined;
    const hangingFetch = (() => {
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;

    const provider = DuckBugProvider.fromDSN(DSN, {
      transport: {
        maxRetries: 0,
        timeoutMs: 10,
        fetchImpl: hangingFetch,
      },
      onTransportError: (info) => {
        failure = info;
      },
    });

    provider.sendLog({ time: 1, level: logLevel.INFO, message: "from-dsn" });
    await provider.flush();

    expect(failure?.attempts).toBe(1);
    expect(failure?.message).toContain("timed out after 10ms");
  });

  it("serializes circular payloads in DuckBugService", async () => {
    const svc = new DuckBugService({
      dsn: DSN,
      transport: {
        maxRetries: 0,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    });
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;

    svc.sendLog({
      time: 1,
      level: logLevel.INFO,
      message: "circular-direct",
      context: circular as unknown as Record<string, never>,
    });
    await svc.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.context).toEqual({ a: 1, self: "[Circular]" });
  });

  it("emits transport failure with 0 attempts instead of posting invalid JSON when payload serializes to undefined", async () => {
    let failure: TransportFailureInfo | undefined;
    const svc = new DuckBugService({
      dsn: DSN,
      transport: {
        maxRetries: 2,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
      onTransportError: (info) => {
        failure = info;
      },
    });

    const unserializableEvent = {
      time: 1,
      level: logLevel.INFO,
      message: "bad-to-json",
      toJSON() {
        return undefined;
      },
    };

    svc.sendLog(unserializableEvent);
    await svc.flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(failure).toBeDefined();
    expect(failure?.attempts).toBe(0);
    expect(failure?.error).toBeInstanceOf(TypeError);
  });
});
