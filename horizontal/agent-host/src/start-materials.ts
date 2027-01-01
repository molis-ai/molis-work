import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { citationAnchor, citationHeader, t as uiText, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { platformErrorKind, type ActionProvider, type ActionSubject, type ActionSubjectContext, type ExactActionReference, ActionError, type ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions, type MaterialRef, type MaterialsReadInput, type MaterialsReadResult, type MaterialsReadWindow } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeActions, type KnowledgePieceName, type KnowledgeReadRequest, type KnowledgeReadResponse, type KnowledgeStandingRequest, type KnowledgeStandingResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { newestRun, trailOf, type AgentToolActivity, actionOfSource, AGENT_INLINE_PICKS_MAX, AGENT_PICK_HEAD_CHARS, AGENT_PICK_TEXT_CHARS, AGENT_READ_REVISION_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, agentPickedMaterialKey, agentPickReadsMaterials, planTextMaterial, type AgentMaterialChecklistItem, type AgentMaterialsCheckRequest, type AgentMaterialsCheckResult, type AgentPickChangedPolicy, type AgentPickedMaterial, type AgentMaterialCite, type AgentStartRequest, type AgentTextMaterial, type AgentUnreadableMaterial, type AgentRoundSkill, type AgentRunSkillRead, agentRoundOver, STOPPED_ROUND_MATERIAL_PREFIX, type AgentCommandOutput, type AgentReviewReceipt, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionView, type AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillCatalogActions, type SkillBodyReadAnswer, type SkillBodyReadResult, type SkillCatalogEntry, type SkillConnectionBinding, type SkillResourceContent, type SkillReadRefusal } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { AgentReviewQueue } from "./reviews.js";
import { agentTool, handsOut } from "./tool-catalog.js";
import { fencedByDigest } from "./rounds/going-on.js";
import { CHOSEN_SKILL } from "./run-prompts.js";
import { within } from "./within.js";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import type { AgentStartAuthority } from "./index.js";

/** One owner's exact reader of a kind (`isSubjectReader`): the action and the installation it belongs to. */
export type AgentSubjectReader = ExactActionReference & Pick<ActionProvider, "kind" | "plugin_install_id" | "plugin_id">;

/** A piece as its owner's own reader gave it, and which reader that was. */
interface AgentOwnerRead { context: ActionSubjectContext; reader: AgentSubjectReader }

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
  /** `truncated`: a folder whose listing the workspace read stopped short of its end, or a document that says more than was read out of it; the read is `partial` then, and goes as clipped. */
  | { via: "materials.read"; selection?: { start: number; end: number }; window?: MaterialsReadWindow; truncated?: true; issues?: readonly string[] }
  | { via: "knowledge.read"; subject: KnowledgePieceName; total_chars: number; remaining: number; owner_truncated: boolean; end: number }
  | { via: "owner"; subject: ActionSubject; reader: AgentSubjectReader }
);

/** A pick as read, with its text when it was read with it. */
export type AgentPickText = AgentPickRead & { text?: string };

/** A pick that could not be read, and the reader's own refusal for a caller that words it itself (never sent on). */
export type AgentPickFailure = AgentUnreadableMaterial & { cause?: unknown };

