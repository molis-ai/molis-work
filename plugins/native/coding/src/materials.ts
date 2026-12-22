import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { materialsActions, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND, parseFilePath, workspaceFileSubjectId, workspaceFolderRevision, workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_INLINE_PICKS_MAX, AGENT_PICK_CHANGED_POLICIES, AGENT_PICK_TEXT_CHARS, AGENT_PICKED_MATERIALS_MAX, agentHostCapabilities as agent, agentPickedMaterialKey, agentPickReadsMaterials, type AgentPickedMaterial, type AgentUnreadableMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingData, codingRefusalText, codingText } from "./words.js";
import type { AgentInputMaterial } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { isSkippedFolder } from "@molis-ai/molis-work-contracts/services/materials";

/**
 * What the person brought into the next round (specs/project-knowledge PMAT-18, materials-ui-contract §2): pieces chosen in the
 * shared picker, and files, folders and definitions named with @, each by its exact reference. A round sends them as they are
 * (`AgentStartInput.materials`) and the Host reads each one as the round starts: a `+` pick as the revision picked (C13), an `@` pick
 * as its file is when the round starts (`changed: "read-latest"`). Before a write of its own that carries them (a queued round, a
 * delegation, an accepted delivery) or a live supplement, Coding has the platform check them (`agent.materials.check`); it reads none itself.
 */
export type CodingPickedMaterial = AgentPickedMaterial;
export type CodingMaterial = CodingPickedMaterial;

/** The key the Host names a pick by in its refusal too (`AgentUnreadableMaterial.key`). */
export const codingMaterialKey = (material: CodingMaterial) => agentPickedMaterialKey(material.ref);
const materialKey = codingMaterialKey;

