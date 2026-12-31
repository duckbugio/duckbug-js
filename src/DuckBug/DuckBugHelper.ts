import type { DuckBugErrorEvent, IngestJsonValue } from "../contract";
import { SDK_IDENTITY } from "../sdkIdentity";

export type StacktraceFrame = {
  index: number;
  content: string;
};

export type Stacktrace = {
  raw: string;
  frames: StacktraceFrame[];
};

type ParsedError = {
  file: string;
  line: number;
  stacktrace: Stacktrace;
  context: unknown;
};

function tryJsonObjectFromMessage(message: string): IngestJsonValue | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return null;
  }
  try {
    const v = JSON.parse(message) as unknown;
    if (v !== null && typeof v === "object") {
      return v as IngestJsonValue;
    }
  } catch {
    /* ignore */
  }
  return null;
}

const ERROR_HEADER_PREFIX_RE = /^[A-Za-z_$][\w$]*:\s/;
const PROTOCOL_HOST_ONLY_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/]+$/i;
const BARE_URL_FRAME_RE = /^((?:https?|file):\/\/.+):(\d+):(\d+)$/i;

function makeFrameLocation(
  rawFile: string,
  rawLine: string,
): { file: string; line: number } | null {
  const file = rawFile
    .trim()
    .replace(/^file:\/\//, "")
    .replace(/^\/+/, "");
  if (!file) {
    return null;
  }
  return {
    file,
    line: Number.parseInt(rawLine, 10),
  };
}

function parseV8StackFrame(
  lineStr: string,
): { file: string; line: number } | null {
  const trimmed = lineStr.trim();
  if (!trimmed.startsWith("at ")) {
    return null;
  }

  // V8 / Node / Chrome: "at fn (file:line:col)" or "at file:line:col"
  const parenMatch = trimmed.match(/\(([^)]+):(\d+):(\d+)\)/);
  if (parenMatch?.[1] && parenMatch[2]) {
    return makeFrameLocation(parenMatch[1], parenMatch[2]);
  }
  const bareAtMatch = trimmed.match(/^at\s+(?:async\s+)?(.+?):(\d+):(\d+)$/);
  if (bareAtMatch?.[1] && bareAtMatch[2]) {
    return makeFrameLocation(bareAtMatch[1], bareAtMatch[2]);
  }
  const fallbackAtMatch = trimmed.match(/([^:()\s]+):(\d+):(\d+)/);
  if (fallbackAtMatch?.[1] && fallbackAtMatch[2]) {
    return makeFrameLocation(fallbackAtMatch[1], fallbackAtMatch[2]);
  }
  return null;
}

function parseNonV8StackFrame(
  lineStr: string,
): { file: string; line: number } | null {
  const trimmed = lineStr.trim();
  if (!trimmed || trimmed.startsWith("at ")) {
    return null;
  }

  // Bare URL frame (e.g. anonymous Safari/JSC stack): "https://example.com/app.js:42:10"
  // Checked before "@" parsing so URLs containing "@" in their path (e.g. /@vite/ or /@scope/) are not truncated.
  const bareUrlMatch = trimmed.match(BARE_URL_FRAME_RE);
  if (bareUrlMatch?.[1] && bareUrlMatch[2]) {
    return makeFrameLocation(bareUrlMatch[1], bareUrlMatch[2]);
  }

  // Firefox / Safari (SpiderMonkey / JavaScriptCore): "fn@url:line:col" or "@url:line:col"
  const atSignIndex = trimmed.indexOf("@");
  if (atSignIndex !== -1) {
    const prefix = trimmed.slice(0, atSignIndex);
    if (!ERROR_HEADER_PREFIX_RE.test(prefix) && !prefix.includes("://")) {
      const location = trimmed.slice(atSignIndex + 1).trim();
      const fullMatch = location.match(/^(.+):(\d+):(\d+)$/);
      if (fullMatch?.[1] && fullMatch[2]) {
        return makeFrameLocation(fullMatch[1], fullMatch[2]);
      }
      const lineOnlyMatch = location.match(/^(.+):(\d+)$/);
      if (
        lineOnlyMatch?.[1] &&
        lineOnlyMatch[2] &&
        !PROTOCOL_HOST_ONLY_RE.test(lineOnlyMatch[1])
      ) {
        return makeFrameLocation(lineOnlyMatch[1], lineOnlyMatch[2]);
      }
    }
    return null;
  }

  return null;
}

function findFirstStackFrame(
  stackLines: string[],
): { file: string; line: number } | null {
  for (const lineStr of stackLines) {
    const parsedFrame = parseV8StackFrame(lineStr);
    if (parsedFrame) {
      return parsedFrame;
    }
  }

  for (const lineStr of stackLines) {
    const parsedFrame = parseNonV8StackFrame(lineStr);
    if (parsedFrame) {
      return parsedFrame;
    }
  }

  return null;
}

function parseStacktrace(stack: string | undefined): {
  file: string;
  line: number;
  stacktrace: Stacktrace;
} {
  let file = "unknown";
  let line = 0;
  let stacktrace: Stacktrace;

  if (stack) {
    const stackLines = stack.split("\n");
    const parsedFrame = findFirstStackFrame(stackLines);
    if (parsedFrame) {
      file = parsedFrame.file;
      line = parsedFrame.line;
    }

    stacktrace = {
      raw: stack,
      frames: stackLines
        .filter((lineStr) => lineStr.trim())
        .map((lineStr, index) => ({
          index,
          content: lineStr.trim(),
        })),
    };
  } else {
    stacktrace = {
      raw: "",
      frames: [],
    };
    file = "unknown";
    line = 0;
  }

  return { file, line, stacktrace };
}

function parseContext(contextStr: string | undefined): unknown {
  if (!contextStr) {
    return null;
  }

  try {
    return JSON.parse(contextStr);
  } catch {
    return { message: contextStr };
  }
}

export function parseError(error: Error): ParsedError {
  const { file, line, stacktrace } = parseStacktrace(error.stack);
  const context = parseContext(error.message);

  return {
    file,
    line,
    stacktrace,
    context,
  };
}

export type ProcessErrorOptions = {
  handled?: boolean;
  mechanism?: string;
  platform?: string;
};

/**
 * Builds a canonical DuckBug error event: {@link error.message} is the primary
 * `message` field; `tag` is sent as `dTags` for grouping/search.
 */
export function processError(
  error: Error,
  tag: string,
  time: number,
  options?: ProcessErrorOptions,
): DuckBugErrorEvent {
  const parsed = parseError(error);
  const message =
    typeof error.message === "string" && error.message.length > 0
      ? error.message
      : "Error";
  const mechanism =
    typeof options?.mechanism === "string" &&
    options.mechanism.trim().length > 0
      ? options.mechanism
      : "manual";

  const event: DuckBugErrorEvent = {
    time,
    message,
    stacktrace: parsed.stacktrace,
    stacktraceAsString: error.stack ?? "",
    file: parsed.file,
    line: parsed.line,
    exception: {
      type: error.name,
      message: error.message,
    },
    handled: options?.handled ?? true,
    mechanism,
    sdk: { ...SDK_IDENTITY },
  };

  if (
    typeof options?.platform === "string" &&
    options.platform.trim().length > 0
  ) {
    event.platform = options.platform;
  }

  if (tag.length > 0) {
    event.dTags = [tag];
  }

  const fromJson = tryJsonObjectFromMessage(error.message);
  if (fromJson) {
    event.extra = fromJson;
  }

  return event;
}
