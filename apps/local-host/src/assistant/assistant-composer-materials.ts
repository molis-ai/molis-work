import { assistantFailureWords } from "./assistant-error.js";
import type { ReadMaterial } from "./assistant-external-sessions.js";
import { findSubjectReader, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { assistantErrors } from "./assistant-errors.js";
import { belongsElsewhere, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";

/** B10-R5: picked references are read before work, draft, continuation or relation writes. Only their resolved text is stored. */
export async function readComposerMaterials(materials: AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): Promise<AssistantMaterial[]> {
  if (!materials.some(item => item.reference && "material" in item.reference)) return materials;
  const actions = await ports.scopeActions?.(scope), views = await actions?.discover() ?? [];
  const unreadable: { material_id: string; reason: string }[] = [], result: ReadMaterial[] = [];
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
          reading: { source: "materials", pin: ref.pin.mode, selection: Boolean(read.selection), excerpt: part }, text });
        continue;
      }
      if (ref.pin.mode !== "current" || ref.range) throw assistantErrors.unsupported("Only current full text is supported", { key: "workbench.assistant.error.current-text-only" });
      const ownerFilter = material.source?.plugin_id ? { plugin_id: material.source.plugin_id } : undefined;
      const reader = findSubjectReader(views, ref.subject.kind, ownerFilter);
      if (!actions || (reader.found !== "one" && reader.found !== "ambiguous")) throw assistantErrors.invalid("Material source unavailable", { key: "workbench.assistant.error.source-unavailable" });
      const candidates = reader.found === "one" ? [reader.view] : reader.views;
      const resolvedContexts: ActionSubjectContext[] = [];
      let lastError: unknown = null;
      for (const view of candidates) {
        try {
          const item = await actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, { subject_id: ref.subject.id }) as ActionSubjectContext;
          if (item.subject.kind !== ref.subject.kind || item.subject.id !== ref.subject.id || belongsElsewhere(scope.project_ref.project_id, item)) {
            if (candidates.length === 1) throw assistantErrors.scope("Material outside the work scope", { key: "workbench.assistant.error.material-scope" });
            continue;
          }
          resolvedContexts.push(item);
        } catch (error) {
          if (candidates.length === 1) throw error;
          lastError = error;
        }
      }
      if (resolvedContexts.length !== 1) {
        if (resolvedContexts.length === 0 && lastError) throw lastError;
        throw assistantErrors.invalid("Material source unavailable or ambiguous", { key: "workbench.assistant.error.source-ambiguous" });
      }
      const context = resolvedContexts[0]!;
      const { reference: _reference, ...resolved } = material;
      result.push({ ...resolved, title: context.title, object: { ...context.subject, version: context.revision, title: context.title },
        reading: { source: "subject-owner", excerpt: Boolean(context.truncated) }, text: context.content });
    } catch (error) { unreadable.push({ material_id: material.material_id, reason: assistantFailureWords(error) }); }
  }
  if (unreadable.length) throw assistantErrors.invalid("Cannot read selected materials", { key: "workbench.assistant.error.materials-unreadable" }, { unreadable });
  return result;
}