interface AgentPickReadOptions {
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
interface AgentPickLimits { inline: number; pick_chars?: number; material_chars?: number }

/** The platform's limits, for a plugin's round (`AgentStartInput.materials`). */
export const AGENT_PICK_LIMITS: AgentPickLimits = { inline: AGENT_INLINE_PICKS_MAX, pick_chars: AGENT_PICK_TEXT_CHARS };

/** How one pick goes into a round: the caller's limits for it, its own name for it there, and where the model cites its lines. */
interface AgentPickMaterialOptions extends Omit<AgentPickLimits, "inline"> {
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
  const read = pickedTextMaterials(reads, limits, materials_cite ? sha256Json(reads.map(read => [read.ref, read.revision])).slice(0, 8) : undefined), at = materials_at ?? 0;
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
          ...(got.window ? { window: got.window } : {}), ...(got.truncated ? { truncated: true as const } : {}), ...(got.issues ? { issues: got.issues } : {}), ...(withText ? { text: got.text ?? "" } : {}) };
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
 * citation name (`AgentStartRequest.materials_cite`) each pick with its text is addressed by its place among the picks.
 */
export function pickedTextMaterials(reads: readonly AgentPickText[], limits: AgentPickLimits, cite?: string): AgentTextMaterial[] {
  const inline = reads.slice(0, limits.inline).map((read, at) => pickedTextMaterial(read, { ...limits, ...(cite ? { cite: citationAnchor(cite, at + 1) } : {}) }));
  const listed = reads.slice(limits.inline).map(listedPick);
  if (!listed.length) return inline;
  return [...inline, planTextMaterial({
    material_id: `selected-materials-overflow@${listed.length}`,
    title: "Selected materials on demand",
    ...fencedByDigest({ source: "selected_materials", data: { total: reads.length, inline: inline.length, items: listed.map(({ title, pointer }) => ({ title, ...pointer })) } }),
    delivery: "on-demand",
    overflow_materials: listed.map(({ pointer: _pointer, ...item }) => item),
    quotes: listed.map(item => item.material_ref!), lists: true, told_once: true,
  })];
}

/** A conversation that goes on is written to several times as its last round is put away, and on a slow computer one read can meet more than one of those. */
const LOOKS = 5;

/** An owner that is slow, busy or restarting says nothing of the source: it is asked again. */
const SAYS_NOTHING: ReadonlySet<unknown> = new Set(["timeout", "conflict", "rate_limited", "upstream", "internal", "cancelled", "actions.service_unavailable", "actions.provider_stopped"]);
export const saysNothing = (error: unknown) => !(error instanceof ActionError) || SAYS_NOTHING.has(error.kind ?? platformErrorKind(error.code)) || SAYS_NOTHING.has(error.code) || error.code === "knowledge.unreadable" && error.details?.state === "unknown";
/** The platform is closing: nobody answers for the source, and what was told of it is there when the person comes back. */
const closing = (error: unknown) => error instanceof ActionError && error.code === "actions.host_closed";
/** Its owner says it is archived, which the person can have done long before they opened it. */
export const saysArchived = (error: unknown) => error instanceof ActionError && error.code === "knowledge.unreadable" && error.details?.state === "archived";

/**
 * The sources a caller can no longer read (`AgentStartAuthority.sourceStands`). A stopped start answers nothing for them. An owner that does not
 * answer in time cannot vouch for its own: what repeats it goes, and the round starts. One whose source changed while it was read is asked again, `LOOKS` times in all.
 * A Skill is asked for by the catalog the round chooses from.
 * An action by what an Agent of `runtimeId` may call for the caller now.
 * `during` a round (`AgentStartExecution.goneSources`): nothing is sent while an owner has not said, `ms` at most.
 */
export async function goneSources({ sourceStands, skillCatalog, revocationSignal, actions }: Pick<AgentStartAuthority, "sourceStands" | "skillCatalog" | "revocationSignal" | "actions">,
  quotes: readonly MaterialRef[], ms: number, runtimeId: string, during?: "any" | "archived"): Promise<MaterialRef[]> {
  const stands = async (quote: MaterialRef): Promise<unknown> => {
    const action = actionOfSource(quote);
    if (action) return (await (await actions?.(runtimeId))?.discover())?.some(({ capability_id, provider, availability }) => capability_id === action.capability_id && provider.provider_id === action.provider_id && availability.available);
    if (!skillCatalog || !isSkillSource(quote)) return sourceStands ? (await sourceStands(quote), true) : false;
    const [plugin_id, skill_id, install_id] = JSON.parse(quote.subject.id) as [string, string, string], ref: SkillSelection = { source: { kind: "plugin", plugin_id }, skill_id, install_id };
    return skillStands(quote, await skillCatalog.list(skillCatalog.consumer, [ref]));
  };
  const asked = await Promise.all(quotes.map(async quote => {
    const say = async (late: AbortSignal): Promise<unknown> => {
      for (;;) {
        try { return await stands(quote); }
        catch (error) { if (closing(error) || !saysNothing(error)) throw error; }
        await new Promise(again => setTimeout(again, 200));
        late.throwIfAborted(); revocationSignal?.throwIfAborted();
      }
    };
    const look = (left = LOOKS): Promise<unknown> => within(ms, () => stands(quote)).catch(error => { if ((error as { kind?: unknown } | undefined)?.kind !== "conflict" || left === 1) throw error; return look(left - 1); });
    try { return await (during ? within(ms, say) : look()) ? undefined : quote; }
    catch (error) { revocationSignal?.throwIfAborted(); if (closing(error)) throw error; return during === "archived" && saysArchived(error) ? undefined : quote; }
  }));
  return asked.filter(quote => quote !== undefined);
}

/** Each time holds the answers up for the slow ones by half a second: a busy computer is through in a few, and slow owners would otherwise use up the time there is. */
const TOGETHER = 4;

/**
 * Asks the knowledge service whether a source still stands, for `AgentStartAuthority.sourceStands`. What is asked about at the same moment goes in
 * one call for each kind: what can be read here is looked up once, not again for every source a long conversation was told of. Those not answered for
 * in time are asked about again together, `TOGETHER` times in all while that answers for any; then each is asked about alone, and waited for alone.
 * An answer without the source is that of one kept from AI.
 */
export function standsInKnowledge(ask: (input: KnowledgeStandingRequest) => Promise<KnowledgeStandingResponse>): (subject: ActionSubject) => Promise<void> {
  type Asked = Map<string, { subject: ActionSubject; answers: { resolve(): void; reject(error: unknown): void }[] }>;
  const keyOf = ({ kind, id }: ActionSubject) => JSON.stringify([kind, id]), waiting = new Map<string, Asked>();
  const send = async (asked: Asked, time = 1) => {
    try {
      const { standing, waiting: late } = await ask({ subjects: [...asked.values()].map(({ subject: { kind, id } }) => ({ kind, id })) });
      const said = new Map(standing.map(one => [keyOf(one.subject), one.refused])), left: Asked = new Map(late.flatMap(subject => { const key = keyOf(subject), one = asked.get(key); return one ? [[key, one]] : []; }));
      for (const again of left.size < asked.size && time < TOGETHER ? [left] : [...left].map(one => new Map([one]))) if (again.size) void send(again, time + 1);
      for (const [key, { answers }] of asked) {
        if (left.has(key)) continue;
        const refused = said.has(key) ? said.get(key) : { code: "knowledge.excluded", kind: "forbidden" as const, state: null };
        for (const { resolve, reject } of answers) if (!refused) resolve();
          else reject(new ActionError(refused.code, "The source cannot be read any more", { text_key: "common.error.subject-unavailable",
            ...(refused.kind === null ? {} : { kind: refused.kind }), ...(refused.state === null ? {} : { details: { state: refused.state } }) }));
      }
    } catch (error) { for (const { answers } of asked.values()) for (const { reject } of answers) reject(error); }
  };
  return subject => new Promise((resolve, reject) => {
    let asked = waiting.get(subject.kind);
    if (!asked) {
      const going: Asked = asked = new Map();
      waiting.set(subject.kind, going);
      setImmediate(() => { waiting.delete(subject.kind); void send(going); });
    }
    const key = keyOf(subject), one = asked.get(key) ?? { subject, answers: [] };
    one.answers.push({ resolve, reject }); asked.set(key, one);
  });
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
    const body = fencedByDigest({ source: materialsActions.read.capability_id, ref: read.ref, revision: read.revision, title: read.title,
      ...(read.selection ? { selection: read.selection } : {}), ...(read.window ? { window: read.window } : {}), ...(read.truncated ? { truncated: true } : {}), ...(read.issues ? { issues: read.issues } : {}), clipped,
      ...(readOn ? { next: { ref: read.ref, mode: "text", ...(dropped === 0 && read.window?.next_cursor ? { cursor: read.window.next_cursor } : {}) } } : {}), ...cite, lines });
    return envelope(read, body, { ...meta, total_chars: text.length }, options);
  }
  if (read.via === "knowledge.read") {
    const body = fencedByDigest({ source: knowledgeActions.read.capability_id, subject: read.subject, revision: read.revision, title: read.title, clipped,
      ...(clipped ? { remaining: read.remaining + dropped, owner_truncated: read.owner_truncated, next: { subject: read.subject, expected_revision: read.revision, offset: read.end - dropped } } : {}),
      ...cite, lines });
    return envelope(read, body, { ...meta, total_chars: read.total_chars }, options);
  }
  const body = fencedByDigest({ source: read.reader.capability_id, subject: read.subject, revision: read.revision, title: read.title, clipped, ...cite, lines });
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
    return sha256Json([agentPickedMaterialKey(pick.ref), revision]);
  }
  return id;
}

