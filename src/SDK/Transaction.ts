import type { DuckBugTransactionSpan, IngestJsonValue } from "../contract";

export type StartTransactionOptions = {
  /** Continue a trace that another service started. */
  traceId?: string;
  /** The span of the other service that led to this transaction. */
  parentSpanId?: string;
};

const TRACE_ID_BYTES = 16;
const SPAN_ID_BYTES = 8;

function randomHex(bytes: number): string {
  const buffer = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

function textOr(value: string | undefined, fallback: string): string {
  return value?.trim() || fallback;
}

/** A unit of work with a start, an end and an optional status. */
abstract class Timed {
  readonly spanId = randomHex(SPAN_ID_BYTES);
  readonly startTime = Date.now();
  readonly op: string;
  private finishedAt?: number;
  private outcome?: string;

  constructor(op?: string) {
    this.op = textOr(op, "custom");
  }

  get endTime(): number | undefined {
    return this.finishedAt;
  }

  get status(): string | undefined {
    return this.outcome;
  }

  /** Only the first call counts. */
  finish(status?: string): this {
    if (this.finishedAt === undefined) {
      // A clock that was set back must not produce an end before the start.
      this.finishedAt = Math.max(this.startTime, Date.now());
      this.outcome = status?.trim() || undefined;
    }
    return this;
  }

  /** What is still open when the transaction is captured lasts until `openUntil`. */
  protected timing(openUntil: number): {
    startTime: number;
    endTime: number;
    duration: number;
    status?: string;
  } {
    const endTime = Math.max(this.startTime, this.finishedAt ?? openUntil);
    return {
      startTime: this.startTime,
      endTime,
      duration: endTime - this.startTime,
      ...(this.outcome !== undefined ? { status: this.outcome } : {}),
    };
  }
}

/** One step inside a {@link Transaction}. */
export class Span extends Timed {
  private data?: Record<string, unknown>;

  constructor(
    readonly traceId: string,
    readonly parentSpanId: string,
    op?: string,
    readonly description?: string,
  ) {
    super(op);
  }

  setData(data: Record<string, unknown>): this {
    this.data = { ...this.data, ...data };
    return this;
  }

  /** @internal */
  toPayload(openUntil: number): DuckBugTransactionSpan {
    return {
      traceId: this.traceId,
      spanId: this.spanId,
      parentSpanId: this.parentSpanId,
      op: this.op,
      ...this.timing(openUntil),
      ...(this.description ? { description: this.description } : {}),
      ...(this.data !== undefined
        ? { data: this.data as IngestJsonValue }
        : {}),
    };
  }
}

/** A measured operation. Start one with `duck.startTransaction`. */
export class Transaction extends Timed {
  readonly name: string;
  readonly traceId: string;
  readonly parentSpanId?: string;
  private context?: Record<string, unknown>;
  private readonly measurements: Record<
    string,
    { value: number; unit?: string }
  > = {};
  private readonly spans: Span[] = [];

  constructor(name: string, op?: string, options?: StartTransactionOptions) {
    super(op);
    this.name = textOr(name, "transaction");
    this.traceId = textOr(options?.traceId, randomHex(TRACE_ID_BYTES));
    this.parentSpanId = options?.parentSpanId?.trim() || undefined;
  }

  setContext(context: Record<string, unknown>): this {
    this.context = { ...this.context, ...context };
    return this;
  }

  addMeasurement(name: string, value: number, unit?: string): this {
    const key = name.trim();
    if (key && Number.isFinite(value)) {
      this.measurements[key] = unit?.trim()
        ? { value, unit: unit.trim() }
        : { value };
    }
    return this;
  }

  startChild(op: string, description?: string): Span {
    const span = new Span(this.traceId, this.spanId, op, description);
    this.spans.push(span);
    return span;
  }

  /** @internal */
  toPayload() {
    const endTime = this.endTime ?? Date.now();
    return {
      traceId: this.traceId,
      spanId: this.spanId,
      ...(this.parentSpanId ? { parentSpanId: this.parentSpanId } : {}),
      transaction: this.name,
      op: this.op,
      ...this.timing(endTime),
      ...(this.context !== undefined
        ? { context: this.context as IngestJsonValue }
        : {}),
      ...(Object.keys(this.measurements).length > 0
        ? { measurements: { ...this.measurements } as IngestJsonValue }
        : {}),
      ...(this.spans.length > 0
        ? { spans: this.spans.map((span) => span.toPayload(endTime)) }
        : {}),
    };
  }
}
