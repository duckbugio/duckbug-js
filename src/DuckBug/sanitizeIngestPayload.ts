/** Default sensitive field names per duckbug-sdk-spec docs/03-privacy-and-delivery.md */
const DEFAULT_SENSITIVE_KEYS = new Set([
  "password",
  "token",
  "api_key",
  "authorization",
  "cookie",
  "session",
  "secret",
]);

const MASK = "***";
const MAX_CLONE_DEPTH = 20;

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
  if (
    "toJSON" in value &&
    typeof (value as { toJSON?: unknown }).toJSON === "function"
  ) {
    ancestors.add(value);
    try {
      const serialized = (value as { toJSON: () => unknown }).toJSON();
      return cloneValue(serialized, extraSensitive, depth + 1, ancestors);
    } catch {
      return String(value);
    } finally {
      ancestors.delete(value);
    }
  }
  if (Array.isArray(value)) {
    ancestors.add(value);
    try {
      return value.map((v) => {
        const cloned = cloneValue(v, extraSensitive, depth + 1, ancestors);
        return cloned === undefined ? null : cloned;
      });
    } finally {
      ancestors.delete(value);
    }
  }
  ancestors.add(value);
  try {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        v === undefined ||
        typeof v === "function" ||
        typeof v === "symbol"
      ) {
        continue;
      }
      if (isSensitive(k, extraSensitive)) {
        out[k] = MASK;
      } else {
        const cloned = cloneValue(v, extraSensitive, depth + 1, ancestors);
        if (cloned !== undefined) {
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
