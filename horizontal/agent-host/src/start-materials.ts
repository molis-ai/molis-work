import { createHash } from "node:crypto";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { citationAnchor, citationHeader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { platformErrorKind, type ActionProvider, type ActionSubject, type ActionSubjectContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions, type MaterialRef, type MaterialsReadInput, type MaterialsReadResult, type MaterialsReadWindow } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeActions, type KnowledgePieceName, type KnowledgeReadRequest, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import {
  AGENT_INLINE_PICKS_MAX, AGENT_PICK_HEAD_CHARS, AGENT_PICK_TEXT_CHARS, AGENT_PICKED_MATERIALS_MAX, AGENT_READ_REVISION_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, agentPickedMaterialKey, agentPickReadsMaterials, planTextMaterial,
  type AgentMaterialChecklistItem, type AgentMaterialsCheckRequest, type AgentMaterialsCheckResult, type AgentPickChangedPolicy, type AgentPickedMaterial,
  type AgentMaterialCite, type AgentStartRequest, type AgentTextMaterial, type AgentUnreadableMaterial,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";

/** One owner's exact reader of a kind (`isSubjectReader`): the action and the installation it belongs to. */
export type AgentSubjectReader = ExactActionReference & Pick<ActionProvider, "kind" | "plugin_install_id" | "plugin_id">;
/** A piece as its owner's own reader gave it, and which reader that was. */
export interface AgentOwnerRead { context: ActionSubjectContext; reader: AgentSubjectReader }

/**
 * How the person's picks are read, made as the caller itself reads them: its own call, grants and installation, never the round's and
 * never wider. A file or folder of the project's folders, a quote or a snapshot is read through the platform's materials service. Any
 * other piece goes through the reader the caller supplies: `knowledge.read`, which the piece's owner answers with the text as it is (a
 * plugin), or the owner's own reader of it, whole, as the caller reads it (the Assistant, as the person; it says which pieces it takes).
 */
export type AgentMaterialReaders = {
  materials(input: MaterialsReadInput): Promise<MaterialsReadResult>;
  /**
   * The definitions in one file of the project's folders, as the caller's own read of them gives them (`projects.workspace.symbols.read`):
   * how a pick of one definition (`range.anchor`) is found in the file as it is now. Absent: such a pick cannot be read.
   */
  symbols?(input: { workspace_id: string; path: readonly string[] }): Promise<WorkspaceSymbols>;
  /** When these reads end: the call they are made for. A read it stopped fails as that stop, never as a pick that cannot be read. */
  signal?: AbortSignal;
} & (
  | { knowledge(input: KnowledgeReadRequest): Promise<KnowledgeReadResponse>; owner?: never }
  | { owner(pick: AgentPickedMaterial, index: number): Promise<AgentOwnerRead>; knowledge?: never }
);

/**
 * One pick as it was read before the round (`readPickedMaterials`), without its text: what its envelope is built from, and what a caller
 * keeps to say how it was read. `ref` is the reference as read (a live one pinned to `revision`); `partial`: its reader holds more text.
 */
export type AgentPickRead = {
  pick: AgentPickedMaterial;
  ref: MaterialRef;
  revision: string;
  title: string;
  partial: boolean;
} & (
  /** `truncated`: a folder whose listing the workspace read stopped short of its end; the read is `partial` then, and goes as clipped. */
  | { via: "materials.read"; selection?: { start: number; end: number }; window?: MaterialsReadWindow; truncated?: true }
  | { via: "knowledge.read"; subject: KnowledgePieceName; total_chars: number; remaining: number; owner_truncated: boolean; end: number }
  | { via: "owner"; subject: ActionSubject; reader: AgentSubjectReader }
);
/** A pick as read, with its text when it was read with it. */
export type AgentPickText = AgentPickRead & { text?: string };
/** A pick that could not be read, and the reader's own refusal for a caller that words it itself (never sent on). */
export type AgentPickFailure = AgentUnreadableMaterial & { cause?: unknown };

export interface AgentPickReadOptions {
  /** What the caller does with a live pick whose file changed since it was picked (`AgentPickChangedPolicy`), unless the pick says its own. */
  changed: AgentPickChangedPolicy;
  /** How many picks, from the first, are read with their text; the rest are only checked, by their head. */
  with_text: number;
  /** The most text `knowledge.read` is asked for one pick; the rest stays with its owner, to read on. Absent: what the owner gives. */
  pick_chars?: number;
  signal?: AbortSignal;
}

/**
 * A caller's limits for its picks in a round. `inline`: how many travel with their text, the rest as one on-demand list. `pick_chars`:
 * the most of one pick's text that travels, the rest cut with where to read on (absent: all its reader gave). `material_chars`: the most
 * one pick takes in the round, its envelope included; past it it goes whole on demand (`planTextMaterial`).
 */
export interface AgentPickLimits { inline: number; pick_chars?: number; material_chars?: number }
/** The platform's limits, for a plugin's round (`AgentStartInput.materials`). */
export const AGENT_PICK_LIMITS: AgentPickLimits = { inline: AGENT_INLINE_PICKS_MAX, pick_chars: AGENT_PICK_TEXT_CHARS };

/** How one pick goes into a round: the caller's limits for it, its own name for it there, and where the model cites its lines. */
export interface AgentPickMaterialOptions extends Omit<AgentPickLimits, "inline"> {
  material_id?: string;
  /**
   * Whether a live pick pins the round to the revision it was read at (`pinnedMaterialRevisions`, C13): it then carries its `subject`,
   * `read_revision` and `material_ref`. False: it carries none of them, and a later read in the round reads the piece as it is then.
   */
  pins_round?: boolean;
  /**
   * The address this send's answer cites the pick by (SDK `citationAnchor`): its header gives the model the first line's address, to change
   * only the L number of, and how many lines its text has; the material records both as `cite`.
   */
  cite?: string;
}

/**
 * The start request with the person's picks read now and placed among the caller's own materials at `materials_at` (materials-ui-contract
 * §2, `C12..C14`), with the platform's limits (`AGENT_PICK_LIMITS`) and the caller's changed policy (`materials_changed`, `refuse` when
 * absent). Any pick that cannot be read refuses the round, naming every such pick, so the person can drop or replace them and keep their
 * draft and the rest. `picks`: the same picks as read, in order, before the model's envelope goes round them.
 */
export async function withPickedMaterials(request: AgentStartRequest, readers: AgentMaterialReaders | undefined, signal?: AbortSignal): Promise<{ request: AgentStartRequest; picks: readonly AgentPickText[] }> {
  const { materials: picks = [], materials_at, materials_changed, materials_cite, ...rest } = request;
  const own = rest.text_materials ?? [];
  if (materials_at !== undefined && (!Number.isSafeInteger(materials_at) || materials_at < 0 || materials_at > own.length)) {
    throw agentErrors.capability_unavailable("Picked materials position is outside the text materials", { key: "common.error.invalid" });
  }
  if (!picks.length) return { request: rest, picks: [] };
  assertPicks(picks);
  const limits = AGENT_PICK_LIMITS;
  const { reads, failed } = await readPickedMaterials(picks, readers, { changed: materials_changed ?? "refuse", with_text: limits.inline, pick_chars: limits.pick_chars, signal });
  if (failed.length) throw unreadablePicks(failed);
  const read = pickedTextMaterials(reads, limits, materials_cite), at = materials_at ?? 0;
  return { request: { ...rest, text_materials: [...own.slice(0, at), ...read, ...own.slice(at)] }, picks: reads };
}

/**
 * A plugin's check of picks it carries for a later round (`agent.materials.check`): read the same way as a start reads them, refused
 * the same way, and each one's reader and revision returned, as a supplement carries them. Nothing read is kept.
 */
export async function checkPickedMaterials(request: AgentMaterialsCheckRequest, readers: AgentMaterialReaders | undefined, signal?: AbortSignal): Promise<AgentMaterialsCheckResult> {
  const { materials: picks, changed, inline } = request;
  if (!picks.length) return { materials: [] };
  assertPicks(picks);
  const { reads, failed } = await readPickedMaterials(picks, readers, { changed, with_text: inline, pick_chars: AGENT_PICK_TEXT_CHARS, signal });
  if (failed.length) throw unreadablePicks(failed);
  return { materials: reads.map(read => {
    // A plugin's readers are the materials service and `knowledge.read`; a supplement names no other.
    if (read.via === "owner") throw agentErrors.capability_unavailable("A supplement carries only materials or knowledge reads", { key: "common.error.invalid" });
    return { via: read.via, ref: read.ref, read_revision: read.revision };
  }) };
}

function assertPicks(picks: readonly AgentPickedMaterial[]): void {
  if (picks.length > AGENT_PICKED_MATERIALS_MAX) throw agentErrors.capability_unavailable("Too many picked materials", { key: "common.error.invalid" });
  if (new Set(picks.map(pick => agentPickedMaterialKey(pick.ref))).size !== picks.length) {
    throw agentErrors.capability_unavailable("Duplicate picked material", { key: "workbench.agent-host.error.materials-duplicate" });
  }
}

/** The plugin-facing refusal of picks that cannot be read: each one named in `details.failed_materials`, never a reader's own words. */
function unreadablePicks(failed: readonly AgentPickFailure[]) {
  const listed = failed.map(({ cause: _cause, ...failure }): AgentUnreadableMaterial => failure), first = listed[0]!;
  return agentErrors.material_unreadable("Picked materials could not be read", listed.length === 1
    ? { key: "workbench.agent-host.error.material-unreadable", args: { title: first.title } }
    : { key: "workbench.agent-host.error.materials-unreadable", args: { title: first.title, count: listed.length } }, { failed_materials: listed });
}

/**
 * Reads each pick as the caller reads it, before anything is written. The first `with_text` are read with their text; one after them is
 * checked without its body: the materials service's head gives its revision, `knowledge.read` its first characters. A live pick keeps
 * the revision it was read at; a fixed version, a quote or a snapshot is read as that version. One whose file changed since it was picked
 * goes by its own `changed` policy, else the caller's. A pick of one definition in a file is found first (`findDefinition`) and read as
 * the whole lines it spans in the revision it was found in. Failures come back as data, each with its place, so each caller refuses its
 * own operation in its own words.
 */
export async function readPickedMaterials(picks: readonly AgentPickedMaterial[], readers: AgentMaterialReaders | undefined, options: AgentPickReadOptions): Promise<{ reads: AgentPickText[]; failed: AgentPickFailure[] }> {
  const reads: AgentPickText[] = [], failed: AgentPickFailure[] = [];
  for (const [index, pick] of picks.entries()) {
    // A call no longer running reads nothing more.
    options.signal?.throwIfAborted(); readers?.signal?.throwIfAborted();
    const fixed = fixedVersion(pick.ref);
    const fail = (failure: Pick<AgentUnreadableMaterial, "failure_kind" | "error_code">, cause?: unknown) => failed.push({ index, key: agentPickedMaterialKey(pick.ref), title: pick.title,
      ...failure, ...(fixed ? { version_uuid: fixed.version_uuid } : {}), ...(cause === undefined ? {} : { cause }) });
    // A caller the Host gave no readers cannot bring picks: each one is named, as one that cannot be read now.
    if (!readers) { fail({ failure_kind: "unavailable" }); continue; }
    const withText = index < options.with_text, changed = pick.changed ?? options.changed;
    let read: AgentPickText;
    try {
      if (agentPickReadsMaterials(pick.ref)) {
        const found = definitionOf(pick.ref) ? await findDefinition(pick.ref, readers, changed) : pick.ref;
        if (typeof found === "string") { fail({ failure_kind: found }); continue; }
        const got = await readers.materials({ ref: found, mode: withText ? "text" : "head" });
        // A definition was found in the revision it is pinned to now: a file that moved on since is not the lines found.
        if (found !== pick.ref && got.state === "changed") { fail({ failure_kind: "changed" }); continue; }
        // A live pick read before the round is the revision the person picked (`C13`), unless the caller takes the latest (Decision 70).
        if (got.ref.pin.mode === "current" && got.state === "changed" && changed === "refuse") { fail({ failure_kind: "changed" }); continue; }
        read = { via: "materials.read", pick, ref: readRef(found, got.read_revision), revision: got.read_revision, title: got.title || pick.title,
          partial: Boolean(got.window?.next_cursor || got.window?.start || got.truncated), ...(got.selection ? { selection: got.selection } : {}),
          ...(got.window ? { window: got.window } : {}), ...(got.truncated ? { truncated: true as const } : {}), ...(withText ? { text: got.text ?? "" } : {}) };
      } else if (readers.knowledge) {
        const max_chars = withText ? options.pick_chars : AGENT_PICK_HEAD_CHARS;
        const got = await readers.knowledge({ subject: pick.ref.subject, ...(max_chars === undefined ? {} : { max_chars }) });
        read = { via: "knowledge.read", pick, ref: readRef(pick.ref, got.revision), revision: got.revision, title: got.title || pick.title,
          partial: got.remaining > 0 || Boolean(got.owner_truncated), subject: got.ref ?? got.subject, total_chars: got.text.length + Math.max(0, got.remaining),
          remaining: got.remaining, owner_truncated: got.owner_truncated, end: got.end, ...(withText ? { text: got.text } : {}) };
      } else {
        // The owner's reader gives the piece as it is now, whole or as far as the owner gives it; there is no head to ask for.
        const { context, reader } = await readers.owner!(pick, index);
        read = { via: "owner", pick, ref: readRef(pick.ref, context.revision), revision: context.revision, title: context.title || pick.title, partial: context.truncated,
          subject: { kind: context.subject.kind, id: context.subject.id }, reader: { ...reader }, ...(withText ? { text: context.content } : {}) };
      }
    } catch (error) {
      // A call no longer running fails as itself, not as a pick that cannot be read.
      options.signal?.throwIfAborted(); readers.signal?.throwIfAborted();
      fail(failureOf(error), error);
      continue;
    }
    // A revision no round can name (`AGENT_READ_REVISION_CHARS`) is this pick's own failure, now, before anything is written.
    if (!read.revision || read.revision.length > AGENT_READ_REVISION_CHARS) {
      const cause = agentErrors.material_unreadable("Picked material revision is outside the text material limit",
        { key: "workbench.agent-host.error.material-unreadable", args: { title: pick.title } });
      fail({ failure_kind: "unavailable", error_code: cause.code }, cause);
      continue;
    }
    reads.push(read);
  }
  return { reads, failed };
}

/** A live pick of one definition in a file of the project's folders: its name (`range.anchor`), at its first line (`range.line`). */
const definitionOf = (ref: MaterialRef) => ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND && ref.pin.mode === "current" && ref.range?.anchor !== undefined;

/**
 * Finds a picked definition in its file as the caller's language service gives the file's definitions now, and names it as the whole
 * lines it spans in the revision they were given for. A file unchanged since the pick: the definition of that name at that line. A file
 * changed since: refused under `refuse`; under `read-latest`, the only definition of that name, else the one of that name at the same
 * line, else it cannot be told which (`changed`). None of that name is `not_found`; a file the service cannot read is refused by the
 * file's own reader, as any pick of it would be.
 */
async function findDefinition(ref: MaterialRef, readers: AgentMaterialReaders, changed: AgentPickChangedPolicy): Promise<MaterialRef | AgentUnreadableMaterial["failure_kind"]> {
  const file = parseWorkspaceFileSubjectId(ref.subject.id), { anchor, line } = ref.range!;
  if (!readers.symbols) return "unavailable";
  if (!file) return "not_found";
  const answer = await readers.symbols({ workspace_id: file.workspace_id, path: file.path });
  if (answer.outcome !== "symbols") {
    // Whether the file is gone or not the caller's is its reader's to say; one it can read and the service cannot is unavailable now.
    if (answer.outcome === "unreadable") await readers.materials({ ref: { subject: ref.subject, pin: ref.pin }, mode: "head" });
    return "unavailable";
  }
  const named = answer.symbols.filter(symbol => symbol.name === anchor);
  const atLine = line === undefined ? (named.length === 1 ? named[0] : undefined) : named.find(symbol => symbol.range.start.line + 1 === line);
  const same = ref.pin.mode === "current" && ref.pin.read_revision === answer.fingerprint;
  if (!same && changed === "refuse") return "changed";
  const found = same ? atLine : named.length === 1 ? named[0] : atLine;
  if (!found) return named.length && !same ? "changed" : "not_found";
  const { start, end } = found.range;
  return { subject: ref.subject, pin: { mode: "current", read_revision: answer.fingerprint }, range: { anchor: anchor!, line: start.line + 1, length: end.line - start.line + 1 } };
}

/**
 * The round's materials from picks read in order: the first `limits.inline` each with its text (`pickedTextMaterial`), the rest as one
 * on-demand list, each pinned to the revision it was checked at, so a later read in the round gets that same revision (S-41). With a
 * send's citation name (`AgentStartRequest.materials_cite`) each pick with its text is addressed by its place among the picks.
 */
export function pickedTextMaterials(reads: readonly AgentPickText[], limits: AgentPickLimits, cite?: string): AgentTextMaterial[] {
  const inline = reads.slice(0, limits.inline).map((read, at) => pickedTextMaterial(read, { ...limits, ...(cite ? { cite: citationAnchor(cite, at + 1) } : {}) }));
  const listed = reads.slice(limits.inline).map(listedPick);
  if (!listed.length) return inline;
  return [...inline, planTextMaterial({
    material_id: `selected-materials-overflow@${listed.length}`,
    title: "Selected materials on demand",
    ...fencedMaterialText({ source: "selected_materials", data: { total: reads.length, inline: inline.length, items: listed.map(({ title, pointer }) => ({ title, ...pointer })) } }),
    delivery: "on-demand",
    overflow_materials: listed.map(({ pointer: _pointer, ...item }) => item),
  })];
}

/** How much of a pick's own text a round takes: its first `pick_chars`, and whether that is only part of the piece. */
export function deliveredPick({ text = "", partial }: AgentPickText, pick_chars?: number): { slice: string; dropped: number; clipped: boolean } {
  const slice = pick_chars === undefined ? text : cutHead(text, pick_chars), dropped = text.length - slice.length;
  return { slice, dropped, clipped: partial || dropped > 0 };
}

/**
 * One pick in a round, in the one envelope every caller's picks go in: one JSON line fenced as untrusted material (S-13), naming the
 * reader that read it, what it read and at which revision, its title, whether its text goes only part way and where to read on, and the
 * caller's citation anchor when it has one; then its text as `lines`, split at each line feed (a carriage return stays in its line), so
 * line N is `lines[N - 1]` and joining them with line feeds gives the text exactly as read. Past the caller's `material_chars` it goes
 * whole through the round's reader.
 */
export function pickedTextMaterial(read: AgentPickText, options: AgentPickMaterialOptions = {}): AgentTextMaterial {
  const text = read.text ?? "", { slice, dropped, clipped } = deliveredPick(read, options.pick_chars);
  // A pick with no text has no line to cite.
  const lines = slice.split("\n"), source = options.cite && slice ? { anchor: options.cite, lines: lines.length } : undefined;
  const cite = source ? { cite: citationHeader(source) } : {};
  const meta = { delivery: clipped ? "clipped" as const : "full" as const, delivered_chars: slice.length, ...(source ? { cite: source } : {}) };
  if (read.via === "materials.read") {
    // Where to read on: the same reference (whole lines of a file read in full, by their range), or the window after this one. A folder
    // listing the workspace read stopped short goes as clipped too, but nothing reads further into it.
    const readOn = dropped > 0 || Boolean(read.window?.next_cursor || read.window?.start);
    const body = fencedMaterialText({ source: materialsActions.read.capability_id, ref: read.ref, revision: read.revision, title: read.title,
      ...(read.selection ? { selection: read.selection } : {}), ...(read.window ? { window: read.window } : {}), ...(read.truncated ? { truncated: true } : {}), clipped,
      ...(readOn ? { next: { ref: read.ref, mode: "text", ...(dropped === 0 && read.window?.next_cursor ? { cursor: read.window.next_cursor } : {}) } } : {}), ...cite, lines });
    return envelope(read, body, { ...meta, total_chars: text.length }, options);
  }
  if (read.via === "knowledge.read") {
    const body = fencedMaterialText({ source: knowledgeActions.read.capability_id, subject: read.subject, revision: read.revision, title: read.title, clipped,
      ...(clipped ? { remaining: read.remaining + dropped, owner_truncated: read.owner_truncated, next: { subject: read.subject, expected_revision: read.revision, offset: read.end - dropped } } : {}),
      ...cite, lines });
    return envelope(read, body, { ...meta, total_chars: read.total_chars }, options);
  }
  const body = fencedMaterialText({ source: read.reader.capability_id, subject: read.subject, revision: read.revision, title: read.title, clipped, ...cite, lines });
  return envelope(read, body, { ...meta, total_chars: text.length }, options);
}

// A reader's refusal, sorted by its structured code and kind into what the person can do about the pick (decision 90: these are the
// readers' own codes, never words; a platform code that came without its kind has the one the platform gives it). Anything else is a
// pick that cannot be read now.
const FORBIDDEN_CODES: ReadonlySet<string> = new Set(["actions.forbidden", "actions.plugin_permission", "knowledge.scope", "knowledge.excluded"]);
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(["actions.missing", "knowledge.unknown"]);
// The reader found the piece moved on from what the reference names (whole lines no longer in its file): the same as a changed pick.
const CHANGED_CODES: ReadonlySet<string> = new Set(["actions.subject_changed"]);
function failureOf(error: unknown): Pick<AgentUnreadableMaterial, "failure_kind" | "error_code"> {
  const record = error && typeof error === "object" ? error as { code?: unknown; kind?: unknown; category?: unknown } : undefined;
  const code = typeof record?.code === "string" ? record.code : undefined;
  const kind = typeof record?.kind === "string" ? record.kind : typeof record?.category === "string" ? record.category : code ? platformErrorKind(code) ?? "" : "";
  const failure_kind = code !== undefined && CHANGED_CODES.has(code) ? "changed"
    : kind === "forbidden" || (code !== undefined && FORBIDDEN_CODES.has(code)) ? "forbidden"
    // A reader's own `<owner>.not_found` code says the same as the shared kind.
    : kind === "not_found" || (code !== undefined && (NOT_FOUND_CODES.has(code) || code.endsWith(".not_found"))) ? "not_found" : "unavailable";
  return { failure_kind, ...(code ? { error_code: code } : {}) };
}

const fixedVersion = (ref: MaterialRef) => ref.pin.mode === "fixed" ? ref.pin.version : null;

/** What this round read: a live reference names the revision it got; a fixed one stays as it was. */
const readRef = (ref: MaterialRef, revision: string): MaterialRef => ref.pin.mode === "current" ? { ...ref, pin: { mode: "current", read_revision: revision } } : ref;

/** A pick past the inline ones, as the on-demand list names it, with the read that continues it. */
type Listed = AgentMaterialChecklistItem & { pointer: { capability_id: string; provider_id?: string; input: unknown } };

function listedPick(read: AgentPickText): Listed {
  const fixed = fixedVersion(read.pick.ref);
  const item = { material_id: pickId(read.pick, read.revision), title: read.title, material_ref: read.ref,
    ...(fixed ? { source_version_uuid: fixed.version_uuid } : {}), read_revision: read.revision, delivery: "on-demand" as const };
  if (read.via === "materials.read") return { ...item, pointer: { capability_id: materialsActions.read.capability_id, input: { ref: read.ref, mode: "text" } } };
  if (read.via === "knowledge.read") return { ...item, total_chars: read.total_chars,
    pointer: { capability_id: knowledgeActions.read.capability_id, input: { subject: read.subject, expected_revision: read.revision } } };
  return { ...item, pointer: { capability_id: read.reader.capability_id, provider_id: read.reader.provider_id, input: { subject_id: read.subject.id } } };
}

/** A pick's id in the round: its subject at the revision read, or a digest of its whole reference where that would be ambiguous or too long. */
export function pickId(pick: AgentPickedMaterial, revision: string): string {
  const { subject } = pick.ref, id = `${subject.kind}:${subject.id}@${revision}`;
  // A range or snapshot has its own identity, so distinct revisions stay distinct within the round reader's id limit.
  if (pick.ref.range || pick.ref.pin.mode === "snapshot" || revision.includes("@") || id.length > AGENT_TEXT_MATERIAL_ID_CHARS) {
    return createHash("sha256").update(JSON.stringify([agentPickedMaterialKey(pick.ref), revision])).digest("hex");
  }
  return id;
}

/** One inline pick as the round takes it, with where it came from and what was sent. */
function envelope(read: AgentPickRead, body: MaterialText, meta: { delivery: "full" | "clipped"; total_chars: number; delivered_chars: number; cite?: AgentMaterialCite },
  options: AgentPickMaterialOptions): AgentTextMaterial {
  const fixed = fixedVersion(read.pick.ref), { subject } = read.pick.ref;
  const origin = options.pins_round === false ? {} : { subject: { kind: subject.kind, id: subject.id }, read_revision: read.revision, material_ref: read.ref };
  const plain: AgentTextMaterial = { material_id: options.material_id ?? pickId(read.pick, read.revision), title: read.title, ...body, ...meta, ...origin };
  // The same envelope and bound as every text material: past the caller's room it goes whole through the round's reader.
  return planTextMaterial(fixed ? { ...plain, source_version_uuid: fixed.version_uuid } : plain, options.material_chars);
}
