import type {
  DuckBugErrorEvent,
  DuckBugLogEvent,
  DuckBugTransactionEvent,
  IngestJsonValue,
  IngestSharedMetadata,
  IngestTransactionMetadata,
} from "../contract";
import type {
  BeforeSendIngestArg,
  BeforeSendIngestResult,
} from "../DuckBug/DuckBugConfig";
import { processError } from "../DuckBug/DuckBugHelper";
import { finalizeIngestEvent } from "../DuckBug/finalizeIngestEvent";
import type { StrippableIngestSection } from "../DuckBug/stripIngestSections";
import { SDK_IDENTITY } from "../sdkIdentity";
import { type DuckLogPayload, parseDuckLogPayload } from "./duckLogPayload";
import type { LogLevel } from "./LogLevel";
import { logLevel } from "./LogLevel";
import { LogProvider } from "./LogProvider";
import type { LogProviderConfig } from "./LogProviderConfig";
import type { Provider } from "./Provider";
import { type StartTransactionOptions, Transaction } from "./Transaction";

export type DuckSDKOptions = {
  beforeSend?: (
    arg: BeforeSendIngestArg,
  ) => BeforeSendIngestResult | Promise<BeforeSendIngestResult>;
  /** Changes a transaction before it is sent; `null` drops it. `beforeSend` does not see transactions. */
  beforeSendTransaction?: (
    event: DuckBugTransactionEvent,
  ) => DuckBugTransactionEvent | null;
  extraSensitiveKeys?: string[];
  stripSections?: StrippableIngestSection[];
};

export type QuackOptions = {
  handled?: boolean;
  mechanism?: string;
  context?: unknown;
  extra?: unknown;
};

const TRANSACTION_SCOPE_FIELDS = [
  "release",
  "environment",
  "dist",
  "platform",
  "serverName",
  "service",
  "requestId",
  "user",
  "sdk",
  "runtime",
  "extra",
] as const satisfies ReadonlyArray<keyof IngestTransactionMetadata>;

function isPromiseLike<T>(v: unknown): v is PromiseLike<T> {
  return (
    v !== null &&
    typeof v === "object" &&
    "then" in v &&
    typeof (v as PromiseLike<T>).then === "function"
  );
}

export class DuckSDK {
  private providers: Array<Provider>;
  private scope: Partial<IngestSharedMetadata> = {};
  private readonly beforeSendHook?: DuckSDKOptions["beforeSend"];
  private readonly beforeSendTransactionHook?: DuckSDKOptions["beforeSendTransaction"];
  private readonly extraSensitiveKeys?: string[];
  private readonly stripSections?: StrippableIngestSection[];
  private readonly pendingBeforeSend = new Set<Promise<void>>();

  constructor(
    providers: Array<Provider>,
    logProviderConfig?: LogProviderConfig,
    options?: DuckSDKOptions,
  ) {
    this.providers = providers;
    this.beforeSendHook = options?.beforeSend;
    this.beforeSendTransactionHook = options?.beforeSendTransaction;
    this.extraSensitiveKeys = options?.extraSensitiveKeys;
    this.stripSections = options?.stripSections;
    new LogProvider(providers, logProviderConfig);
  }

  /** Merge default scope metadata into every captured event. */
  setScope(scope: Partial<IngestSharedMetadata>): void {
    this.scope = { ...this.scope, ...scope };
  }

  /**
   * Wait until pending async `beforeSend` hooks finish and queued ingest work
   * completes for providers that expose `flush` (e.g. {@link DuckBugProvider}).
   */
  async flush(): Promise<void> {
    while (this.pendingBeforeSend.size > 0) {
      await Promise.all([...this.pendingBeforeSend]);
    }
    await Promise.all(
      this.providers.map((p) => {
        const f = (p as { flush?: () => void | Promise<void> }).flush;
        return f ? Promise.resolve(f.call(p)) : Promise.resolve();
      }),
    );
  }

  log(tag: string, payload?: DuckLogPayload) {
    this.emitLog(logLevel.DEBUG, tag, payload);
  }

  error(tag: string, payload?: DuckLogPayload) {
    this.emitLog(logLevel.ERROR, tag, payload);
  }

  debug(tag: string, payload?: DuckLogPayload) {
    this.emitLog(logLevel.DEBUG, tag, payload);
  }

  warn(tag: string, payload?: DuckLogPayload) {
    this.emitLog(logLevel.WARN, tag, payload);
  }

  fatal(tag: string, payload?: DuckLogPayload) {
    this.emitLog(logLevel.FATAL, tag, payload);
  }

  quack(tag: string, error: Error, options?: QuackOptions) {
    const time = Date.now();
    const built = processError(error, tag, time, {
      handled: options?.handled,
      mechanism: options?.mechanism,
    });
    if (options?.context !== undefined) {
      built.context = options.context as IngestJsonValue;
    }
    if (options?.extra !== undefined) {
      built.extra = options.extra as IngestJsonValue;
    }
    const merged = this.mergeScope(built);
    const finalized = finalizeIngestEvent(merged, {
      extraSensitiveKeys: this.extraSensitiveKeys,
      stripSections: this.stripSections,
    });
    if (!this.beforeSendHook) {
      for (const p of this.providers) {
        p.sendError(finalized, { skipPrivacyPipeline: true });
      }
      return;
    }
    const arg = { kind: "error" as const, event: finalized };
    const out = this.beforeSendHook(arg);
    if (isPromiseLike(out)) {
      const task = Promise.resolve(out).then((resolved) => {
        const after = this.normalizeBeforeSendError(resolved, finalized);
        if (after === null) {
          return;
        }
        for (const p of this.providers) {
          p.sendError(after, { skipPrivacyPipeline: true });
        }
      });
      this.trackPendingBeforeSend(task);
      return;
    }
    const after = this.normalizeBeforeSendError(out, finalized);
    if (after === null) {
      return;
    }
    for (const p of this.providers) {
      p.sendError(after, { skipPrivacyPipeline: true });
    }
  }

