import { ActionError, type ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest, AgentSkillDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentRoundSkill, AgentRunSkillRead } from "@molis-ai/molis-work-contracts/services/agent-host";
import { skillCatalogActions, type SkillBodyReadAnswer, type SkillBodyReadResult, type SkillCatalogEntry, type SkillConnectionBinding, type SkillResourceContent, type SkillReadRefusal } from "@molis-ai/molis-work-contracts/services/skills";
import { t as uiText, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { agentErrors } from "./errors.js";

/**
 * The shared Skill catalog for one round, bound by the Host (`system.skills`, specs/capability-pack/contract-design.md §3.1). The Host
 * reads it as the plugin starting the round, except the references its own delegation named, which it reads as the delegating person;
 * each reader is asked at most once per call, and the round calls `list` and `readBodies` once each, never per reference (§3.4).
 */
export interface AgentRoundSkillCatalog {
  /** The round's frozen named list (`ActionCallContext.skill_round.named`): what `frozen.skills[].named` records. */
  readonly named: readonly SkillSelection[];
  /**
   * Who reads Skills in this plugin's workspace rounds, as the Host bound it: the plugin's declared scene (its Manifest's `memory_scene`), or
   * `agent` when it declares none. A round that does not work in a workspace reads as `agent` (BL-b44-coding-scene-enum).
   */
  readonly workspaceConsumer: string;
  list(consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillSelection[]): Promise<SkillCatalogEntry[]>;
  readBodies(consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillSelection[]): Promise<SkillBodyReadResult[]>;
}

/**
 * The catalog as the round's own `system.skills` reads list it, given the Skills its role works with (`ActionSkillRound.assembled`). A round
 * not offered the catalog (not registered, switched off or not granted to its caller) lists none; any other failure refuses the round.
 */
export type AgentRoleSkillList = (consumer: NonNullable<ActionSkillRound["consumer"]>, refs: readonly SkillRef[]) => Promise<readonly SkillCatalogEntry[]>;

/** The parts of a `SkillSelection` that name an installation: the starting plugin's own one, as the Host read it from the installation record. */
export type AgentSkillSource = Pick<SkillSelection, "source" | "install_id">;

const sameSource = (ref: SkillSelection, own: AgentSkillSource | undefined) => own !== undefined && ref.install_id === own.install_id
  && ref.source.kind === own.source.kind && ref.source.plugin_id === own.source.plugin_id;

/** Only the body is a method. Account labels and reference paths travel as separate data for this start. */
type ResolvedSkill = AgentRoundSkill & {
  connections?: SkillConnectionBinding[];
  resources?: string[];
};

export interface RoundSkillsInput {
  selected: readonly SkillSelection[];
  manifest: AgentManifest;
  /** The starting plugin's own Skill bodies, as its installation registered them. */
  own: readonly AgentSkillDefinition[];
  source: AgentSkillSource | undefined;
  catalog: AgentRoundSkillCatalog | undefined;
  consumer: NonNullable<ActionSkillRound["consumer"]>;
  hostTools: readonly string[];
  /** The Runtime reports Skills as unsupported: no Skill can be frozen. */
  unsupported: boolean;
}

/**
 * Freezes a round's Skills (§3.1, §3.2): the plugin's own `agent.skills` from its registered bodies, the rest from the shared catalog in
 * one read, as each Skill is now. Every reference resolves or the round does not start; nothing is skipped (SKP-07). An own
 * Skill's `tools` must stay within the role's `host_tools`; a catalog Skill's `tools` only describe it, so they are never compared here
 * and never widen the role (the adapter registers only what the role has).
 */
export async function freezeRoundSkills(input: RoundSkillsInput): Promise<ResolvedSkill[]> {
  const { selected } = input;
  const keys = selected.map(skillSelectionKey);
  if (new Set(keys).size !== keys.length) throw agentErrors.capability_unavailable("Duplicate skill selection", { key: "workbench.agent-host.error.skills-duplicate" });
  if (!selected.length) return [];
  if (input.unsupported) throw agentErrors.capability_unavailable("Runtime does not support skills", { key: "workbench.agent-host.error.skills-unsupported" });
  const named = new Set((input.catalog?.named ?? []).map(skillSelectionKey));
  const own = selected.filter(ref => sameSource(ref, input.source) && input.manifest.skills?.some(skill => skill.skill_id === ref.skill_id));
  const shared = selected.filter(ref => !own.includes(ref));
  const frozenOwn = own.map(ref => ownSkill(ref, input, named.has(skillSelectionKey(ref))));
  const frozenShared = shared.length ? await catalogSkills(shared, input, named) : [];
  // The order the plugin chose them in is the order the round reads them.
  const byKey = new Map([...frozenOwn, ...frozenShared].map(skill => [skillSelectionKey(skill.ref), skill]));
  return keys.map(key => byKey.get(key)!);
}

function ownSkill(ref: SkillSelection, input: RoundSkillsInput, named: boolean): AgentRoundSkill {
  const declared = input.manifest.skills!.find(skill => skill.skill_id === ref.skill_id)!;
  const definition = input.own.find(skill => skill.skill_id === ref.skill_id);
  const body = definition?.body;
  if (!body?.trim() || !definition) throw agentErrors.capability_unavailable("Selected skill is unavailable", { key: "workbench.agent-host.error.skill-missing" });
  if (JSON.stringify(definition.tools) !== JSON.stringify(declared.tools)) {
    throw agentErrors.capability_unavailable("Skill tools differ from the declaration", { key: "common.error.invalid" });
  }
  if (declared.tools.some(tool => !input.hostTools.includes(tool))) {
    throw agentErrors.role_execution_exceeded("Selected skill requires tools outside this execution mode", { key: "workbench.agent-host.error.skill-tools", args: { name: declared.name } });
  }
  return { ref: structuredClone(ref), origin: "own", name: declared.name, tools: [...declared.tools], named, body };
}

const skillRefusals = {
  plugin_disabled: "workbench.agent-host.error.skill-plugin-disabled",
  resource_invalid: "workbench.agent-host.error.skill-files",
  requires_unmet: "workbench.agent-host.error.skill-requirements",
  connection_missing: "workbench.agent-host.error.skill-connection",
  native_only: "workbench.agent-host.error.skill-desktop",
  not_applicable: "workbench.agent-host.error.skill-inapplicable",
  not_current: "workbench.agent-host.error.skill-changed",
  off: "workbench.agent-host.error.skill-off",
  not_named: "workbench.agent-host.error.skill-not-selected",
  over_limit: "workbench.agent-host.error.skill-limit",
} as const satisfies Record<SkillReadRefusal, string>;

async function catalogSkills(refs: readonly SkillSelection[], input: RoundSkillsInput, named: ReadonlySet<string>): Promise<ResolvedSkill[]> {
  const catalog = input.catalog;
  if (!catalog) throw agentErrors.capability_unavailable("Only local plugin skills are available without a catalog", { key: "workbench.agent-host.error.own-skills-only" });
  const [entries, bodies] = await readCatalog(() => Promise.all([catalog.list(input.consumer, refs), catalog.readBodies(input.consumer, refs)]));
  const entryOf = new Map(entries.map(entry => [skillSelectionKey(entry.ref), entry]));
  const bodyOf = new Map(bodies.map(result => [skillSelectionKey(result.ref), result]));
  // SKL-16: every Skill that cannot be read is said at once, with its own reason; the round does not start on the rest. A list without
  // a reference the body read accepted means the catalog changed between the two reads.
  const refused = refs.flatMap((ref, index) => {
    const key = skillSelectionKey(ref), entry = entryOf.get(key), result = bodyOf.get(key);
    if (result?.ok && entry) return [];
    const name = entry?.name ?? uiText.text("workbench.agent-host.error.skill-position", { position: index + 1 });
    const reason = result && !result.ok ? result.reason : "not_current";
    const words = reason === "connection_missing" && result && !result.ok && result.detail
      ? uiText.text("workbench.agent-host.error.skill-service", { name, service: result.detail }) : uiText.text(skillRefusals[reason], { name });
    return [{ skill_id: ref.skill_id, reason, words }];
  });
  // Each Skill's reason is in the details as data, for a caller to tell them apart; the words list them for the person.
  if (refused.length) throw agentErrors.capability_unavailable("Selected skills could not be loaded", {
    key: "workbench.agent-host.error.skills-refused", args: { skills: listArg(refused.map(item => item.words)) },
  }, { refused: refused.map(({ skill_id, reason }) => ({ skill_id, reason })) });
  return refs.flatMap(ref => {
    const key = skillSelectionKey(ref), entry = entryOf.get(key), result = bodyOf.get(key);
    return entry && result?.ok ? [{ ref: structuredClone(ref), origin: "catalog" as const, name: result.name, tools: [...entry.tools], named: named.has(key), body: result.body,
      ...(result.connections ? { connections: result.connections } : {}),
      ...(entry.resources.length ? { resources: entry.resources.map(item => item.path) } : {}) }] : [];
  });
}

/** A cancelled catalog read cancels the round. Other failures leave the selected skills in place. */
async function readCatalog<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof ActionError && error.code === "actions.cancelled") throw error;
    throw agentErrors.capability_unavailable("Failed to read the skill catalog", { key: "workbench.agent-host.error.catalog-unreadable" });
  }
}

/**
 * Keep only identities from a successful catalog result. Never retain content, accounts or private file paths in a receipt.
 * One entry per answer, in the order asked (`SkillBodyReadAnswer`): an answer that read nothing stays as `null`, so the n-th entry
 * is still the one the n-th reference asked for.
 */
export function skillReadFacts(capability: string, result: unknown): (Pick<AgentRunSkillRead, "ref" | "name"> | null)[] {
  const fact = (item: Pick<AgentRunSkillRead, "ref" | "name"> | undefined) =>
    item?.ref?.source && typeof item.name === "string" ? { ref: item.ref, name: item.name } : null;
  if (capability === skillCatalogActions.readResource.capability_id) return [fact(result as SkillResourceContent)];
  if (capability !== skillCatalogActions.readBodies.capability_id) return [];
  const results = (result as SkillBodyReadAnswer | null)?.results;
  return Array.isArray(results) ? results.map(item => item?.ok === true ? fact(item) : null) : [];
}