/** One inline pick as the round takes it, with where it came from and what was sent. */
function envelope(read: AgentPickRead, body: MaterialText, meta: { delivery: "full" | "clipped"; total_chars: number; delivered_chars: number; cite?: AgentMaterialCite },
  options: AgentPickMaterialOptions): AgentTextMaterial {
  const fixed = fixedVersion(read.pick.ref), { subject } = read.pick.ref;
  const origin = options.pins_round === false ? {} : { subject: { kind: subject.kind, id: subject.id }, read_revision: read.revision, material_ref: read.ref };
  const plain: AgentTextMaterial = { material_id: options.material_id ?? pickId(read.pick, read.revision), title: read.title, ...body, ...meta, ...origin, quotes: [read.ref], told_once: true };
  // The same envelope and bound as every text material: past the caller's room it goes whole through the round's reader.
  return planTextMaterial(fixed ? { ...plain, source_version_uuid: fixed.version_uuid } : plain, options.material_chars);
}

/**
 * The shared Skill catalog for one round, bound by the Host (`system.skills`, specs/archive/capability-pack/contract-design.md §3.1). The Host
 * reads it as the plugin starting the round, except the references its own delegation named, which it reads as the delegating person;
 * each reader is asked at most once per call, and the round calls `list` and `readBodies` once each, never per reference (§3.4).
 */
