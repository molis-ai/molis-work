import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionExecutionContext, bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type WorkflowStartItem, type WorkflowStartPosition } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "./json-value.js";
import { collectPagesSync, finishCursorPage, pageSize, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PresentationOverview, PresentationOverviewPage } from "@molis-ai/molis-work-contracts/platform/presentation";
import { isCodedFailure } from "./errors.js";

/** Stable, trusted identity only. Grants, call IDs and signals are evaluated afresh by each entry. */
export function pageCaller(caller: ActionCallContext & Partial<Pick<ActionExecutionContext, "current_action">>): string {
  const action = caller.current_action, use = caller.judgment_use;
  return JSON.stringify([
    caller.actor_id, caller.audit_actor_id, caller.audience,
    Object.entries(caller.principal).sort(([left], [right]) => compareCodeUnits(left, right)),
    caller.project_id, caller.calling_plugin_uuid, caller.calling_install_id, caller.plugin_install_id, caller.host_plugin?.install_id,
    caller.delegated_by, caller.runtime_session_id, use?.use_id,
    action && [action.provider_id, action.capability_id],
  ]);
}

type Field = "text" | "integer" | "number" | "nullableText" | "boolean";

type FieldValue<F extends Field> = F extends "text" ? string : F extends "nullableText" ? string | null : F extends "boolean" ? boolean : number;

type Position<T extends readonly Field[]> = { -readonly [K in keyof T]: FieldValue<T[K]> };

const processKey = randomBytes(32);

const invalid = () => new ActionError("actions.input_invalid", "Invalid page cursor", { text_key: "common.error.invalid" });

/** Only the issuer interprets a position. A durable owner can supply its persisted 256-bit key. */
export function pageCursor<const T extends readonly Field[]>(fields: T, reader: string, resource: readonly unknown[], key: Uint8Array = processKey) {
  const binding = Buffer.from(JSON.stringify([reader, resource, fields]));
  return {
    encode(...position: Position<T>): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(binding);
      const bytes = Buffer.concat([cipher.update(JSON.stringify(position), "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
    },
    decode(token: string | null | undefined, invalidToken: () => Error = invalid): Position<T> | null {
      if (token == null) return null;
      try {
        const bytes = Buffer.from(token, "base64url");
        if (bytes.length <= 28 || bytes.toString("base64url") !== token) throw invalid();
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAAD(binding);
        decipher.setAuthTag(bytes.subarray(12, 28));
        const value: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
        if (!Array.isArray(value) || value.length !== fields.length || !fields.every((type, i) => {
          const part: unknown = value[i];
          if (type === "integer") return Number.isSafeInteger(part);
          if (type === "number") return Number.isFinite(part);
          if (type === "boolean") return typeof part === "boolean";
          return typeof part === "string" || (type === "nullableText" && part === null);
        })) throw invalid();
        return value as Position<T>;
      } catch { throw invalidToken(); }
    },
  };
}

/** Stop waiting even when a provider has not settled its current request. Remove each subscription on settlement. */
function readPage<T>(read: (request: PageRequest) => Promise<Page<T>>, request: PageRequest, signal: AbortSignal): Promise<Page<T>> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      read(request).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    } catch (error) {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    }
  });
}

/** Iterate a provider's pages in order. Release the event loop between continuations so a disconnect can be delivered. */
export async function* readPages<T>(read: (request: PageRequest) => Promise<Page<T>>, signal: AbortSignal): AsyncGenerator<Page<T>> {
  let cursor: string | null = null;
  const cursors = new Set<string>();
  do {
    signal.throwIfAborted();
    const page: Page<T> = await readPage(read, cursor === null ? {} : { cursor }, signal);
    signal.throwIfAborted();
    cursor = page.next_cursor;
    if (cursor !== null) {
      if (typeof cursor !== "string" || cursors.has(cursor)) throw new ActionError("actions.output_invalid", "Invalid next_cursor", { text_key: "common.error.internal" });
      cursors.add(cursor);
    }
    yield page;
    if (cursor !== null) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => {
        if (typeof setImmediate === "function") setImmediate(resolve);
        else setTimeout(resolve, 0);
      });
    }
  } while (cursor !== null);
}

