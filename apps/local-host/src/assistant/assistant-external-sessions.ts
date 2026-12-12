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

export function formatSentMaterialBlock(material: AssistantMaterial): { title: string; text: string } {
  const { kind, explicit, draft, object, source, title, text } = material;
  const header = { source: isExternalSessionMaterial(material) ? "external-session" : explicit ? "person" : "page",
    kind, draft, object, surface: source?.surface, plugin_id: source?.plugin_id, source_title: source?.title };
  return { title, text: [JSON.stringify(header), text].join("\n\n") };
}
