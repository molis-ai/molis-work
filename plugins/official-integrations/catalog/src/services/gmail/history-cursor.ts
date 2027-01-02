import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
/**
 * Gmail live-sync cursor protocol — pure, versioned, privacy-safe.
 *
 * Freezes how Molis Work interprets a persisted connector cursor and how one
 * bounded history.list page sequence becomes unique message ids + a final
 * cursor candidate. No HTTP, secrets, DB writes, or Item mutations.
 *
 * Google facts this module encodes:
 * - history ids increase but are not contiguous
 * - history.list returns changes *after* startHistoryId
 * - stale/invalid startHistoryId typically needs a full resync (HTTP 404)
 * - response high water is safe only after its final page; complete records can checkpoint earlier
 * - History.messages duplicates specific change arrays; use named fields only
 */

import { parseGmailScope, type GmailScope } from "./scope.js";

/** Live cursor schema version; a cursor of any other version is refused and its Source rebuilds the cursor. */
const GMAIL_LIVE_CURSOR_VERSION = 1;

/**
 * Max history.list pages per incremental run.
 * Later network code must stop at this cap — never loop unbounded.
 */
export const GMAIL_HISTORY_PAGE_LIMIT = 20;

/**
 * Max per-message detail fetches after ids are collected (full or incremental).
 */
const GMAIL_DETAIL_FETCH_LIMIT = 25;

const MAX_CURSOR_JSON_CHARS = 512;
const MAX_HISTORY_ID_DIGITS = 20;
const MAX_PAGE_TOKEN_CHARS = 2048;
const MAX_MESSAGE_ID_CHARS = 128;

/** Google history ids are unsigned integers serialized as decimal strings. */
const HISTORY_ID_RE = /^[1-9][0-9]{0,19}$/;
/** Shape gate only — real calendar validity is checked via UTC round-trip below. */
const ISO_AT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

type GmailLiveCursorProvenance = "history" | "full_sync";

/**
 * Versioned live progress facts only — no tokens, subjects, or raw provider bodies.
 */
export type GmailLiveCursor = {
  v: typeof GMAIL_LIVE_CURSOR_VERSION;
  historyId: string;
  mode: "live";
  /** ISO-8601 UTC time of the successful batch that produced this progress. */
  at: string;
  provenance: GmailLiveCursorProvenance;
  /** Non-secret source scope used to produce this cursor. */
  scope?: GmailScope;
  /** Profile identity used for direct-recipient attention matching. */
  account_email?: string;
  /** Next unread part of one immutable history record; historyId still excludes only complete records. */
  position?: { historyId: string; offset: number };
  /** Google's token of the next page of a full sync still under way; historyId is from before its first page. */
  listing?: string;
  /** That one lists only what is dated from then on. */
  within?: string;
};

type GmailFullSyncReason =
  | "missing"
  | "scope_changed"
  | "listing";

type GmailCursorInvalidReason =
  | "malformed"
  | "oversized"
  | "wrong_version"
  | "unsafe";

/** Closed entry decision after parsing an unknown persisted cursor. */
export type GmailSyncEntryDecision =
  | {
      decision: "full_sync";
      reason: GmailFullSyncReason;
      /** Where a full sync under way goes on. */
      from?: GmailLiveCursor;
    }
  | {
      decision: "incremental";
      cursor: GmailLiveCursor;
      maxPages: number;
      maxDetails: number;
    }
  | {
      decision: "invalid";
      reason: GmailCursorInvalidReason;
      /** Closed, secret-free message — never echoes raw cursor JSON. */
      message: string;
    };

/** One history.list page as typed facts (adapter maps JSON → this; pure code never fetches). */
type GmailHistoryPageFacts = {
  historyId?: unknown;
  nextPageToken?: unknown;
  history?: unknown;
};

/** Accumulator across a bounded page sequence within one incremental run. */
export type GmailHistoryReduceState = {
  messageIds: string[];
  /** Those of them that came in, and did not only get a label. */
  arrived: string[];
  pagesSeen: number;
  cursor: GmailLiveCursor;
  startHistoryId: string;
};

export type GmailHistoryPageDecision =
  | {
      kind: "continue";
      nextPageToken: string;
      messageIds: string[];
      arrived: string[];
      pagesSeen: number;
      cursor: GmailLiveCursor;
      startHistoryId: string;
    }
  | {
      kind: "complete";
      messageIds: string[];
      arrived: string[];
      /** Only consumed records (or the completely drained response) are covered. */
      candidateCursor: GmailLiveCursor;
      /** The batch stopped at its limit with history left after the candidate cursor. */
      more: boolean;
    }
  | {
      kind: "fail";
      reason:
        | "pagination_limit"
        | "missing_history_id"
        | "unsafe_page"
        | "incomplete";
      message: string;
    };