export interface AgentRoundSkillCatalog {
  /** The round's frozen named list (`ActionCallContext.skill_round.named`): what `frozen.skills[].named` records. */
  readonly named: readonly SkillSelection[];
  /**
   * Who reads Skills in this plugin's rounds, as the Host bound it: the plugin's declared scene (its Manifest's `memory_scene`), or `agent`
   * when it declares none (BL-b44-coding-scene-enum). Whether the round works in a folder does not change who reads.
   */
  readonly consumer: string;
  list(consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillSelection[]): Promise<SkillCatalogEntry[]>;
  readBodies(consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillSelection[]): Promise<SkillBodyReadResult[]>;
}

/**
 * The catalog as the round's own `system.skills` reads list it, given the Skills its role works with (`ActionSkillRound.assembled`). A round
 * not offered the catalog (not registered, switched off or not granted to its caller) lists none; any other failure refuses the round.
 */
export type AgentRoleSkillList = (consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillRef[]) => Promise<readonly SkillCatalogEntry[]>;

/** Only the body is a method. Account labels and reference paths travel as separate data for this start. */
type ResolvedSkill = AgentRoundSkill & {
  connections?: SkillConnectionBinding[];
  resources?: string[];
};

interface RoundSkillsInput {
  selected: readonly SkillSelection[];
  catalog: AgentRoundSkillCatalog | undefined;
  consumer: NonNullable<ActionSkillRound["consumer"]>;
  /** The Runtime reports Skills as unsupported: no Skill can be frozen. */
  unsupported: boolean;
}