  /**
   * Starts measuring an operation. Nothing is sent until
   * {@link DuckSDK.captureTransaction}. The trace id of the scope is used when
   * `options` has none.
   */
  startTransaction(
    name: string,
    op?: string,
    options?: StartTransactionOptions,
  ): Transaction {
    return new Transaction(name, op, {
      ...options,
      traceId: options?.traceId ?? this.scope.traceId,
    });
  }

  /** Finishes the transaction if it is still open and sends it. */
  captureTransaction(transaction: Transaction): void {
    transaction.finish();
    const metadata: Record<string, unknown> = {};
    for (const field of TRANSACTION_SCOPE_FIELDS) {
      if (this.scope[field] !== undefined) {
        metadata[field] = this.scope[field];
      }
    }
    const finalized = finalizeIngestEvent(
      this.withPlatform({
        ...(metadata as IngestTransactionMetadata),
        ...transaction.toPayload(),
      }),
      { extraSensitiveKeys: this.extraSensitiveKeys },
    );
    const event = this.beforeSendTransactionHook
      ? this.beforeSendTransactionHook(finalized)
      : finalized;
    if (event === null) {
      return;
    }
    for (const p of this.providers) {
      p.sendTransaction?.(event, { skipPrivacyPipeline: true });
    }
  }

  private normalizeBeforeSendLog(
    out: BeforeSendIngestResult,
    fallback: DuckBugLogEvent,
  ): DuckBugLogEvent | null {
    if (out === null) {
      return null;
    }
    if (out === undefined) {
      return fallback;
    }
    return out as DuckBugLogEvent;
  }

  private normalizeBeforeSendError(
    out: BeforeSendIngestResult,
    fallback: DuckBugErrorEvent,
  ): DuckBugErrorEvent | null {
    if (out === null) {
      return null;
    }
    if (out === undefined) {
      return fallback;
    }
    return out as DuckBugErrorEvent;
  }

  private emitLog(level: LogLevel, message: string, payload?: DuckLogPayload) {
    const { scopePatch, context, dTags } = parseDuckLogPayload(payload);
    const eventPlatform =
      typeof scopePatch.platform === "string" &&
      scopePatch.platform.trim().length > 0
        ? scopePatch.platform
        : undefined;
    const scopeForSpread = { ...scopePatch } as Record<string, unknown>;
    delete scopeForSpread.platform;

    const event: DuckBugLogEvent = this.mergeScope({
      ...scopeForSpread,
      time: Date.now(),
      level,
      message,
      ...(eventPlatform !== undefined ? { platform: eventPlatform } : {}),
      sdk: { ...SDK_IDENTITY },
      ...(dTags !== undefined ? { dTags } : {}),
      ...(context !== undefined ? { context } : {}),
    } as DuckBugLogEvent);
    const finalized = finalizeIngestEvent(event, {
      extraSensitiveKeys: this.extraSensitiveKeys,
      stripSections: this.stripSections,
    });
    if (!this.beforeSendHook) {
      for (const p of this.providers) {
        p.sendLog(finalized, { skipPrivacyPipeline: true });
      }
      return;
    }
    const arg = { kind: "log" as const, event: finalized };
    const out = this.beforeSendHook(arg);
    if (isPromiseLike(out)) {
      const task = Promise.resolve(out).then((resolved) => {
        const after = this.normalizeBeforeSendLog(resolved, finalized);
        if (after === null) {
          return;
        }
        for (const p of this.providers) {
          p.sendLog(after, { skipPrivacyPipeline: true });
        }
      });
      this.trackPendingBeforeSend(task);
      return;
    }
    const after = this.normalizeBeforeSendLog(out, finalized);
    if (after === null) {
      return;
    }
    for (const p of this.providers) {
      p.sendLog(after, { skipPrivacyPipeline: true });
    }
  }

  private trackPendingBeforeSend(task: Promise<void>): void {
    const settled = task.catch(() => undefined);
    const tracked: Promise<void> = settled.finally(() => {
      this.pendingBeforeSend.delete(tracked);
    });
    this.pendingBeforeSend.add(tracked);
  }

  private mergeScope<E extends DuckBugLogEvent | DuckBugErrorEvent>(
    event: E,
  ): E {
    return this.withPlatform({ ...this.scope, ...event });
  }

  private withPlatform<E extends { platform?: string }>(event: E): E {
    if (
      typeof event.platform !== "string" ||
      event.platform.trim().length === 0
    ) {
      return { ...event, platform: "node" };
    }
    return event;
  }
}

/** Branded facade per duckbug-sdk-spec naming doctrine. */
export class Duck extends DuckSDK {
  captureException(error: Error, tag?: string, options?: QuackOptions): void {
    this.quack(tag ?? "error", error, options);
  }
}
