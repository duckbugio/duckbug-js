import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  Duck,
  DuckBugProvider,
  type DuckBugTransactionEvent,
  type DuckSDKOptions,
  type Provider,
  type TransportFailureInfo,
} from "../../src";

const SILENT = { logReports: { log: false, warn: false, error: false } };
const DSN = "https://duckbug.test/api/ingest/project:key";

const ajv = new Ajv2020({ strict: true, allowUnionTypes: true });
addFormats(ajv);
const validate = ajv.compile(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../schemas/transaction-event.schema.json"),
      "utf8",
    ),
  ),
);

function consoleOnly(): Provider {
  return {
    sendLog() {},
    sendError() {},
    log() {},
    warn() {},
    error() {},
  };
}

function setup(options?: DuckSDKOptions) {
  const sent: DuckBugTransactionEvent[] = [];
  const duck = new Duck(
    [
      consoleOnly(),
      { ...consoleOnly(), sendTransaction: (event) => void sent.push(event) },
    ],
    SILENT,
    options,
  );
  return { duck, sent };
}

const realNow = Date.now;
function setNow(ms: number) {
  Date.now = () => ms;
}

afterEach(() => {
  Date.now = realNow;
});

describe("transactions", () => {
  it("sends the measured operation with its steps", () => {
    const { duck, sent } = setup();
    setNow(1_000);
    const transaction = duck.startTransaction("POST /checkout", "http.server");
    setNow(1_010);
    const charge = transaction.startChild("http.client", "POST charge");
    setNow(1_040);
    charge.setData({ provider: "stripe" }).finish("ok");
    const open = transaction.startChild("db.query");
    transaction.addMeasurement("items", 3).addMeasurement("size", 7, "byte");
    transaction.setContext({ cart: "web" });
    setNow(1_100);
    transaction.finish("ok");
    setNow(9_000);
    duck.captureTransaction(transaction);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      transaction: "POST /checkout",
      op: "http.server",
      status: "ok",
      startTime: 1_000,
      endTime: 1_100,
      duration: 100,
      platform: "node",
      context: { cart: "web" },
      measurements: { items: { value: 3 }, size: { value: 7, unit: "byte" } },
      spans: [
        {
          spanId: charge.spanId,
          parentSpanId: transaction.spanId,
          traceId: transaction.traceId,
          description: "POST charge",
          status: "ok",
          duration: 30,
          data: { provider: "stripe" },
        },
        { spanId: open.spanId, endTime: 1_100, duration: 60 },
      ],
    });
    expect(transaction.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(transaction.spanId).toMatch(/^[0-9a-f]{16}$/);
    validate(sent[0]);
    expect(validate.errors).toBeNull();
  });

  it("finishes an open transaction and never ends before the start", () => {
    const { duck, sent } = setup();
    setNow(5_000);
    const transaction = duck.startTransaction(" ");
    setNow(4_000);
    duck.captureTransaction(transaction);
    expect(sent[0]).toMatchObject({
      transaction: "transaction",
      op: "custom",
      endTime: 5_000,
      duration: 0,
    });
  });

  it("keeps the first finish", () => {
    const { duck } = setup();
    const transaction = duck.startTransaction("job").finish("error");
    expect(transaction.finish("ok").status).toBe("error");
  });

  it("adds only the scope fields that the schema accepts", () => {
    const { duck, sent } = setup();
    duck.setScope({
      release: "1.2.3",
      service: "shop",
      traceId: "trace-from-scope",
      headers: { authorization: "secret" },
      dTags: ["web"],
      context: { from: "scope" },
    });
    duck.captureTransaction(duck.startTransaction("job"));
    expect(sent[0]).toMatchObject({
      release: "1.2.3",
      service: "shop",
      traceId: "trace-from-scope",
    });
    validate(sent[0]);
    expect(validate.errors).toBeNull();
    expect(sent[0]?.context).toBeUndefined();
  });

  it("continues a trace from another service", () => {
    const { duck, sent } = setup();
    duck.setScope({ traceId: "scope" });
    duck.captureTransaction(
      duck.startTransaction("job", "queue", {
        traceId: "remote",
        parentSpanId: "caller",
      }),
    );
    expect(sent[0]).toMatchObject({
      traceId: "remote",
      parentSpanId: "caller",
    });
  });

  it("masks sensitive keys in context and steps", () => {
    const { duck, sent } = setup({ extraSensitiveKeys: ["pin"] });
    const transaction = duck.startTransaction("job");
    transaction.setContext({ password: "p" });
    transaction.startChild("call").setData({ pin: "1234" });
    duck.captureTransaction(transaction);
    expect(sent[0]).toMatchObject({
      context: { password: "***" },
      spans: [{ data: { pin: "***" } }],
    });
  });

  it("lets beforeSendTransaction change or drop one, and keeps it from beforeSend", () => {
    const seen: string[] = [];
    const { duck, sent } = setup({
      beforeSend: ({ kind }) => {
        seen.push(kind);
        return undefined;
      },
      beforeSendTransaction: (event) =>
        event.transaction === "drop" ? null : { ...event, service: "changed" },
    });
    duck.captureTransaction(duck.startTransaction("drop"));
    duck.captureTransaction(duck.startTransaction("keep"));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.service).toBe("changed");
    expect(seen).toEqual([]);
  });
});

