import { ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InFlightCaller } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";

const CANCELLED_CODES = new Set([
  "ABORT_ERR",
  "actions.cancelled",
  "actions.authority_revoked",
  "actions.provider_stopped",
]);

const DENIED_CODES = new Set([
  "actions.forbidden",
  "actions.plugin_permission",
]);

/** Detects cancellation, revocation, or runtime stop across realms (including raw AbortError and cause chains). */
export function isCancelledError(error: unknown, seen = new Set<unknown>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  const candidate = error as { name?: unknown; code?: unknown; kind?: unknown; cause?: unknown };
  if (isAbortError(error)) return true;
  if (candidate.kind === "cancelled") return true;
  if (typeof candidate.code === "string") {
    if (CANCELLED_CODES.has(candidate.code)) return true;
    if (platformErrorKind(candidate.code) === "cancelled") return true;
  }
  if (error instanceof ActionError && error.kind === "cancelled") return true;
  return candidate.cause !== undefined && isCancelledError(candidate.cause, seen);
}

/** Detects cancellation, revocation, or permission denials across realms (including raw AbortError and cross-realm ActionError). */
export function isCancelledOrDenied(error: unknown, seen = new Set<unknown>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  const candidate = error as { name?: unknown; code?: unknown; kind?: unknown; cause?: unknown };
  if (isAbortError(error)) return true;
  if (candidate.kind === "cancelled" || candidate.kind === "forbidden") return true;
  if (typeof candidate.code === "string") {
    if (CANCELLED_CODES.has(candidate.code) || DENIED_CODES.has(candidate.code)) return true;
    const derived = platformErrorKind(candidate.code);
    if (derived === "cancelled" || derived === "forbidden") return true;
  }
  if (error instanceof ActionError && (error.kind === "cancelled" || error.kind === "forbidden")) return true;
  return candidate.cause !== undefined && isCancelledOrDenied(candidate.cause, seen);
}

/** Rethrows cancellation or revocation before a tolerant catch falls back to an empty result. */
export function rethrowIfCancelled(error: unknown): void {
  if (isCancelledError(error)) throw error;
}

/** Rethrows cancellation, revocation, or permission denials before a tolerant catch downgrades an error. */
export function rethrowIfCancelledOrDenied(error: unknown): void {
  if (isCancelledOrDenied(error)) throw error;
}

/** Detects invalid-input errors across realms so read-session never disguises bad arguments as reconcile-required. */
export function isInvalidInputError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; kind?: unknown };
  if (candidate.kind === "invalid") return true;
  if (typeof candidate.code === "string" && (candidate.code === "actions.input_invalid" || platformErrorKind(candidate.code) === "invalid")) return true;
  return error instanceof ActionError && error.kind === "invalid";
}

/** Builds a per-caller guard for `createInFlightCoalescer` from a route's or job's `beforeWrite` fence. */
export function codingInFlightCaller(beforeWrite: (() => Promise<void>) & { assert_current(): void; signal?: AbortSignal }): InFlightCaller {
  return {
    signal: beforeWrite.signal,
    assertCurrent: () => {
      beforeWrite.signal?.throwIfAborted();
      beforeWrite.assert_current();
    },
    beforeReturn: () => beforeWrite(),
  };
}