/** Aggregate a provider's pages only when the consumer needs the entire result. */
export async function collectPages<T>(read: (request: PageRequest) => Promise<Page<T>>, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  for await (const page of readPages(read, signal)) for (const item of page.items) items.push(item);
  return items;
}

/**
 * Read the owner’s preview in its published order. Each continuation goes through the same authority as the first read. `wanted` is how many
 * the reader has a place for: it stops there where the owner says how many there are in all, and reads on where it does not.
 */
export async function readPresentationOverview(read: (request: PageRequest) => Promise<PresentationOverviewPage>, signal: AbortSignal, wanted?: number): Promise<PresentationOverview> {
  let header: PresentationOverviewPage | undefined;
  const subjects: PresentationOverview["subjects"] = [];
  for await (const page of readPages(async request => {
    const answer = await read(wanted === undefined ? request : { ...request, page_size: wanted });
    header ??= answer;
    return answer;
  }, signal)) {
    for (const item of page.items) subjects.push(item);
    if (wanted !== undefined && header!.total !== undefined && subjects.length >= wanted) break;
  }
  const first = header!;
  return { ...(first.total !== undefined && first.total > subjects.length ? { total: first.total } : {}), ...(first.revision !== undefined ? { revision: first.revision } : {}), summary: first.summary, start: first.start, ...(first.lede ? { lede: first.lede } : {}),
    ...(first.outline ? { outline: first.outline } : {}), subjects };
}

/** Page a collection in the owner's key order, including after deletion of the last row. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, defaultSize: number, key: (row: T) => string, reader: string, resource: readonly unknown[]): Page<T> {
  const size = pageSize(request.page_size, defaultSize);
  const cursor = pageCursor(["text"], reader, ["collection", ...resource]);
  const after = cursor.decode(request.cursor)?.[0];
  const remaining = rows.map(row => ({ row, key: key(row) })).filter(entry => after === undefined || entry.key > after);
  remaining.sort((left, right) => compareCodeUnits(left.key, right.key));
  const page = remaining.slice(0, size);
  return { items: page.map(entry => entry.row), next_cursor: remaining.length > size ? cursor.encode(page[page.length - 1]!.key) : null };
}

/** Pages of rows in the order given. The rows must stay the same from one page to the next. */
export function pageInOrder<T>(rows: readonly T[], request: PageRequest, defaultSize: number, reader: string, resource: readonly unknown[]): Page<T> {
  const { items, next_cursor } = pageByKey(rows.map((row, at) => ({ key: String(at).padStart(9, "0"), row })), request, defaultSize, entry => entry.key, reader, resource);
  return { items: items.map(entry => entry.row), next_cursor };
}

function subjectCompare(a: { readonly kind: string; readonly id: string }, b: { readonly kind: string; readonly id: string }): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return compareCodeUnits(a.id, b.id);
}

function isKeySorted(subjects: readonly { readonly kind: string; readonly id: string }[]): boolean {
  for (let i = 1; i < subjects.length; i++) {
    if (subjectCompare(subjects[i - 1]!, subjects[i]!) > 0) return false;
  }
  return true;
}