/**
 * Freezes a round's Skills (§3.1, §3.2) from the shared catalog in one read, as each Skill is now, in the order they were chosen: the order the round
 * reads them. Every reference resolves or the round does not start; nothing is skipped (SKP-07). A Skill's `tools` only describe it, so they are
 * never compared here and never widen the role (the adapter registers only what the role has).
 */
export async function freezeRoundSkills(input: RoundSkillsInput): Promise<ResolvedSkill[]> {
  const { selected } = input;
  const keys = selected.map(skillSelectionKey);
  if (new Set(keys).size !== keys.length) throw agentErrors.capability_unavailable("Duplicate skill selection", { key: "workbench.agent-host.error.skills-duplicate" });
  if (!selected.length) return [];
  if (input.unsupported) throw agentErrors.capability_unavailable("Runtime does not support skills", { key: "workbench.agent-host.error.skills-unsupported" });
  const named = new Set((input.catalog?.named ?? []).map(skillSelectionKey));
  return catalogSkills(selected, input, named);
}

/** A Skill among the sources a text of the conversation repeats (`AgentTextMaterial.quotes`): its id there is its exact reference. */
export const skillSource = (ref: SkillSelection): MaterialRef => ({ subject: { kind: "skill", id: skillSelectionKey(ref) }, pin: { mode: "current", read_revision: "" } });
export const isSkillSource = ({ subject }: MaterialRef): boolean => subject.kind === "skill";
/** Whether that Skill can still be used, by the catalog as it is listed now. */
export const skillStands = ({ subject }: MaterialRef, listed: readonly SkillCatalogEntry[] = []): boolean =>
  listed.some(entry => skillSelectionKey(entry.ref) === subject.id && entry.state !== "off" && entry.availability.available);

/**
 * The Skills chosen for a round, as opening materials: said where the message is, so neither this round nor the next one changes what stands before
 * it, and each gone with its Skill once that is turned off or uninstalled. In full while there is `room` for them, and else read by range. The
 * runtime is told of none: it would announce each beside a tool's result, and no later round says that again.
 */
export function skillMaterials(skills: readonly AgentRoundSkill[], room: number, each?: number): AgentTextMaterial[] {
  return skills.map(({ ref, name, body }) => {
    const material = planTextMaterial({ material_id: `method-${sha256Json(skillSelectionKey(ref)).slice(0, 16)}`, title: name,
      text: composePrompt(CHOSEN_SKILL.body, `${JSON.stringify({ method: ref, name })}\n${body}`), quotes: [skillSource(ref)] }, Math.min(room, each ?? room));
    if (!material.read_by_range) room -= material.text.length;
    return material;
  });
}

const skillRefusals = {
  plugin_disabled: "workbench.agent-host.error.skill-plugin-disabled",
  resource_invalid: "workbench.agent-host.error.skill-files",
  requires_unmet: "workbench.agent-host.error.skill-requirements",
  connection_missing: "workbench.agent-host.error.skill-connection",
  native_only: "workbench.agent-host.error.skill-desktop",
  not_current: "workbench.agent-host.error.skill-changed",
  off: "workbench.agent-host.error.skill-off",
  not_named: "workbench.agent-host.error.skill-not-selected",
  over_limit: "workbench.agent-host.error.skill-limit",
} as const satisfies Record<SkillReadRefusal, string>;

