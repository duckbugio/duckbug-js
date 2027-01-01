import type {
  DuckBugErrorEvent,
  DuckBugLogEvent,
  DuckBugTransactionEvent,
} from "../contract";
import type { DuckBugConfig } from "./DuckBugConfig";
import { ensureEventId } from "./ensureEventId";
import {
  ingestErrorsBatchUrl,
  ingestErrorsUrl,
  ingestLogsBatchUrl,
  ingestLogsUrl,
  ingestTransactionsUrl,
  parseDuckBugIngestDsn,
} from "./parseDuckBugDsn";
import { safeJsonStringify } from "./safeJsonStringify";
import type { TransportFailureInfo } from "./transportTypes";

/** @deprecated Use {@link DuckBugErrorEvent} from the public contract types. */
export type ErrorRequest = DuckBugErrorEvent;

export const DEFAULT_TRANSPORT_TIMEOUT_MS = 5000;

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 200;
const MAX_BACKEND_BATCH = 1000;
/** Request body limit of the ingest API. A larger batch is refused as a whole. */
const MAX_BACKEND_BODY_BYTES = 16 * 1024 * 1024;
/** UTF-8 never needs more bytes per UTF-16 code unit, so this never undercounts. */
const MAX_BYTES_PER_CHAR = 3;
/** The longest `Retry-After` this transport waits out. */
const MAX_RETRY_AFTER_MS = 10_000;

const STATUS_REQUEST_TIMEOUT = 408;
const STATUS_TOO_MANY_REQUESTS = 429;
const STATUS_SERVER_ERROR_MIN = 500;
const STATUS_NOT_IMPLEMENTED = 501;

/**
 * Tells whether sending the very same request again can plausibly end
 * differently. This predicate is the shared one: duckbug-go and duckbug-php
 * answer exactly the same question the same way, and a change here has to land
 * in all three.
 *
 * The rule is "transient unless proven final": 408, 429 and every 5xx are worth
 * another attempt; 501 is the single carve-out; everything else is the final
 * answer. A request that never produced a response is handled by the caller
 * below, outside this function.
 *
 * It is written as a rule with one hole rather than as a list of retriable
 * codes on purpose. This SDK does not only talk to DuckBug's ingest - a DuckBug
 * installation sits behind whatever edge the customer runs, and that edge
 * invents statuses of its own. An allow list turns every code it has not been
 * taught about into a silently dropped event, which is the one failure an error
 * tracker must not have, and widening it means shipping a new SDK into every
 * consumer's dependency tree. Being wrong the other way costs at most
 * `maxRetries` extra requests with bounded backoff, and a retry of a request
 * that did arrive cannot create a second event: ingest deduplicates on the
 * event id with a Postgres primary key and ON CONFLICT DO NOTHING, with no
 * expiry, on the single and the batch route alike.
 *
 * That guarantee is only as strong as the id, and the id is optional to
 * ingest: a payload that arrives without an `eventId` gets a fresh one minted
 * per request, and a retry then stores the event twice. Nothing leaves this
 * class in that state - `sendLog` and `sendError` run `ensureEventId` on every
 * event they queue, which is what makes the guarantee hold for code driving
 * `DuckBugService` directly as well as for the `DuckBugProvider` path. The
 * server validates it as uuid4, so a non-UUID idempotency key is rejected with
 * 400 rather than honoured.
 *
 * 408 is retried because it is the edge timing out the request body (nginx
 * client_body_timeout and friends), never a verdict on the payload; RFC 9110
 * states outright that such a request may be repeated unchanged.
 *
 * 501 is the hole: it is DuckBug stating that the capability is not configured
 * in this installation, and only an operator can change that. The backend
 * reaches for 501 over 503 in exactly that case so clients stop retrying,
 * because 503 would promise that waiting helps. A 501 from an intermediary
 * means the same thing one layer out, so the answer is the same either way.
 *
 * Do not widen this carve-out to 503. On the ingest path a 503 is the edge
 * during a redeploy - the transient case this predicate exists for.
 *
 * Deliberate differences from the other two SDKs:
 *   - a request that never reached a response is a rejected `fetch` promise
 *     with no status at all, so it cannot be expressed here; the loop below
 *     retries it in its `catch`. duckbug-go sees the same case as an error from
 *     `http.Client.Do` and duckbug-php as a cURL errno.
 *   - 409 never reaches this function: `ingestResponseAccepted` folds it into
 *     success, because a duplicate `eventId` means the event is already stored.
 *     duckbug-go and duckbug-php surface 409 to the caller instead, and reach
 *     the same retry answer - no retry - by a different route.
 *
 * `Retry-After` changes the delay, never this decision: the loop below waits at
 * least that long, and stops at once when the wait is over
 * `MAX_RETRY_AFTER_MS`.
 */
