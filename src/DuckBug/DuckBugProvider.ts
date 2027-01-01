import type {
  DuckBugErrorEvent,
  DuckBugLogEvent,
  DuckBugTransactionEvent,
  IngestJsonValue,
} from "../contract";
import {
  type LogLevel,
  logLevel,
  type Provider,
  type QuackOptions,
  type SendEventMeta,
} from "../SDK";
import type { DuckBugConfig } from "./DuckBugConfig";
import { processError } from "./DuckBugHelper";
import { DuckBugService } from "./DuckBugService";
import { finalizeIngestEvent } from "./finalizeIngestEvent";
import { safeToString } from "./safeJsonStringify";

export class DuckBugProvider implements Provider {
  service: DuckBugService;
  private readonly ingestConfig: DuckBugConfig;
  private readonly pendingBeforeSend = new Set<Promise<void>>();

  constructor(config: DuckBugConfig) {
    this.ingestConfig = config;
    this.service = new DuckBugService(config);
  }

  static fromDSN(
    dsn: string,
    options?: Omit<DuckBugConfig, "dsn">,
  ): DuckBugProvider {
    return new DuckBugProvider({ ...options, dsn });
  }

  /** Drains pending `beforeSend` hooks and the ingest transport queue; safe to call multiple times. */
  async flush(): Promise<void> {
    while (this.pendingBeforeSend.size > 0) {
      await Promise.all([...this.pendingBeforeSend]);
    }
    await this.service.flush();
  }

  sendLog(event: DuckBugLogEvent, meta?: SendEventMeta): void {
    if (meta?.skipPrivacyPipeline) {
      this.service.sendLog(event);
      return;
    }
    if (this.ingestConfig.beforeSend) {
      this.trackPendingBeforeSend(this.sendLogAsync(event, meta));
      return;
    }
    const prepared = finalizeIngestEvent(event, {
      extraSensitiveKeys: this.ingestConfig.extraSensitiveKeys,
      stripSections: this.ingestConfig.stripSections,
    });
    this.service.sendLog(prepared);
  }

  sendError(event: DuckBugErrorEvent, meta?: SendEventMeta): void {
    if (meta?.skipPrivacyPipeline) {
      this.service.sendError(event);
      return;
    }
    if (this.ingestConfig.beforeSend) {
      this.trackPendingBeforeSend(this.sendErrorAsync(event, meta));
      return;
    }
    const prepared = finalizeIngestEvent(event, {
      extraSensitiveKeys: this.ingestConfig.extraSensitiveKeys,
      stripSections: this.ingestConfig.stripSections,
    });
    this.service.sendError(prepared);
  }

  /** `beforeSend` does not see transactions; use `beforeSendTransaction` of {@link Duck}. */
  sendTransaction(event: DuckBugTransactionEvent, meta?: SendEventMeta): void {
    this.service.sendTransaction(
      meta?.skipPrivacyPipeline
        ? event
        : finalizeIngestEvent(event, {
            extraSensitiveKeys: this.ingestConfig.extraSensitiveKeys,
          }),
    );
  }

  private trackPendingBeforeSend(task: Promise<void>): void {
    const settled = task.catch(() => undefined);
    const tracked: Promise<void> = settled.finally(() => {
      this.pendingBeforeSend.delete(tracked);
    });
    this.pendingBeforeSend.add(tracked);
  }

  private async sendLogAsync(
    event: DuckBugLogEvent,
    _meta?: SendEventMeta,
  ): Promise<void> {
    const prepared = finalizeIngestEvent(event, {
      extraSensitiveKeys: this.ingestConfig.extraSensitiveKeys,
      stripSections: this.ingestConfig.stripSections,
    });
    const r = await this.ingestConfig.beforeSend?.({
      kind: "log",
      event: prepared,
    });
    if (r === null) {
      return;
    }
    const toSend = (r ?? prepared) as DuckBugLogEvent;
    this.service.sendLog(toSend);
  }

  private async sendErrorAsync(
    event: DuckBugErrorEvent,
    _meta?: SendEventMeta,
  ): Promise<void> {
    const prepared = finalizeIngestEvent(event, {
      extraSensitiveKeys: this.ingestConfig.extraSensitiveKeys,
      stripSections: this.ingestConfig.stripSections,
    });
    const r = await this.ingestConfig.beforeSend?.({
      kind: "error",
      event: prepared,
    });
    if (r === null) {
      return;
    }
    const toSend = (r ?? prepared) as DuckBugErrorEvent;
    this.service.sendError(toSend);
  }

