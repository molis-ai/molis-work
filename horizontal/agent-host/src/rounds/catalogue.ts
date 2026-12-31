import { readFileSync } from "node:fs";
import { actionReasonForModel, isIrreversible, isSubjectReader, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { internalPrompt, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { onDemandTextMaterial, unreadMaterial, UNREAD_NOW, planTextMaterial, type AgentActionClient, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { catalogueRoles, outsideRole, type RolePlaces } from "../dispatch/roles.js";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";

/**
 * What a round can choose from, told the same way whichever Agent runs it: what the space has, every capability it may use, what reads which
 * kind of object. Names and purposes only, and by pointer; whether an entry can still be used is checked when it is used.
 */

/** Keys are the ids the model reads a directory by (`read-round-text`), so a step on the page names the same directory. */
const DIRECTORIES = {
  capabilities: "Capability directory",
  readers: "Original readers by object kind",
  methods: "Methods",
  roles: "Available delegates",
} as const;
export type RoundDirectoryId = keyof typeof DIRECTORIES;

export function roundDirectory(material_id: RoundDirectoryId, text: string): AgentTextMaterial {
  return onDemandTextMaterial({ material_id, title: DIRECTORIES[material_id], text });
}

/** Instead of a directory that could not be read for this round: what an earlier one was told of it stands. */
export const unreadDirectory = (id: RoundDirectoryId): AgentTextMaterial => unreadMaterial(id, DIRECTORIES[id]);

/** Capabilities named as not usable now are capped; the rest are counted, so the directory stays short. */
const UNAVAILABLE_SHOWN = 12;

/**
 * Every action this scope offers to agents, split by whether it can run now. What cannot run stays in the round's directory with its owner's
 * reason (handbook 13.4), so the round can tell the person what is missing and where to fix it; it is never given to the round as a tool, and
 * the action service still refuses it.
 */
export function agentActions(views: readonly ActionView[]): { offered: ActionView[]; unavailable: ActionView[] } {
  const agent = views.filter(view => view.action.audiences.includes("agent") && view.provider.provider_id);
  return { offered: agent.filter(view => view.availability.available), unavailable: agent.filter(view => !view.availability.available) };
}

/**
 * What this round can choose from. A plugin's provider id says nothing about it, so its entries carry the name its author gave it; a
 * system provider's id already is its name. Each read says what it reads, in the owner's own description, because an id such as
 * `changes.recent` cannot tell the model whether it holds what the person asked about. Changes list ids only. Schemas stay deferred.
 * `direct`: whether the round may make that change without asking, since it can be undone.
 */
export function capabilityDirectory(offered: readonly ActionView[], unavailable: readonly ActionView[], direct: (view: ActionView) => boolean): string {
  // A full directory can contain hundreds of actions. Keep every id, but send a given provider,
  // effect and permission outcome just once. A large repeated index can force compaction on the first lookup.
  const groups = new Map<string, { provider_id: string; name?: string; summary?: string; effect: ActionView["action"]["effect"]; irreversible: boolean;
    direct_with_undo?: boolean; direct?: true; capability_ids?: string[]; reads?: Record<string, string> }>();
  for (const view of offered) {
    const { provider_id, kind, title, summary } = view.provider, effect = view.action.effect, reads = effect === "read";
    // Two things: that it runs without asking the person, and that it can be taken back. Only what declares its undo is said to be undone.
    const runs = !reads && direct(view), undone = runs && view.action.undo !== undefined;
    const key = JSON.stringify([provider_id, effect, runs, undone]);
    let group = groups.get(key);
    if (!group) {
      group = { provider_id, ...(kind === "system" ? {} : { name: title, ...(summary ? { summary } : {}) }), effect, irreversible: isIrreversible(effect),
        ...(reads ? { reads: {} } : { direct_with_undo: undone, ...(runs && !undone ? { direct: true as const } : {}), capability_ids: [] }) };
      groups.set(key, group);
    }
    if (group.reads) group.reads[view.capability_id] = view.action.description;
    else group.capability_ids!.push(view.capability_id);
  }
  const blocked = unavailable.slice(0, UNAVAILABLE_SHOWN).map(view => ({
    provider_id: view.provider.provider_id, capability_id: view.capability_id,
    reason: view.availability.available ? undefined : actionReasonForModel(view.provider, view.availability),
  }));
  return JSON.stringify({ available: [...groups.values()], unavailable: blocked, omitted: unavailable.length - blocked.length });
}

/** A reference in prose is for the model to recognise. Give it a direct lookup by the declared kind
 * without paging through every action schema. Two owners of the same kind must remain distinguishable. */
export function subjectReaderDirectory(offered: readonly ActionView[]): string | undefined {
  const readers = offered.filter(view => view.action.effect === "read" && isSubjectReader(view.action))
    .map(view => ({ kinds: view.action.subject_kinds, provider_id: view.provider.provider_id, capability_id: view.capability_id }));
  return readers.length ? JSON.stringify(readers) : undefined;
}

/** The plugins on in a space and the ones the person could add, each with its author's one-line summary. */
export interface SpacePlugins {
  readonly in_use: readonly SpacePlugin[];
  readonly can_be_added: readonly SpacePlugin[];
}
export interface SpacePlugin { readonly plugin_id: string; readonly name: string; readonly summary: string }

/**
 * 「What this space has」, as data: what each plugin is for, and the provider id that lists its exact actions, for the plugins, for whatever
 * else is here without a page of its own (a service the person connected, a plugin that only offers actions), and for the platform's own services.
 * A service with no connected account is left out: its actions are in the directory, and naming it here would say it is connected.
 * With the id one lookup is enough; without it the model pages the whole capability directory to find one action, and what a list that
 * reads as complete leaves out is taken for missing. None when nothing is on or could be added.
 */
export function spaceText(space: SpacePlugins | undefined, offered: readonly ActionView[], connectedServices: () => ReadonlySet<string>): string | undefined {
  if (!space) return;
  const providers = new Map(offered.map(({ provider }) => [provider.plugin_id, provider.provider_id])), listed = new Set(space.in_use.map(row => row.plugin_id));
  // A service the person connected in settings is registered by the platform, under the name they gave it.
  const own = ({ kind, provider_id }: ActionView["provider"]) => kind === "system" && !provider_id.startsWith(CONNECTOR_MCP_PROVIDER_PREFIX);
  let connected: ReadonlySet<string> | undefined;
  const usable = ({ action: { account } }: ActionView) => !account || (connected ??= connectedServices()).has(account.service_id);
  const others = new Map(offered.flatMap(view => own(view.provider) || view.provider.plugin_id && listed.has(view.provider.plugin_id) || !usable(view) ? []
    : [[view.provider.provider_id, view.provider.title] as const]));
  if (!(space.in_use.length || others.size || space.can_be_added.length)) return;
  return JSON.stringify({ in_use: space.in_use.map(({ plugin_id, name, summary }) => ({ name, summary, provider_id: providers.get(plugin_id) })),
    ...(others.size ? { also_here: [...others].sort(([a], [b]) => compareCodeUnits(a, b)).map(([provider_id, name]) => ({ name, provider_id })) } : {}),
    can_be_added: space.can_be_added.map(({ name, summary }) => ({ name, summary })),
    platform: [...new Set(offered.flatMap(({ provider }) => own(provider) ? [provider.provider_id] : []))].sort(compareCodeUnits) });
}

/** How a listed Skill is read. What to pass stands beside the handles: with the shape told elsewhere, models put a reference together themselves and were refused. */
const SKILL_READING = { provider_id: SKILLS_PROVIDER_ID, read: skillCatalogActions.readBodies.capability_id, read_input: { refs: ["<handle>"] },
  resource: skillCatalogActions.readResource.capability_id, resource_input: { ref: "<handle>", path: "<path>" } } as const;

export interface RoundMethods {
  readonly directory?: AgentTextMaterial;
  /** Which Skill each handle of this round stands for (`withRoundSkillHandles` turns it back into the exact reference). */
  readonly handles: ReadonlyMap<string, SkillSelection>;
  /** A Skill it may choose needs an account or a file, so the round is told how those are used. */
  readonly bindings: boolean;
}

const needsBindings = ({ resources, connector_categories }: SkillCatalogEntry) => resources.length > 0 || connector_categories.length > 0;

/**
 * The Skills a round may choose, each by a handle of this round only. `listed` says what else a row tells, or false to leave the Skill out;
 * `also`: what else the round may follow and how that is read.
 */
export function roundMethods(skills: readonly SkillCatalogEntry[], listed: (entry: SkillCatalogEntry) => object | false,
  also: { readonly reading: object; readonly rows: readonly { readonly name: string }[] } = { reading: {}, rows: [] }): RoundMethods {
  const handles = new Map<string, SkillSelection>(), rows: object[] = [], names: Record<string, string> = {};
  let bindings = false;
  // Numbered before any is left out: a list from an earlier round is still in the conversation, and picking one must not move the others' numbers.
  skills.forEach((entry, at) => {
    const more = listed(entry), handle = `s${at + 1}`;
    if (!more) return;
    handles.set(handle, structuredClone(entry.ref));
    bindings ||= needsBindings(entry);
    const { ref: _ref, ...choice } = skillChoiceRow(entry);
    names[handle] = choice.name;
    rows.push({ kind: "skill", handle, ...choice, ...more });
  });
  rows.push(...also.rows);
  // Every name stands at the start: a model often reads only the first few thousand characters, and a method past them was never used.
  // The header holds the only provider id. A row's package id stood beside it under the same name, and models called the read with that.
  return { handles, bindings, ...(rows.length ? { directory: roundDirectory("methods", `${JSON.stringify({ source: "methods", skill: SKILL_READING, ...also.reading, names: { skills: names, roles: also.rows.map(row => row.name) } })}\n${JSON.stringify(rows)}`) } : {}) };
}

/**
 * Who this round may hand a part of its work to: the roles of the space that can take it now, each by the id `delegate-work` takes. The
 * same list for every Agent (dispatch/roles.ts). `works`: where such a part is done, here or in the plugin of that name; `folders`: the ones
 * it may be done in there, when there is more than one. The other AI tools on this computer come last (`tool`). `only`: the one plugin this round may hand work to.
 */
export function roundRoles({ catalog, places }: { readonly catalog?: CharacterRoleCatalog | null; readonly places?: RolePlaces } = {}, only?: string): AgentTextMaterial | undefined {
  const rows = (catalog ? catalogueRoles(catalog, places) : []).filter(({ available, role }) => available && (only === undefined || role.works?.plugin_id === only));
  const tools = only === undefined ? places?.tools ?? [] : [];
  return rows.length || tools.length ? roundDirectory("roles", JSON.stringify([...rows.map(({ role: { ref, title, works }, purpose, changes_files, read_only }) => ({ id: characterRefKey(ref), title, ...(purpose ? { purpose } : {}), ...(changes_files ? { changes_files } : {}), ...(read_only ? { read_only } : {}), works: works ? works.title : "here",
    ...(works && works.folders.length > 1 ? { folders: works.folders.map(folder => folder.name) } : {}) })),
    ...tools.map(({ tool, title, folders }) => ({ id: outsideRole(tool), title, tool: true, purpose: OUTSIDE_ROLE.body, changes_files: true, ...(folders.length > 1 ? { folders: folders.map(folder => folder.name) } : {}) }))])) : undefined;
}

export const ROUND_CATALOGUE = internalPrompt("system:agent-host", "round-catalogue",
  readFileSync(new URL("../../prompts/round-catalogue.md", import.meta.url), "utf8").trimEnd());

/** What a round reads of another AI tool on this computer, among those it may hand work to (115-12). */
export const OUTSIDE_ROLE = internalPrompt("system:agent-host", "outside.role",
  "Another AI tool on this computer. The person is asked first. It works alone in the project's folder, and what it says it did is only its word: once it is back, check that in the folder before you tell the person.");

export interface RoundCatalogue extends Pick<RoundMethods, "handles" | "bindings"> {
  /** What the round opens with, after the person's words. It stays in the conversation, and a round whose choices have not changed is not told again. */
  readonly materials: readonly AgentTextMaterial[];
}

/** The capability directory, and which action reads which kind of object. */
export function roundCapabilities(offered: readonly ActionView[], unavailable: readonly ActionView[], direct: (view: ActionView) => boolean): AgentTextMaterial[] {
  const readers = subjectReaderDirectory(offered);
  return [roundDirectory("capabilities", capabilityDirectory(offered, unavailable, direct)), ...(readers ? [roundDirectory("readers", readers)] : [])];
}

/**
 * What a gateway round opens with, whichever plugin's Agent runs it. Everything is read as the round itself: an action or Skill it may not use
 * is not listed. `known`: Skills that are with the round already (the person's picks, its role's). A list that cannot be read costs that list,
 * never the round, which is told so.
 */
export async function roundCatalogue(client: AgentActionClient, options: {
  /** Throws, as the services do, when it cannot be read now. */
  readonly space: () => SpacePlugins;
  /** The services the person has a working account of, by service id. */
  readonly connectedServices: () => ReadonlySet<string>; readonly autoSkills: boolean;
  /** The roles of the space, for a round that hands work out; one that does not is shown none. */
  readonly roles?: () => Promise<Parameters<typeof roundRoles>[0]>;
  /** Whether the round may change anything. One that only reads is not shown what it would be refused. */
  readonly operate: boolean;
  readonly known: readonly SkillSelection[]; readonly instruction: { readonly body: string; readonly use: PromptUse };
  readonly tag: (materialId: string, start: number, end: number, use: PromptUse) => void }): Promise<RoundCatalogue> {
  const views = await client.discover();
  const { offered, unavailable } = agentActions(options.operate ? views : views.filter(view => view.action.effect === "read"));
  const known = new Set(options.known.map(skillSelectionKey));
  const skills = options.autoSkills ? await autoSkills(client) : [];
  // One picked for this message is left out of the list, but how they are used is said the same: that stands in the system part.
  const { directory, handles } = roundMethods(skills ?? [], entry => !known.has(skillSelectionKey(entry.ref)) && {});
  const listed = options.roles ? await options.roles().then(read => read ?? null, () => undefined) : null, roles = roundRoles(listed ?? undefined);
  const directories = [...roundCapabilities(offered, unavailable, view => client.direct?.(view) === true), ...(directory ? [directory] : []), ...(roles ? [roles] : [])];
  const spaceNow = (): object | undefined => {
    try {
      const text = spaceText(options.space(), offered, options.connectedServices);
      return text === undefined ? undefined : JSON.parse(text) as object;
    } catch { return UNREAD_NOW; }
  };
  const space = spaceNow();
  const { body, use } = options.instruction, material_id = "round-catalogue";
  options.tag(material_id, 0, body.length, use);
  return { handles, bindings: (skills ?? []).some(needsBindings),
    materials: [planTextMaterial({ material_id, title: "What this space has", text: `${body}\n\n${JSON.stringify({ ...(options.operate ? {} : { only_reads: true }),
      ...(space ? { space } : {}), directories: directories.map(({ material_id: id }) => id) })}` }), ...directories, ...(skills ? [] : [unreadDirectory("methods")]), ...(listed === undefined ? [unreadDirectory("roles")] : [])] };
}

/** The Skills the round may take up by itself, as the catalog lists them to this round; undefined when it could not be read. */
async function autoSkills(client: AgentActionClient): Promise<readonly SkillCatalogEntry[] | undefined> {
  try {
    const { skills } = await client.invoke({ capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }, { view: "model", states: ["auto"] }) as { skills: readonly SkillCatalogEntry[] };
    return skills.filter(entry => entry.availability.available && entry.state === "auto" && !entry.assembled);
  } catch { return undefined; }
}
