import type {
  DuckBugErrorEvent,
  DuckBugLogEvent,
  DuckBugTransactionEvent,
} from "../contract";
import { safeToString } from "./safeJsonStringify";
import { sanitizeUrl } from "./sanitizeUrl";

/** Default sensitive field names per duckbug-sdk-spec docs/03-privacy-and-delivery.md */
const DEFAULT_SENSITIVE_KEYS = new Set([
  "password",
  "token",
  "api_key",
  "x_api_key",
  "x_auth_token",
  "authorization",
  "cookie",
  "set_cookie",
  "session",
  "secret",
]);

/**
 * Top-level contract fields from the error, log and transaction event schemas.
 * Never replaced with the mask string at the root level (e.g. `session` must
 * remain an object map); masking applies inside their values instead.
 */
const TOP_LEVEL_CONTRACT_FIELD_MAP: Record<
  | keyof DuckBugErrorEvent
  | keyof DuckBugLogEvent
  | keyof DuckBugTransactionEvent,
  true
> = {
  eventId: true,
  fingerprint: true,
  time: true,
  level: true,
  message: true,
  exception: true,
  stacktrace: true,
  stacktraceAsString: true,
  file: true,
  line: true,
  dTags: true,
  context: true,
  ip: true,
  url: true,
  method: true,
  headers: true,
  queryParams: true,
  bodyParams: true,
  cookies: true,
  session: true,
  files: true,
  env: true,
  platform: true,
  release: true,
  environment: true,
  dist: true,
  serverName: true,
  service: true,
  requestId: true,
  transaction: true,
  traceId: true,
  spanId: true,
  parentSpanId: true,
  op: true,
  status: true,
  startTime: true,
  endTime: true,
  duration: true,
  measurements: true,
  spans: true,
  handled: true,
  mechanism: true,
  sdk: true,
  user: true,
  runtime: true,
  breadcrumbs: true,
  extra: true,
};

const TOP_LEVEL_CONTRACT_FIELDS = new Set<string>(
  Object.keys(TOP_LEVEL_CONTRACT_FIELD_MAP),
);

/** Fields that hold a URL: in the event itself, in request headers and in breadcrumbs. */
const URL_KEYS = new Set(["url", "href", "referer", "from", "to"]);

const MASK = "***";
const MAX_CLONE_DEPTH = 20;
const UNSERIALIZABLE = "[Unserializable]";

function normalizeKey(key: string): string {
  return key.trim().toLowerCase().replace(/-/g, "_").replace(/\s+/g, "_");
}

function isSensitive(key: string, extra: Set<string>): boolean {
  const n = normalizeKey(key);
  if (DEFAULT_SENSITIVE_KEYS.has(n)) {
    return true;
  }
  for (const e of extra) {
    if (normalizeKey(e) === n) {
      return true;
    }
  }
  return false;
}

function cloneValue(
  value: unknown,
  extraSensitive: Set<string>,
  depth: number,
  ancestors: Set<object>,
): unknown {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value !== "object") {
    return undefined;
  }
  if (ancestors.has(value)) {
    return "[Circular]";
  }
  if (depth > MAX_CLONE_DEPTH) {
    return "[MaxDepth]";
  }
  let toJsonFn: unknown;
  try {
    if ("toJSON" in value) {
      toJsonFn = (value as { toJSON?: unknown }).toJSON;
    }
  } catch {
    return safeToString(value);
  }
  if (typeof toJsonFn === "function") {
    ancestors.add(value);
    try {
      const serialized = (toJsonFn as () => unknown).call(value);
      return cloneValue(serialized, extraSensitive, depth + 1, ancestors);
    } catch {
      return safeToString(value);
    } finally {
      ancestors.delete(value);
    }
  }
  try {
    if (value instanceof String) {
      return String.prototype.valueOf.call(value);
    }
    if (value instanceof Number) {
      const num = Number.prototype.valueOf.call(value);
      return Number.isFinite(num) ? num : null;
    }
    if (value instanceof Boolean) {
      return Boolean.prototype.valueOf.call(value);
    }
    if (Object.getPrototypeOf(value) === BigInt.prototype) {
      return BigInt.prototype.valueOf.call(value).toString();
    }
  } catch {
    return safeToString(value);
  }
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    return safeToString(value);
  }
  if (isArray) {
    const arr = value as unknown[];
    ancestors.add(value);
    try {
      let length: number;
      try {
        length = arr.length;
      } catch {
        return safeToString(value);
      }
      const out: unknown[] = new Array(length);
      for (let i = 0; i < length; i++) {
        let item: unknown;
        try {
          if (!(i in arr)) {
            out[i] = null;
            continue;
          }
          item = arr[i];
        } catch {
          out[i] = UNSERIALIZABLE;
          continue;
        }
        const cloned = cloneValue(item, extraSensitive, depth + 1, ancestors);
        out[i] = cloned === undefined ? null : cloned;
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  ancestors.add(value);
  try {
    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return safeToString(value);
    }
    const out: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (const k of keys) {
      const preserveTopLevel = depth === 0 && TOP_LEVEL_CONTRACT_FIELDS.has(k);
      let v: unknown;
      try {
        v = record[k];
      } catch {
        const sensitive = !preserveTopLevel && isSensitive(k, extraSensitive);
        out[k] = sensitive ? MASK : UNSERIALIZABLE;
        continue;
      }
      if (v === undefined || typeof v === "function" || typeof v === "symbol") {
        continue;
      }
      if (!preserveTopLevel && isSensitive(k, extraSensitive)) {
        out[k] = MASK;
      } else {
        const cloned = cloneValue(v, extraSensitive, depth + 1, ancestors);
        if (typeof cloned === "string" && URL_KEYS.has(normalizeKey(k))) {
          out[k] = sanitizeUrl(cloned, (name) =>
            isSensitive(name, extraSensitive),
          );
        } else if (cloned !== undefined) {
          out[k] = cloned;
        }
      }
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Deep-clones ingest-ready values in a single pass and masks known sensitive keys
 * (SDK-side best-effort), without `JSON.parse(JSON.stringify(...))`.
 */
export function sanitizeIngestPayload<T>(
  payload: T,
  extraSensitiveKeys?: string[],
): T {
  const extra = new Set(extraSensitiveKeys ?? []);
  return cloneValue(payload, extra, 0, new Set<object>()) as T;
}