  warn(...args: unknown[]): void {
    this.sendConsoleLog(logLevel.WARN, args);
  }

  error(...args: unknown[]): void {
    this.sendConsoleLog(logLevel.ERROR, args);
  }

  log(...args: unknown[]): void {
    this.sendConsoleLog(logLevel.INFO, args);
  }

  private sendConsoleLog(level: LogLevel, args: unknown[]): void {
    this.sendLog({
      time: this.getTimeStamp(),
      level,
      ...this.extractConsoleLogPayload(args),
    });
  }

  /** @deprecated Prefer {@link Duck} logging methods; kept for direct provider use. */
  report(tag: string, level: LogLevel, payload?: object): void {
    this.sendLog({
      time: this.getTimeStamp(),
      level,
      message: tag,
      ...(payload !== undefined ? { context: payload as IngestJsonValue } : {}),
    });
  }

  quack(tag: string, error: Error, options?: QuackOptions): void {
    const errorRequest = processError(error, tag, this.getTimeStamp(), {
      handled: options?.handled,
      mechanism: options?.mechanism,
      platform: "node",
    });
    if (options?.context !== undefined) {
      errorRequest.context = options.context as IngestJsonValue;
    }
    if (options?.extra !== undefined) {
      errorRequest.extra = options.extra as IngestJsonValue;
    }
    this.sendError(errorRequest);
  }

  private normalizedContextPayload(rest: unknown[]): {
    context?: DuckBugLogEvent["context"];
  } {
    if (rest.length === 0) {
      return {};
    }
    if (rest.length === 1) {
      const v = rest[0];
      return { context: v as IngestJsonValue };
    }
    return { context: { args: rest } as IngestJsonValue };
  }

  private formatErrorMessage(err: Error): string {
    try {
      const formatted = err.message ? `${err.name}: ${err.message}` : err.name;
      return formatted || "[Error]";
    } catch {
      return safeToString(err) || "[Error]";
    }
  }

  private shortObjectMarker(value: object): string {
    try {
      if (Array.isArray(value)) {
        return "[Array]";
      }
    } catch {
      /* ignore proxy traps */
    }
    return "[Object]";
  }

  private extractFallbackMessage(
    candidates: unknown[],
    fallbackMarker: string,
  ): {
    message: string;
    context?: DuckBugLogEvent["context"];
  } {
    const stringIdx = candidates.findIndex(
      (arg): arg is string => typeof arg === "string" && arg.length > 0,
    );
    if (stringIdx !== -1) {
      const remaining = candidates.filter((_, i) => i !== stringIdx);
      return {
        message: candidates[stringIdx] as string,
        ...this.normalizedContextPayload(remaining),
      };
    }

    const errorIdx = candidates.findIndex(
      (arg): arg is Error => arg instanceof Error,
    );
    if (errorIdx !== -1) {
      const remaining = candidates.filter((_, i) => i !== errorIdx);
      return {
        message: this.formatErrorMessage(candidates[errorIdx] as Error),
        ...this.normalizedContextPayload(remaining),
      };
    }

    return {
      message: fallbackMarker,
      ...this.normalizedContextPayload(candidates),
    };
  }

  private extractConsoleLogPayload(args: unknown[]): {
    message: string;
    context?: DuckBugLogEvent["context"];
  } {
    if (args.length === 0) {
      return { message: "undefined" };
    }

    const [first, ...rest] = args;

    if (typeof first === "string") {
      if (first.length > 0) {
        return {
          message: first,
          ...this.normalizedContextPayload(rest),
        };
      }
      return this.extractFallbackMessage(rest, "[Empty]");
    }

    if (first instanceof Error) {
      return {
        message: this.formatErrorMessage(first),
        ...this.normalizedContextPayload(rest),
      };
    }

    if (first === null || typeof first !== "object") {
      return {
        message: safeToString(first) || "[Empty]",
        ...this.normalizedContextPayload(rest),
      };
    }

    return this.extractFallbackMessage(args, this.shortObjectMarker(first));
  }

  private getTimeStamp(): number {
    return Date.now();
  }
}