async function catalogSkills(refs: readonly SkillSelection[], input: RoundSkillsInput, named: ReadonlySet<string>): Promise<ResolvedSkill[]> {
  const catalog = input.catalog;
  if (!catalog) throw agentErrors.capability_unavailable("No skill catalog for this round", { key: "workbench.agent-host.error.no-skill-catalog" });
  const [entries, bodies] = await readCatalog(() => Promise.all([catalog.list(input.consumer, refs), catalog.readBodies(input.consumer, refs)]));
  const entryOf = new Map(entries.map(entry => [skillSelectionKey(entry.ref), entry]));
  const bodyOf = new Map(bodies.map(result => [skillSelectionKey(result.ref), result]));
  // SKL-16: every Skill that cannot be read is said at once, with its own reason; the round does not start on the rest. A list without
  // a reference the body read accepted means the catalog changed between the two reads.
  const refused = refs.flatMap((ref, index) => {
    const key = skillSelectionKey(ref), entry = entryOf.get(key), result = bodyOf.get(key);
    if (result?.ok && entry) return [];
    const name = entry?.name ?? uiText.text("workbench.agent-host.error.skill-position", { position: index + 1 });
    const reason = result && !result.ok ? result.reason : "not_current";
    const words = reason === "connection_missing" && result && !result.ok && result.detail
      ? uiText.text("workbench.agent-host.error.skill-service", { name, service: result.detail }) : uiText.text(skillRefusals[reason], { name });
    return [{ skill_id: ref.skill_id, reason, words }];
  });
  // Each Skill's reason is in the details as data, for a caller to tell them apart; the words list them for the person.
  if (refused.length) throw agentErrors.capability_unavailable("Selected skills could not be loaded", {
    key: "workbench.agent-host.error.skills-refused", args: { skills: listArg(refused.map(item => item.words)) },
  }, { refused: refused.map(({ skill_id, reason }) => ({ skill_id, reason })) });
  return refs.flatMap(ref => {
    const key = skillSelectionKey(ref), entry = entryOf.get(key), result = bodyOf.get(key);
    return entry && result?.ok ? [{ ref: structuredClone(ref), name: result.name, tools: [...entry.tools], named: named.has(key), body: result.body,
      ...(result.connections ? { connections: result.connections } : {}),
      ...(entry.resources.length ? { resources: entry.resources.map(item => item.path) } : {}) }] : [];
  });
}

/** A cancelled catalog read cancels the round. Other failures leave the selected skills in place. */
async function readCatalog<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof ActionError && error.code === "actions.cancelled") throw error;
    throw agentErrors.capability_unavailable("Failed to read the skill catalog", { key: "workbench.agent-host.error.catalog-unreadable" });
  }
}

/**
 * Keep only identities from a successful catalog result. Never retain content, accounts or private file paths in a receipt.
 * One entry per answer, in the order asked (`SkillBodyReadAnswer`): an answer that read nothing stays as `null`, so the n-th entry
 * is still the one the n-th reference asked for.
 */
export function skillReadFacts(capability: string, result: unknown): (Pick<AgentRunSkillRead, "ref" | "name"> | null)[] {
  const fact = (item: Pick<AgentRunSkillRead, "ref" | "name"> | undefined) =>
    item?.ref?.source && typeof item.name === "string" ? { ref: item.ref, name: item.name } : null;
  if (capability === skillCatalogActions.readResource.capability_id) return [fact(result as SkillResourceContent)];
  if (capability !== skillCatalogActions.readBodies.capability_id) return [];
  const results = (result as SkillBodyReadAnswer | null)?.results;
  return Array.isArray(results) ? results.map(item => item?.ok === true ? fact(item) : null) : [];
}

/**
 * Going on from where a round stopped (`AgentStartInput.resume: "from-stop"`).
 *
 * The model is not trusted to reconstruct what happened from its own history: after an interruption it has misread closed
 * questions as open and old rounds as someone else's. The Host states its own records of the stopped round instead, as one
 * English data material of the new round: which writes landed or were refused, which commands ran and how they ended, what
 * was read, what never finished, the plan's steps with the person's decisions, the subtasks. Nothing is replayed; the new round
 * starts fresh and every new proposal is checked under current permissions. The caller's task (the person's words) stays as it is.
 */

/** At most this many entries per list; the rest are counted, never silently dropped. */
const LIMIT = 40;

const clip = (text: string, size: number) => cutWithEllipsis(text, size, { prefixLength: size });

const shell = (command: string, args: readonly string[]) => [command, ...args].join(" ");

const section = (items: readonly unknown[]) => ({ items: items.slice(0, LIMIT), omitted: Math.max(0, items.length - LIMIT) });