function isRetriableHttpStatus(status: number): boolean {
  if (status === STATUS_NOT_IMPLEMENTED) {
    return false;
  }
  if (
    status === STATUS_REQUEST_TIMEOUT ||
    status === STATUS_TOO_MANY_REQUESTS
  ) {
    return true;
  }
  return status >= STATUS_SERVER_ERROR_MIN;
}

/** Reads whole seconds or an HTTP date. 0 leaves the transport's own backoff in force. */
function parseRetryAfterMs(raw: string | null | undefined): number {
  const value = raw?.trim();
  if (!value) {
    return 0;
  }
  if (/^\d+$/.test(value)) {
    return Number(value) * 1000;
  }
  const at = /[a-z]/i.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now());
}

function ingestResponseAccepted(status: number): boolean {
  return (status >= 200 && status < 300) || status === 409;
}

function resolveTimeoutMs(raw: number | undefined): number {
  if (raw === undefined) {
    return DEFAULT_TRANSPORT_TIMEOUT_MS;
  }
  if (!Number.isFinite(raw) || raw < 0) {
    throw new RangeError(
      "Invalid DuckBug transport timeoutMs: must be a non-negative finite number",
    );
  }
  return raw;
}

export class DuckBugService {
  private readonly logsUrl: string;
  private readonly errorsUrl: string;
  private readonly transactionsUrl: string;
  private readonly logsBatchUrl: string;
  private readonly errorsBatchUrl: string;
  private readonly maxBatchSize: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onTransportError?: DuckBugConfig["onTransportError"];

  private readonly logQueue: DuckBugLogEvent[] = [];
  private readonly errorQueue: DuckBugErrorEvent[] = [];

  private logChain: Promise<void> = Promise.resolve();
  private errorChain: Promise<void> = Promise.resolve();
  private transactionChain: Promise<void> = Promise.resolve();

  constructor(config: DuckBugConfig) {
    const parsed = parseDuckBugIngestDsn(config.dsn);
    this.logsUrl = ingestLogsUrl(parsed);
    this.errorsUrl = ingestErrorsUrl(parsed);
    this.transactionsUrl = ingestTransactionsUrl(parsed);
    this.logsBatchUrl = ingestLogsBatchUrl(parsed);
    this.errorsBatchUrl = ingestErrorsBatchUrl(parsed);
    this.maxBatchSize = config.transport?.maxBatchSize ?? 1;
    this.maxRetries = config.transport?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs =
      config.transport?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.timeoutMs = resolveTimeoutMs(config.transport?.timeoutMs);
    this.fetchImpl =
      config.transport?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onTransportError = config.onTransportError;
  }

  /**
   * The id is assigned here, on the way into the queue, because this is the
   * one point every event passes through before a request is built: ingest
   * deduplicates retries on `eventId` and mints a throwaway one per request
   * when the field is missing, so an event queued without it is stored once
   * per attempt of `postWithRetry`. `finalizeIngestEvent` covers the
   * `DuckBugProvider` pipeline, but not a caller holding a service directly,
   * not `sendLog(event, { skipPrivacyPipeline: true })`, and not a
   * `beforeSend` hook that returned an event with the field dropped.
   * `ensureEventId` keeps an id the caller supplied.
   */
  sendLog(logInfo: DuckBugLogEvent): void {
    const event = ensureEventId(logInfo);
    void this.enqueueLogTransport(async () => {
      this.logQueue.push(event);
      await this.pumpLogsAfterEnqueue();
    });
  }

