/**
 * Serializes a value to a JSON string without throwing on circular references or BigInt.
 * Intended for wire transport (`fetch` JSON body) and formatting fallbacks.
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
  return serialized === undefined ? "undefined" : serialized;
}

/**
 * Formats an arbitrary JS value into a string without throwing on circular
 * references, BigInt values, or broken getters/`toJSON` methods.
 */
export function formatUnknownValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Error) {
    return value.message ? `${value.name}: ${value.message}` : value.name;
  }
  if (value === null || typeof value !== "object") {
    return String(value);
  }
  try {
    return safeJsonStringify(value);
  } catch {
    return String(value);
  }
}
