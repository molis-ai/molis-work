import { actionReferenceOf, serviceAction, type ServiceCall } from "./actions.js";
import { type ActionAccount, type ActionMetadata, parseServiceSubjectId, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, ActionError, searchRevisionOf, type FileEntriesInput, type FileEntriesPage, type FileEntry, type SearchEntriesInput, type SearchEntriesPage, type SearchEntry, actionErrorFromAvailability, findSubjectReader, subjectContext, type ActionClient, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView, type SubjectReaderOwnerFilter } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DirectoryList, DirectoryListInput, DirectoryTools, DirectoryListSection } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { pageSize, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCaller, pageCursor } from "./pagination.js";
import { compareCodeUnits, isRecord } from "./json-value.js";
import { pluginErrors, type PluginManifest, isUiSubjectContextKind, type UiSubjectContextKind } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { settingsReadActions } from "./view-placement-declarations.js";

/** Skip `offset` rows, take `limit` in the plugin's order, then count the rest. Omit empty sections. */
export function directoryList(sections: readonly DirectoryListSection[], limit: number, offset = 0): DirectoryList {
  offset = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
  let room = Math.max(0, Number.isFinite(limit) ? Math.floor(limit) : 0), more = 0;
  const shown = sections.map(section => {
    const start = Math.min(offset, section.rows.length);
    offset -= start;
    const rows = section.rows.slice(start, start + room);
    room -= rows.length; more += section.rows.length - start - rows.length;
    return { ...section, rows };
  }).filter(section => section.rows.length);
  return { sections: shown, more };
}

/** For a complete collection of named rows. Owners with a paged store or richer matching can supply their own tools instead. */
export interface TitleDirectoryOptions {
  page?: string;
  add?: DirectoryTools["add"];
  states?: readonly ("waiting" | "running")[];
}

/** Shared directory controls. Each supported state has its own display label, independent of the plugin's text prefix. */
const directoryLabels = {
  search: "common.directory-list.search",
  state: "common.directory-list.state",
  all: "common.directory-list.all",
  waiting: "common.directory-list.waiting",
  running: "common.directory-list.running",
} as const satisfies Record<"search" | "state" | "all" | NonNullable<TitleDirectoryOptions["states"]>[number], `common.directory-list.${string}`>;

export function titleDirectory(sections: readonly DirectoryListSection[], input: DirectoryListInput, options: TitleDirectoryOptions = {}): DirectoryList {
  const { page = "directory", add, states } = options;
  const needle = input.search?.trim().toLowerCase();
  const selected = input.filters?.find(field => field.id === "state")?.value;
  const state = states?.find(value => value === selected);
  const matching = needle || state ? sections.map(section => ({ ...section, rows: section.rows.filter(row =>
    (!needle || row.title.toLowerCase().includes(needle)) && (!state || row.state === state)) })) : sections;
  const tools: DirectoryTools = { page, search: { key: directoryLabels.search }, ...(add && { add }) };
  if (states?.length) tools.filters = [{ id: "state", label: { key: directoryLabels.state }, choices: [
    { value: "all", label: { key: directoryLabels.all } },
    ...states.map(value => ({ value, label: { key: directoryLabels[value] } })),
  ] }];
  return { ...directoryList(matching, input.limit, input.offset), tools };
}

/** Use the owner's normal reads, then match before taking either a preview or a full-page window. */
export function bindTitleDirectoryHandler(definition: ActionDefinition<DirectoryListInput, DirectoryList>,
  list: (caller: ActionCallContext) => readonly DirectoryListSection[] | Promise<readonly DirectoryListSection[]>,
  options?: TitleDirectoryOptions): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => titleDirectory(await list(caller), input, options));
}

/** Return sections alone or opt into group tools. Count any rows omitted by a bounded store query separately. */
export type DirectoryContents = readonly DirectoryListSection[] | {
  sections: readonly DirectoryListSection[];
  tools?: DirectoryTools;
  more?: number;
  partial?: boolean;
};
export function bindDirectoryListHandler(definition: ActionDefinition<DirectoryListInput, DirectoryList>,
  list: (caller: ActionCallContext, input: DirectoryListInput) => DirectoryContents | Promise<DirectoryContents>): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => {
    const result = await list(caller, input);
    if (!("sections" in result)) return directoryList(result, input.limit);
    const shown = directoryList(result.sections, input.limit);
    return { sections: shown.sections, more: shown.more + (result.more ?? 0),
      ...(result.tools && { tools: result.tools }), ...(result.partial && { partial: true }) };
  });
}