  /** See {@link DuckBugService.sendLog} for why the id is assigned here. */
  sendError(errorRequest: DuckBugErrorEvent): void {
    const event = ensureEventId(errorRequest);
    void this.enqueueErrorTransport(async () => {
      this.errorQueue.push(event);
      await this.pumpErrorsAfterEnqueue();
    });
  }

  /**
   * Transactions go out one at a time whatever `maxBatchSize` says, because
   * ingest has no batch route for them. See {@link DuckBugService.sendLog} for
   * why the id is assigned here.
   */
  sendTransaction(transaction: DuckBugTransactionEvent): void {
    const event = ensureEventId(transaction);
    this.transactionChain = this.transactionChain
      .then(() => this.postOne(this.transactionsUrl, [event], "transaction"))
      .catch(() => undefined);
  }

  /** Drains queued logs, errors and transactions. Safe to call multiple times. */
  flush(): Promise<void> {
    return Promise.all([
      this.flushLogs(),
      this.flushErrors(),
      this.transactionChain,
    ]).then(() => {
      return undefined;
    });
  }

  private flushLogs(): Promise<void> {
    return this.enqueueLogTransport(async () => {
      while (this.logQueue.length > 0) {
        await this.drainLogStep();
      }
    });
  }

  private flushErrors(): Promise<void> {
    return this.enqueueErrorTransport(async () => {
      while (this.errorQueue.length > 0) {
        await this.drainErrorStep();
      }
    });
  }

