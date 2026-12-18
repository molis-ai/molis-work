import { assistantFailure } from "./assistant-error.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { localizeActionErrorResponse } from "../ui-error-words.js";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { assistantErrors } from "./assistant-errors.js";
import { readWorkSubject, workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import { readPickedPiece } from "./assistant-send-materials.js";
import type { StoredWork } from "./assistant-store.js";

/** B10-R5: picked references are read before work, draft, continuation or relation writes. Only their resolved text is stored. */
export async function readComposerMaterials(materials: AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): Promise<AssistantMaterial[]> {
  if (!materials.some(item => item.reference && "material" in item.reference)) return materials;
  // Workspace files and pinned snapshots use the materials service directly.
  // Discover plugin readers at most once, and only when a selected object needs them.
  const discover = async () => {
    const actions = await ports.scopeActions?.(scope);
    return actions && { actions, views: await actions.discover() };
  };
  let readers: ReturnType<typeof discover> | undefined;
  const unreadable: { material_id: string; code: string; reason: string }[] = [], result: ReadMaterial[] = [];
  for (const material of materials) {
    if (!material.reference || !("material" in material.reference)) { result.push(material); continue; }
    try {
      const ref = material.reference.material;
      // A file of the project's folders, or what the platform's materials service fixed of one: read back by that service as the person.
      if (ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || ref.pin.mode === "snapshot") {
        if (!ports.readMaterial || !scope.project_ref) throw assistantErrors.scope("Material outside the work scope", { key: "workbench.assistant.error.material-scope" });
        const read = await ports.readMaterial(scope.project_ref, ref);
        // Decision 70: a single-user "current" pin reads the latest content/revision directly instead of failing with CAS conflict.
        const text = read.text ?? "", part = Boolean(read.window?.next_cursor || read.window?.start);
        const { reference: _reference, ...resolved } = material;
        result.push({ ...resolved, object: { ...ref.subject, version: read.read_revision, title: read.title },
          reading: { source: "materials", ref, pin: ref.pin.mode, selection: Boolean(read.selection), excerpt: part }, text });
        continue;
      }
      if (ref.pin.mode !== "current" || ref.range) throw assistantErrors.unsupported("Only current full text is supported", { key: "workbench.assistant.error.current-text-only" });
      const directory = await (readers ??= discover());
      const found = directory && await readWorkSubject(scope.project_ref.project_id, directory.actions, directory.views, ref.subject.kind, ref.subject.id, material.source);
      if (found === "missing") throw assistantErrors.not_found("Selected source is missing", { key: "workbench.assistant-reference.missing", args: { title: material.title } });
      if (!found || found === "moved") throw assistantErrors.scope("Selected source cannot be resolved in this project", { key: "workbench.assistant-source.unavailable" });
      const { context, reader } = found;
      const { reference: _reference, ...resolved } = material;
      result.push({ ...resolved, title: context.title, object: { ...context.subject, version: context.revision, title: context.title },
        reading: { source: "subject-owner", reader, excerpt: context.truncated }, text: context.content });
    } catch (error) {
      const { code, error: reason } = localizeActionErrorResponse(assistantFailure(error)).body;
      unreadable.push({ material_id: material.material_id, code, reason });
    }
  }
  if (unreadable.length) throw assistantErrors.invalid("Cannot read selected materials", { key: "workbench.assistant.error.materials-unreadable" }, { unreadable });
  return result;
}

/** Reading a past answer grants no new access to a source. Check its original
 * owner as the person, and never substitute today's different edition. */
export async function checkMaterialEdition(work: StoredWork, material: ReadMaterial, ports: AssistantServicePorts, signal?: AbortSignal) {
  const { reading, object, reference } = material;
  if (!reading) return;
  const denied = () => assistantErrors.scope("The original is unavailable to this reader", { key: "workbench.assistant-source.unavailable" });
  const changed = () => assistantErrors.stale("The original source has changed", { key: "workbench.assistant-source.changed" });
  if (!object || reading.source === "search-snippet") throw denied();
  if (reading.source === "materials") {
    if (!ports.readMaterial || !work.project_ref) throw denied();
    const current = await ports.readMaterial(work.project_ref, reading.ref, signal);
    if (current.read_revision !== object.version || current.text !== material.text) throw changed();
    return;
  }
  const actions = await ports.scopeActions?.(work, undefined, signal);
  if (!actions) throw denied();
  if (reading.source === "project-knowledge") {
    const views = await actions.discover();
    signal?.throwIfAborted();
    if (!reference || !("subject" in reference)) throw denied();
    const current = await readPickedPiece(actions, views, { ...material, reference });
    if (current.object?.kind !== object.kind || current.object.id !== object.id || current.object.version !== object.version || current.text !== material.text) throw changed();
    return;
  }
  const { capability_id, provider_id } = reading.reader;
  const views = actions.discoverOne
    ? await actions.discoverOne({ capability_id, provider_id }).then(view => view ? [view] : [])
    : await actions.discover();
  signal?.throwIfAborted();
  const current = await readWorkSubject(workPartition(work), actions, views, object.kind, object.id, reading.reader);
  if (!current || current === "moved" || current === "missing") throw denied();
  if (current.context.revision !== object.version || current.context.content !== material.text) throw changed();
}