/** A file read, by the catalog's names for its read tool (the name roles use and the runtime's own). */
const READ_FILE = agentTool("read-file");

const readsFile = (name: string) => name === READ_FILE?.name || name === READ_FILE?.runtime_name;

interface StoppedRoundSource {
  adapter: AgentRuntimeAdapter;
  reviews: Pick<AgentReviewQueue, "refresh" | "list" | "receipt">;
}

/** How a reviewed write or command ended, as its receipt says; a receipt that never said is `not_run`. */
function reviewed(receipt: AgentReviewReceipt | null): string {
  if (receipt?.effect_uncertain || receipt?.delivery_error) return "unknown";
  if (receipt?.effect_settled) return "applied";
  return receipt?.status === "rejected" ? "rejected" : receipt?.status === "approved" ? "unverified" : "not_run";
}

/**
 * The subtasks the round handed out, as the runtime lists them. A plan's subtasks count from every round of that plan, newest
 * first: one finished two rounds ago must not be sent again. Unreadable is null, never "none".
 */
async function subtasksOf(source: StoppedRoundSource, session: AgentSessionView, run: AgentRunView, planOpen: boolean): Promise<AgentSubagentView[] | null> {
  const { adapter } = source, board = run.step_board;
  const rounds = planOpen && board
    ? (await Promise.all(session.runs.map(each => each.run_id === run.ref.run_id ? run : adapter.read(each))))
      .filter(each => each.step_board?.taskboard_id === board.taskboard_id && each.step_board.plan === board.plan).reverse()
    : [run];
  const parentsOf = rounds.filter(each => each.frozen.host_tools.some(handsOut));
  if (!parentsOf.length) return [];
  const port = adapter.subagents;
  if (!port) return null;
  return (await Promise.all(parentsOf.map(each => port.list(each.ref)))).flat();
}

/**
 * The material a round resumed from a stop is given: the Host's record of the round it goes on from. Read before the round is
 * handed to the runtime; refused when there is no such round in this session or it has not ended.
 * `resultTool`: the new round submits its result with the result tool, so the record names it.
 */
