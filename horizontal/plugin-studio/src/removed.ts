import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

// What a version has no more of the installed one, told by what both declare (batch 114-4). The team says what it would leave out and the person alone
// agrees to it (S-studio-sandbox-contained): until they have, the work is not done. It is no permission, and holds up no install of theirs.

export const STUDIO_PART_KINDS = ["action", "page", "object", "block", "button", "role", "skill", "input", "output"] as const;
/** One thing a plugin has, by its own declared name. `of`: the action a field is taken or answered by. */
export interface StudioPart { readonly kind: (typeof STUDIO_PART_KINDS)[number]; readonly id: string; readonly of?: string }
/** With what it goes by to the person. `of_name`: the same of what it belongs to. */
export interface StudioNamedPart extends StudioPart { readonly name: string; readonly of_name?: string }
/** `open`: nobody asked the person yet. `asked`: theirs to answer. `agreed`: it may go. `kept`: they want it back. */
export interface StudioRemoved extends StudioNamedPart { readonly state: "open" | "asked" | "agreed" | "kept"; /** The latest build has it no more. */ readonly gone?: true }

export const partKey = ({ kind, id, of }: StudioPart): string => JSON.stringify([kind, of ?? "", id]);

/** The fields an action's schema names: its own, and those of the records in it, one by one or in lists, however deep. */
function fieldsOf(schema: unknown, within = "", found = new Map<string, string | undefined>()): Map<string, string | undefined> {
  if (!isRecord(schema)) return found;
  for (const [name, one] of Object.entries(isRecord(schema.properties) ? schema.properties : {})) {
    found.set(within + name, isRecord(one) && typeof one.title === "string" ? one.title : undefined);
    fieldsOf(one, `${within}${name}.`, found);
  }
  return fieldsOf(schema.items, within, found);
}

/** All a plugin declares that somebody may miss. `say` gives the words of its own language files. */
export function partsOf(manifest: PluginManifest, say: (original: string, ref?: PluginManifest["name_text"]) => string): StudioNamedPart[] {
  const views = manifest.ui?.views ?? [], { objects = [], blocks = [] } = manifest.presentation ?? {};
  return [
    ...(manifest.actions ?? []).flatMap(({ capability_id, action }): StudioNamedPart[] => { const of_name = say(action.title, action.title_text); return [
      { kind: "action", id: capability_id, name: of_name },
      ...[...fieldsOf(action.input_schema)].map(([id, title]): StudioNamedPart => ({ kind: "input", id, of: capability_id, of_name, name: title ?? id.split(".").at(-1)! })),
      ...[...fieldsOf(action.output_schema)].map(([id, title]): StudioNamedPart => ({ kind: "output", id, of: capability_id, of_name, name: title ?? id.split(".").at(-1)! })),
    ]; }),
    ...views.map((view): StudioNamedPart => ({ kind: "page", id: view.view_id, name: say(view.title, view.title_text) })),
    ...views.flatMap(view => (view.toolbar_actions ?? []).map((button): StudioNamedPart => ({ kind: "button", id: button.id, of: view.view_id, of_name: say(view.title, view.title_text), name: typeof button.label_text === "string" ? button.label_text : say(button.id, button.label_text) }))),
    ...objects.map((object): StudioNamedPart => { const named = (manifest.actions ?? []).flatMap(({ action }) => action.search_source?.kinds ?? []).find(({ kind }) => kind === object.kind); return { kind: "object", id: object.kind, name: named ? say(named.title, named.title_text) : object.kind }; }),
    ...blocks.map((block): StudioNamedPart => ({ kind: "block", id: block.id, name: say(block.id, block.title) })),
    ...(manifest.agent?.roles ?? []).map((role): StudioNamedPart => ({ kind: "role", id: role.role_id, name: role.name })),
    ...(manifest.methods ?? []).map((skill): StudioNamedPart => ({ kind: "skill", id: skill.skill_id, name: skill.name })),
  ];
}

