import type {
  DuckBugErrorEvent,
  DuckBugLogEvent,
  DuckBugTransactionEvent,
} from "../contract";
import { SDK_IDENTITY } from "../sdkIdentity";
import { ensureEventId } from "./ensureEventId";
import { sanitizeIngestPayload } from "./sanitizeIngestPayload";
import {
  type StrippableIngestSection,
  stripIngestSections,
} from "./stripIngestSections";

export type FinalizeIngestOptions = {
  extraSensitiveKeys?: string[];
  stripSections?: StrippableIngestSection[];
};

type IngestEvent =
  | DuckBugLogEvent
  | DuckBugErrorEvent
  | DuckBugTransactionEvent;

function withDefaultSdk<E extends IngestEvent>(event: E): E {
  if (event.sdk !== undefined) {
    return event;
  }
  return { ...event, sdk: { ...SDK_IDENTITY } } as E;
}

/**
 * default sdk → strip → sanitize → eventId (duckbug-sdk-spec pipeline before beforeSend).
 */
export function finalizeIngestEvent(
  event: DuckBugLogEvent,
  options?: FinalizeIngestOptions,
): DuckBugLogEvent;
export function finalizeIngestEvent(
  event: DuckBugErrorEvent,
  options?: FinalizeIngestOptions,
): DuckBugErrorEvent;
export function finalizeIngestEvent(
  event: DuckBugTransactionEvent,
  options?: FinalizeIngestOptions,
): DuckBugTransactionEvent;
export function finalizeIngestEvent(
  event: IngestEvent,
  options: FinalizeIngestOptions = {},
): IngestEvent {
  const withSdk = withDefaultSdk(event);
  const stripped = stripIngestSections(withSdk, options.stripSections);
  const sanitized = sanitizeIngestPayload(stripped, options.extraSensitiveKeys);
  return ensureEventId(sanitized);
}
