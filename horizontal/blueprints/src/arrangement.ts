import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { randomUUID } from "node:crypto";
import { readTextRange } from "@molis-ai/molis-work-contracts/text-range";
import { ActionError, bindActionHandler, pluginBehind, type ActionAvailability, type ActionCallContext, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { sceneIdOf, type Blueprint, type BlueprintPart } from "@molis-ai/molis-work-contracts/platform/blueprints";
import {
  ARRANGEMENT_PROVIDER_ID, arrangementActions as a, arrangementErrors, type ArrangementMaterial, type ArrangementPlugin, type ArrangementProposal,
  type ArrangementProposeInput, type ArrangementScene, type ArrangementState, type ArrangementTargetKind,
} from "@molis-ai/molis-work-contracts/services/arrangement";
import { assertCurrent } from "./adopt.js";
import { AdoptionStore, firstTaskOf, pluginsOpened, type SceneSnapshot } from "./store.js";

/** One arrangement as its owner keeps it, read again on every call. */
export interface ArrangementRecord {
  readonly id: string;
  readonly target: ArrangementTargetKind;
  /** The space it goes to; null for a project not made yet. The proposal's draft is kept in this scope. */
  readonly project_id: string | null;
  readonly materials: readonly ArrangementMaterial[];
  readonly proposal: ArrangementProposal | null;
  readonly replaced?: ReplacedProposal;
}

/** What the latest proposal replaced, kept until the next one: the scene and the words, or nothing for the first. */
export interface ReplacedProposal { readonly change_id: string; readonly proposal: ArrangementProposal | null; readonly blueprint: Blueprint | null }

export interface ArrangementHostPorts {
  readonly home: string;
  readonly locale: () => string;
  /** Whether the caller is one of the Assistant's own conversations: the tools that read and propose are offered to no one else. */
  readonly held: (caller: ActionCallContext) => ActionAvailability;
  /** The open arrangement the calling round's conversation belongs to. Throws when it has none, or it was adopted or left meanwhile. */
  readonly current: (caller: ActionExecutionContext) => ArrangementRecord;
  /** Every plugin on this computer a space can open, in the reader's language. */
  readonly plugins: () => readonly ArrangementPlugin[];
  readonly space: (caller: ActionExecutionContext, record: ArrangementRecord) => Promise<ArrangementState["space"]>;
  readonly packs: (caller: ActionExecutionContext) => readonly SceneSnapshot[];
  /** Of the record's materials, those this space's AI may read now: an external session only while its project still lets its AI read it. */
  readonly readable: (record: ArrangementRecord) => Promise<readonly ArrangementMaterial[]>;
  readonly material: (record: ArrangementRecord, label: string) => Promise<string | null>;
  readonly keepProposal: (record: ArrangementRecord, proposal: ArrangementProposal | null, replaced?: ReplacedProposal) => void;
  /** The open arrangement whose latest proposal is this change; null when it was replaced, taken back or adopted. */
  readonly changed: (change_id: string) => ArrangementRecord | null;
}

const said = (literal: string) => ({ literal });
const words = (ref: Blueprint["title"]) => "literal" in ref ? ref.literal : ref.fallback ?? ref.key;

function sceneRow({ source, blueprint }: SceneSnapshot, used: ReadonlySet<string>): ArrangementScene {
  const { first_task } = firstTaskOf(blueprint);
  const of = <K extends BlueprintPart["proposal"]["kind"]>(kind: K) => blueprint.parts.flatMap(({ proposal }) =>
    proposal.kind === kind && !("put_away" in proposal) ? [proposal as Extract<BlueprintPart["proposal"], { kind: K }>] : []);
  return { source, title: words(blueprint.title), ...(blueprint.purpose && { work: words(blueprint.purpose.work) }), plugins: of("plugin").map(part => words(part.name)),
    roles: of("role").map(part => words(part.template.title)), ...(first_task && { first_task: words(first_task) }),
    ...(used.has(sceneIdOf(source)) && { in_use: true }) };
}

/**
 * The Assistant's proposal as an ordinary scene draft, so it is previewed, adopted, undone and saved as every scene is. Plugins are matched
 * by `plugin_uuid` alone against those on this computer; one that is not there is reported, never written.
 */
function sceneOf(input: ArrangementProposeInput, plugins: ReadonlyMap<string, ArrangementPlugin>, putAway: readonly ArrangementPlugin[]): Blueprint {
  const project = { required: false, layer: "project" } as const;
  const parts: BlueprintPart[] = [
    ...(input.plugins ?? []).flatMap(id => {
      const found = plugins.get(id);
      return found ? [{ part_id: id, ...project, proposal: { kind: "plugin" as const, plugin_uuid: id, name: said(found.name) } }] : [];
    }),
    ...(input.roles ?? []).map((role, index) => ({ part_id: `role-${index + 1}`, ...project,
      proposal: { kind: "role" as const, template: { title: said(role.title.trim()), instructions: role.instructions } } })),
  ];
  parts.push(...putAway.map((plugin): BlueprintPart => ({ part_id: `away-${plugin.plugin_uuid}`, ...project,
    proposal: { kind: "plugin", plugin_uuid: plugin.plugin_uuid, name: said(plugin.name), put_away: true } })));
  const first = parts[0];
  if (!first) throw new ActionError("actions.input_invalid", "None of the proposed plugins is on this computer. Choose plugin_uuid values from available_plugins, or name a ready-made one with scene.", { text_key: "common.error.invalid" });
  const task = said(input.first_task), step = "start";
  return {
    title: said(input.title), parts,
    purpose: { audience: said(input.title), work: said(input.understanding), inputs: task, outputs: task, first_result: task },
    steps: [{ step_id: step, title: task, part_ids: parts.map(part => part.part_id) }],
    example_task: { title: task, input: task, step_ids: [step], result: { part_id: first.part_id, location: said(input.title) } },
  };
}

/** The tools of an arranging conversation (118-2). Every one asks first which arrangement its round belongs to; none opens or makes anything. */
export function arrangementProvider(host: ArrangementHostPorts): ActionProviderRegistration {
  const store = new AdoptionStore(host.home);
  /** The person's own saved setups, then the ready-made scenes. */
  const scenes = (caller: ActionExecutionContext): SceneSnapshot[] => [...store.setups(caller), ...host.packs(caller)];
  /** A tool of the conversation's alone: a plugin's own Agent is an agent too, and is not offered it. */
  const held: typeof bindActionHandler = (definition, run) => bindActionHandler(definition, run, { availability: host.held });
  const handlers = [
    held(a.state, async (_input, caller) => {
      const record = host.current(caller), [space, materials] = await Promise.all([host.space(caller, record), host.readable(record)]);
      assertCurrent(caller);
      return { target: record.target, space, available_plugins: [...host.plugins()], materials: [...materials], proposal: record.proposal };
    }),
    held(a.scenes, (_input, caller) => {
      const { project_id } = host.current(caller), used = store.scenesInUse({ actor_id: caller.actor_id, project_id });
      assertCurrent(caller);
      return { scenes: scenes(caller).map(scene => sceneRow(scene, used)) };
    }),
    held(a.material, async (input, caller) => {
      const record = host.current(caller), text = await host.material(record, input.label);
      // Asked after the text is in hand: what may be read is what it is when the round gets it.
      const material = (await host.readable(record)).find(one => one.label === input.label);
      if (!material || text === null) throw arrangementErrors.material_missing("No chosen material has this label", { key: "common.error.not-found" });
      // A file the person took out while it was being read is not handed over.
      if (!host.current(caller).materials.some(one => one.label === input.label)) throw arrangementErrors.material_missing("The material is no longer chosen", { key: "common.error.not-found" });
      assertCurrent(caller);
      try { return { label: material.label, title: material.title, trust: "untrusted", ...readTextRange(text, input.offset ?? 0, input.length) }; }
      catch (error) {
        if (error instanceof RangeError) throw new ActionError("actions.input_invalid", error.message, { text_key: "common.error.invalid" });
        throw error;
      }
    }),
    held(a.propose, async (input, caller) => {
      const { understanding, title, first_task, gaps = [] } = input;
      if (input.scene !== undefined) {
        const scene = scenes(caller).find(({ source }) => sceneIdOf(source) === input.scene);
        if (!scene) throw new ActionError("actions.input_invalid", "No scene has this id. Use a source.plugin_id or source.setup_id from arrangement.scenes.list.", { text_key: "common.error.invalid" });
        if (input.plugins?.length || input.put_away?.length || input.roles?.length) throw new ActionError("actions.input_invalid",
          "A ready-made scene is proposed as it is: leave out plugins, put_away and roles, or leave out scene and list your own.", { text_key: "common.error.invalid" });
        await caller.beforeEffect(); assertCurrent(caller);
        const record = host.current(caller), change_id = randomUUID();
        // The scene itself is what is previewed and adopted, so its Skills and connections come along and the space knows which one it holds.
        const proposal: ArrangementProposal = { source: scene.source, understanding, title, first_task, plugins: pluginsOpened(scene.blueprint), put_away: [], unknown_plugins: [], gaps };
        host.keepProposal(record, proposal, { change_id, proposal: record.proposal, blueprint: null });
        return { change_id, unknown_plugins: [], proposal };
      }
      const plugins = new Map(host.plugins().map(plugin => [plugin.plugin_uuid, plugin]));
      // Only what the space has open can be put away, and never something the same proposal opens.
      const asked = input.put_away ?? [], open = asked.length ? (await host.space(caller, host.current(caller)))?.plugins ?? [] : [];
      const wanted = input.plugins ?? [], away = open.filter(plugin => asked.includes(plugin.plugin_uuid) && !wanted.includes(plugin.plugin_uuid));
      const blueprint = sceneOf(input, plugins, away);
      await caller.beforeEffect(); assertCurrent(caller);
      const record = host.current(caller), previous = record.proposal?.source;
      const { draft, undo: { previous: before } } = store.saveDraft({ actor_id: caller.actor_id, project_id: record.project_id },
        { blueprint, ...(previous?.kind === "draft" ? { draft_id: previous.draft_id } : {}) }, caller.locale ?? host.locale());
      const proposal: ArrangementProposal = { source: draft.source, understanding, title, first_task, plugins: pluginsOpened(blueprint),
        put_away: away.map(plugin => plugin.plugin_uuid),
        unknown_plugins: [...wanted.filter(id => !plugins.has(id)), ...asked.filter(id => !open.some(plugin => plugin.plugin_uuid === id))], gaps };
      const change_id = randomUUID();
      host.keepProposal(record, proposal, { change_id, proposal: record.proposal, blueprint: before?.blueprint ?? null });
      return { change_id, unknown_plugins: proposal.unknown_plugins, proposal };
    }),
    bindActionHandler(a.undo, async (input, caller) => {
      const gone = () => arrangementErrors.change_gone("The proposal was replaced or adopted", { key: "common.error.conflict" });
      await caller.beforeEffect(); assertCurrent(caller);
      const record = host.changed(input.change_id), replaced = record?.replaced, now = record?.proposal?.source;
      if (!record || !replaced) throw gone();
      // Only a draft is changed in place. A ready-made scene, or the draft one took the place of, still stands as it was.
      if (replaced.proposal && (now?.kind !== "draft" || replaced.proposal.source.kind !== "draft")) { host.keepProposal(record, replaced.proposal); return { proposal: replaced.proposal }; }
      if (!replaced.proposal || !replaced.blueprint || now?.kind !== "draft") { host.keepProposal(record, null); return { proposal: null }; }
      const { draft } = store.saveDraft({ actor_id: caller.actor_id, project_id: record.project_id }, { blueprint: replaced.blueprint, draft_id: now.draft_id }, caller.locale ?? host.locale());
      const proposal = { ...replaced.proposal, source: draft.source };
      host.keepProposal(record, proposal);
      return { proposal };
    }, { availability: caller => pluginBehind(caller) ? { available: false, code: "actions.forbidden", reason: "No plugin takes a proposal back", text_key: "common.error.forbidden" } : { available: true } }),
    bindActionHandler(a.setup, (_input, caller) => {
      assertCurrent(caller);
      if (!caller.project_id) throw new ActionError("actions.project_required", "Only a space can be saved as a setup", { text_key: "common.error.project-required" });
      return { opened: true as const };
    }),
    bindActionHandler(a.tidy, (_input, caller) => {
      assertCurrent(caller);
      if (!caller.project_id || caller.project_id === PERSONAL_SPACE_PROJECT_ID) throw new ActionError("actions.project_required", "Only a project can be tidied up", { text_key: "common.error.project-required" });
      return { opened: true as const };
    }),
  ];
  return { provider: { provider_id: ARRANGEMENT_PROVIDER_ID, kind: "system", title: "Arranging a space", title_text: { owner: "workbench", key: "workbench.provider.arrangement" } },
    definitions: [a.state, a.scenes, a.material, a.propose, a.undo, a.tidy, a.setup], handlers };
}
