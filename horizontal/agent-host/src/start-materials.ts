import { createHash } from "node:crypto";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { fencedMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { materialsActions, type MaterialRef, type MaterialsReadInput, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { knowledgeActions, type KnowledgeReadRequest, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import {
  AGENT_INLINE_PICKS_MAX, AGENT_PICK_HEAD_CHARS, AGENT_PICK_TEXT_CHARS, AGENT_PICKED_MATERIALS_MAX, AGENT_TEXT_MATERIAL_ID_CHARS, agentPickedMaterialKey, planTextMaterial,
  type AgentMaterialChecklistItem, type AgentPickedMaterial, type AgentStartRequest, type AgentTextMaterial, type AgentUnreadableMaterial,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";

/**
 * The Host's two reads of the person's picks, made as the caller itself makes them: its own call, grants and installation, never the
 * round's and never wider. A file of the project's folders, a quote or a snapshot is read through the platform's materials service; any
 * other piece through `knowledge.read`, which its owner answers with the text as it is.
 */
export interface AgentMaterialReaders {
  materials(input: MaterialsReadInput): Promise<MaterialsReadResult>;
  knowledge(input: KnowledgeReadRequest): Promise<KnowledgeReadResponse>;
}

/**
 * The start request with the person's picks read now and placed among the caller's own materials at `materials_at` (materials-ui-contract
 * §2, `C12..C14`). The first `AGENT_INLINE_PICKS_MAX` travel with their text, cut at `AGENT_PICK_TEXT_CHARS` with where to read on; the
 * rest are only checked and go as one on-demand list, each pinned to the revision it had, so a later read in the round gets that same
 * revision. A live pick keeps the revision it was read at; a fixed version, a quote or a snapshot is read as that version. Any pick that
 * cannot be read refuses the round, naming every such pick, so the person can drop or replace them and keep their draft and the rest.
 */
export async function withPickedMaterials(request: AgentStartRequest, readers: AgentMaterialReaders | undefined, signal?: AbortSignal): Promise<AgentStartRequest> {
  const { materials: picks = [], materials_at, ...rest } = request;
  const own = rest.text_materials ?? [];
  if (materials_at !== undefined && (!Number.isSafeInteger(materials_at) || materials_at < 0 || materials_at > own.length)) {
    throw agentErrors.capability_unavailable("Picked materials position is outside the text materials", { key: "common.error.invalid" });
  }
  if (!picks.length) return rest;
  if (picks.length > AGENT_PICKED_MATERIALS_MAX) throw agentErrors.capability_unavailable("Too many picked materials", { key: "common.error.invalid" });
  if (new Set(picks.map(pick => agentPickedMaterialKey(pick.ref))).size !== picks.length) {
    throw agentErrors.capability_unavailable("Duplicate picked material", { key: "workbench.agent-host.error.materials-duplicate" });
  }
  const read = await readPicks(picks, readers, signal), at = materials_at ?? 0;
  return { ...rest, text_materials: [...own.slice(0, at), ...read, ...own.slice(at)] };
}

/** A pick past the inline ones, as the on-demand list names it, with the read that continues it. */
type Listed = AgentMaterialChecklistItem & { pointer: { capability_id: string; input: MaterialsReadInput | KnowledgeReadRequest } };

async function readPicks(picks: readonly AgentPickedMaterial[], readers: AgentMaterialReaders | undefined, signal?: AbortSignal): Promise<AgentTextMaterial[]> {
  const inline: AgentTextMaterial[] = [], listed: Listed[] = [], failed: AgentUnreadableMaterial[] = [];
  for (const [index, pick] of picks.entries()) {
    const fixed = fixedVersion(pick.ref);
    const fail = (failure: Pick<AgentUnreadableMaterial, "failure_kind" | "error_code">) => failed.push({ index, key: agentPickedMaterialKey(pick.ref), title: pick.title,
      ...failure, ...(fixed ? { version_uuid: fixed.version_uuid } : {}) });
    // A caller the Host gave no readers cannot bring picks: each one is named, as one that cannot be read now.
    if (!readers) { fail({ failure_kind: "unavailable" }); continue; }
    // Only the inline ones are read with their text. One after them is checked without its body: the materials service's head gives
    // its revision, and `knowledge.read` its first characters; the round reads the body through the list if it needs it.
    const withText = index < AGENT_INLINE_PICKS_MAX;
    try {
      if (pick.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || pick.ref.pin.mode === "snapshot") {
        const read = await readers.materials({ ref: pick.ref, mode: withText ? "text" : "head" });
        // A live pick read before the round must still be the revision the person picked (`C13`).
        if (read.ref.pin.mode === "current" && read.state === "changed") { fail({ failure_kind: "changed" }); continue; }
        if (withText) inline.push(fromMaterials(pick, read)); else listed.push(listedFromMaterials(pick, read));
      } else {
        const read = await readers.knowledge({ subject: pick.ref.subject, max_chars: withText ? AGENT_PICK_TEXT_CHARS : AGENT_PICK_HEAD_CHARS });
        if (withText) inline.push(fromKnowledge(pick, read)); else listed.push(listedFromKnowledge(pick, read));
      }
    } catch (error) {
      // A call no longer running fails as itself, not as a pick that cannot be read.
      signal?.throwIfAborted();
      fail(failureOf(error));
    }
  }
  if (failed.length) {
    const first = failed[0]!;
    throw agentErrors.material_unreadable("Picked materials could not be read", failed.length === 1
      ? { key: "workbench.agent-host.error.material-unreadable", args: { title: first.title } }
      : { key: "workbench.agent-host.error.materials-unreadable", args: { title: first.title, count: failed.length } }, { failed_materials: failed });
  }
  if (!listed.length) return inline;
  return [...inline, planTextMaterial({
    material_id: `selected-materials-overflow@${listed.length}`,
    title: "Selected materials on demand",
    ...fencedMaterialText({ source: "selected_materials", data: { total: picks.length, inline: inline.length, items: listed.map(({ title, pointer }) => ({ title, ...pointer })) } }),
    delivery: "on-demand",
    overflow_materials: listed.map(({ pointer: _pointer, ...item }) => item),
  })];
}

// A reader's refusal, sorted by its structured code and kind into what the person can do about the pick (decision 90: these are the
// readers' own codes, never words). Anything else is a pick that cannot be read now.
const FORBIDDEN_CODES: ReadonlySet<string> = new Set(["actions.forbidden", "actions.plugin_permission", "knowledge.scope", "knowledge.excluded"]);
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(["actions.missing", "knowledge.unknown"]);
function failureOf(error: unknown): Pick<AgentUnreadableMaterial, "failure_kind" | "error_code"> {
  const record = error && typeof error === "object" ? error as { code?: unknown; kind?: unknown; category?: unknown } : undefined;
  const code = typeof record?.code === "string" ? record.code : undefined;
  const kind = typeof record?.kind === "string" ? record.kind : typeof record?.category === "string" ? record.category : "";
  const failure_kind = kind === "forbidden" || (code !== undefined && FORBIDDEN_CODES.has(code)) ? "forbidden"
    // A reader's own `<owner>.not_found` code says the same as the shared kind.
    : kind === "not_found" || (code !== undefined && (NOT_FOUND_CODES.has(code) || code.endsWith(".not_found"))) ? "not_found" : "unavailable";
  return { failure_kind, ...(code ? { error_code: code } : {}) };
}

const fixedVersion = (ref: MaterialRef) => ref.pin.mode === "fixed" ? ref.pin.version : null;

/** What this round read: a live reference names the revision it got; a fixed one stays as it was. */
const readRef = (ref: MaterialRef, revision: string): MaterialRef => ref.pin.mode === "current" ? { ...ref, pin: { mode: "current", read_revision: revision } } : ref;

function fromMaterials(pick: AgentPickedMaterial, read: MaterialsReadResult): AgentTextMaterial {
  const text = read.text ?? "";
  const clipped = Boolean(read.window?.next_cursor || read.window?.start || text.length > AGENT_PICK_TEXT_CHARS);
  const slice = cutHead(text, AGENT_PICK_TEXT_CHARS), ref = readRef(pick.ref, read.read_revision);
  const body = fencedMaterialText({ source: materialsActions.read.capability_id, data: { ref, revision: read.read_revision, text: slice,
    ...(read.selection ? { selection: read.selection } : {}), ...(read.window ? { window: read.window } : {}), clipped,
    ...(clipped ? { next: { ref, mode: "text", ...(slice.length === text.length && read.window?.next_cursor ? { cursor: read.window.next_cursor } : {}) } } : {}) } });
  return envelope(pick, read.title || pick.title, read.read_revision, body, { delivery: clipped ? "clipped" : "full", total_chars: text.length, delivered_chars: slice.length });
}

function fromKnowledge(pick: AgentPickedMaterial, read: KnowledgeReadResponse): AgentTextMaterial {
  const clipped = read.remaining > 0 || Boolean(read.owner_truncated), subject = read.ref ?? read.subject;
  const body = fencedMaterialText({ source: knowledgeActions.read.capability_id, data: { subject, revision: read.revision, text: read.text,
    ...(clipped ? { remaining: read.remaining, owner_truncated: read.owner_truncated, next: { subject, expected_revision: read.revision, offset: read.end } } : {}) } });
  return envelope(pick, read.title || pick.title, read.revision, body,
    { delivery: clipped ? "clipped" : "full", total_chars: read.text.length + Math.max(0, read.remaining), delivered_chars: read.text.length });
}

function listedFromMaterials(pick: AgentPickedMaterial, read: MaterialsReadResult): Listed {
  const fixed = fixedVersion(pick.ref), ref = readRef(pick.ref, read.read_revision);
  return { material_id: pickId(pick, read.read_revision), title: read.title || pick.title, material_ref: ref,
    ...(fixed ? { source_version_uuid: fixed.version_uuid } : {}), read_revision: read.read_revision, delivery: "on-demand",
    pointer: { capability_id: materialsActions.read.capability_id, input: { ref, mode: "text" } } };
}

function listedFromKnowledge(pick: AgentPickedMaterial, read: KnowledgeReadResponse): Listed {
  const fixed = fixedVersion(pick.ref);
  return { material_id: pickId(pick, read.revision), title: read.title || pick.title, material_ref: readRef(pick.ref, read.revision),
    ...(fixed ? { source_version_uuid: fixed.version_uuid } : {}), read_revision: read.revision, delivery: "on-demand",
    total_chars: read.text.length + Math.max(0, read.remaining),
    pointer: { capability_id: knowledgeActions.read.capability_id, input: { subject: read.ref ?? read.subject, expected_revision: read.revision } } };
}

/** A pick's id in the round: its subject at the revision read, or a digest of its whole reference where that would be ambiguous or too long. */
function pickId(pick: AgentPickedMaterial, revision: string): string {
  const { subject } = pick.ref, id = `${subject.kind}:${subject.id}@${revision}`;
  // A range or snapshot has its own identity, so distinct revisions stay distinct within the round reader's id limit.
  if (pick.ref.range || pick.ref.pin.mode === "snapshot" || revision.includes("@") || id.length > AGENT_TEXT_MATERIAL_ID_CHARS) {
    return createHash("sha256").update(JSON.stringify([agentPickedMaterialKey(pick.ref), revision])).digest("hex");
  }
  return id;
}

/** One inline pick as the round takes it: its data fenced as untrusted material (S-13), with where it came from and what was sent. */
function envelope(pick: AgentPickedMaterial, title: string, revision: string, body: MaterialText,
  meta: { delivery: "full" | "clipped"; total_chars: number; delivered_chars: number }): AgentTextMaterial {
  const fixed = fixedVersion(pick.ref), { subject } = pick.ref;
  const plain: AgentTextMaterial = { material_id: pickId(pick, revision), subject: { kind: subject.kind, id: subject.id }, title, ...body,
    read_revision: revision, ...meta, material_ref: readRef(pick.ref, revision) };
  // The same envelope and bound as every text material: past the inline budget it goes whole through the round's reader.
  return planTextMaterial(fixed ? { ...plain, source_version_uuid: fixed.version_uuid } : plain);
}
