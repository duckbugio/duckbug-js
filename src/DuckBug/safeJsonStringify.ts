/**
 * Converts any value to a string without ever throwing (including null-prototype
 * objects, broken `toString`/`Symbol.toPrimitive`, or throwing `Symbol.toStringTag`).
 */
export function safeToString(value: unknown): string {
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return "[Unserializable]";
    }
  }
}

/**
 * Serializes a value to a valid JSON string without throwing on circular references
 * or BigInt. Intended for wire transport (`fetch` JSON body).
 * Throws a `TypeError` when `JSON.stringify` produces `undefined` (e.g. top-level
 * `undefined`, function, symbol, or `toJSON()` returning `undefined`).
 */
export function safeJsonStringify(value: unknown): string {
  const ancestors: object[] = [];
  const serialized = JSON.stringify(
    value,
    function (this: unknown, _key: string, val: unknown) {
      if (typeof val === "bigint") {
        return val.toString();
      }
      if (val !== null && typeof val === "object") {
        while (
          ancestors.length > 0 &&
          ancestors[ancestors.length - 1] !== this
        ) {
          ancestors.pop();
        }
        if (ancestors.includes(val)) {
          return "[Circular]";
        }
        ancestors.push(val);
      }
      return val;
    },
  );
  if (serialized === undefined) {
    throw new TypeError("Value cannot be serialized to JSON");
  }
  return serialized;
}

/**
 * Formats an arbitrary JS value into a safe summary string without serializing
 * object properties (preventing sensitive data leakage) and without throwing on
 * circular references, BigInt values, null-prototype objects, or broken
 * getters/`toJSON`/`toString` methods.
 */
export function formatUnknownValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Error) {
    try {
      const formatted = value.message
        ? `${value.name}: ${value.message}`
        : value.name;
      return formatted || "[Error]";
    } catch {
      return safeToString(value);
    }
  }
  if (value === null || typeof value !== "object") {
    return safeToString(value);
  }
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return "[Unserializable]";
  }
}