function fullSync(reason: GmailFullSyncReason): Extract<GmailSyncEntryDecision, { decision: "full_sync" }> {
  return {
    decision: "full_sync",
    reason,
  };
}
function invalid(
  reason: GmailCursorInvalidReason,
  message: string,
): GmailSyncEntryDecision {
  return { decision: "invalid", reason, message };
}


/** Validate a Google history id string without accepting placeholders. */
export function isValidGmailHistoryId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_HISTORY_ID_DIGITS &&
    HISTORY_ID_RE.test(value)
  );
}

/**
 * Accept only real canonical UTC instants (Z, regex-shaped, and calendar-valid).
 * Rejects impossible dates (e.g. Feb 30) that Date would otherwise roll over.
 * Never echoes the input value into caller-facing errors (callers use closed copy).
 */
function isValidAt(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 40) {
    return false;
  }
  const m = ISO_AT_RE.exec(value);
  if (!m) return false;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const frac = m[7];
  const ms = frac == null ? 0 : Number(frac.padEnd(3, "0").slice(0, 3));

  if (
    ![year, month, day, hour, minute, second, ms].every((n) =>
      Number.isFinite(n),
    )
  ) {
    return false;
  }

  const parsed = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (!Number.isFinite(parsed)) return false;

  const d = new Date(parsed);
  // Round-trip UTC components: rolled-over impossible dates fail here.
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day ||
    d.getUTCHours() !== hour ||
    d.getUTCMinutes() !== minute ||
    d.getUTCSeconds() !== second ||
    d.getUTCMilliseconds() !== ms
  ) {
    return false;
  }
  return true;
}

function isValidProvenance(value: unknown): value is GmailLiveCursorProvenance {
  return value === "history" || value === "full_sync";
}

function normalizeAccountEmail(value: unknown): string | undefined | null {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (
    !normalized
    || normalized.length > 254
    || /\s/.test(normalized)
    || !/^[^@]+@[^@]+$/.test(normalized)
  ) {
    return null;
  }
  return normalized;
}

function historyPosition(value: unknown, historyId: string): GmailLiveCursor["position"] | null {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !isValidGmailHistoryId(value.historyId)
    || BigInt(value.historyId) <= BigInt(historyId) || !Number.isSafeInteger(value.offset) || Number(value.offset) <= 0) return null;
  return { historyId: value.historyId, offset: Number(value.offset) };
}

/**
 * Build a versioned live cursor only from already-validated progress facts.
 * A record checkpoint or position must cover only details the caller successfully consumed.
 */
export function buildGmailLiveCursor(input: {
  historyId: string;
  at: string;
  provenance: GmailLiveCursorProvenance;
  scope?: GmailScope;
  accountEmail?: string;
  position?: GmailLiveCursor["position"];
  listing?: string;
  within?: string;
}): { ok: true; cursor: GmailLiveCursor } | { ok: false; message: string } {
  if (!isValidGmailHistoryId(input.historyId)) {
    return {
      ok: false,
      message: "Gmail live cursor requires a validated numeric historyId",
    };
  }
  if (!isValidAt(input.at)) {
    return {
      ok: false,
      message: "Gmail live cursor requires a bounded ISO-8601 UTC timestamp",
    };
  }
  if (!isValidProvenance(input.provenance)) {
    return {
      ok: false,
      message: "Gmail live cursor provenance must be history or full_sync",
    };
  }
  const accountEmail = normalizeAccountEmail(input.accountEmail);
  if (accountEmail === null) {
    return {
      ok: false,
      message: "Gmail live cursor account identity is invalid",
    };
  }
  const position = historyPosition(input.position, input.historyId);
  if (position === null) return { ok: false, message: "Gmail history record position is invalid" };
  const { listing, within } = input;
  if (listing !== undefined && (typeof listing !== "string" || !listing || listing.length > MAX_PAGE_TOKEN_CHARS || input.provenance !== "full_sync")) {
    return { ok: false, message: "Gmail live cursor list position is invalid" };
  }
  if (within !== undefined && (!listing || !isValidAt(within))) return { ok: false, message: "Gmail live cursor list range is invalid" };
  return {
    ok: true,
    cursor: {
      v: GMAIL_LIVE_CURSOR_VERSION,
      historyId: input.historyId,
      mode: "live",
      at: input.at,
      provenance: input.provenance,
      ...(input.scope ? { scope: input.scope } : {}),
      ...(accountEmail ? { account_email: accountEmail } : {}),
      ...(position ? { position } : {}),
      ...(listing ? { listing } : {}),
      ...(within ? { within } : {}),
    },
  };
}