/** For owners with a composed preview in memory. Smoothly continues even when a cursor anchor row was deleted between pages. */
export function bindPresentationOverviewHandler(definition: ActionDefinition<PageRequest, PresentationOverviewPage>, defaultSize: number,
  read: (input: PageRequest, caller: ActionExecutionContext) => PresentationOverview | Promise<PresentationOverview>,
  availability?: ActionHandlerBinding["availability"] | Pick<ActionHandlerBinding, "availability">): ActionHandlerBinding {
  return bindActionHandler(definition, async (request, caller) => {
    const size = pageSize(request.page_size, defaultSize);
    const cursor = pageCursor(["text", "text", "integer"], pageCaller(caller), ["presentation.overview", definition.capability_id]);
    const position = cursor.decode(request.cursor);
    const { subjects, summary, ...header } = await read(request, caller);
    const first = position === null;
    let start = 0;
    if (!first) {
      const exact = subjects.findIndex(subject => subject.kind === position[0] && subject.id === position[1]);
      if (exact >= 0) {
        start = exact + 1;
      } else if (isKeySorted(subjects)) {
        const anchor = { kind: position[0], id: position[1] };
        const nextIndex = subjects.findIndex(subject => subjectCompare(subject, anchor) > 0);
        start = nextIndex < 0 ? subjects.length : nextIndex;
      } else {
        start = Math.min(Math.max(0, position[2] - 1), subjects.length);
      }
    }
    const items = subjects.slice(start, start + size);
    const end = start + items.length;
    const next_cursor = end < subjects.length && items.length > 0
      ? cursor.encode(items[items.length - 1]!.kind, items[items.length - 1]!.id, end)
      : null;
    return { summary, ...(first ? { ...header, ...(next_cursor === null ? {} : { total: subjects.length }) } : { start: [], revision: header.revision }), items, next_cursor };
  }, typeof availability === "function" ? { availability } : availability);
}

/** The same position for in-memory and storage-backed content stations. */
export const workflowListCursor = (caller: ActionCallContext) => pageCursor(["nullableText", "text"], pageCaller(caller), ["workflow.list"]);

/** Newest dated items first, then the unique ID. The cursor remains usable after its item is removed. */
export function workflowStartPage(items: readonly WorkflowStartItem[], request: PageRequest, defaultSize: number, caller: ActionCallContext): Page<WorkflowStartItem> {
  const size = pageSize(request.page_size, defaultSize);
  const cursor = workflowListCursor(caller);
  const compare = (a: WorkflowStartPosition, b: WorkflowStartPosition) => {
    const first = a.at ?? "", second = b.at ?? "";
    if (first !== second) return first > second ? -1 : 1;
    return compareCodeUnits(a.item_id, b.item_id);
  };
  const after = cursor.decode(request.cursor);
  const ordered = items.filter(item => !after || compare(item, { at: after[0], item_id: after[1] }) > 0).sort(compare);
  const page = ordered.slice(0, size), last = page.at(-1);
  return { items: page, next_cursor: last && ordered.length > size ? cursor.encode(last.at, last.item_id) : null };
}

export { collectPagesSync, finishCursorPage, pageSize, PAGE_REQUEST_PROPERTIES };

export type JsonTupleField = "string" | "number" | "integer" | "nullableString" | "boolean";

type JsonTupleFieldValue<F extends JsonTupleField> =
  F extends "string" ? string :
  F extends "nullableString" ? string | null :
  F extends "boolean" ? boolean :
  number;

export type JsonTupleValues<T extends readonly JsonTupleField[]> = {
  -readonly [K in keyof T]: JsonTupleFieldValue<T[K]>;
};

export type TupleKeyPart = string | number | null;

const defaultCursorFail = (): never => {
  throw new ActionError("actions.input_invalid", "Invalid page cursor", { text_key: "common.error.invalid" });
};

function matchesJsonTupleField(value: unknown, kind: JsonTupleField): boolean {
  if (kind === "string") return typeof value === "string";
  if (kind === "nullableString") return value === null || typeof value === "string";
  if (kind === "integer") return typeof value === "number" && Number.isSafeInteger(value);
  if (kind === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "boolean";
}

/** Decode and validate a plain JSON-array tuple cursor (preserving wire format). Returns `null` when absent. */
export function parseJsonTupleCursor<const F extends readonly JsonTupleField[]>(
  cursor: string | null | undefined,
  spec: F,
  fail?: () => never,
): JsonTupleValues<F> | null;
export function parseJsonTupleCursor<T>(
  cursor: string | null | undefined,
  spec: (raw: unknown) => T | null,
  fail?: () => never,
): T | null;
export function parseJsonTupleCursor(
  cursor: string | null | undefined,
  spec: readonly JsonTupleField[] | ((raw: unknown) => unknown),
  fail: () => never = defaultCursorFail,
): unknown {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor !== "string" || cursor.length === 0) fail();
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (typeof spec === "function") {
      const valid = spec(parsed);
      if (valid === null) fail();
      return valid;
    }
    if (!Array.isArray(parsed) || parsed.length !== spec.length
      || !spec.every((kind, index) => matchesJsonTupleField(parsed[index], kind))) {
      fail();
    }
    return parsed;
  } catch (error) {
    if (isCodedFailure(error)) throw error;
    fail();
  }
}