function sourcePage<T extends SearchEntry | FileEntry>(entries: readonly T[], input: SearchEntriesInput, reader: string, source: "search" | "files") {
  const cursor = pageCursor(["text"], reader, [source]);
  const after = cursor.decode(input.cursor)?.[0];
  const size = pageSize(input.limit, entries.length || 1);
  const key = (entry: T) => `${entry.subject.kind}\u0000${entry.subject.id}`;
  const sorted = [...entries].sort((a, b) => compareCodeUnits(key(a), key(b)));
  for (let n = 1; n < sorted.length; n++) {
    if (key(sorted[n - 1]!) === key(sorted[n]!)) throw new ActionError(source === "search" ? "search.entry_duplicate" : "files.entry_duplicate", "Duplicate source entry identity", { text_key: "common.error.invalid" });
  }
  const revision = searchRevisionOf(sorted.map(entry => `${key(entry)}\u0000${entry.revision}`));
  const start = after === undefined ? 0 : sorted.findIndex(entry => key(entry) > after);
  const page = start < 0 ? [] : sorted.slice(start, start + size);
  return { entries: page, next_cursor: start >= 0 && start + page.length < sorted.length ? cursor.encode(key(page.at(-1)!)) : null, collection_revision: revision };
}

export function searchEntriesPage(entries: readonly SearchEntry[], input: SearchEntriesInput, reader: string): SearchEntriesPage & { collection_revision: string } {
  return sourcePage(entries, input, reader, "search");
}

export function fileEntriesPage(entries: readonly FileEntry[], input: FileEntriesInput, reader: string): FileEntriesPage {
  return sourcePage(entries, input, reader, "files");
}

export function bindSearchEntriesHandler(definition: ActionDefinition<SearchEntriesInput, SearchEntriesPage>,
  list: (caller: ActionCallContext) => readonly SearchEntry[] | Promise<readonly SearchEntry[]>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => searchEntriesPage(await list(caller), input, pageCaller(caller)), availability ? { availability } : undefined);
}

export function bindFileEntriesHandler(definition: ActionDefinition<FileEntriesInput, FileEntriesPage>,
  list: (caller: ActionCallContext) => readonly FileEntry[] | Promise<readonly FileEntry[]>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => fileEntriesPage(await list(caller), input, pageCaller(caller)), availability ? { availability } : undefined);
}

const invalid = (): never => { throw pluginErrors.declaration_invalid("Source presentation must contain bounded plain data", { key: "common.error.invalid" }); };

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

const text = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[<>\p{Cc}]/u.test(value);

/** Validate once at the platform boundary, without interpreting the integration's cursor. */
export function checkedSourcePresentationInput(value: unknown): SourcePresentationInput {
  if (!record(value) || Object.keys(value).some(key => key !== "cursor")) return invalid();
  const plain = (item: unknown, depth: number): boolean => depth < 24 && (item === null || typeof item === "string" || typeof item === "boolean"
    || typeof item === "number" && Number.isFinite(item) || Array.isArray(item) && item.every(child => plain(child, depth + 1))
    || record(item) && Object.values(item).every(child => plain(child, depth + 1)));
  if (value.cursor === undefined) return {};
  if (!plain(value.cursor, 0) || JSON.stringify(value.cursor).length > 16_384) return invalid();
  return { cursor: structuredClone(value.cursor) };
}

