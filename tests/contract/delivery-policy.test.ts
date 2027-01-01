import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DuckBugService } from "../../src/DuckBug/DuckBugService";
import type { TransportFailureInfo } from "../../src/DuckBug/transportTypes";
import { logLevel } from "../../src/SDK/LogLevel";

/** The major.minor of the shared policy this SDK implements. */
const POLICY_VERSION = "1.0";

type Policy = {
  specVersion: string;
  transportFailure: { retry: boolean };
  rules: {
    match: { status?: number; statusAtLeast?: number; always?: boolean };
    retry: boolean;
  }[];
  cases: { status: number; retry: boolean }[];
};

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const policy = JSON.parse(
  readFileSync(join(root, "schemas/retry-policy.json"), "utf8"),
) as Policy;

function decide(status: number): boolean {
  const rule = policy.rules.find(
    ({ match }) =>
      match.always === true ||
      match.status === status ||
      (match.statusAtLeast !== undefined && status >= match.statusAtLeast),
  );
  if (!rule) {
    throw new Error(`no rule matches status ${status}`);
  }
  return rule.retry;
}

async function deliver(
  respond: (request: number) => Promise<Response>,
  messages = ["x"],
  maxBatchSize = 1,
) {
  const bodies: string[] = [];
  const failures: TransportFailureInfo[] = [];
  const svc = new DuckBugService({
    dsn: "https://api.test/ingest/p:k",
    transport: {
      maxBatchSize,
      maxRetries: 1,
      retryDelayMs: 1,
      fetchImpl: ((_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return respond(bodies.length);
      }) as unknown as typeof fetch,
    },
    onTransportError: (info) => failures.push(info),
  });
  const started = performance.now();
  for (const message of messages) {
    svc.sendLog({ time: 1, level: logLevel.INFO, message });
  }
  await svc.flush();
  return { bodies, failures, elapsedMs: performance.now() - started };
}

describe("shared retry policy", () => {
  it("is the version this SDK implements", () => {
    expect(policy.specVersion.startsWith(`${POLICY_VERSION}.`)).toBe(true);
    expect(policy.cases.length).toBeGreaterThan(0);
  });

  it("is answered the same way for every status", async () => {
    const pinned = new Map(policy.cases.map((c) => [c.status, c.retry]));
    for (let status = 200; status <= 599; status++) {
      const expected = decide(status);
      expect(pinned.get(status) ?? expected).toBe(expected);
      const { bodies } = await deliver(() =>
        Promise.resolve({
          status,
          headers: new Headers(),
          text: () => Promise.resolve(""),
        } as Response),
      );
      expect([status, bodies.length > 1]).toEqual([status, expected]);
    }
  });

  it("covers a request without a response", async () => {
    const { bodies } = await deliver(() => Promise.reject(new Error("dial")));
    expect(bodies.length > 1).toBe(policy.transportFailure.retry);
  });
});

describe("Retry-After", () => {
  const throttled = (value: string) => (request: number) =>
    Promise.resolve(
      request > 1
        ? new Response("", { status: 201 })
        : new Response("", { status: 429, headers: { "Retry-After": value } }),
    );

  it("is waited out when it is short", async () => {
    const { bodies, failures, elapsedMs } = await deliver(throttled("1"));
    expect(bodies).toHaveLength(2);
    expect(failures).toHaveLength(0);
    expect(elapsedMs).toBeGreaterThanOrEqual(990);
  });

  it("stops the retries at once when it is long", async () => {
    const inAnHour = new Date(Date.now() + 3_600_000).toUTCString();
    for (const value of ["3600", inAnHour]) {
      const { bodies, failures, elapsedMs } = await deliver(throttled(value));
      expect(bodies).toHaveLength(1);
      expect(failures[0]?.attempts).toBe(1);
      expect(elapsedMs).toBeLessThan(900);
    }
  });

  it("leaves the own backoff in force when it is unreadable", async () => {
    for (const value of ["soon", "-1", ""]) {
      const { bodies, elapsedMs } = await deliver(throttled(value));
      expect(bodies).toHaveLength(2);
      expect(elapsedMs).toBeLessThan(900);
    }
  });
});

describe("batch limits", () => {
  const accept = () => Promise.resolve(new Response("", { status: 201 }));

  it("splits a batch before 16 MiB", async () => {
    const big = "x".repeat(2_500_000);
    const { bodies } = await deliver(accept, [big, big, big], 100);
    expect(bodies.map((b) => JSON.parse(b).length)).toEqual([2, 1]);
  });

  it("sends an oversized event alone", async () => {
    const { bodies } = await deliver(
      accept,
      ["x".repeat(6_000_000), "small"],
      100,
    );
    expect(bodies.map((b) => JSON.parse(b).length)).toEqual([1, 1]);
  });
});