/** Only exact material references (`{ ref, title }`, and what a changed file does, `changed`, when the pick says) are accepted. */
export function materialSelection(value: unknown): CodingMaterial[] {
  if (!Array.isArray(value) || value.length > AGENT_PICKED_MATERIALS_MAX) throw new ActionError("actions.input_invalid", "Invalid material selection or count",
    { text_key: "coding.error.material-limit", text_args: { max: AGENT_PICKED_MATERIALS_MAX } });
  const picks = value.map((item): CodingMaterial => {
    if (!item || typeof item !== "object" || typeof item.title !== "string" || (item.changed !== undefined && !AGENT_PICK_CHANGED_POLICIES.includes(item.changed))) {
      throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" });
    }
    try { assertMaterialRef(item.ref); } catch { throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" }); }
    const ref: MaterialRef = item.ref;
    return { ref, title: item.title.trim() || (ref.subject.kind === "artifact" ? codingText("coding.turn.material") : ref.subject.id), ...(item.changed ? { changed: item.changed } : {}) };
  });
  if (new Set(picks.map(materialKey)).size !== picks.length) throw new ActionError("actions.input_invalid", "Duplicate material selection", { text_key: "coding.error.material-duplicate" });
  return picks;
}

/** An exact fixed version a request names (a change set's expected version). */
export function artifactReferenceOf(value: unknown): ArtifactReference {
  const item = value as Partial<ArtifactReference> | null;
  if (!isUuid(item?.version_uuid)) throw new ActionError("actions.input_invalid", "Invalid material version UUID", { text_key: "common.error.invalid" });
  return { version_uuid: item.version_uuid };
}

export function savedMaterials(context: PluginStartContext, sessionId: string): CodingMaterial[] {
  const value = context.services?.storage?.get(`materials:${sessionId}`);
  return typeof value === "string" ? materialSelection(JSON.parse(value)) : [];
}

/** The 成果 version a material is, when it is one; null for anything else (a live piece, a quote or a snapshot of a folder file). */
export const materialArtifact = (material: CodingMaterial): ArtifactReference | null => material.ref.pin.mode === "fixed" ? material.ref.pin.version : null;

/** A 成果 version as a material, by its exact reference. */
export const artifactMaterial = (version: ArtifactReference, title: string): CodingPickedMaterial =>
  ({ ref: { subject: { kind: "artifact", id: artifactSubjectId(version) }, pin: { mode: "fixed", version } }, title });

type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">;

/**
 * Picks Coding carries past this request, checked by the platform as Coding reads them (`agent.materials.check`): before a write of its
 * own that carries them for a later round (a queued round, a delegation, an accepted delivery), the first `inline` with their text as that
 * round will read them; for a live supplement, by their head (`inline` 0), which carries the references returned. An unreadable pick, a file
 * changed since it was picked among them (C13), is refused there with `agent.material_unreadable`. Nothing is asked for no picks.
 */
export async function checkPicks(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control, inline = AGENT_INLINE_PICKS_MAX): Promise<AgentInputMaterial[]> {
  if (!materials.length) return [];
  return (await context.services!.actions!.invoke(agent.checkMaterials, { materials: [...materials], changed: "refuse", inline }, control)).materials;
}

/** An `@` pick of the workspace: a file, folder or definition named as it is when the round starts, which a round in a worktree reads there itself. */
export const workspaceMention = (material: CodingMaterial) => material.changed === "read-latest"
  && (material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND);

/**
 * A round in a worktree reads what was named with @ there itself: the linked folder's copy would be stale, and a worktree is outside the
 * materials service's folders. Those picks (`workspaceMention`) are left to the round (`own`); the rest the Host reads as ever (`read`).
 */
export function worktreeSplit(materials: readonly CodingMaterial[], inWorktree: boolean): { read: CodingMaterial[]; own: CodingMaterial[] } {
  return inWorktree ? { read: materials.filter(pick => !workspaceMention(pick)), own: materials.filter(workspaceMention) } : { read: [...materials], own: [] };
}

/** What a round in a worktree is told of the picks it reads there itself: each one's path in the folder (a folder with a trailing "/"), a definition's line and name. */
export function worktreeReads(own: readonly CodingMaterial[]): MaterialText {
  return codingData("mentions_read_in_worktree", { items: own.map(({ ref }) => {
    const path = parseWorkspaceFileSubjectId(ref.subject.id)?.path.join("/") ?? ref.subject.id;
    return { path: ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND ? `${path}/` : path, ...(ref.range?.line ? { line: ref.range.line } : {}),
      ...(ref.range?.anchor ? { name: ref.range.anchor } : {}) };
  }) });
}

/** A carried pick left out of a round, and why, as the platform named it (`AgentUnreadableMaterial.failure_kind`). */
export interface LeftOutPick { pick: CodingMaterial; failure_kind: AgentUnreadableMaterial["failure_kind"] }

/**
 * Picks an earlier round carries into this one (its @ picks, `replay.mentions`), checked as the round will read them but never required:
 * the platform's refusal (`agent.material_unreadable`) names the ones that cannot be read now, and those are left out, so going on or
 * redoing a round is never stopped by a file the round itself renamed, moved or deleted. Any other refusal stands.
 */
export async function checkCarried(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control): Promise<{ kept: CodingMaterial[]; left: LeftOutPick[] }> {
  try {
    await checkPicks(context, materials, control, 0);
    return { kept: [...materials], left: [] };
  } catch (error) {
    const record = error && typeof error === "object" ? error as { code?: unknown; details?: { failed_materials?: unknown } } : undefined;
    const failed = record?.code === "agent.material_unreadable" && Array.isArray(record.details?.failed_materials) ? record.details.failed_materials as AgentUnreadableMaterial[] : null;
    if (!failed?.length) throw error;
    const why = new Map(failed.map(item => [item.index, item.failure_kind]));
    return { kept: materials.filter((_, index) => !why.has(index)), left: materials.flatMap((pick, index) => why.has(index) ? [{ pick, failure_kind: why.get(index)! }] : []) };
  }
}

/** What a round is told of the carried picks left out of it (`checkCarried`): each one's title, its key, and why it cannot be read now. */
export const leftOutMentions = (left: readonly LeftOutPick[]): MaterialText =>
  codingData("mentions_left_out", { items: left.map(({ pick, failure_kind }) => ({ title: pick.title, key: codingMaterialKey(pick), failure_kind })) });

/**
 * A cited material read again when the person opens it (CUI-11): the revision the round read, with the permission Coding holds now, and
 * as much of it as the round was given (`AGENT_PICK_TEXT_CHARS`): an answer cites no further, and the rest is said to be there. A changed
 * original or a read refused today says why instead of showing text, so no excerpt outlives the access or the lines the answer named.
 */
export async function readCitedSource(context: PluginStartContext, ref: MaterialRef, revision: string, control?: Control): Promise<{ text: string; truncated: boolean } | { problem: string }> {
  const actions = context.services?.actions;
  if (!actions) return { problem: codingText("coding.error.material-service") };
  try {
    // Read again the way the Host read the pick: a file, folder, quote or snapshot through the materials service, the rest by knowledge.
    if (agentPickReadsMaterials(ref)) {
      const read = await actions.invoke(materialsActions.read, { ref, mode: "text" }, control);
      if (read.state === "changed") return { problem: codingText("coding.citation.changed") };
      if (read.text === undefined) return { problem: codingText("coding.material.status.unreadable") };
      return { text: read.text.slice(0, AGENT_PICK_TEXT_CHARS), truncated: read.text.length > AGENT_PICK_TEXT_CHARS || Boolean(read.window?.next_cursor || read.truncated) };
    }
    const read = await actions.invoke(knowledgeActions.read, { subject: ref.subject, max_chars: AGENT_PICK_TEXT_CHARS, expected_revision: revision }, control);
    return { text: read.text, truncated: read.remaining > 0 || Boolean(read.owner_truncated) };
  } catch (error) {
    control?.signal?.throwIfAborted();
    return { problem: unreadableWhy(error) };
  }
}

// A reader's refusal, sorted by its structured code and kind into what the person can do (decision 90: the readers' own codes, never words).
const FORBIDDEN_CODES: ReadonlySet<string> = new Set(["actions.forbidden", "actions.plugin_permission", "knowledge.scope", "knowledge.excluded"]);
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(["actions.missing", "knowledge.unknown"]);
function unreadableWhy(error: unknown): string {
  const record = error && typeof error === "object" ? error as { code?: unknown; kind?: unknown; category?: unknown } : undefined;
  const code = typeof record?.code === "string" ? record.code : "", kind = typeof record?.kind === "string" ? record.kind : typeof record?.category === "string" ? record.category : "";
  if (code === "knowledge.revision_changed" || code === "actions.subject_changed") return codingText("coding.citation.changed");
  if (kind === "forbidden" || FORBIDDEN_CODES.has(code)) return codingText("coding.material.reason.forbidden");
  if (kind === "not_found" || NOT_FOUND_CODES.has(code) || code.endsWith(".not_found")) return codingText("coding.material.reason.deleted");
  return codingRefusalText(error, "coding.material.status.unreadable");
}

// Merged from mentions.ts
/**
 * Naming files, folders and definitions with @, as in Claude Code or Cursor. The picker lists the workspace's files and folders, read
 * through the Host's read-only workspace file action; choosing one takes its exact reference (`workspacePick`), which goes with the
 * round as one of the person's picks, read by the platform when the round starts. Nothing is written, and nothing is read back from
 * the words the person typed.
 */

type ReadFile = (query: WorkspaceFileQuery) => Promise<WorkspaceFileResult>;
/** A file or folder of the linked workspace, through the Host's one read action, holding `workspace:read`. */
export const workspaceFileReader = (
  context: PluginStartContext,
  control?: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">,
): ReadFile => async query => {
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
  control?.signal?.throwIfAborted();
  return context.services.actions.invoke(workspaceReadActions.file, query, control);
};
// R8 autocomplete scan guard: stops breadth-first traversal at physical picker limits and returns `truncated: true` instead of rejecting.
const FILE_LIMIT = 4_000, DIRECTORY_LIMIT = 400, DEPTH_LIMIT = 10;

/** One entry of the workspace a picker offers: a file or a folder, by its path in the workspace (segments joined with "/"). */
export interface WorkspaceEntry { path: string; kind: "file" | "folder" }

/**
 * Every file and folder under the workspace a picker should offer, breadth first, without dependency or build folders, shallow
 * paths first. A folder can be named as a whole, as in Claude Code; it is an entry of its own kind, never a path with a "/" after it.
 */
export async function workspaceFileIndex(read: ReadFile, workspaceId: string): Promise<{ entries: WorkspaceEntry[]; truncated: boolean }> {
  const entries: WorkspaceEntry[] = [], queue: string[][] = [[]];
  let reads = 0, files = 0, truncated = false;
  while (queue.length) {
    const path = queue.shift()!;
    if (++reads > DIRECTORY_LIMIT) { truncated = true; break; }
    const result = await read({ workspace_id: workspaceId, path, kind: "directory" });
    if (result.outcome !== "directory") continue;
    if (result.truncated) truncated = true;
    for (const entry of result.entries) {
      if (entry.kind === "directory") { if (!isSkippedFolder(entry.name, "mentions") && entry.path.length < DEPTH_LIMIT) { queue.push([...entry.path]); entries.push({ path: entry.path.join("/"), kind: "folder" }); } }
      else if (entry.kind === "file") { entries.push({ path: entry.path.join("/"), kind: "file" }); if (++files >= FILE_LIMIT) { truncated = true; queue.length = 0; break; } }
    }
  }
  const depth = (entry: WorkspaceEntry) => entry.path.split("/").length;
  return { entries: entries.sort((a, b) => depth(a) - depth(b) || a.path.localeCompare(b.path)), truncated };
}

/**
 * A file or folder the person chose with @, as its exact reference: a file pinned to the sha256 of its text as read now (`size:<bytes>`
 * when the Host cannot read it as one text), a folder to the sha256 of its one-level listing (`workspaceFolderRevision`). The round
 * reads its latest revision when it starts (`read-latest`), so the pin only says what was seen. One that is gone, not readable as text
 * or not a folder is refused here, so the composer says so and puts nothing in.
 */
export async function workspacePick(read: ReadFile, workspaceId: string, path: readonly string[], kind: "file" | "folder"): Promise<{ ref: MaterialRef }> {
  const segments = parseFilePath(path), id = workspaceFileSubjectId(workspaceId, segments);
  if (kind === "folder") {
    const listing = await read({ workspace_id: workspaceId, path: segments, kind: "directory" });
    if (listing.outcome !== "directory") throw new ActionError("actions.subject_unavailable", "Folder is not readable", { text_key: "coding.palette.folder-unreadable" });
    return { ref: { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id }, pin: { mode: "current", read_revision: await workspaceFolderRevision(listing.entries) } } };
  }
  const file = await read({ workspace_id: workspaceId, path: segments, kind: "text" });
  const revision = file.outcome === "text" ? file.fingerprint : file.outcome === "too-large" ? `size:${file.bytes}` : null;
  if (!revision) throw new ActionError(file.outcome === "missing" ? "actions.subject_unavailable" : "actions.subject_incompatible", "File is not readable as text",
    { text_key: "coding.palette.unreadable" });
  return { ref: { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id }, pin: { mode: "current", read_revision: revision } } };
}