/**
 * Parse an unknown persisted connector cursor into a closed sync entry decision.
 * Never throws raw JSON.
 */
export function decideGmailSyncFromCursor(raw: unknown): GmailSyncEntryDecision {
  // A new Source starts with no cursor (null or an empty object).
  if (raw == null || (isRecord(raw) && Object.keys(raw).length === 0)) {
    return fullSync("missing");
  }

  // Oversized payloads are rejected before deep inspection (privacy + DoS bound).
  if (typeof raw === "string") {
    if (raw.length > MAX_CURSOR_JSON_CHARS) {
      return invalid("oversized", "Gmail cursor payload exceeds the safe size bound");
    }
    return invalid("malformed", "Gmail cursor must be a JSON object");
  }

  if (!isRecord(raw)) {
    return invalid("malformed", "Gmail cursor must be a JSON object");
  }

  try {
    if (JSON.stringify(raw).length > MAX_CURSOR_JSON_CHARS + (typeof raw.listing === "string" ? MAX_PAGE_TOKEN_CHARS : 0)) {
      return invalid("oversized", "Gmail cursor payload exceeds the safe size bound");
    }
  } catch {
    return invalid("unsafe", "Gmail cursor could not be measured safely");
  }

  const historyId = raw.historyId;
  const mode = raw.mode;

  if (raw.v !== GMAIL_LIVE_CURSOR_VERSION) {
    return invalid(
      "wrong_version",
      "Gmail live cursor version is not supported",
    );
  }

  if (mode !== "live") {
    return invalid("malformed", "Gmail live cursor mode must be live");
  }

  if (!isValidGmailHistoryId(historyId)) {
    return invalid("unsafe", "Gmail live cursor historyId is not a safe progress id");
  }

  if (!isValidAt(raw.at)) {
    return invalid("malformed", "Gmail live cursor timestamp is missing or invalid");
  }

  if (!isValidProvenance(raw.provenance)) {
    return invalid("malformed", "Gmail live cursor provenance is missing or invalid");
  }

  const parsedScope = raw.scope == null ? undefined : parseGmailScope(raw.scope);
  if (parsedScope === null) {
    return invalid("malformed", "Gmail live cursor scope is not supported");
  }
  const scope = parsedScope ?? undefined;
  const accountEmail = normalizeAccountEmail(raw.account_email);
  if (accountEmail === null) {
    return invalid("malformed", "Gmail live cursor account identity is invalid");
  }

  const built = buildGmailLiveCursor({
    historyId,
    at: raw.at,
    provenance: raw.provenance,
    scope,
    accountEmail,
    position: raw.position as GmailLiveCursor["position"],
    listing: raw.listing as string | undefined,
    within: raw.within as string | undefined,
  });
  if (!built.ok) {
    return invalid("unsafe", built.message);
  }
  if (built.cursor.listing) return { ...fullSync("listing"), from: built.cursor };

  return {
    decision: "incremental",
    cursor: built.cursor,
    maxPages: GMAIL_HISTORY_PAGE_LIMIT,
    maxDetails: GMAIL_DETAIL_FETCH_LIMIT,
  };
}

/** A source range change requires one complete snapshot before history resumes. */
export function decideGmailScopeChangeRecovery(): GmailSyncEntryDecision {
  return fullSync("scope_changed");
}

type HistoryChangeMessage = { message?: { id?: unknown } };

/**
 * Collect unique message ids from named Gmail history change fields only, and which of them came in: a mail that is new, or that was moved into the inbox.
 * Ignores the generic `messages` array (it duplicates specific change rows).
 * Does not surface deletions — Feed items are not deleted by this protocol.
 */
function collectGmailHistoryMessageIds(history: readonly unknown[]): { ids: string[]; arrived: ReadonlySet<string> } {

  const seen = new Set<string>(), arrived = new Set<string>();
  const out: string[] = [];

  const pushId = (id: unknown, came: boolean) => {
    if (typeof id !== "string") return;
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > MAX_MESSAGE_ID_CHARS) return;
    if (came) arrived.add(trimmed);
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };

  const takeFromChanges = (changes: unknown, came: (row: Record<string, unknown>) => boolean) => {
    if (!Array.isArray(changes)) return;
    for (const row of changes) {
      if (!isRecord(row)) continue;
      const msg = (row as HistoryChangeMessage).message;
      if (!isRecord(msg)) continue;
      pushId(msg.id, came(row));
    }
  };

  for (const record of history) {
    if (!isRecord(record)) continue;
    // Named change types only:
    // - messagesAdded / labelsAdded → candidate ids for Feed ingest
    // - messages (generic) → ignored (duplicates the specific arrays)
    // - messagesDeleted → ignored (this milestone never deletes Feed items)
    takeFromChanges(record.messagesAdded, () => true);
    takeFromChanges(record.labelsAdded, ({ labelIds }) => Array.isArray(labelIds) && labelIds.includes("INBOX"));
  }

  return { ids: out, arrived };
}

