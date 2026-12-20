import { readPickedMaterials, type AgentMaterialReaders, type AgentPickFailure, type AgentPickText } from "@molis-ai/molis-work-service-agent-host";
import { assistantFailure } from "./assistant-error.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { localizeActionErrorResponse } from "../ui-error-words.js";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantErrors } from "./assistant-errors.js";
import { readWorkSubject, workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import { readPickedPiece } from "./assistant-send-materials.js";
import type { StoredWork } from "./assistant-store.js";

/**
 * B10-R5: picked references are read before work, draft, continuation or relation writes, by the platform's reader of picks with the
 * person's own readers. A live pick takes the latest revision (Decision 70, S-composer-source-call ④). Only their resolved text and the
 * platform's record of each read are stored; a pick that cannot be read refuses the send with its material id.
 */
export async function readComposerMaterials(materials: AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): Promise<AssistantMaterial[]> {
  const picked = materials.flatMap(item => item.reference && "material" in item.reference ? [{ item, ref: item.reference.material }] : []);
  if (!picked.length) return materials;
  // Every pick is read with its text: the Assistant's own budget decides later how much of it travels inline.
  const { reads, failed } = await readPickedMaterials(picked.map(({ item, ref }) => ({ ref, title: item.title })), personReaders(picked.map(({ item }) => item), scope, ports),
    { changed: "read-latest", with_text: picked.length });
  if (failed.length) {
    const unreadable = failed.map(failure => {
      const { code, error: reason } = localizeActionErrorResponse(composerPickFailure(failure)).body;
      return { material_id: picked[failure.index]!.item.material_id, code, reason };
    });
    throw assistantErrors.invalid("Cannot read selected materials", { key: "workbench.assistant.error.materials-unreadable" }, { unreadable });
  }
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
