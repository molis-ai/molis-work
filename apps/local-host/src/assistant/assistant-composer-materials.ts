import { readPickedMaterials, type AgentMaterialReaders, type AgentPickFailure, type AgentPickText } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { assistantFailure } from "./assistant-error.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantErrors } from "./assistant-errors.js";
import { readWorkSubject, workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import { readPickedPiece } from "./assistant-send-materials.js";
import type { StoredWork } from "./assistant-store.js";

/** C-03 refusal matching `workspacePathAuthorizer` in `project-capabilities.ts`. */
export const c03WorkspaceMaterialForbidden = () => new ActionError("actions.forbidden", "Workspace path failed C-03", {
  text_key: "common.error.forbidden",
  details: { floor: "C-03" },
});

/** Enforces `C-03` on the relative workspace path encoded inside a `workspace_file` / `workspace_folder` subject id. */
function assertWorkspaceSubjectNotCredential(subject: Pick<ActionSubject, "id">): void {
  const parsed = parseWorkspaceFileSubjectId(subject.id);
  if (parsed && isCredentialPath(parsed.path.join("/"))) throw c03WorkspaceMaterialForbidden();
}

/**
 * Enforces the `C-03` credential path floor on pinned (`snapshot` / `fixed`) workspace material refs.
 * Live (`current`) reads pass through `bindLocalWebProjectAiActions` and UPS `workspacePathAuthorizer`;
 * pinned reads come from SQLite, so checking `ref.subject.id` here closes the human-captured snapshot bypass.
 */
export function assertPinnedMaterialNotCredential(ref: MaterialRef): void {
  if (ref.pin.mode !== "snapshot" && ref.pin.mode !== "fixed") return;
  assertWorkspaceSubjectNotCredential(ref.subject);
}

/**
 * B10-R5: picked references are read before work, draft, continuation or relation writes, by the platform's reader of picks with the
 * person's own readers. A live pick takes the latest revision (Decision 70, S-composer-source-call ④). Only their resolved text and the
 * platform's record of each read are stored; a pick that cannot be read refuses the send with its material id.
 */
export async function readComposerMaterials(materials: AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): Promise<AssistantMaterial[]> {
  const unreadable: Array<{ material_id: string; code: string; reason: string }> = [];
  // Project-knowledge workspace picks (`reference: { subject }`) are read later via `knowledge.read` on `scopeActions`;
  // enforce `C-03` here as well so a `workspace_file`/`workspace_folder` reference cannot bypass `personMaterialReader`.
  for (const item of materials) {
    if (!item.reference || !("subject" in item.reference)) continue;
    const { subject } = item.reference;
    if (subject.kind !== WORKSPACE_FILE_SUBJECT_KIND && subject.kind !== WORKSPACE_FOLDER_SUBJECT_KIND) continue;
    try {
      assertWorkspaceSubjectNotCredential(subject);
      if (ports.readMaterial && scope.project_ref && subject.kind === WORKSPACE_FILE_SUBJECT_KIND) {
        await ports.readMaterial(scope.project_ref, { subject, pin: { mode: "current", read_revision: "size:0" } });
      }
    } catch (error) {
      if (error instanceof ActionError && error.code === "actions.forbidden") {
        const { code, error: reason } = localizeActionErrorResponse(assistantFailure(error)).body;
        unreadable.push({ material_id: item.material_id, code, reason });
      } else if (!(error instanceof ActionError)) {
        throw error;
      }
    }
  }
  const picked = materials.flatMap(item => item.reference && "material" in item.reference ? [{ item, ref: item.reference.material }] : []);
  // Every pick is read with its text: the Assistant's own budget decides later how much of it travels inline.
  const { reads, failed } = picked.length
    ? await readPickedMaterials(picked.map(({ item, ref }) => ({ ref, title: item.title })), personReaders(picked.map(({ item }) => item), scope, ports),
      { changed: "read-latest", with_text: picked.length })
    : { reads: [], failed: [] };
  for (const failure of failed) {
    const { code, error: reason } = localizeActionErrorResponse(composerPickFailure(failure)).body;
    unreadable.push({ material_id: picked[failure.index]!.item.material_id, code, reason });
  }
  if (unreadable.length) {
    throw assistantErrors.invalid("Cannot read selected materials", { key: "workbench.assistant.error.materials-unreadable" }, { unreadable });
  }
  if (!picked.length) return materials;
  const resolved = new Map(picked.map(({ item }, index) => [item, reads[index]!]));
  return materials.map(item => { const read = resolved.get(item); return read ? resolvedPick(item, read) : item; });
}

/** Maps a pick read failure to an ActionError: preserves a reader's own refusal, or maps structured `failure_kind` when no cause was thrown. */
export function composerPickFailure(failure: Pick<AgentPickFailure, "failure_kind" | "title" | "cause">) {
  if (failure.cause !== undefined) return assistantFailure(failure.cause);
  switch (failure.failure_kind) {
    case "not_found":
      return assistantErrors.not_found("Selected material is missing", { key: "workbench.assistant-reference.missing", args: { title: failure.title } });
    case "forbidden":
      return assistantErrors.scope("Selected material is outside access scope", { key: "workbench.assistant.error.material-scope" });
    case "changed":
      return assistantErrors.stale("Selected material has changed", { key: "workbench.assistant-source.changed" });
    case "unavailable":
      return assistantErrors.invalid("Selected material cannot be read", { key: "workbench.assistant-reference.unreadable", args: { title: failure.title } });
  }
}

/**
 * The person's own readers of their picks: a file of the project's folders or what the materials service fixed of one, read back by that
 * service; any other piece through its owner's reader, current and whole. Plugin readers are discovered at most once, and only when a
 * pick needs them.
 */
function personReaders(picked: readonly AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): AgentMaterialReaders {
  const discover = async () => {
    const actions = await ports.scopeActions?.(scope);
    return actions && { actions, views: await actions.discover() };
  };
  let readers: ReturnType<typeof discover> | undefined;
  return {
    async materials(input) {
      if (!ports.readMaterial || !scope.project_ref) throw assistantErrors.scope("Material outside the work scope", { key: "workbench.assistant.error.material-scope" });
      assertPinnedMaterialNotCredential(input.ref);
      return ports.readMaterial(scope.project_ref, input.ref);
    },
    async owner({ ref }, index) {
      if (ref.pin.mode !== "current" || ref.range) throw assistantErrors.unsupported("Only current full text is supported", { key: "workbench.assistant.error.current-text-only" });
      const material = picked[index]!, directory = await (readers ??= discover());
      const found = directory && await readWorkSubject(scope.project_ref.project_id, directory.actions, directory.views, ref.subject.kind, ref.subject.id, material.source);
      if (found === "missing") throw assistantErrors.not_found("Selected source is missing", { key: "workbench.assistant-reference.missing", args: { title: material.title } });
      if (!found || found === "moved") throw assistantErrors.scope("Selected source cannot be resolved in this project", { key: "workbench.assistant-source.unavailable" });
      return found;
    },
  };
}

/** A pick as the round and the work keep it: its text, the object and revision read, and the platform's record of how it was read. */
function resolvedPick(material: AssistantMaterial, { text = "", ...read }: AgentPickText): ReadMaterial {
  const { reference: _reference, ...resolved } = material;
  const reading = { source: "picked" as const, read, excerpt: read.partial };
  if (read.via === "materials.read") return { ...resolved, object: { ...read.pick.ref.subject, version: read.revision, title: read.title }, reading, text };
  const subject = read.via === "owner" ? read.subject : read.pick.ref.subject;
  return { ...resolved, title: read.title, object: { ...subject, version: read.revision, title: read.title }, reading, text };
}

/** Reading a past answer grants no new access to a source. Check its original
 * owner as the person, and never substitute today's different edition. */
export async function checkMaterialEdition(work: StoredWork, material: ReadMaterial, ports: AssistantServicePorts, signal?: AbortSignal) {
  const { reading, object, reference } = material;
  if (!reading) return;
  const denied = () => assistantErrors.scope("The original is unavailable to this reader", { key: "workbench.assistant-source.unavailable" });
  const changed = () => assistantErrors.stale("The original source has changed", { key: "workbench.assistant-source.changed" });
  if (!object || reading.source === "search-snippet") throw denied();
  // A pick is read again the way it was read: through the materials service by the reference the person picked, or by its owner's own reader.
  if (reading.source === "picked" && reading.read.via === "materials.read") {
    if (!ports.readMaterial || !work.project_ref) throw denied();
    assertPinnedMaterialNotCredential(reading.read.pick.ref);
    const current = await ports.readMaterial(work.project_ref, reading.read.pick.ref, signal);
    if (current.read_revision !== object.version || current.text !== material.text) throw changed();
    return;
  }
  const reader = reading.source === "subject-owner" ? reading.reader : reading.source === "picked" && reading.read.via === "owner" ? reading.read.reader : undefined;
  if (reading.source === "picked" && !reader) throw denied();
  const actions = await ports.scopeActions?.(work, undefined, signal);
  if (!actions) throw denied();
  if (reading.source === "project-knowledge") {
    const views = await actions.discover();
    signal?.throwIfAborted();
    if (!reference || !("subject" in reference)) throw denied();
    if (reference.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || reference.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND) {
      assertWorkspaceSubjectNotCredential(reference.subject);
      if (ports.readMaterial && work.project_ref && reference.subject.kind === WORKSPACE_FILE_SUBJECT_KIND) {
        try {
          await ports.readMaterial(work.project_ref, { subject: reference.subject, pin: { mode: "current", read_revision: "size:0" } }, signal);
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof ActionError && error.code === "actions.forbidden") throw error;
          if (!(error instanceof ActionError)) throw error;
        }
      }
    }
    const current = await readPickedPiece(actions, views, { ...material, reference });
    if (current.object?.kind !== object.kind || current.object.id !== object.id || current.object.version !== object.version || current.text !== material.text) throw changed();
    return;
  }
  if (!reader) throw denied();
  const { capability_id, provider_id } = reader;
  const views = actions.discoverOne
    ? await actions.discoverOne({ capability_id, provider_id }).then(view => view ? [view] : [])
    : await actions.discover();
  signal?.throwIfAborted();
  const current = await readWorkSubject(workPartition(work), actions, views, object.kind, object.id, reader);
  if (!current || current === "moved" || current === "missing") throw denied();
  if (current.context.revision !== object.version || current.context.content !== material.text) throw changed();
}