describe("transaction transport", () => {
  function provider(statuses: number[]) {
    const calls: { url: string; body: DuckBugTransactionEvent }[] = [];
    const failures: TransportFailureInfo[] = [];
    const instance = new DuckBugProvider({
      dsn: DSN,
      transport: {
        maxBatchSize: 50,
        retryDelayMs: 0,
        fetchImpl: (async (url: string, init: RequestInit) => {
          calls.push({ url, body: JSON.parse(String(init.body)) });
          return new Response("", { status: statuses.shift() ?? 201 });
        }) as unknown as typeof fetch,
      },
      onTransportError: (info) => failures.push(info),
    });
    return { instance, calls, failures };
  }

  it("posts one by one to the transactions route, also with batching on", async () => {
    const { instance, calls } = provider([]);
    const duck = new Duck([instance], SILENT);
    duck.captureTransaction(duck.startTransaction("first"));
    duck.captureTransaction(duck.startTransaction("second"));
    await duck.flush();
    expect(calls.map((c) => c.url)).toEqual([
      "https://duckbug.test/api/ingest/project:key/transactions",
      "https://duckbug.test/api/ingest/project:key/transactions",
    ]);
    expect(calls.map((c) => c.body.transaction)).toEqual(["first", "second"]);
  });

  it("retries with the same event id and reports a refused one", async () => {
    const { instance, calls, failures } = provider([503, 201, 400, 201]);
    const duck = new Duck([instance], SILENT);
    for (const name of ["retried", "refused", "next"]) {
      duck.captureTransaction(duck.startTransaction(name));
    }
    await duck.flush();
    expect(calls.map((c) => c.body.transaction)).toEqual([
      "retried",
      "retried",
      "refused",
      "next",
    ]);
    expect(calls[0]?.body.eventId).toBe(calls[1]?.body.eventId as string);
    expect(failures).toMatchObject([
      { kind: "transaction", itemCount: 1, attempts: 1 },
    ]);
  });

  it("masks a transaction sent directly through the provider", async () => {
    const { instance, calls } = provider([]);
    instance.sendTransaction({
      traceId: "t",
      spanId: "s",
      transaction: "job",
      op: "custom",
      startTime: 1,
      endTime: 2,
      duration: 1,
      context: { token: "secret" },
    });
    await instance.flush();
    expect(calls[0]?.body).toMatchObject({
      context: { token: "***" },
      sdk: { name: "@duckbug/js" },
    });
  });
});