export async function stoppedRoundMaterial(source: StoppedRoundSource, request: AgentStartRequest, session: AgentSessionView,
  resultTool: boolean): Promise<AgentTextMaterial> {
  const ref = request.continued_from, { adapter, reviews } = source;
  if (!ref || ref.session_id !== request.session.session_id) throw agentErrors.capability_unavailable("Resuming from a stop needs a round of this session", { key: "common.error.invalid" });
  const index = session.runs.findIndex(each => each.run_id === ref.run_id);
  if (index < 0) throw agentErrors.run_unknown("Continued round does not belong to this session", { key: "common.error.invalid" });
  const run = await adapter.read(ref);
  if (!agentRoundOver(run)) throw agentErrors.session_busy("Continued round has not ended", { key: "workbench.prologue.error.session-busy" });

  // The round's own reviews, as readRunReviews lists them: this session's owner, this round.
  await reviews.refresh(request.project_id);
  const decided = reviews.list(request.project_id).filter(item => item.run?.session_id === ref.session_id && item.run.run_id === ref.run_id
    && item.plugin_id === session.owner.plugin_id && item.reference.owner.install_id === session.owner.install_id)
    .map(item => ({ document: item.document, receipt: reviews.receipt(item.review_id) }));
  // A receipt that cannot be read is said as such, never skipped: the record must not overstate what ran.
  const outputs = new Map<string, AgentCommandOutput | null>(await Promise.all((run.command_outputs ?? []).map(async output =>
    [output.call_id, await adapter.readCommandOutput(request.session, { run_id: ref.run_id, call_id: output.call_id }).catch(() => null)] as const)));

  const writes: object[] = [], commands: object[] = [];
  for (const { document, receipt } of decided) {
    const status = reviewed(receipt), note = status === "rejected" ? receipt?.note ?? undefined : undefined;
    if (document.kind === "text-edit") writes.push({ path: document.target_path, status, note });
    // A settled command appears only once, with its result below.
    if (document.kind === "command" && status !== "applied" && status !== "unverified") commands.push({ command: clip(shell(document.command, document.args), 200), status, note });
  }
  // A receipt read back here says how its command ended, where the round's own record does not.
  const ends = new Map<string, AgentToolActivity["command_end"]>();
  for (const entry of run.activity) {
    if (entry.activity_kind !== "command") continue;
    const output = outputs.get(entry.call_id);
    if (output) {
      const status = output.timed_out ? "timed_out" : output.cancelled ? "cancelled" : output.exit_code === null ? "unknown" : "exited";
      ends.set(entry.call_id, output.timed_out ? "timed-out" : output.cancelled ? "cancelled" : output.exit_code ?? undefined);
      commands.push({ command: clip(output.command, 200), status, exit_code: output.exit_code });
    } else if (output === null || entry.state === "completed") {
      const exit_code = output === null || typeof entry.command_end !== "number" ? null : entry.command_end;
      if (output === null) ends.set(entry.call_id, undefined);
      commands.push({ command: clip(entry.target, 200), status: exit_code === null ? "unknown" : "exited", exit_code });
    }
  }
  // By the steps alone: a round cut off in the middle of a reply has no record yet of what that reply changed.
  const passed = newestRun(trailOf({ activity: run.activity.map(entry => ends.has(entry.call_id) ? { ...entry, command_end: ends.get(entry.call_id) } : entry) }), ({ end }) => end === 0);
  const reads = [...new Set(run.activity.filter(entry => readsFile(entry.name) && entry.state === "completed" && entry.target).map(entry => entry.target))];
  const unfinished = run.activity.filter(entry => entry.state === "started" || entry.state === "unknown").map(({ name, target }) => ({ name, target }));
  const board = run.step_board, planOpen = Boolean(board && !board.terminal);
  const nodes = board?.nodes ?? [], groups = new Set(nodes.map(node => node.parent_id).filter(Boolean));
  const steps = nodes.filter(node => !groups.has(node.id)).map(node => {
    // Only the board says a report is the person's; a note worded like a decision is not one.
    const report = [...node.reports ?? []].reverse().find(item => item.by?.kind === "person");
    return { id: node.id, title: node.title, state: node.unknown_outcome ? "unknown" : node.state, person_note: report?.note, decision: report?.decision };
  });
  const children = await subtasksOf(source, session, run, planOpen).catch(() => null);
  const subtasks = children && children.map(child => ({
    id: child.subagent_id, state: child.state, directory: child.workspace_path?.split("/").at(-1),
    // Only the owner's exact assignment is handed on; an opening of unknown source is not.
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
    changed: [...new Set((child.activity ?? []).filter(entry => entry.activity_kind === "file-change" && entry.state === "completed" && entry.target).map(entry => entry.target))],
    result: child.result ? clip(child.result, 240) : undefined, error: child.error ? clip(child.error, 200) : undefined,
  }));
  // A round that ended having only said what it would do next, without a tool call.
  const announced = run.phase === "completed" && !run.activity.some(entry => entry.name !== "reasoning")
    ? [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text.trim() : undefined;
  const record = {
    source: "stopped-round", round: index + 1, phase: run.phase, stop_category: run.stop_category,
    stop_reason: run.phase === "failed" ? run.stop_reason : undefined,
    writes: section(writes), commands: section(commands), reads: section(reads), unfinished: section(unfinished),
    edits_after_check: passed?.stale === true,
    steps: section(steps), plan_unfinished: planOpen, subtasks: subtasks && section(subtasks),
    announcement_without_tools: announced ? clip(announced, 120) : undefined,
    ...(resultTool ? { result_tool: SUBMIT_RESULT_TOOL } : {}),
  };
  return { material_id: STOPPED_ROUND_MATERIAL_PREFIX + ref.run_id, title: "Where the earlier round stopped. Read it before going on", text: JSON.stringify(record), told_once: true };
}
