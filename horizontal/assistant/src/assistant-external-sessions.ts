import type { AgentPickRead, AgentSubjectReader, RoundDirectoryId } from "@molis-ai/molis-work-service-agent-host";
import { citationHeader, citationPrefix, citationSource } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AssistantContextSnapshot, AssistantMaterial, AssistantMethod, AssistantMethodSelection, AssistantLanding } from "@molis-ai/molis-work-contracts/services/assistant";
import { EXTERNAL_SESSION_SUBJECT_KIND, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { type AgentTextMaterial, AGENT_TEXT_MATERIAL_ID_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { createHash } from "node:crypto";
import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { SURFACE_LANDING_POSITIONS } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";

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
  return Boolean(context && isExternalSessionMaterial(context));
}

/** Whether a Send carries external session content (`@` reference, selection, or current object) that must stay single-round. */
export function carriesExternalSessionInput(materials: readonly AssistantMaterial[], context: AssistantContextSnapshot | null | undefined): boolean {
  return materials.some(isExternalSessionMaterial)
    || Boolean(context && (isExternalSessionObject(context.object) || (isExternalSessionSurface(context.source) && Boolean(context.selection))));
}

/** A plugin gets external content only of a session the person handed over to it (`AssistantDelegation.original`); a mention or a selection stays with the Assistant. */
export function carriesPrivateSessionInput(materials: readonly ReadMaterial[], context: AssistantContextSnapshot | null | undefined): boolean {
  return carriesExternalSessionInput(materials.filter(material => !material.handed_over), context);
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

export interface HandedSession { readonly handoff_id: string; readonly request_id: string; readonly plugin_id?: string }

/**
 * Only the Host records how a selected source was actually read. checkMaterials ignores any such claim from a page. A pick the person
 * brought with “+” keeps the platform's own record of its read (`readPickedMaterials`), without its text (that is `text`).
 */
export type ReadMaterial = AssistantMaterial & {
  /**
   * The Host's own mark: it came with a session the person handed over (sessions.handoff.begin). `plugin_id`: the plugin they chose for it, the only one a
   * part may take it to; what it says stays with Sessions, which is asked for it again as that part begins.
   */
  handed_over?: HandedSession;
  reading?:
  | { source: "picked"; read: AgentPickRead; excerpt: boolean }
  | { source: "subject-owner"; reader: AgentSubjectReader; excerpt: boolean }
  | { source: "search-snippet"; excerpt: boolean }
  | { source: "terminal"; excerpt: boolean }
  | { source: "project-knowledge"; subject: string | { kind: string; id: string }; excerpt: boolean; remaining: number;
      offset?: number; provider_id?: string; capability_id?: string };
};

/** Use the same read scope in the prompt, the conversation and the reopened source. */
export function isMaterialExcerpt(material: ReadMaterial): boolean {
  return Boolean(material.truncated || material.reading?.excerpt || material.reading?.source === "search-snippet");
}

/** The same provenance goes to new turns, live supplements and plugin executors. */
export function sentMaterial(material: ReadMaterial) {
  const { kind, explicit, draft, object, source, title, text, reading } = material;
  return { source: isExternalSessionMaterial(material) ? "external-session" : material.terminal ? "terminal" : source?.surface === "assistant" ? "assistant" : explicit ? "person" : "page",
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
  // One prefix per send; position names each source (SDK `citationSource`).
  const prefix = citationPrefix();
  return materials.map(({ citation: _untrusted, ...item }, index) => {
    if (!item.text || item.method || item.kind === "image" || item.reading?.source === "search-snippet"
      || isExternalSessionMaterial(item) || item.kind === "object" && !item.reading) return item;
    return { ...item, citation: citationSource(prefix, index + 1, item.text) };
  });
}

export function formatSentMaterialBlock(material: ReadMaterial): { title: string; text: string } {
  const value = sentMaterial(material);
  if ("capability_id" in value) return { title: "Selected capability", text: JSON.stringify(value) };
  const { title, text, ...header } = value;
  const content = !text || material.method ? undefined : isMaterialExcerpt(material) ? "excerpt" : "provided";
  const citation = material.citation;
  const cite = citation && citationHeader(citation);
  return { title: title ?? material.title, text: [JSON.stringify({ ...header, content, cite }), text].join("\n\n") };
}

/** R8 (§9 Q1): retain the existing chunk size, leaving header room in the default SDK inline budget. */
export const MATERIAL_PART_UNITS = 18_000;

/**
 * `text` in parts of at most `size` UTF-16 units, cut only between whole characters: a 🟢 (two units) that would straddle a
 * boundary goes whole into the next part. Every part decodes on its own and the parts joined in order are `text` exactly. An
 * empty text is one empty part; `size` is at least 2. Ordinary rounds and comment-thread rounds both split their materials here.
 */
export function materialParts(text: string, size = MATERIAL_PART_UNITS): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    const part = cutHead(text.slice(at, at + size + 1), size) || text.slice(at, at + size);
    parts.push(part);
    at += part.length;
  }
  return parts.length ? parts : [""];
}

/** Split host-generated material into numbered parts at whole-character boundaries. */
export function chunked(base: Pick<AgentTextMaterial, "title" | "quotes" | "lists" | "during_round" | "told_once" | "this_round_only">, id: string, text: string): AgentTextMaterial[] {
  const parts = materialParts(text);
  return parts.map((part, index) => ({ ...base, material_id: parts.length === 1 ? id : `${id}.${index + 1}`,
    title: parts.length === 1 ? base.title : `${base.title} (${index + 1}/${parts.length})`, text: part }));
}

/**
 * What a material the person sent may do in the rounds after: a text the person gave as their own copy stays, and so does what a sub-task was
 * handed (the Assistant's own surface: only a hand-out names it); one an owner has stays for as long as that owner lets the person read it. A
 * Skill or capability picked for this message is picked for no other: the next round is told it no longer holds. The rest is lent to its round alone: an outside session's content (S-sessions-untrusted-text),
 * the person's terminal, words nobody saved or sent, a page's copy of something that names no owner to ask again, and what the Assistant wrote ahead
 * from the overview of another space or from no object at all.
 */
export function afterItsRound(material: ReadMaterial, stood: Stood): Pick<AgentTextMaterial, "quotes" | "during_round" | "told_once" | "this_round_only"> {
  const { source, object, file_attachment, drawn_from } = material;
  if (isExternalSessionMaterial(material) || material.terminal || material.draft) return { this_round_only: true };
  if (object) return { ...quoting([object]), ...stood(object), told_once: true };
  if (drawn_from) return drawn_from.length && drawn_from.every(({ space }) => space === undefined) ? { ...quoting(drawn_from), told_once: true } : { this_round_only: true };
  if (file_attachment) return { quotes: [file_attachment], told_once: true };
  if (material.method) return {};
  return source && source.surface !== "assistant" && (source.plugin_id || !material.url) ? { this_round_only: true } : { told_once: true };
}

/**
 * What the page says of itself is its word for it: which object is open, what is selected and the text around that. It stays while the object
 * can be read. An outside session's page, a selection of no object, and one with edits not saved yet are lent to the round alone.
 */
export function afterItsPage(context: AssistantContextSnapshot, stood: Stood): Pick<AgentTextMaterial, "quotes" | "during_round" | "this_round_only"> {
  if (hasExternalSessionContext(context) || context.selection && !context.object || context.unsaved) return { this_round_only: true };
  return context.object ? { ...quoting([context.object]), ...stood(context.object) } : {};
}

/**
 * How an object stood as the round began, before any of it was read for it: a page can show, and a message bring, what could not be read again
 * even then, archived already or of a kind nobody reads. That is not taken back by staying so.
 */
export type Stood = (object: { kind: string; id: string }) => Pick<AgentTextMaterial, "during_round">;

/** What a text says of these things goes once the person can no longer read them: each is named as it is read again. One with no revision goes by the size no file is asked for by, which every reader takes. */
export const quoting = (subjects: readonly { kind: string; id: string; version?: string | number }[]): Pick<AgentTextMaterial, "quotes"> =>
  ({ quotes: subjects.map(({ kind, id, version }) => ({ subject: { kind, id }, pin: { mode: "current", read_revision: String(version ?? "size:0") } })) });

/** Per-send source checks end when the runtime accepts the input, not when the round completes. */
export interface MethodHandoff { assertCurrent(): void; accepted(runId: string): void }

/** A running Plugin's role material as one round is handed it. */
export type ReadRoleMaterial = Extract<AssistantMethod, { kind: "role" }> & { body: string; effective: "default" | "user"; user_revision: number | null; use: PromptUse; assertCurrent(): void };

/** The page's words for a round directory, by the id the model reads it with. */
const directoryKeys: Readonly<Record<RoundDirectoryId, string>> = {
  capabilities: "workbench.assistant-process.tools-directory",
  readers: "workbench.assistant-process.readers-directory",
  methods: "workbench.assistant-process.methods-directory",
  roles: "workbench.assistant-process.delegates-directory",
};

export function directoryKey(id: string) {
  return Object.hasOwn(directoryKeys, id) ? directoryKeys[id as RoundDirectoryId] : undefined;
}

/** The round reader has a protocol limit on its key. Keep the original id in the work. A distinct separator
 * keeps derived keys disjoint from every short verbatim key, including ones that look like a digest. */
export function roundMaterialId(kind: "material" | "role" | "object", id: string): string {
  const key = `${kind}-${id}`;
  return key.length <= AGENT_TEXT_MATERIAL_ID_CHARS ? key : `${kind}~${createHash("sha256").update(id, "utf16le").digest("hex")}`;
}

/** One chosen or listed method, whatever else the page sent with it: a Skill by its exact reference, a role by its Plugin id and role id. */
export function methodKey(method: AssistantMethodSelection | AssistantMethod): string {
  if (method.kind === "role") return `role\0${method.plugin_id}\0${method.role_id}`;
  // The shared comparison key (`/skill-ref`): the same Skill can be selected from different installations or revisions.
  return `skill\0${skillSelectionKey("skill" in method ? method.skill.ref : method.ref)}`;
}

/**
 * Where something would be put on the left, told to a round (specs/context-program §21.8 step 7, decision readText-2).
 *
 * The page's landing is a claim: before a round hears it, the object is read again from its owner with the person's
 * authority in that project, through the interaction line's H3 reader (horizontal/search `readReferences`, the same read
 * as `confirmReferences` before an `attach.` runs). Not read, nothing is said; read, the object is named as its owner names
 * it. What the round is told is facts only: the object, the place in it and the text around that place.
 */
export interface AssistantLandingPorts {
  /** H3's owner read for a project: each object's label as its owner has it for the person now, or null. */
  readReferences?(projectId: string, picked: readonly ActionSubject[]): Promise<readonly ({ label: string } | null)[]>;
}

const POSITIONS: ReadonlySet<string> = new Set(SURFACE_LANDING_POSITIONS);

/** The text the page reports around the place: a window of the object, not the person's words, kept within 400 units on whole characters. */
const around = (value: unknown) => typeof value === "string" && value ? cutHead(value, 400) : null;

/**
 * The landing a Send carried, bounded; anything not in this shape is left out rather than refused. It goes only with the
 * object the Send carries (§21.5 readText-1): a landing in any other object, or with none, is dropped here, whatever the page did.
 */
export function checkLanding(context: AssistantContextSnapshot): { landing?: AssistantLanding } {
  const value = context.landing, object = context.object;
  if (!value || typeof value !== "object" || !value.object || typeof value.object.kind !== "string" || typeof value.object.id !== "string"
    || typeof value.plugin_id !== "string" || typeof value.position !== "string" || !POSITIONS.has(value.position)
    || !object || object.kind !== value.object.kind || object.id !== value.object.id
    || hasExternalSessionContext(context) || isExternalSessionObject(value.object) || value.plugin_id === SESSIONS_SURFACE_ID) return {};
  // The headings, the object's name and what the person selected go whole (decision 91); only the text around the place is a window the page bounds.
  const headings = Array.isArray(value.heading_path) ? value.heading_path.filter((item): item is string => typeof item === "string") : [];
  const [before, after] = [around(value.before), around(value.after)];
  const selected = typeof value.selected === "string" && value.selected ? value.selected : null;
  return { landing: { plugin_id: value.plugin_id, position: value.position,
    object: { kind: value.object.kind, id: value.object.id, ...(typeof value.object.title === "string" ? { title: value.object.title } : {}) },
    ...(headings.length ? { heading_path: headings } : {}), ...(before ? { before } : {}), ...(after ? { after } : {}), ...(selected ? { selected } : {}) } };
}

/** The round's material for the landing, when its object is still the person's to use in the work's partition. */
export async function landingMaterials(ports: AssistantLandingPorts, projectId: PartitionId, context: AssistantContextSnapshot | null, stood: Stood): Promise<AgentTextMaterial[]> {
  const landing = context?.landing;
  if (!landing || !ports.readReferences) return [];
  const [owned] = await ports.readReferences(projectId, [{ kind: landing.object.kind, id: landing.object.id }]).catch(() => [null]);
  if (!owned) return [];
  const { position, heading_path, before, after, selected } = landing;
  const header = JSON.stringify({ source: "page", object: { label: owned.label, kind: landing.object.kind, id: landing.object.id },
    position, heading_path, before, after });
  return chunked({ title: "Page insertion point and selection", ...afterItsPage(context, stood) }, "landing", selected ? header + "\n\n" + selected : header);
}