/** Validate `page_size` (clamped to `Number.MAX_SAFE_INTEGER - 1` for `size + 1` fetches) and decode a JSON tuple cursor. */
export function pageWindow<const F extends readonly JsonTupleField[]>(
  request: PageRequest,
  defaultSize: number,
  cursorSpec: F,
  fail?: (reason: "page_size" | "cursor") => never,
): { readonly size: number; readonly after: JsonTupleValues<F> | null };
export function pageWindow<T>(
  request: PageRequest,
  defaultSize: number,
  cursorSpec: (raw: unknown) => T | null,
  fail?: (reason: "page_size" | "cursor") => never,
): { readonly size: number; readonly after: T | null };
export function pageWindow(
  request: PageRequest,
  defaultSize: number,
  cursorSpec: readonly JsonTupleField[] | ((raw: unknown) => unknown),
  fail?: (reason: "page_size" | "cursor") => never,
): { readonly size: number; readonly after: unknown } {
  const requested = request.page_size ?? defaultSize;
  if (typeof requested !== "number" || !Number.isSafeInteger(requested) || requested < 1) {
    if (fail) fail("page_size");
    throw new ActionError("actions.input_invalid", "Invalid page_size", { text_key: "common.error.invalid" });
  }
  const after = typeof cursorSpec === "function"
    ? parseJsonTupleCursor(request.cursor, cursorSpec, fail ? () => fail("cursor") : undefined)
    : parseJsonTupleCursor(request.cursor, cursorSpec, fail ? () => fail("cursor") : undefined);
  return { size: Math.min(requested, Number.MAX_SAFE_INTEGER - 1), after };
}

/** Lexicographically compare two tuple keys using deterministic UTF-16 code unit order for strings. */
export function compareTupleKeys(
  left: readonly TupleKeyPart[],
  right: readonly TupleKeyPart[],
  descending = false,
): number {
  const sign = descending ? -1 : 1;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index]!, b = right[index]!;
    if (a === b) continue;
    if (a === null) return -1 * sign;
    if (b === null) return 1 * sign;
    if (typeof a === "string" && typeof b === "string") return compareCodeUnits(a, b) * sign;
    if (typeof a === "number" && typeof b === "number") return (a < b ? -1 : 1) * sign;
    return (typeof a < typeof b ? -1 : 1) * sign;
  }
  return (left.length - right.length) * sign;
}

/** Finish a `size + 1` page fetch with a JSON-array tuple cursor and optional row-to-item mapping. */
export function finishMappedPage<R>(
  rows: readonly R[],
  size: number,
  key: (row: R) => readonly unknown[],
): Page<R>;
export function finishMappedPage<R, T>(
  rows: readonly R[],
  size: number,
  key: (row: R) => readonly unknown[],
  map: (row: R) => T,
): Page<T>;
export function finishMappedPage<R, T = R>(
  rows: readonly R[],
  size: number,
  key: (row: R) => readonly unknown[],
  map?: (row: R) => T,
): Page<T> {
  const page = finishCursorPage(rows, size, last => JSON.stringify(key(last)));
  return map ? { items: page.items.map(map), next_cursor: page.next_cursor } : page as unknown as Page<T>;
}

/** Standard JSON Schema descriptor for `{ items: T[], next_cursor: string | null }` paged action outputs. */
export function pageOutputSchema<const I>(itemSchema: I) {
  return {
    type: "object" as const,
    properties: {
      items: { type: "array" as const, items: itemSchema },
      next_cursor: { type: ["string", "null"] as const },
    },
    required: ["items", "next_cursor"] as const,
  };
}
