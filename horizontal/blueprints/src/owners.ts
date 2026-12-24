import { createHash } from "node:crypto";
import { characterRoleActions, CHARACTER_PLUGIN_ID, type CharacterRoleContent, type PersonalCharacterRef, type ProjectCharacterMemberRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, type ActionDefinition, type ActionSubject, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AdoptionOutcome, BlueprintPart, BlueprintPartOrigin, BlueprintProposal, ContentAdoptionCurrent, ContentAdoptionInput, ContentAdoptionReadInput,
  ContentAdoptionReadOutput, ContentAdoptionResult, ContentOfferOutput, ContentAdoptionRevertInput, ContentAdoptionRevertResult, ContentAdoptionSelection } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { JsonSchema, JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { blueprintsErrors, type BlueprintApplyStep, type BlueprintCurrentValue, type BlueprintOwnerReceipt, type BlueprintPreviewPart, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { skillCatalogActions, SKILLS_PROVIDER_ID, type SkillCatalogEntry, type SkillState } from "@molis-ai/molis-work-contracts/services/skills";
import { assertJsonMatches, canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SettingPlan, StepRecord } from "./store.js";
import type { SettingsAccess } from "./settings-owner.js";

/*
 * Who owns each kind of part, and how that owner plans, writes, reads back and undoes it (118-2). `adopt.ts` runs one table of these: it keeps
 * the order, the checkpoints and the record, and knows nothing about any owner. An owner is only reached through its public actions, as the person.
 */

type Kind = BlueprintProposal["kind"];
type PlannablePart = Pick<BlueprintPart, "part_id" | "layer" | "proposal">;
type ProposalOf<K extends Kind> = Extract<BlueprintProposal, { kind: K }>;
export type PendingOwnerStatus = Extract<BlueprintApplyStep, { state: "pending_verification" }>["current"];
type LostStep = "revision_changed" | "owner_unavailable";
type AppliedStatus = Extract<BlueprintApplyStep, { state: "applied" }>["current"];

/** `before` is what was open as far as this step answers for it: every other plugin the same adoption opens or puts away has a step of its own. */
export interface PluginPlan { kind: "plugin"; plugin_uuid: string; before: string[]; opened?: string[]; put_away?: true; closed?: string[] }
export interface SkillPlan {
  kind: "skill"; layer: BlueprintPart["layer"]; install_id: string; skill_id: string; state: SkillState; previous: SkillState | "inherit";
  /** The Skill's settings as this plan found them: a scene that found it on writes nothing, so its receipt cannot say which setting it uses. */
  found_revision: number;
}
/** `original`: the person has this very role already, in another project or put aside, so it joins this one instead of a second copy being made. */
export interface RolePlan { kind: "role"; layer: BlueprintPart["layer"]; origin: BlueprintPartOrigin; template: ProposalOf<"role">["template"]; role?: PersonalCharacterRef | ProjectCharacterMemberRef; original?: string }
export interface ContentPlan { kind: "content"; type: string; body: JsonValue; origin: BlueprintPartOrigin; owner: ContentBinding; selection: ContentAdoptionSelection; subject?: ActionSubject }
export type StepPlan = SettingPlan | PluginPlan | SkillPlan | RolePlan | ContentPlan;

/** The owner of one content type, as the directory offered it: the same installation has to answer for it later. */
export interface ContentBinding {
  readonly provider_id: string;
  readonly project_scoped: boolean;
  readonly install_id?: string;
  readonly generation?: string;
  readonly text_owner: string;
  readonly adopt: ExactActionReference;
  readonly read: ExactActionReference;
  readonly revert?: ExactActionReference;
}
export interface ContentOwner { readonly type: string; readonly binding: ContentBinding; readonly title: OwnedTextRef; readonly schema: JsonSchema; readonly offer?: ExactActionReference; readonly unavailable?: "owner_disabled" | "owner_unavailable" }

/** What the Host lets one adoption reach, as the person who confirmed it and in the space it is adopted into. */
export interface AdoptionAccess extends SettingsAccess {
  /** One owner's public action; `home` reaches what the person keeps across projects. */
  invoke<Input, Output>(action: ActionDefinition<Input, Output> & { provider_id: string }, input: Input, at?: "home"): Promise<Output>;
  /** The plugins on this computer that a space can open, by `plugin_uuid`; `switched_off` when the person turned that one off in this space. */
  installedPlugins(): ReadonlyMap<string, { readonly title: OwnedTextRef; readonly summary?: OwnedTextRef; readonly switched_off: boolean }>;
  contentOwners(type: string): readonly ContentOwner[];
  /** The owners open in this space that say what of theirs another space could take. */
  offeringOwners(): readonly ContentOwner[];
  /** Whether an account that can stand in for this category is connected. */
  connected(category: string): Promise<boolean>;
}

export interface PartScope {
  readonly access: AdoptionAccess;
  /** The person's own layer, with no space to open plugins in. */
  readonly personal: boolean;
  /** The project does not exist yet: nothing in it can be read, and the parts are planned again once it does. */
  readonly unmade: boolean;
  /** Plugins this same adoption opens before anything else, so what they bring is not there to read yet. */
  readonly opening: ReadonlySet<string>;
  /** The owner the person picked where several take the same content. */
  readonly choices: ReadonlyMap<string, ExactActionReference>;
  origin(partId: string): BlueprintPartOrigin;
}

type PlannedFields = Omit<BlueprintPreviewPart, "part_id" | "proposal" | "layer" | "affected_step_ids" | "decision" | "reason" | "candidates" | "consequences">
  & Partial<Pick<BlueprintPreviewPart, "candidates" | "consequences">>;
type Decision = BlueprintPreviewPart extends infer Part ? Part extends { decision: "skip"; reason: infer Reason } ? { decision: "skip"; reason: Reason }
  : Part extends { decision: infer Value } ? { decision: Value } : never : never;
/** What adopting one part would do now. `plan` is what the write needs; it is absent while the part waits for a plugin or a project this adoption makes first. */
export type PlannedPart = PlannedFields & Decision & { plan?: StepPlan };
export interface OwnerWrite { readonly receipt: BlueprintOwnerReceipt; readonly outcome: Exclude<AdoptionOutcome, "reused"> | "reused" }

export interface UndoContext<Plan> {
  readonly plan: Plan;
  readonly step: StepRecord;
  readonly adoption_id: string;
  /** The write being undone; absent while that write was never confirmed. */
  readonly receipt: BlueprintOwnerReceipt | undefined;
  /** Whether another scene adopted here still uses the same thing, or what `of` names instead of this step's own. */
  shared(current?: unknown, of?: Plan): boolean;
  /** Records that the owner is about to be written: from here a lost answer is unsettled, not failed. */
  checkpoint(): Promise<void>;
}

/** What a space has of one kind, as another space could adopt it, and the owners that could not say. */
export interface Offered { readonly proposals: readonly BlueprintProposal[]; readonly missed?: readonly OwnedTextRef[] }

export interface PartOwner<Plan = StepPlan, Observed = unknown> {
  /** Reads this space only (118-4). Absent for a kind that never goes along: a connection is the person's own, and so is what they keep across projects. */
  offer?(): Promise<Offered>;
  plan(parts: readonly PlannablePart[]): Promise<ReadonlyMap<string, PlannedPart>>;
  /** Set when the person reviewed the very state the plan was made on: the preview keeps the plan and the write is checked against it. */
  readonly reviewed?: true;
  /** Why the owner this plan names cannot be reached now. */
  problem?(plan: Plan): PendingOwnerStatus;
  /** The dictionary a refusal's words belong to; the platform's when absent. */
  textOwner?(plan: Plan): string | undefined;
  /** Runs once with every step of this kind, before the first write. */
  begin?(steps: readonly StepRecord[]): Promise<void>;
  resumable?(plan: Plan): boolean;
  prepare?(plan: Plan): void;
  /** The same request id again returns the first write's receipt, or writes the same state. Undefined: the answer names something else. */
  write(plan: Plan, requestId: string): Promise<OwnerWrite | undefined>;
  /** Reads what these plans name now, in one call where the owner has one. What could not be read is undefined. */
  observe(plans: readonly Plan[]): Promise<(plan: Plan) => Observed | undefined>;
  /** Why something found there already no longer holds. */
  lost(plan: Plan, observed: Observed | undefined): LostStep | undefined;
  /** What happened to an adopted part since. */
  since(plan: Plan, observed: Observed | undefined, receipt: BlueprintOwnerReceipt | undefined): AppliedStatus;
  undo(context: UndoContext<Plan>): Promise<UndoStep>;
}

/** The order parts are adopted in: what a plugin brings can only be set up once it is open. Undo runs the other way. */
export const PART_ORDER = ["plugin", "connection", "skill", "role", "setting", "content"] as const satisfies readonly Kind[];

/** A name in the reader's words, to keep: what is saved is read later without its owner's dictionary. */
export const wordsOf = (ref: OwnedTextRef | TextRef): string => "literal" in ref ? ref.literal : "owner" in ref ? say.text(ref) : ref.fallback ?? ref.key;
const MISSING: BlueprintCurrentValue = { state: "missing" };
const present = (value: JsonValue, origin: BlueprintPartOrigin | null = null): BlueprintCurrentValue => ({ state: "present", value, origin });
const from = <Input, Output>(action: ActionDefinition<Input, Output>, provider_id: string) => ({ ...action, provider_id });
const exact = ({ capability_id, provider_id }: { capability_id: string; provider_id: string }): ExactActionReference => ({ capability_id, provider_id });
const candidate = (action: ExactActionReference, current: BlueprintCurrentValue, subject?: ActionSubject) => ({ kind: "owner" as const, action, ...(subject && { subject }), current });
const skipped = (part_id: string, reason: Extract<UndoStep, { state: "skipped" }>["reason"]): UndoStep => ({ part_id, state: "skipped", reason });
const same = (left: unknown, right: unknown) => canonicalJsonText(left, "null") === canonicalJsonText(right, "null");

async function planEach<K extends Kind>(parts: readonly PlannablePart[], kind: K, one: (part: PlannablePart, proposal: ProposalOf<K>) => PlannedPart | Promise<PlannedPart>) {
  const planned = new Map<string, PlannedPart>();
  for (const part of parts) if (part.proposal.kind === kind) planned.set(part.part_id, await one(part, part.proposal as ProposalOf<K>));
  return planned;
}

const members = { get: from(partitionPluginActions.get, PROJECT_WORKSPACE_PROVIDER_ID), set: from(partitionPluginActions.set, PROJECT_WORKSPACE_PROVIDER_ID) };

/**
 * Opening a plugin in the space, or putting one away. Undo closes only what this adoption opened and opens only what it put away; what was
 * open or closed already stays. Putting away takes the plugin out of the space's directory and touches nothing it keeps.
 */
export function pluginOwner({ access, personal, unmade }: PartScope): PartOwner<PluginPlan, ReadonlySet<string>> {
  const action = exact(members.set);
  const open = async () => (await access.invoke(members.get, {})).plugins;
  const subject = (plan: PluginPlan): ActionSubject => ({ kind: "plugin", id: plan.plugin_uuid });
  return {
    async offer() {
      const installed = access.installedPlugins();
      // One the person turned off here is still in the directory, but it is not how the space stands.
      return { proposals: (await open()).flatMap(plugin_uuid => {
        const plugin = installed.get(plugin_uuid);
        return plugin && !plugin.switched_off ? [{ kind: "plugin", plugin_uuid, name: { literal: wordsOf(plugin.title) || plugin_uuid } }] : [];
      }) };
    },
    async plan(parts) {
      const installed = access.installedPlugins(), now = personal || unmade ? [] : await open();
      const uuids = (away: boolean) => parts.flatMap(({ proposal }) => proposal.kind === "plugin" && !!proposal.put_away === away ? [proposal.plugin_uuid] : []);
      const opens = uuids(false), away = uuids(true);
      return planEach(parts, "plugin", (_part, { plugin_uuid, name, put_away }) => {
        if (personal) return { decision: "skip", reason: "scope_mismatch" };
        const plugin = installed.get(plugin_uuid), at = { kind: "plugin", id: plugin_uuid };
        if (put_away) {
          // Nothing to put away where it is not open, installed or not.
          const isOpen = now.includes(plugin_uuid), before = now.filter(id => id === plugin_uuid || !away.includes(id)), title = plugin?.title ?? ("literal" in name ? name : undefined);
          return { decision: isOpen ? "update" : "reuse", ...title && { title }, candidates: [candidate(action, present(isOpen), at)],
            ...(!unmade && { plan: { kind: "plugin", plugin_uuid, before, put_away } }) };
        }
        if (!plugin) return { decision: "skip", reason: "not_installed", ..."literal" in name && { title: name } };
        // Only the person turns it back on: a scene neither does that nor claims the plugin is in use.
        if (plugin.switched_off) return { decision: "skip", reason: "owner_disabled", title: plugin.title };
        const isOpen = now.includes(plugin_uuid), before = [...new Set([...now, ...opens.filter(id => id !== plugin_uuid)])];
        return { decision: isOpen ? "reuse" : "create", title: plugin.title, ...plugin.summary && { summary: plugin.summary }, candidates: [candidate(action, present(isOpen), at)],
          ...(!unmade && { plan: { kind: "plugin", plugin_uuid, before } }) };
      });
    },
    async write(plan) {
      const after = await access.invoke(members.set, { changes: [{ plugin_id: plan.plugin_uuid, enabled: !plan.put_away }] });
      if (plan.put_away) plan.closed = plan.before.filter(id => !after.plugins.includes(id));
      else plan.opened = after.plugins.filter(id => !plan.before.includes(id));
      return { receipt: { action, subject: subject(plan), revision: after.revision }, outcome: "modified" };
    },
    async observe() { const now = new Set(await open()); return () => now; },
    lost: (plan, now) => !now ? "owner_unavailable" : now.has(plan.plugin_uuid) !== !!plan.put_away ? undefined : "revision_changed",
    since: (plan, now) => !now ? "owner_unavailable" : now.has(plan.plugin_uuid) !== !!plan.put_away ? undefined : "changed",
    async undo({ plan, step, shared, checkpoint }) {
      const now = await open(), own = plan.put_away ? (plan.closed ?? [plan.plugin_uuid]).filter(id => !now.includes(id) && plan.before.includes(id))
        : (plan.opened ?? [plan.plugin_uuid]).filter(id => now.includes(id) && !plan.before.includes(id));
      if (!own.includes(plan.plugin_uuid)) return skipped(step.part_id, "revision_changed");
      if (shared()) return skipped(step.part_id, "shared");
      await checkpoint();
      // What came along with this plugin goes back with it, unless another scene names it.
      const back = own.filter(id => id === plan.plugin_uuid || !shared(undefined, { ...plan, plugin_uuid: id }));
      const after = await access.invoke(members.set, { changes: back.map(plugin_id => ({ plugin_id, enabled: !!plan.put_away })) });
      return { part_id: step.part_id, state: "restored", receipt: { action, subject: subject(plan), revision: after.revision } };
    },
  };
}

/** Connecting an account is the person's own step. The scene only says which kind is missing and picks up once one is there. */
export function connectionOwner({ access }: PartScope): PartOwner<never> {
  const none = () => { throw blueprintsErrors.part_unsupported("A connection is never written by a scene", { key: "common.error.invalid" }); };
  return {
    plan: parts => planEach(parts, "connection", async (_part, { category, purpose }) => ({
      ..."literal" in purpose && { summary: purpose }, decision: await access.connected(category) ? "reuse" : "needs_connection",
    })),
    write: none, observe: none, lost: none, since: none, undo: none,
  };
}

const skills = { list: from(skillCatalogActions.list, SKILLS_PROVIDER_ID), set: from(skillCatalogActions.setState, SKILLS_PROVIDER_ID) };

export function skillOwner({ access, unmade, opening }: PartScope): PartOwner<SkillPlan, SkillCatalogEntry> {
  const action = exact(skills.set), catalogs = new Map<BlueprintPart["layer"], Promise<readonly SkillCatalogEntry[]>>();
  const catalog = (layer: BlueprintPart["layer"], fresh = false) => {
    if (fresh || !catalogs.has(layer)) catalogs.set(layer, access.invoke(skills.list, {}, layer === "personal" || unmade ? "home" : undefined).then(answer => answer.skills));
    return catalogs.get(layer)!;
  };
  const named = (rows: readonly SkillCatalogEntry[], plan: SkillPlan) => rows.find(({ ref }) => ref.install_id === plan.install_id && ref.skill_id === plan.skill_id);
  const receiptOf = (row: SkillCatalogEntry): BlueprintOwnerReceipt =>
    ({ action, subject: { kind: "skill", id: `${row.ref.install_id}/${row.ref.skill_id}` }, revision: String(row.settings_revision) });
  const set = (plan: SkillPlan, state: SkillPlan["previous"]) =>
    access.invoke(skills.set, { scope: plan.layer === "personal" ? "home" : "project", install_id: plan.install_id, skill_id: plan.skill_id, state });
  return {
    // Only what was changed for this very space. What the person's own layer says goes with them wherever they work.
    offer: async () => ({ proposals: (await catalog("project")).flatMap(({ local_state: state, pack, ref, name }) =>
      state ? [{ kind: "skill", skill: { pack: pack.plugin_id, skill_id: ref.skill_id }, state, name: { literal: name } }] : []) }),
    plan: parts => planEach(parts, "skill", async ({ layer }, { skill, state, name }) => {
      const row = (await catalog(layer)).find(entry => entry.pack.plugin_id === skill.pack && entry.ref.skill_id === skill.skill_id);
      const title = { literal: row?.name ?? (name ? wordsOf(name) : skill.skill_id) };
      if (opening.has(skill.pack)) return { decision: "update", title };
      if (!row) return { decision: "skip", title, reason: access.installedPlugins().has(skill.pack) ? "owner_disabled" : "not_installed" };
      if (!row.availability.available && row.availability.reason === "plugin_disabled") return { decision: "skip", title, reason: "owner_disabled" };
      return { decision: row.state === state ? "reuse" : "update", title, summary: { literal: row.description }, candidates: [candidate(action, present(row.state), receiptOf(row).subject)],
        ...(!unmade && { plan: { kind: "skill", layer, install_id: row.ref.install_id, skill_id: row.ref.skill_id, state, previous: row.local_state ?? "inherit", found_revision: row.settings_revision } }) };
    }),
    async write(plan) { return { receipt: receiptOf(await set(plan, plan.state)), outcome: "modified" }; },
    async observe(plans) {
      const rows = new Map<BlueprintPart["layer"], readonly SkillCatalogEntry[]>();
      for (const layer of new Set(plans.map(plan => plan.layer))) rows.set(layer, await catalog(layer, true));
      return plan => named(rows.get(plan.layer)!, plan);
    },
    lost: (plan, row) => !row ? "owner_unavailable" : row.state === plan.state ? undefined : "revision_changed",
    since: (plan, row, receipt) => !row ? "owner_unavailable" : row.state !== plan.state || receipt && receiptOf(row).revision !== receipt.revision ? "changed" : undefined,
    async undo({ plan, step, receipt, shared, checkpoint }) {
      const row = named(await catalog(plan.layer, true), plan);
      if (!row) return skipped(step.part_id, "owner_unavailable");
      if (row.state !== plan.state || receipt && receiptOf(row).revision !== receipt.revision) return skipped(step.part_id, "revision_changed");
      if (shared()) return skipped(step.part_id, "shared");
      await checkpoint();
      return { part_id: step.part_id, state: "restored", receipt: receiptOf(await set(plan, plan.previous)) };
    },
  };
}

const roles = {
  list: from(characterRoleActions.list, CHARACTER_PLUGIN_ID), content: from(characterRoleActions.content, CHARACTER_PLUGIN_ID),
  adopt: from(characterRoleActions.fromTemplate, CHARACTER_PLUGIN_ID), revert: from(characterRoleActions.revertTemplate, CHARACTER_PLUGIN_ID),
  add: from(characterRoleActions.memberAdd, CHARACTER_PLUGIN_ID), state: from(characterRoleActions.memberState, CHARACTER_PLUGIN_ID),
};
const roleId = (role: PersonalCharacterRef | ProjectCharacterMemberRef) => role.kind === "personal" ? role.character_id : role.member_id;
const roleRef = (role: PersonalCharacterRef | ProjectCharacterMemberRef): NonNullable<RolePlan["role"]> =>
  role.kind === "personal" ? { kind: "personal", character_id: role.character_id } : { kind: "project", member_id: role.member_id };
const roleText = ({ instructions, host_tools, action_tools, skills }: Pick<CharacterRoleContent, "instructions" | "action_tools" | "skills"> & { host_tools?: string[] | null }) =>
  canonicalJsonText({ instructions, host_tools: host_tools ?? null, action_tools: action_tools ?? null, skills: skills ?? [] }, "null");

/** A role is made from the scene's own template; the one that says the same in this space, or among the person's own, is used as it is. */
export function roleOwner({ access, personal, unmade, origin }: PartScope): PartOwner<RolePlan, CharacterRoleContent> {
  const action = exact(roles.adopt);
  const read = async (role: NonNullable<RolePlan["role"]>) => {
    try { return await access.invoke(roles.content, { role }); }
    catch (error) { if (error instanceof ActionError && error.kind === "not_found") return undefined; throw error; }
  };
  const revisionOf = (content: CharacterRoleContent) => createHash("sha256").update(content.title + "\n" + roleText(content)).digest("hex");
  const subject = (role: NonNullable<RolePlan["role"]>): ActionSubject => ({ kind: "character", id: roleId(role) });
  const saysThis = async (role: NonNullable<RolePlan["role"]>, template: RolePlan["template"]) => { const content = await read(role); return content && roleText(content) === roleText(template); };
  /** The member this original stands as here, if it does. */
  const memberOf = async (character_id: string) => (await access.invoke(roles.list, {})).members.find(({ role }) => role.current.original.character_id === character_id)?.role;
  return {
    async offer() {
      const { members } = await access.invoke(roles.list, {}), here = members.filter(({ role }) => role.state === "active");
      const contents = await Promise.all(here.map(({ role }) => read(roleRef(role.current))));
      return { proposals: contents.flatMap(content => content ? [{ kind: "role", template: { title: { literal: content.title }, instructions: content.instructions, host_tools: content.host_tools,
        ...(content.action_tools !== undefined && { action_tools: content.action_tools }), ...(content.skills && { skills: content.skills }) } }] : []) };
    },
    async plan(parts) {
      // Roles are kept from inside a space, the person's own ones too: without one there is nobody to ask.
      const catalog = personal || unmade ? undefined : await access.invoke(roles.list, {});
      return planEach(parts, "role", async ({ part_id, layer }, { template }) => {
        if (!("literal" in template.title)) throw blueprintsErrors.part_unsupported("A role's name was not put into words", { key: "common.error.invalid" });
        if (personal) return { decision: "skip", reason: "scope_mismatch", title: template.title };
        const title = template.title, name = title.literal.trim(), plan: RolePlan = { kind: "role", layer, origin: origin(part_id), template };
        const known = !catalog ? [] : layer === "personal" ? catalog.originals.map(({ ref, title }) => ({ ref: roleRef(ref), title }))
          : catalog.members.map(({ role, title }) => ({ ref: roleRef(role.current), title }));
        for (const { ref } of known.filter(entry => entry.title === name)) {
          if (await saysThis(ref, template)) return { decision: "reuse", title, candidates: [candidate(action, present(name), subject(ref))], plan: { ...plan, role: ref } };
        }
        // Using the same scene twice must not leave the person with two copies of one role.
        if (layer === "project") for (const { ref, title: known } of catalog?.originals.filter(entry => entry.state === "active") ?? []) {
          if (known === name && !catalog!.members.some(({ role }) => role.current.original.character_id === ref.character_id) && await saysThis(ref, template)) {
            return { decision: "create", title, candidates: [candidate(exact(roles.add), MISSING, subject(ref))], plan: { ...plan, original: ref.character_id } };
          }
        }
        return { decision: "create", title, candidates: [candidate(action, MISSING)], ...(!unmade && { plan }) };
      });
    },
    async write(plan, request_id) {
      if (plan.original !== undefined) {
        // It was in no project role when this was planned, so one that is here now came from this same request.
        const role = await memberOf(plan.original) ?? (await access.invoke(roles.add, { character_id: plan.original })).role;
        plan.role = roleRef(role.current);
        const content = await read(plan.role);
        return content && { receipt: { action: exact(roles.add), subject: subject(plan.role), revision: revisionOf(content) }, outcome: "created" };
      }
      const adopted = await access.invoke(roles.adopt, { request_id, origin: plan.origin, layer: plan.layer, selection: { kind: "create" }, template: plan.template });
      plan.role = roleRef(adopted.role.current);
      const content = await read(plan.role);
      return content && { receipt: { action, subject: subject(plan.role), revision: revisionOf(content) }, outcome: "created" };
    },
    async observe(plans) {
      const contents = new Map(await Promise.all(plans.map(async plan => [plan, plan.role && await read(plan.role)] as const)));
      return plan => contents.get(plan);
    },
    lost: (plan, content) => content && roleText(content) === roleText(plan.template) ? undefined : "revision_changed",
    since: (plan, content, receipt) => content && (receipt ? revisionOf(content) === receipt.revision : roleText(content) === roleText(plan.template)) ? undefined : "changed",
    async undo({ plan, step, adoption_id, receipt, shared, checkpoint }) {
      if (plan.role && shared()) return skipped(step.part_id, "shared");
      if (plan.original !== undefined) {
        const { defaults } = await access.invoke(roles.list, {}), member = await memberOf(plan.original);
        if (!member) return { part_id: step.part_id, state: "detached" };
        const now = roleRef(member.current), content = await read(now);
        // The person changed it here, or made it the one this project works with: it is theirs by now.
        if (member.state !== "active" || defaults.project?.kind === "project" && defaults.project.member_id === member.current.member_id
          || receipt && (!content || revisionOf(content) !== receipt.revision)) return skipped(step.part_id, "revision_changed");
        await checkpoint();
        await access.invoke(roles.state, { member_id: member.current.member_id, state: "removed" });
        return { part_id: step.part_id, state: "restored", receipt: { action: exact(roles.state), subject: subject(now), revision: "removed" } };
      }
      await checkpoint();
      // The owner alone knows whether the person changed the role or uses it elsewhere, and removes it in the same transaction.
      const { outcome, role } = await access.invoke(roles.revert, { adopt_request_id: `${adoption_id}:${step.part_id}`, layer: plan.layer });
      if (outcome === "missing") return { part_id: step.part_id, state: "detached" };
      return outcome === "kept" || !role ? skipped(step.part_id, "revision_changed")
        : { part_id: step.part_id, state: "restored", receipt: { action: exact(roles.revert), subject: subject(roleRef(role)), revision: "removed" } };
    },
  };
}

type ContentNow = Extract<ContentAdoptionCurrent, { state: "present" | "missing" }>;

/** Content goes to whichever installed owner declares its type (`adopts`); the platform holds no adoption code for any plugin. */
export function contentOwner({ access, origin, opening, choices }: PartScope, assertCurrent: () => void): PartOwner<ContentPlan, ContentNow> {
  const live = ({ owner, type }: ContentPlan) => access.contentOwners(type).find(({ binding }) => binding.provider_id === owner.provider_id && binding.project_scoped === owner.project_scoped);
  const call = <Input, Output>(reference: ExactActionReference, input: Input) => access.invoke(reference as unknown as ActionDefinition<Input, Output> & { provider_id: string }, input);
  const read = async (owner: ContentBinding, queries: ContentAdoptionReadInput["queries"]) => {
    const { results } = await call<ContentAdoptionReadInput, ContentAdoptionReadOutput>(owner.read, { queries });
    if (results.length !== queries.length) throw blueprintsErrors.dependency_unmet("A content owner answered some of the reads only", { key: "workbench.blueprints.error.owner-unavailable" });
    return results;
  };
  /** An owner is a plugin's own code: one that fails or answers badly holds up its own part, never the rest of the scene. */
  const answered = async <Value>(asked: Promise<Value>): Promise<Value | undefined> => {
    try { return await asked; } catch { assertCurrent(); return undefined; }
  };
  const now = async (plan: ContentPlan): Promise<ContentNow | undefined> => {
    if (!plan.subject) return undefined;
    const [result] = await answered(read(plan.owner, [{ by: "subject", subject: plan.subject }])) ?? [];
    return result?.kind === "subject" && result.current.state !== "unavailable" ? result.current : undefined;
  };
  return {
    async offer() {
      const said = await Promise.all(access.offeringOwners().map(async ({ type, title, schema, offer, unavailable }) => {
        const answer = unavailable ? undefined : await answered(call<Record<string, never>, ContentOfferOutput>(offer!, {}));
        try { for (const { body } of answer?.items ?? []) assertJsonMatches(schema, body, () => { throw blueprintsErrors.part_unsupported("Offered content does not match its schema", { key: "common.error.invalid" }); }); }
        catch { return { missed: title }; }
        const kind_name = { literal: wordsOf(title) };
        return answer ? { proposals: answer.items.map(({ name, lines, body }) => ({ kind: "content" as const, type, body, kind_name, name: { literal: name }, lines })) } : { missed: title };
      }));
      return { proposals: said.flatMap(one => one.proposals ?? []), missed: said.flatMap(one => one.missed ? [one.missed] : []) };
    },
    plan: parts => planEach(parts, "content", async ({ part_id }, { type, body, name }) => {
      const declared = access.contentOwners(type), chosen = choices.get(part_id), picked = declared.filter(({ binding }) => chosen && same(binding.adopt, chosen));
      const owners = picked.length ? picked : declared;
      if (!owners.length) return { decision: "skip", reason: "undeclared" };
      const reachable = owners.filter(owner => !owner.unavailable || opening.has(owner.binding.text_owner));
      if (!reachable.length) return { decision: "skip", title: owners[0]!.title, reason: owners[0]!.unavailable! };
      if (reachable.length > 1) return { decision: "needs_choice", candidates: reachable.map(({ binding }) => candidate(binding.adopt, MISSING)) };
      const { binding, title: kind, schema, unavailable } = reachable[0]!, title = name && "literal" in name ? name : kind;
      try { assertJsonMatches(schema, body, () => { throw blueprintsErrors.part_unsupported("Proposal does not match the content schema", { key: "common.error.invalid" }); }); }
      catch { return { decision: "skip", title, reason: "invalid_proposal" }; }
      // It answers once this adoption has opened the plugin.
      if (unavailable) return { decision: "create", title, candidates: [candidate(binding.adopt, MISSING)] };
      const plan = { kind: "content", type, body, owner: binding, origin: origin(part_id) } as const;
      const [found] = await answered(read(binding, [{ by: "proposal", type, blueprint: plan.origin, body }])) ?? [];
      if (!found) return { decision: "skip", title, reason: "owner_unavailable" };
      const match = found.kind === "proposal" ? found.candidates.find(({ current }) => current.state === "present" && same(current.value, body)) : undefined;
      if (match?.current.state !== "present") return { decision: "create", title, candidates: [candidate(binding.adopt, MISSING)], plan: { ...plan, selection: { kind: "create" } } };
      return { decision: "reuse", title, candidates: [candidate(binding.adopt, match.current, match.subject)],
        plan: { ...plan, subject: match.subject, selection: { kind: "reuse", subject: match.subject, expected_revision: match.current.revision } } };
    }),
    problem(plan) {
      const owner = live(plan);
      if (owner && !owner.unavailable && same(owner.binding, plan.owner)) return undefined;
      return owner && !owner.unavailable && owner.binding.generation !== plan.owner.generation ? "owner_replaced" : "owner_unavailable";
    },
    textOwner: plan => plan.owner.text_owner,
    async write(plan, request_id) {
      const { subject, revision, outcome } = await call<ContentAdoptionInput, ContentAdoptionResult>(plan.owner.adopt,
        { request_id, blueprint: plan.origin, selection: plan.selection, body: plan.body });
      plan.subject = subject;
      return { receipt: { action: plan.owner.adopt, subject, revision }, outcome };
    },
    async observe(plans) {
      const read = new Map(await Promise.all(plans.map(async plan => [plan, await now(plan)] as const)));
      return plan => read.get(plan);
    },
    lost: (plan, current) => !current ? "owner_unavailable" : current.state === "present" && same(current.value, plan.body) ? undefined : "revision_changed",
    since: (plan, current, receipt) => !current ? "owner_unavailable"
      : current.state === "present" && (receipt ? current.revision === receipt.revision : same(current.value, plan.body)) ? undefined : "changed",
    async undo({ plan, step, adoption_id, receipt, shared, checkpoint }) {
      if (!plan.owner.revert) return skipped(step.part_id, "no_revert");
      if (!receipt) return skipped(step.part_id, "owner_unavailable");
      if (shared()) return skipped(step.part_id, "shared");
      await checkpoint();
      try {
        const undone = await call<ContentAdoptionRevertInput, ContentAdoptionRevertResult>(plan.owner.revert, {
          adopt_request_id: `${adoption_id}:${step.part_id}`, request_id: `${adoption_id}:undo:${step.part_id}`, subject: receipt.subject, expected_revision: receipt.revision });
        return { part_id: step.part_id, state: undone.outcome, receipt: { action: plan.owner.revert, subject: undone.subject, revision: undone.revision } };
      } catch (error) {
        // The owner compares the revision in its own transaction: someone has changed the content since.
        if (error instanceof ActionError && error.kind === "conflict") return skipped(step.part_id, "revision_changed");
        throw error;
      }
    },
  };
}

/** What two scenes adopted is the same thing, whoever adopted it first. Settings compare their own layers (`AdoptionStore.sharedSetting`). */
export function sameThing(left: StepPlan, right: StepPlan): boolean {
  if (left.kind === "plugin" && right.kind === "plugin") return left.plugin_uuid === right.plugin_uuid && left.put_away === right.put_away;
  if (left.kind === "skill" && right.kind === "skill") return left.layer === right.layer && left.install_id === right.install_id && left.skill_id === right.skill_id && left.state === right.state;
  if (left.kind === "role" && right.kind === "role") return left.role !== undefined && same(left.role, right.role);
  return left.kind === "content" && right.kind === "content" && left.subject !== undefined && left.owner.provider_id === right.owner.provider_id && same(left.subject, right.subject);
}