/** Closed output shared by every plugin. */
export function checkedSourcePresentation(value: unknown): SourcePresentation {
  if (!record(value) || Object.keys(value).some(key => !["scope_options", "conditional_request", "home_url"].includes(key))) return invalid();
  const { scope_options: options, conditional_request: conditional, home_url: home } = value;
  if (options !== undefined && (!Array.isArray(options) || options.some(option => !record(option)
    || Object.keys(option).some(key => key !== "value" && key !== "label") || !text(option.value, 200) || !text(option.label, 200))
    || new Set(options.map(option => option.value)).size !== options.length)) return invalid();
  if (conditional !== undefined && (typeof conditional !== "string" || !["etag", "last-modified", "unvalidated", "not-fetched"].includes(conditional))) return invalid();
  if (home !== undefined && home !== null) {
    if (!text(home, 2_048)) return invalid();
    let url: URL;
    try { url = new URL(home); } catch { return invalid(); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return invalid();
  }
  return structuredClone(value) as SourcePresentation;
}

// Text a plugin gives about another owner's object, for the person's own page (`ui.subject_context`, BL-911): the Manifest check,
// the read the Host calls for one kind, and the answer the page receives. Shared by the Manifest parser and the Host, so the two agree.

const READ_RULE = "this Manifest has no such read-only, user-facing (audience user) query action";

/** The refusals for `ui.subject_context`. Never throws. */
export function subjectContextProblems(parsed: PluginManifest): string[] {
  const declared: unknown = (parsed.ui as { subject_context?: unknown }).subject_context;
  if (declared === undefined) return [];
  if (!Array.isArray(declared) || declared.length === 0) return ["ui.subject_context must be a non-empty array"];
  const readables = settingsReadActions(parsed), seen = new Set<string>(), problems: string[] = [];
  for (const entry of declared) {
    if (!isRecord(entry) || Object.keys(entry).some(key => key !== "subject_kind" && key !== "action")) {
      problems.push("Each entry of ui.subject_context only takes subject_kind and action");
      continue;
    }
    const { subject_kind: kind, action } = entry;
    if (!isUiSubjectContextKind(kind)) {
      problems.push(`subject_kind in ui.subject_context must be a valid lowercase identifier (such as goal), not ${String(kind)}`);
      continue;
    }
    if (seen.has(kind)) problems.push(`ui.subject_context declares ${kind} twice`);
    seen.add(kind);
    if (typeof action !== "string" || !readables.has(action)) problems.push(`ui.subject_context ${kind} points to ${String(action)}, but ${READ_RULE}`);
  }
  return problems;
}

/** The Manifest's own read that gives text about one kind of object, or undefined when it declares none. */
export function subjectContextAction(manifest: PluginManifest, kind: UiSubjectContextKind): ActionDefinition | undefined {
  const declared = manifest.ui.subject_context?.find(entry => entry.subject_kind === kind);
  return declared ? manifest.actions?.find(action => action.capability_id === declared.action) : undefined;
}

/** The input the Host gives that read: exactly the object's id, under `<kind>_id`. */
export function subjectContextInput(kind: UiSubjectContextKind, id: string): Readonly<Record<string, string>> {
  return { [`${kind}_id`]: id };
}

/** A plugin's answer as the person's page receives it: its nonblank text, or null when absent. */
export function subjectContextText(answer: unknown): string | null {
  if (!isRecord(answer) || typeof answer.source_context !== "string") return null;
  const text = answer.source_context.trim();
  return text || null;
}

/** Preserve the entire text by default. Only the issuer sees the UTF-16 position; the requested size counts Unicode code points. */
export function subjectContextPage(input: Parameters<typeof subjectContext>[0], request: PageRequest, caller: ActionCallContext | string): ActionSubjectContext {
  const result = subjectContext(input);
  if (request.page_size === undefined && request.cursor == null) return result;
  const cursor = pageCursor(["integer", "integer"], typeof caller === "string" ? caller : pageCaller(caller), ["subject", input.subject.kind, input.subject.id, input.revision]);
  const position = cursor.decode(request.cursor);
  const start = position?.[0] ?? 0;
  const size = pageSize(request.page_size, position?.[1] ?? Number.MAX_SAFE_INTEGER);
  let end = start;
  for (let n = 0; end < input.content.length && n < size; n++) end += input.content.codePointAt(end)! > 0xffff ? 2 : 1;
  const more = end < input.content.length;
  return { ...result, content: input.content.slice(start, end), truncated: more || result.truncated, next_cursor: more ? cursor.encode(end, size) : null };
}

/**
 * The reader of one kind of thing of an outside service (`PluginMessageDeclaration`), by the shared subject protocol: `read` gets its name in the service and answers with
 * what it says now. The account it is read with is the one its id names, as the Host sees to; nobody has to name that beside it.
 */
export const serviceSubject = (id: string, kind: string,
  options: Pick<ActionMetadata, "title" | "description" | "title_text" | "description_text" | "tells_of"> & { account: ActionAccount & { send?: never } },
  read: (name: string, call: ServiceCall) => Promise<Pick<ActionSubjectContext, "revision" | "title" | "content"> & Partial<Pick<ActionSubjectContext, "omitted" | "url">>>) =>
  serviceAction(id, { ...options, effect: "read", input: SUBJECT_CONTEXT_INPUT_SCHEMA, output: SUBJECT_CONTEXT_OUTPUT_SCHEMA }, async (input, call, caller): Promise<ActionSubjectContext> => {
    const named = parseServiceSubjectId(input.subject_id);
    return named ? subjectContextPage({ subject: { kind, id: input.subject_id }, ...await read(named.name, call) }, input, caller) : call.refuse("not_found");
  }, { subject_kinds: [kind], input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE });

/**
 * Protocol discovery confers no authority; invocation keeps the original caller and exact provider. A caller that already discovered
 * its directory in this request passes it, so the reader is found without discovering again.
 * Header reads request the smallest text page for the title and revision and never follow its cursor.
 */
export async function resolveActionSubject(client: ActionClient, caller: ActionCallContext, subject: ActionSubject, directory?: readonly ActionView[], owner?: SubjectReaderOwnerFilter, mode: "full" | "header" = "full"): Promise<{ context: ActionSubjectContext; reader: ActionReference }> {
  const lookup = findSubjectReader(directory ?? await client.discover(caller), subject.kind, owner);
  if (lookup.found === "ambiguous") {
    throw new ActionError("actions.subject_ambiguous", "Multiple subject readers are available", {
      text_key: "common.error.subject-reader-ambiguous",
      details: {
        candidates: lookup.views.map(view => ({
          ...(view.provider.plugin_id ? { plugin_uuid: view.provider.plugin_id } : {}),
          provider_id: view.provider.provider_id,
          name: view.provider.title,
          ...(view.provider.summary ? { summary: view.provider.summary } : {}),
        })),
      },
    });
  }
  if (lookup.found !== "one") {
    const state = lookup.found === "unavailable" ? lookup.view.availability : undefined;
    if (state && !state.available) throw actionErrorFromAvailability(state);
    throw new ActionError("actions.subject_unavailable", "No reader for this subject", { text_key: "common.error.subject-unavailable" });
  }
  const selected = lookup.view;
  const reader = actionReferenceOf(selected);
  return { context: await readSubjectContext(client, caller, subject, reader, mode), reader };
}

/** Read the selected owner's current text, invoking its ordinary action with the original authority on every page. */
export async function readSubjectContext(client: Pick<ActionClient, "invoke">, caller: ActionCallContext, subject: ActionSubject, reader: ActionReference, mode: "full" | "header" = "full"): Promise<ActionSubjectContext> {
  const read = async (cursor?: string) => {
    caller.signal?.throwIfAborted();
    const page = await client.invoke(caller, reader, { subject_id: subject.id, ...(mode === "header" ? { page_size: 1 } : {}), ...(cursor !== undefined ? { cursor } : {}) }) as ActionSubjectContext;
    if (page.subject.kind !== subject.kind || page.subject.id !== subject.id) throw new ActionError("actions.subject_mismatch", "Subject does not match the selection", { text_key: "common.error.subject-mismatch" });
    return page;
  };
  const first = await read();
  if (mode === "header" || first.next_cursor == null) return first;
  const parts = [first.content], seen = new Set<string>();
  let page = first;
  while (page.next_cursor != null) {
    const token = page.next_cursor;
    if (typeof token !== "string" || !token || seen.has(token)) throw new ActionError("actions.output_invalid", "Invalid next_cursor", { text_key: "common.error.internal" });
    seen.add(token);
    page = await read(token);
    if (page.revision !== first.revision) throw new ActionError("actions.subject_changed", "Subject content changed during read", { text_key: "common.error.subject-changed" });
    parts.push(page.content);
  }
  // The last page tells what the owner left out; the first page's count does not carry over.
  const { omitted: _first, ...head } = first;
  return { ...head, content: parts.join(""), truncated: page.truncated, next_cursor: null, ...(page.omitted !== undefined ? { omitted: page.omitted } : {}) };
}