/** Those of the installed version that the next one has no more. What goes with an action or a page that is gone is not named again. */
export function partsGone(installed: readonly StudioNamedPart[], next: PluginManifest): StudioNamedPart[] {
  const has = new Set(partsOf(next, original => original).map(partKey)), gone = installed.filter(part => !has.has(partKey(part)));
  // A page and an action may go by the same id.
  const ofKind = ({ kind }: StudioPart) => kind === "button" ? "page" : "action", whole = new Set(gone.filter(({ of }) => of === undefined).map(({ kind, id }) => `${kind} ${id}`));
  // Nor is what is in a record that is gone.
  const within = ({ kind, id, of }: StudioPart) => gone.some(one => one.kind === kind && one.of === of && id.startsWith(`${one.id}.`));
  return gone.filter(part => part.of === undefined || !whole.has(`${ofKind(part)} ${part.of}`) && !within(part));
}

/** What the person has still to agree to before the work is done: gone without a word, or though they want it back. */
export const toBringBack = (removed: readonly StudioRemoved[] | undefined): boolean => !!removed?.some(({ gone, state }) => gone && (state === "open" || state === "kept"));
/** What they were asked and have not answered. */
export const toAnswer = (removed: readonly StudioRemoved[] | undefined): readonly StudioRemoved[] => removed?.filter(({ state }) => state === "asked") ?? [];

/** A place of the person's that uses something of the plugin. `space`: whose it is, where it is not the whole Home's. `when_gone`: what becomes of it without that, in its owner's words. */
export interface StudioUsedAt { readonly title: string; readonly detail?: string; readonly href?: string; readonly enabled: boolean; readonly space?: string; readonly when_gone?: string; readonly uses?: readonly { readonly kind: string; readonly id: string }[] }
/** Who uses the installed plugin in all of the person's spaces. `not_open`: spaces that are closed, by name. `unknown`: who could not be asked, in the reader's words. */
export interface StudioUsedBy { readonly places: readonly StudioUsedAt[]; readonly spaces: readonly string[]; readonly not_open: readonly string[]; readonly unknown: readonly string[] }
/** How often an action was used in the last thirty days, by whose hand. */
export interface StudioTimes { readonly person: number; readonly assistant: number; readonly others: number }

/** What the owners of saved references call the same things (`ActionUsagePart`). A field goes with its action. */
const USED_AS: Readonly<Record<StudioPart["kind"], readonly [kind: string, by: "id" | "of"] | null>> = { action: ["action", "id"], page: ["view", "id"], object: ["object", "id"], block: ["block", "id"], button: null, role: ["role", "id"], skill: ["skill", "id"], input: ["action", "of"], output: ["action", "of"] };
export const usesPart = ({ uses }: StudioUsedAt, part: StudioPart): boolean => { const as = USED_AS[part.kind]; return !!as && !!uses?.some(({ kind, id }) => kind === as[0] && id === part[as[1]]); };
/** Actions both versions have that whoever calls them has to look at again: the next one wants something more to be told, or does something else. */
export function actionsChanged(installed: PluginManifest, next: PluginManifest): ReadonlySet<string> {
  const required = (schema: ActionSchema | undefined) => (schema as { readonly required?: readonly string[] } | undefined)?.required ?? [];
  return new Set((installed.actions ?? []).flatMap(({ capability_id, action }) => {
    const now = next.actions?.find(one => one.capability_id === capability_id)?.action, before = new Set(required(action.input_schema));
    return now && (now.effect !== action.effect || required(now.input_schema).some(name => !before.has(name))) ? [capability_id] : [];
  }));
}
/** What a place needs of the plugin is not in the version that is installed. */
export const missesPart = ({ uses }: StudioUsedAt, manifest: PluginManifest): boolean => {
  const has = new Set(partsOf(manifest, original => original).map(({ kind, id }) => `${USED_AS[kind]?.[0]} ${id}`));
  return !!uses?.some(({ kind, id }) => ["action", "view", "object", "block", "role", "skill"].includes(kind) && !has.has(`${kind} ${id}`));
};
