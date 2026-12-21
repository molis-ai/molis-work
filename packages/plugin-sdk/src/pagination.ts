import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionExecutionContext, bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type WorkflowStartItem, type WorkflowStartPosition } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "./json-value.js";
import { collectPagesSync, finishCursorPage, pageSize, PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PresentationOverview, PresentationOverviewPage } from "@molis-ai/molis-work-contracts/platform/presentation";
import { isCodedFailure } from "./errors.js";

/** Stable, trusted identity only. Grants, call IDs and signals are evaluated afresh by each entry. */
export function pageCaller(caller: ActionCallContext & Partial<Pick<ActionExecutionContext, "current_action">>): string {
  const action = caller.current_action, scene = caller.scene_binding;
  return JSON.stringify([
    caller.actor_id, caller.audit_actor_id, caller.audience,
    Object.entries(caller.principal).sort(([left], [right]) => compareCodeUnits(left, right)),
    caller.project_id, caller.calling_plugin_uuid, caller.calling_install_id, caller.plugin_install_id, caller.host_plugin?.install_id,
    caller.delegated_by, caller.runtime_session_id, scene && [scene.scene_id, scene.binding_id],
    action && [action.provider_id, action.capability_id],
  ]);
}

type Field = "text" | "integer" | "number" | "nullableText" | "boolean";

type Position<T extends readonly Field[]> = { -readonly [K in keyof T]: T[K] extends "text" ? string : T[K] extends "nullableText" ? string | null :
  T[K] extends "boolean" ? boolean : number };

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

/** Read the owner’s preview in its published order. Each continuation goes through the same authority as the first read. */
export async function readPresentationOverview(read: (request: PageRequest) => Promise<PresentationOverviewPage>, signal: AbortSignal): Promise<PresentationOverview> {
  let header: PresentationOverviewPage | undefined;
  const subjects = await collectPages(async request => {
    const page = await read(request);
    header ??= page;
    return page;
  }, signal);
  const first = header!;
  return { ...(first.revision !== undefined ? { revision: first.revision } : {}), summary: first.summary, start: first.start, ...(first.lede ? { lede: first.lede } : {}),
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
    return { summary, ...(first ? header : { start: [], revision: header.revision }), items, next_cursor };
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

/** Encode a tuple cursor as base64url JSON. */
export function encodeTupleCursor(tuple: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(tuple), "utf8").toString("base64url");
}

/** Decode and validate a base64url JSON tuple cursor; returns null for absent/null cursor and calls `fail` on corruption. */
export function parseTupleCursor<T>(
  cursor: string | null | undefined,
  validate: (raw: unknown) => T | null,
  fail: () => never = () => { throw new ActionError("actions.input_invalid", "Invalid page cursor", { text_key: "common.error.invalid" }); },
): T | null {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor !== "string" || cursor.length === 0) fail();
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const valid = validate(parsed);
    if (valid === null) fail();
    return valid;
  } catch (error) {
    if (isCodedFailure(error)) throw error;
    fail();
  }
}