type HistoryMetadata = { at: string; scope?: GmailScope; accountEmail?: string };
const unsafeHistoryPage = (): GmailHistoryPageDecision => ({ kind: "fail", reason: "unsafe_page", message: "Gmail history page cannot establish safe progress" });

function historyBatch(state: GmailHistoryReduceState, metadata: HistoryMetadata, more: boolean, position?: GmailLiveCursor["position"]): GmailHistoryPageDecision {
  const built = buildGmailLiveCursor({ historyId: state.cursor.historyId, provenance: "history", ...metadata, position });
  return built.ok ? { kind: "complete", messageIds: state.messageIds, arrived: state.arrived, candidateCursor: built.cursor, more }
    : { kind: "fail", reason: "incomplete", message: built.message };
}

/** Consume at most 25 distinct candidates, retaining the next offset inside a record with many messages. */
function consumeHistoryRecords(state: GmailHistoryReduceState, history: unknown, metadata: HistoryMetadata, ceiling: string): GmailHistoryPageDecision | null {
  if (history !== undefined && !Array.isArray(history)) return unsafeHistoryPage();
  const seen = new Set(state.messageIds);
  for (const record of history ?? []) {
    if (!isRecord(record) || !isValidGmailHistoryId(record.id) || BigInt(record.id) <= BigInt(state.cursor.historyId) || BigInt(record.id) > BigInt(ceiling)) return unsafeHistoryPage();
    const position = state.cursor.position;
    if (position && position.historyId !== record.id) return unsafeHistoryPage();
    const { ids, arrived } = collectGmailHistoryMessageIds([record]);
    const offset = position?.offset ?? 0;
    if (offset > ids.length) return unsafeHistoryPage();
    for (let index = offset; index < ids.length; index++) {
      const id = ids[index]!;
      if (!seen.has(id) && state.messageIds.length === GMAIL_DETAIL_FETCH_LIMIT) {
        return historyBatch(state, metadata, true, index ? { historyId: record.id, offset: index } : undefined);
      }
      if (arrived.has(id)) state.arrived.push(id);
      if (seen.has(id)) continue;
      seen.add(id); state.messageIds.push(id);
    }
    state.cursor = { ...state.cursor, historyId: record.id, position: undefined };
  }
  return null;
}

/** A bounded batch checkpoints complete records; only a drained final page may use the response high water. */
export function reduceGmailHistoryPage(
  state: GmailHistoryReduceState,
  page: GmailHistoryPageFacts,
  metadata: HistoryMetadata,
): GmailHistoryPageDecision {
  const next = { messageIds: state.messageIds.slice(), arrived: state.arrived.slice(), pagesSeen: state.pagesSeen + 1, cursor: state.cursor, startHistoryId: state.startHistoryId };
  if (next.pagesSeen > GMAIL_HISTORY_PAGE_LIMIT) return { kind: "fail", reason: "pagination_limit", message: "Gmail history pagination exceeded the fixed page cap" };
  const token = page.nextPageToken;
  if ((token != null && token !== "" && (typeof token !== "string" || token.length > MAX_PAGE_TOKEN_CHARS))
    || !isValidGmailHistoryId(page.historyId) || BigInt(page.historyId) < BigInt(state.cursor.historyId)) return unsafeHistoryPage();
  const batch = consumeHistoryRecords(next, page.history, metadata, page.historyId);
  if (batch) return batch;
  if (token != null && token !== "") {
    if (next.pagesSeen === GMAIL_HISTORY_PAGE_LIMIT || next.messageIds.length === GMAIL_DETAIL_FETCH_LIMIT) {
      return next.cursor.position || next.cursor.historyId === state.startHistoryId ? unsafeHistoryPage() : historyBatch(next, metadata, true);
    }
    return { kind: "continue", nextPageToken: token, ...next };
  }
  if (next.cursor.position) return unsafeHistoryPage();
  next.cursor = { ...next.cursor, historyId: page.historyId };
  return historyBatch(next, metadata, false);
}

export function initialGmailHistoryReduceState(cursor: GmailLiveCursor): GmailHistoryReduceState {
  return { messageIds: [], arrived: [], pagesSeen: 0, cursor, startHistoryId: cursor.historyId };
}
