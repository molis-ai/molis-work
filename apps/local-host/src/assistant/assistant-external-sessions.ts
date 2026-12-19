import type { ActionProvider, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { randomUUID } from "node:crypto";
import type { AgentPickRead } from "@molis-ai/molis-work-service-agent-host";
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

/** The provider id of a bundled plugin alone does not identify its installation. */
export type SubjectReader = ExactActionReference & Pick<ActionProvider, "kind" | "plugin_install_id" | "plugin_id">;

/**
 * Only the Host records how a selected source was actually read. checkMaterials ignores any such claim from a page. A pick the person
 * brought with “+” keeps the platform's own record of its read (`readPickedMaterials`), without its text (that is `text`).
 */
export type ReadMaterial = AssistantMaterial & { reading?:
  | { source: "picked"; read: AgentPickRead; excerpt: boolean }
  | { source: "subject-owner"; reader: SubjectReader; excerpt: boolean }
  | { source: "search-snippet"; excerpt: boolean }
  | { source: "project-knowledge"; subject: string | { kind: string; id: string }; excerpt: boolean; remaining: number;
      offset?: number; provider_id?: string; capability_id?: string };
};

/** Use the same read scope in the prompt, the conversation and the reopened source. */
export function isMaterialExcerpt(material: ReadMaterial): boolean {
  return Boolean(material.truncated || material.reading?.excerpt || material.reading?.source === "search-snippet");
}

/** The same provenance goes to new turns, live supplements and plugin executors. A page's translated capability title stays in the UI. */
export function sentMaterial(material: ReadMaterial) {
  const { kind, explicit, draft, object, source, title, text, reading, capability } = material;
  if (capability) return { source: "person", kind: "capability", provider_id: capability.provider_id, capability_id: capability.capability_id };
  return { source: isExternalSessionMaterial(material) ? "external-session" : explicit ? "person" : "page",
    kind: material.method?.kind ?? kind, file: chosenFile(material), draft, object, surface: source?.surface, plugin_id: source?.plugin_id, source_title: source?.title,
    ...(material.method?.kind === "skill" ? { ref: material.method.ref } : {}),
    reading: reading?.source === "picked" ? pickedReading(reading.read, reading.excerpt)
      : reading?.source === "subject-owner" ? { source: reading.source, excerpt: reading.excerpt } : reading, title,
    pages: material.pages, chunks: material.chunks, total_chars: material.total_chars, truncated: material.truncated, text };
}

/** How a pick was read, said as for any other source: by the materials service (its pin and whether it is a selection), or by its owner. */
function pickedReading(read: AgentPickRead, excerpt: boolean) {
  if (read.via === "materials.read") return { source: "materials", pin: read.pick.ref.pin.mode, selection: Boolean(read.selection), excerpt };
  return { source: read.via === "owner" ? "subject-owner" : "project-knowledge", excerpt };
}

export function chosenFile(material: AssistantMaterial) {
  if (!material.explicit) return;
  const file = material.file_attachment ?? material.image?.attachment ?? (material.reference && "material" in material.reference ? material.reference.material : undefined);
  return file && !file.range ? file : undefined;
}

/** Mint short Markdown destinations alongside the originals. A link is a
 * presentation address within this one answer, never an action or proof that
 * a tool succeeded. Keep the person's bytes intact, including blank lines. */
export function sourceMaterials(materials: ReadMaterial[]): ReadMaterial[] {
  if (!materials.length) return materials;
  // The per-send prefix distinguishes links in prior messages. Position is
  // unique in this send. Neither the title nor a page chooses the destination.
  const [prefix] = randomUUID().split("-");
  return materials.map(({ citation: _untrusted, ...item }, index) => {
    if (!item.text || item.method || item.capability || item.kind === "image" || item.reading?.source === "search-snippet"
      || isExternalSessionMaterial(item) || item.kind === "object" && !item.reading) return item;
    let lines = 1;
    for (const _ of item.text.matchAll(/\r\n?|\n/g)) lines++;
    return { ...item, citation: { anchor: `#ref-${prefix}-${index + 1}`, lines } };
  });
}

export function formatSentMaterialBlock(material: ReadMaterial): { title: string; text: string } {
  const value = sentMaterial(material);
  if ("capability_id" in value) return { title: "Selected capability", text: JSON.stringify(value) };
  const { title, text, ...header } = value;
  const content = !text || material.method ? undefined : isMaterialExcerpt(material) ? "excerpt" : "provided";
  const citation = material.citation;
  const cite = citation && { first_line: `${citation.anchor}-L1`, lines: citation.lines };
  return { title: title ?? material.title, text: [JSON.stringify({ ...header, content, cite }), text].join("\n\n") };
}
