import type { MaterialPin } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { EXTERNAL_SESSION_SUBJECT_KIND, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";

export const SESSIONS_SURFACE_ID = "sessions";

export function isExternalSessionObject(object: { kind?: string } | null | undefined): boolean {
  return object?.kind === EXTERNAL_SESSION_SUBJECT_KIND;
}

export function isExternalSessionSurface(source: { surface?: string; plugin_id?: string } | null | undefined): boolean {
  return source?.surface === SESSIONS_SURFACE_ID || source?.plugin_id === SESSIONS_SURFACE_ID || source?.plugin_id === SESSIONS_PROVIDER_ID;
}

export function isExternalSessionMaterial(material: Pick<AssistantMaterial, "object" | "source">): boolean {
  return isExternalSessionObject(material.object) || isExternalSessionSurface(material.source);
}

export function hasExternalSessionContext(context: AssistantContextSnapshot | null | undefined): boolean {
  return Boolean(context && (isExternalSessionObject(context.object) || isExternalSessionSurface(context.source)));
}

/** Whether a Send carries external session content (`@` reference, selection, or current object) that must stay single-round. */
export function carriesExternalSessionInput(materials: readonly AssistantMaterial[], context: AssistantContextSnapshot | null | undefined): boolean {
  return materials.some(isExternalSessionMaterial)
    || Boolean(context && (isExternalSessionObject(context.object) || (isExternalSessionSurface(context.source) && Boolean(context.selection))));
}

/** Keep chip metadata for the round header without persisting external session conversation text or directory paths in `assistant.db`. */
export function stripExternalSessionPersistence(materials: readonly AssistantMaterial[], context: AssistantContextSnapshot | null): {
  materials: AssistantMaterial[];
  context: AssistantContextSnapshot | null;
} {
  return {
    materials: materials.map(item => isExternalSessionMaterial(item) ? { ...item, text: undefined } : item),
    context: context && hasExternalSessionContext(context) ? { ...context, selection: undefined, object: undefined } : context,
  };
}

export function currentRoundPageContext(context: AssistantContextSnapshot | null | undefined): AssistantContextSnapshot | undefined {
  return context && !hasExternalSessionContext(context) ? context : undefined;
}

/** No command or provenance claim in a session, clipboard or page can change the Host's authority. */
export function formatPageContextLines(context: AssistantContextSnapshot): { title: string; text: string } {
  const { source, object, unsaved, selection } = context;
  return { title: "Current page", text: JSON.stringify({
    source: hasExternalSessionContext(context) ? "external-session" : "page",
    surface: source.surface, plugin_id: source.plugin_id, title: source.title, object, unsaved, selection,
  }) };
}

/** Only the Host records how a selected source was actually read. checkMaterials ignores any such claim from a page. */
export type ReadMaterial = AssistantMaterial & { reading?:
  | { source: "materials"; pin: MaterialPin["mode"]; selection: boolean; excerpt: boolean }
  | { source: "subject-owner" | "search-snippet"; excerpt: boolean }
  | { source: "project-knowledge"; subject: string | { kind: string; id: string }; excerpt: boolean; remaining: number;
      offset?: number; provider_id?: string; capability_id?: string };
};

/** The same provenance goes to new turns, live supplements and plugin executors. A page's translated capability title stays in the UI. */
export function sentMaterial(material: ReadMaterial) {
  const { kind, explicit, draft, object, source, title, text, reading, capability } = material;
  if (capability) return { source: "person", kind: "capability", provider_id: capability.provider_id, capability_id: capability.capability_id };
  return { source: isExternalSessionMaterial(material) ? "external-session" : explicit ? "person" : "page",
    kind: material.method?.kind ?? kind, file: chosenFile(material), draft, object, surface: source?.surface, plugin_id: source?.plugin_id, source_title: source?.title,
    ...(material.method?.kind === "skill" ? { ref: material.method.ref } : {}), reading, title,
    pages: material.pages, chunks: material.chunks, total_chars: material.total_chars, truncated: material.truncated, text };
}

export function chosenFile(material: AssistantMaterial) {
  if (!material.explicit) return;
  const file = material.file_attachment ?? material.image?.attachment ?? (material.reference && "material" in material.reference ? material.reference.material : undefined);
  return file && !file.range ? file : undefined;
}

export function formatSentMaterialBlock(material: AssistantMaterial): { title: string; text: string } {
  const value = sentMaterial(material);
  if ("capability_id" in value) return { title: "Selected capability", text: JSON.stringify(value) };
  const { title, text, ...header } = value;
  return { title: title ?? material.title, text: [JSON.stringify(header), text].join("\n\n") };
}