  private enqueueLogTransport(fn: () => Promise<void>): Promise<void> {
    const p = this.logChain.then(() => fn());
    this.logChain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  private enqueueErrorTransport(fn: () => Promise<void>): Promise<void> {
    const p = this.errorChain.then(() => fn());
    this.errorChain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  private async pumpLogsAfterEnqueue(): Promise<void> {
    if (this.logQueue.length >= this.maxBatchSize) {
      await this.drainLogStep();
    }
  }

  private async pumpErrorsAfterEnqueue(): Promise<void> {
    if (this.errorQueue.length >= this.maxBatchSize) {
      await this.drainErrorStep();
    }
  }

  private async drainLogStep(): Promise<void> {
    if (this.logQueue.length === 0) {
      return;
    }
    if (this.maxBatchSize <= 1) {
      await this.postOne(this.logsUrl, this.logQueue, "log");
    } else {
      await this.postBatch(this.logsBatchUrl, this.logQueue, "log");
    }
  }

  private async drainErrorStep(): Promise<void> {
    if (this.errorQueue.length === 0) {
      return;
    }
    if (this.maxBatchSize <= 1) {
      await this.postOne(this.errorsUrl, this.errorQueue, "error");
    } else {
      await this.postBatch(this.errorsBatchUrl, this.errorQueue, "error");
    }
  }

  private emitFailure(info: TransportFailureInfo): void {
    this.onTransportError?.(info);
  }

  private runWithTimeout<T>(
    fn: (signal: AbortSignal | undefined) => Promise<T>,
  ): Promise<T> {
    if (this.timeoutMs <= 0) {
      return Promise.resolve().then(() => fn(undefined));
    }

    const controller =
      typeof AbortController !== "undefined"
        ? new AbortController()
        : undefined;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(
          `ingest request timed out after ${this.timeoutMs}ms`,
        );
        err.name = "TimeoutError";
        reject(err);
        controller?.abort(err);
      }, this.timeoutMs);
    });

    const taskPromise = Promise.resolve().then(() => fn(controller?.signal));
    // Prevent unhandled rejection if the underlying fetch rejects after timeout wins.
    taskPromise.catch(() => {});

    return Promise.race([taskPromise, timeoutPromise]).finally(() => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    });
  }

  /** An event that cannot be serialized is reported alone, not with its batch. */
  private serialize(
    body: unknown,
    kind: TransportFailureInfo["kind"],
  ): string | undefined {
    try {
      return safeJsonStringify(body);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.emitFailure({ kind, itemCount: 1, attempts: 0, error: e, message });
      return undefined;
    }
  }

  private async postOne(
    url: string,
    queue: unknown[],
    kind: TransportFailureInfo["kind"],
  ): Promise<void> {
    const body = this.serialize(queue.shift(), kind);
    if (body !== undefined) {
      await this.postWithRetry(url, body, kind, 1);
    }
  }

  /** Takes one batch off the queue, within both the count and the body limit. */
  private async postBatch(
    url: string,
    queue: unknown[],
    kind: TransportFailureInfo["kind"],
  ): Promise<void> {
    const limit = Math.min(this.maxBatchSize, MAX_BACKEND_BATCH);
    const parts: string[] = [];
    let bytes = 2;
    while (queue.length > 0 && parts.length < limit) {
      const part = this.serialize(queue[0], kind);
      if (part !== undefined) {
        bytes += part.length * MAX_BYTES_PER_CHAR + 1;
        if (bytes > MAX_BACKEND_BODY_BYTES && parts.length > 0) {
          break;
        }
        parts.push(part);
      }
      queue.shift();
    }
    if (parts.length > 0) {
      await this.postWithRetry(url, `[${parts.join(",")}]`, kind, parts.length);
    }
  }

  private async postWithRetry(
    url: string,
    serializedBody: string,
    kind: TransportFailureInfo["kind"],
    itemCount: number,
  ): Promise<void> {
    let lastErr: unknown = new Error("unknown transport failure");
    const maxAttempts = this.maxRetries + 1;
    // What the caller is told in `TransportFailureInfo.attempts` has to be what
    // actually happened, not the budget: a terminal status stops the loop after
    // one request, and reporting `maxAttempts` there would invent two retries
    // that never ran. duckbug-go and duckbug-php both report the real count.
    let attemptsMade = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attemptsMade = attempt + 1;
      let retryAfterMs = 0;
      try {
        const outcome = await this.runWithTimeout(async (signal) => {
          const init: RequestInit = {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: serializedBody,
          };
          if (signal !== undefined) {
            init.signal = signal;
          }
          const res = await this.fetchImpl(url, init);

          if (ingestResponseAccepted(res.status)) {
            return { accepted: true as const };
          }

          let detail = "";
          try {
            const t = await res.text();
            const trimmed = t.trim();
            if (trimmed) {
              const max = 400;
              detail =
                trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
            }
          } catch {
            /* ignore body read errors */
          }
          return {
            accepted: false as const,
            status: res.status,
            detail,
            retryAfterMs: parseRetryAfterMs(res.headers?.get("Retry-After")),
          };
        });

        if (outcome.accepted) {
          return;
        }

        lastErr = new Error(
          outcome.detail
            ? `ingest HTTP ${outcome.status}: ${outcome.detail}`
            : `ingest HTTP ${outcome.status}`,
        );
        if (
          !isRetriableHttpStatus(outcome.status) ||
          outcome.retryAfterMs > MAX_RETRY_AFTER_MS
        ) {
          break;
        }
        retryAfterMs = outcome.retryAfterMs;
      } catch (e) {
        lastErr = e;
      }

      if (attempt < maxAttempts - 1) {
        const delay = Math.max(this.retryDelayMs * 2 ** attempt, retryAfterMs);
        await new Promise((r) => setTimeout(r, delay));
      }
    }

    const message =
      lastErr instanceof Error ? lastErr.message : String(lastErr);
    this.emitFailure({
      kind,
      itemCount,
      attempts: attemptsMade,
      error: lastErr,
      message,
    });
  }
}
