import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ActionCallContext, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { KitReport } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { skillEntriesOf, type PluginMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { ObservationSkillStage } from "@molis-ai/molis-work-contracts/services/observation";
import { parseSkillRefs, type SkillSceneSetRequest, SKILL_EXCERPT_CHARS, SKILL_SETTINGS_LOCKED_REASONS, skillErrors, type SkillAuthoredFields, type SkillAuthoredSource, type SkillAvailability, type SkillBodyReadAnswer, type SkillBodyReadResult,
  type SkillCatalogEntry, type SkillCatalogListRequest, type SkillConnectionBinding, type SkillReadRefusal, type SkillResourceContent, type SkillSceneChoice, type SkillSettingsSetRequest, type SkillState } from "@molis-ai/molis-work-contracts/services/skills";
import { stripSkillFrontmatter, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { homeConnectorDirectory, listConnectorConnectionViews } from "@molis-ai/molis-work-service-connectors";
import { builtinActiveSkillScenes, skillSceneChoicesOf, type ActiveSkillScene } from "../plugin-scenes.js";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { DEFAULT_WEB_LOCALE } from "../web-locale.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import type { SkillDisplayWords } from "./display-words.js";
import { hostMethodInstallId } from "./host-methods.js";
import { skillUseKey, USES_KEPT, type SkillSetting } from "./skill-settings.js";

// ── Scoped skill-setting receipt hook ────────────────────────────────────────

type SettingWrite = Pick<ActionCallContext, "actor_id" | "project_id"> & { input: SkillSettingsSetRequest; record(entry: SkillCatalogEntry, previous?: SkillState): void };
const scopedReceipt = new AsyncLocalStorage<SettingWrite>();

/** A Host operation can record the exact revision before this local write returns to its caller. */
export function withSkillSettingReceipt<T>(write: SettingWrite, invoke: () => Promise<T>): Promise<T> {
  return scopedReceipt.run(write, invoke);
}

export function skillSettingReceipt(caller: ActionCallContext, input: SkillSettingsSetRequest): SettingWrite["record"] | undefined {
  const write = scopedReceipt.getStore();
  return write && caller.actor_id === write.actor_id && caller.project_id === write.project_id && isDeepStrictEqual(input, write.input) ? write.record : undefined;
}

// ── Connector category bindings (specs/assistant-service-connections §13.7) ──

/**
 * A skill's connector categories against the person's connections (ASC-38～40). A service
 * says which kinds of work it stands in for (`categories` on its declaration, the same words a skill's `connector_categories` takes);
 * a skill is usable when every category it declares has a connected, enabled account. Its body names a category as a placeholder,
 * `~~project tracker` for `project-tracker`. Bind only declared placeholders and pass accounts as separate data.
 * Authored instructions stay unchanged, even if a person's account label looks like a placeholder or instruction.
 */
export interface CategoryAccount {
  readonly service_id: string;
  readonly service_title: string;
  readonly connection_id: string;
  readonly account_label: string | null;
}

/** Every declared category with the accounts that can stand in for it now, in the directory's order. */
export type CategoryAccounts = ReadonlyMap<string, readonly CategoryAccount[]>;

interface WorkConnections {
  chosen(category: string): string | null;
  used(category: string): void;
}
const workConnections = new AsyncLocalStorage<WorkConnections>();
export const withWorkSkillConnections = <T>(work: WorkConnections, read: () => T): T => workConnections.run(work, read);

export async function homeCategoryAccounts(home: string): Promise<CategoryAccounts> {
  const directory = (await runWithLocale("en", () => homeConnectorDirectory(home))).filter(item => item.categories?.length);
  if (!directory.length) return new Map();
  const connections = listConnectorConnectionViews(home).filter(row => row.enabled && row.state === "connected");
  const accounts = new Map<string, CategoryAccount[]>();
  for (const item of directory) {
    const live = connections.filter(row => row.service_id === item.connector_id);
    for (const category of item.categories ?? []) {
      const list = accounts.get(category) ?? [];
      list.push(...live.map(row => ({ service_id: item.connector_id, service_title: item.title, connection_id: row.connection_id,
        account_label: row.display_name !== item.title && row.display_name !== row.service_id ? row.display_name : row.account_label ?? null })));
      accounts.set(category, list);
    }
  }
  return accounts;
}

/** Unavailable with the categories that have no account (ASC-38), or null when every declared category has one. */
export function categoryAvailability(declared: readonly string[], accounts: CategoryAccounts): Extract<SkillAvailability, { available: false }> | null {
  const missing = declared.filter(category => !accounts.get(category)?.length);
  return missing.length ? { available: false, reason: "connection_missing", detail: missing.join(", ") } : null;
}

const accountName = (account: CategoryAccount) => account.account_label ? `${account.service_title} · ${account.account_label}` : account.service_title;

// Prologue's question IDs take at most 32 lowercase letters, digits and underscores.
export const isAccountQuestionId = (id: string | undefined): boolean => id !== undefined && /^connection_[a-f0-9]{20}$/u.test(id);

/** Keep the question tied to the exact live candidates the person is shown, including their labels. */
export function accountQuestion(category: string, accounts: readonly CategoryAccount[]) {
  const ordered = [...accounts].sort((left, right) => left.connection_id.localeCompare(right.connection_id));
  const names = ordered.map(accountName);
  const choices = ordered.map((row, index) => ({ connection_id: row.connection_id,
    label: names.indexOf(names[index]!) === names.lastIndexOf(names[index]!) ? names[index]! : `${names[index]} · ${index + 1}` }));
  const revision = sha256Json([category, choices]).slice(0, 20);
  return { id: `connection_${revision}`, choices };
}

/** Parse only the declared `~~category` substitution syntax. It says nothing about the author's intent. */
export function skillConnections(body: string, declared: readonly string[], accounts: CategoryAccounts): SkillConnectionBinding[] {
  if (!declared.length) return [];
  const work = workConnections.getStore();
  const byName = new Map(declared.map(category => [category.toLowerCase(), category]));
  const names = [...byName.keys()].sort((a, b) => b.length - a.length)
    .map(category => category.split("-").map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[ _-]"));
  const syntax = new RegExp(`~~(${names.join("|")})(?![A-Za-z0-9])`, "giu");
  const placeholders = new Map<string, Set<string>>();
  for (const [marker, matched] of body.matchAll(syntax)) {
    const category = byName.get(matched!.toLowerCase().replace(/[ _]/gu, "-"));
    if (category) {
      const occurrences = placeholders.get(category) ?? new Set<string>();
      occurrences.add(marker);
      placeholders.set(category, occurrences);
    }
  }
  return declared.flatMap(category => {
    const found = accounts.get(category);
    if (!found?.length) return [];
    const chosen = work?.chosen(category);
    const selected = chosen ? found.find(account => account.connection_id === chosen) : found.length === 1 ? found[0] : undefined;
    const question = accountQuestion(category, selected ? [selected] : found);
    return [{ category, placeholders: [...placeholders.get(category) ?? []], selected: Boolean(selected), choices: question.choices,
      ...(!selected && work ? { question_id: question.id } : {}) }];
  });
}

/** Only a successful read can introduce categories to the current work's account checks. */
export function useSkillConnections(bindings: readonly SkillConnectionBinding[]): void {
  const work = workConnections.getStore();
  if (work) for (const binding of bindings) work.used(binding.category);
}

// ── Skill Catalog ────────────────────────────────────────────────────────────

/** Ephemeral projection of the existing installation and Agent definition owners, never a second register. */
export interface CatalogSkill {
  ref: SkillSelection;
  declaration: PluginMethodDeclaration;
  display?: SkillDisplayWords;
  body: string;
  pack: SkillCatalogEntry["pack"];
  /** Save time of the current locally authored package, read with its approved bytes. */
  authoredAt?: string;
  /** This installation provides a retained content package for export. */
  exportable?: boolean;
  availability: SkillAvailability;
  /** A pack that comes with the system says how its Skills start; every other Skill is `auto` from the moment it is installed. */
  default_state?: "auto" | "manual";
  /** The accounts that stand in for the Skill's declared connector categories now (ASC-38～40); absent when it declares none. */
  category_accounts?: CategoryAccounts;
  /** The captured snapshot still holds (installation identity); no owner is reopened. */
  assertCurrent(): void;
}

export interface SkillCatalogPorts {
  definitions: AgentDefinitions;
  /** Read current grants once, then call the consumer synchronously. The display view uses the partition's enablement for browsing. */
  withSkills<Result>(caller: ActionCallContext, use: (skills: readonly CatalogSkill[], scenes?: ReadonlyMap<string, ActiveSkillScene>) => Result,
    view?: "display"): Promise<Result>;
  resource(skill: CatalogSkill, path: string): Uint8Array;
  /**
   * How far each Skill got in a round, as the round's work records keep it (63-1): what its model could pick from, what it picked, what was cut
   * for length and what it was given. Told here because the catalog decides it; the body stays the read's own record. Never throws.
   */
  recordStage?(caller: ActionCallContext, stage: ObservationSkillStage, refs: readonly SkillSelection[]): void;
  /** The person's view adds each own Skill's source (`SkillWorkshop.decorate`). */
  decorate?(caller: ActionCallContext, skills: readonly CatalogSkill[], entries: SkillCatalogEntry[]): SkillCatalogEntry[];
}

const settingKey = (install: string, skill: string) => `${install}\0${skill}`;
const catalogView = (caller: ActionCallContext) => caller.audience === "user" && !caller.skill_round ? "display" as const : undefined;
/** User ruling 2026-12-11 supersedes R22: settings and accepted uses address the actual partition, or the person outside one. */
const scopeOf = (caller: ActionCallContext) => caller.project_id || "home";
/** How a Skill is used now: the person's choice, else how its pack starts it. Installed is in use: a Skill nobody chose about is `auto`. */
const stateOf = (skill: CatalogSkill, setting: SkillSetting | undefined): SkillState => setting?.state ?? skill.default_state ?? "auto";
/** The round's role works with this Skill (`skill_round.assembled`): any installation of the same plugin's Skill of that id. */
const assembled = (skill: CatalogSkill, caller: ActionCallContext) => caller.skill_round?.assembled?.some(ref =>
  ref.skill_id === skill.ref.skill_id && ref.source.plugin_id === skill.ref.source.plugin_id) ?? false;

/** Who a Skill was written for refuses nobody (the person's decision, 2026-12-23): it only puts that AI's own first in its list. */
const writtenFor = (skill: CatalogSkill, consumer: string) => skill.declaration.applies_to === "both" || skill.declaration.applies_to === consumer;

function entry(skill: CatalogSkill, setting: SkillSetting | undefined, scope: string, model = false): SkillCatalogEntry {
  const d = skill.declaration, resources = d.resources ?? [];
  const words = model ? d : skill.display ?? d;
  const excerptSource = isOwnSkill(skill) ? skill.body : stripSkillFrontmatter(skill.body);
  return { ref: skill.ref, name: words.name, description: words.description, applies_to: d.applies_to,
    ...(words.when_to_use ? { when_to_use: words.when_to_use } : {}), ...(words.when_not_to_use ? { when_not_to_use: words.when_not_to_use } : {}),
    ...(words.argument_hint ? { argument_hint: words.argument_hint } : {}), user_invocable: d.user_invocable ?? true, tools: [...d.tools],
    resources: resources.map(({ path, role, bytes }) => ({ path, role, bytes })), connector_categories: [...d.connector_categories ?? []],
    runs_scripts: resources.some(resource => resource.role === "script"), excerpt: cutCharacters(excerptSource, SKILL_EXCERPT_CHARS),
    pack: skill.pack, state: stateOf(skill, setting), settings_revision: setting?.revision ?? 0, availability: skill.availability,
    ...(setting?.scope_ref === scope ? { local_state: setting.state } : {}),
    ...(setting && setting.state !== "off" ? { enabled: { at: setting.enabled_at, by: setting.enabled_by, scope: setting.scope_ref === "home" ? "home" as const : "project" as const } } : {}) };
}

export const isOwnSkill = (skill: CatalogSkill): boolean => skill.pack.authored_here === true;

/**
 * A catalog Skill as the form's fields, in the caller's language. Packaged and system Skills keep a YAML frontmatter block before
 * the body; a Skill written in settings is stored as the body itself, so a leading horizontal rule is content and is not stripped
 * (BL-skill-authoring-b41-followups ②).
 */
export function skillFields(skill: CatalogSkill): SkillAuthoredFields {
  const d = skill.declaration, words = skill.display ?? d;
  // As written (decision 91): the body's own line ends included, only trimmed.
  const body = (isOwnSkill(skill) ? skill.body : stripSkillFrontmatter(skill.body)).trim();
  return { name: words.name, description: words.description ?? "", applies_to: d.applies_to, body,
    ...(words.when_not_to_use ? { when_not_to_use: words.when_not_to_use } : {}), ...(words.argument_hint ? { argument_hint: words.argument_hint } : {}) };
}

/** Code points, as the budget counts text: a person's characters, not UTF-16 units. */
function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** Charge the same budget for bindings as for the body, without altering the source text. */
function methodData(skill: CatalogSkill) {
  const connections = skillConnections(skill.body, skill.declaration.connector_categories ?? [], skill.category_accounts ?? new Map());
  return { connections, budgetText: connections.length ? skill.body + JSON.stringify(connections) : skill.body };
}

/** Rounds whose own picks the catalog still counts: more than any Home runs at once; the oldest leaves first. */
const ROUNDS_KEPT = 512;

export class SkillCatalog {
  /**
   * The `auto` Skills each round read of its own choice, by the round's number (`skill_round.round`), the code points of their
   * bodies as the model received them (what the budget counts), and whether one was already cut: from then on the round reads no
   * new one of its own choice, so a smaller, less relevant Skill never slips in after a more relevant one was cut. In memory only:
   * a round does not outlive the Host that runs it, and what a round used is kept by its owner, from the round's own events.
   */
  private readonly picked = new Map<string, { skills: Set<string>; chars: number; full: boolean }>();

  constructor(private readonly ports: SkillCatalogPorts) {}

  private pick(skill: CatalogSkill, caller: ActionCallContext, round: string, body: string): SkillReadRefusal | undefined {
    let held = this.picked.get(round);
    if (!held) {
      if (this.picked.size >= ROUNDS_KEPT) this.picked.delete(this.picked.keys().next().value!);
      this.picked.set(round, held = { skills: new Set(), chars: 0, full: false });
    }
    const key = settingKey(skill.ref.install_id, skill.ref.skill_id);
    if (held.skills.has(key)) return undefined;
    const chars = codePoints(body), budget = caller.skill_round?.auto_chars;
    if (held.full || budget === undefined || held.chars + chars > budget) {
      held.full = true;
      return "over_limit";
    }
    held.skills.add(key); held.chars += chars;
    this.ports.definitions.skills.recordUse({ ref: skill.ref, name: (skill.display ?? skill.declaration).name, scope_ref: scopeOf(caller),
      caller: caller.skill_round?.consumer ?? "agent", at: new Date().toISOString() });
    return undefined;
  }

  /** Only a running round's reads are stages of that round; what it was frozen with at its start is recorded by the round itself. */
  private stage(caller: ActionCallContext, stage: ObservationSkillStage, refs: readonly SkillSelection[]): void {
    if (caller.skill_round?.round && refs.length) this.ports.recordStage?.(caller, stage, refs);
  }

  /** A round's own choice goes through `pick`; a read the person named, or one that is no round's, is not counted. */
  private roundPick(skill: CatalogSkill, ref: SkillSelection, caller: ActionCallContext, body: string): SkillReadRefusal | undefined {
    const round = caller.skill_round;
    return round?.round && !round.named.some(named => isDeepStrictEqual(named, ref)) ? this.pick(skill, caller, round.round, body) : undefined;
  }

  private withSnapshot<Result>(caller: ActionCallContext, use: (skills: readonly CatalogSkill[], settings: ReadonlyMap<string, SkillSetting>, scenes: ReadonlyMap<string, ActiveSkillScene>) => Result,
    view?: "display"): Promise<Result> {
    return this.ports.withSkills(caller, (skills, scenes) => {
      const settings = this.ports.definitions.skills.effectiveSettings(scopeOf(caller));
      return use(skills, settings, scenes ?? builtinActiveSkillScenes());
    }, view);
  }

  list(caller: ActionCallContext, input: SkillCatalogListRequest): Promise<{ skills: SkillCatalogEntry[]; scenes?: SkillSceneChoice[] }> {
    return this.withSnapshot(caller, (skills, settings, scenes) => this.listFrom(caller, input, skills, settings, scenes), catalogView(caller));
  }

  private listFrom(caller: ActionCallContext, input: SkillCatalogListRequest, skills: readonly CatalogSkill[],
    settings: ReadonlyMap<string, SkillSetting>, scenes: ReadonlyMap<string, ActiveSkillScene>) {
    const scope = scopeOf(caller);
    const latest = this.ports.definitions.skills.latestUses(scope), counted = this.ports.definitions.skills.usesByCaller(scope);
    const consumer = caller.skill_round?.consumer ?? input.applies_to;
    const ordered = consumer ? [...skills].sort((a, b) => Number(writtenFor(b, consumer)) - Number(writtenFor(a, consumer))) : skills;
    const rows = ordered.map(skill => {
      const setting = settings.get(skillUseKey(skill.ref)), row = entry(skill, setting, scope, input.view === "model" || caller.audience === "agent");
      return assembled(skill, caller) && setting?.state !== "off" && caller.skill_round?.auto !== false ? { ...row, assembled: true as const } : row;
    })
      .map(row => {
        const used = latest.get(settingKey(row.ref.install_id, row.ref.skill_id)), uses = counted.get(skillUseKey(row.ref));
        return { ...row, ...used ? { last_used: { at: used.at, caller: used.caller, ...(used.run_ref ? { run_ref: used.run_ref } : {}) } } : {}, ...uses ? { recent_uses: uses } : {} };
      })
      .filter(row => row.assembled || ((caller.audience === "user" || row.state !== "off") && (!input.states || input.states.includes(row.state))));
    const listed = this.ports.decorate ? this.ports.decorate(caller, skills, rows) : rows;
    this.stage(caller, "offered", listed.map(row => row.ref));
    return catalogView(caller) ? { skills: listed, scenes: skillSceneChoicesOf(scenes) } : { skills: listed };
  }

  private refusal(skill: CatalogSkill | undefined, ref: SkillSelection, caller: ActionCallContext, setting: SkillSetting | undefined): SkillReadRefusal | undefined {
    if (!skill || !isDeepStrictEqual(skill.ref, ref)) return "not_current";
    try { skill.assertCurrent(); } catch { return "not_current"; }
    if (!skill.availability.available && !(skill.availability.reason === "native_only" && caller.skill_round?.engine === "local")) return skill.availability.reason;
    const named = caller.skill_round?.named.some(item => isDeepStrictEqual(item, ref)) ?? false;
    if (!named && assembled(skill, caller)) return setting?.state === "off" ? "off" : caller.skill_round?.auto === false ? "not_named" : undefined;
    const state = stateOf(skill, setting);
    if (state === "off") return "off";
    if (named) return undefined;
    if (state === "manual" || caller.skill_round?.auto === false) return "not_named";
    return undefined;
  }

  /** A paged result is still the original read. Reuse its installation check and the catalog's refusal rules,
   * looking up live settings without reading content again, spending the round's budget or recording another use. */
  private holdRead(caller: ActionCallContext, selected: readonly CatalogSkill[]) {
    if (!selected.length) return;
    caller.skill_round?.hold_read?.(() => {
      const settings = this.ports.definitions.skills.effectiveSettings(scopeOf(caller));
      for (const skill of selected) {
        const reason = this.refusal(skill, skill.ref, caller, settings.get(skillUseKey(skill.ref)));
        if (reason) throw skillErrors.read_refused("Selected skill unavailable", { key: "workbench.skill-catalog.error.unreadable" }, { reason });
      }
    });
  }

  /** In the order asked, which is the AI's order of relevance: from the first that does not fit, the rest are cut, and `cut` says how many. */
  readBodies(caller: ActionCallContext, refs: readonly SkillSelection[]): Promise<SkillBodyReadAnswer> {
    return this.withSnapshot(caller, (skills, settings) => {
      const byKey = new Map(skills.map(skill => [settingKey(skill.ref.install_id, skill.ref.skill_id), skill]));
      const selected: CatalogSkill[] = [];
      const results: SkillBodyReadResult[] = refs.map(ref => {
        const key = settingKey(ref.install_id, ref.skill_id), skill = byKey.get(key);
        const refused = this.refusal(skill, ref, caller, settings.get(key));
        const data = refused ? undefined : methodData(skill!);
        const reason = refused ?? this.roundPick(skill!, ref, caller, data!.budgetText);
        const detail = reason === "connection_missing" && skill && !skill.availability.available ? skill.availability.detail : undefined;
        if (reason) return { ref, ok: false as const, reason, ...(detail ? { detail } : {}) };
        selected.push(skill!);
        useSkillConnections(data!.connections);
        return { ref, ok: true as const, name: skill!.declaration.name, body: skill!.body,
          ...(data!.connections.length ? { connections: data!.connections } : {}) };
      });
      this.holdRead(caller, selected);
      const over = results.filter(result => !result.ok && result.reason === "over_limit").map(result => result.ref), cut = over.length;
      this.stage(caller, "selected", [...selected.map(skill => skill.ref), ...over]);
      this.stage(caller, "effective", selected.map(skill => skill.ref));
      this.stage(caller, "rejected_over_limit", over);
      return cut ? { results, cut } : { results };
    });
  }

  readSource(caller: ActionCallContext, ref: SkillSelection): Promise<SkillAuthoredSource> {
    return this.withSnapshot(caller, skills => {
      const skill = skills.find(item => isDeepStrictEqual(item.ref, ref));
      if (!skill) throw skillErrors.authored_unknown("Skill version no longer current", { key: "workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the" });
      try { skill.assertCurrent(); } catch { throw skillErrors.authored_unknown("Skill version no longer current", { key: "workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the" }); }
      return { skill_id: ref.skill_id, scope: skill.pack.scope, mine: isOwnSkill(skill), ...skillFields(skill) };
    });
  }

  readResource(caller: ActionCallContext, ref: SkillSelection, path: string): Promise<SkillResourceContent> {
    return this.withSnapshot(caller, (skills, settings) => {
      const skill = skills.find(item => item.ref.install_id === ref.install_id && item.ref.skill_id === ref.skill_id);
      const reason = this.refusal(skill, ref, caller, settings.get(settingKey(ref.install_id, ref.skill_id)));
      if (reason) throw skillErrors.read_refused("Selected skill unavailable", { key: "workbench.skill-catalog.error.unreadable" }, { reason });
      const resource = skill!.declaration.resources?.find(item => item.path === path);
      if (!resource) throw skillErrors.resource_undeclared("Undeclared skill resource", { key: "common.error.not-found" });
      let bytes: Buffer;
      try { bytes = Buffer.from(this.ports.resource(skill!, path)); }
      catch { throw skillErrors.read_refused("Skill resource missing or unreadable", { key: "workbench.skill-catalog.error.resource-unavailable" }, { reason: "resource_invalid" }); }
      if (bytes.length !== resource.bytes || createHash("sha256").update(bytes).digest("hex") !== resource.sha256)
        throw skillErrors.read_refused("Skill resource does not match its declaration", { key: "common.error.forbidden" }, { reason: "resource_invalid" });
      const data = methodData(skill!);
      const chosen = this.roundPick(skill!, ref, caller, data.budgetText);
      if (chosen) throw skillErrors.read_refused("Selected skill unavailable", { key: "workbench.skill-catalog.error.unreadable" }, { reason: chosen });
      this.holdRead(caller, [skill!]);
      useSkillConnections(data.connections);
      const encoding = resource.media_type.startsWith("text/") || resource.media_type === "application/json" ? "utf8" : "base64";
      return { ...resource, ref, name: skill!.declaration.name, encoding, content: bytes.toString(encoding) };
    });
  }

  async kitReport(caller: ActionCallContext): Promise<KitReport> {
    const { skills, scenes, exportable } = await this.withSnapshot(caller, (items, settings, scenes) => ({
      ...this.listFrom(caller, {}, items, settings, scenes),
      exportable: new Set(items.filter(item => item.exportable).map(item => item.ref.install_id)),
    }), catalogView(caller));
    const counts = this.ports.definitions.skills.useCounts();
    const locale = caller.locale ?? DEFAULT_WEB_LOCALE;
    const assistantLabel = readWorkbenchText("workbench.skill-catalog.assistant", locale);
    const active = scenes ?? skillSceneChoicesOf(builtinActiveSkillScenes());
    const sceneNames = new Map(active.map(row => [row.scene, row.name]));
    const forWhom = (item: string) => item === "assistant" ? assistantLabel : sceneNames.get(item) ?? item;
    const bindings = ["assistant", ...sceneNames.keys()].map(scene => this.ports.definitions.skills.scene(scopeOf(caller), scene)).filter(row => row.revision);
    return { ...(bindings.length ? { bindings } : {}), entries: skills.map(skill => {
      const used = counts.get(settingKey(skill.ref.install_id, skill.ref.skill_id));
      return { kind: "skill" as const, entry_id: settingKey(skill.ref.install_id, skill.ref.skill_id).replace("\0", "/"), name: skill.name, description: skill.description,
        version: { label: "" },
        declares: { tools: [...skill.tools], permissions: [], connector_categories: [...skill.connector_categories] }, scope: skill.pack.scope,
        where: skillEntriesOf(skill.applies_to, active.map(row => row.scene)).map(forWhom), availability: skill.availability.available
          ? { available: true as const } : { available: false as const, reason: skill.availability.reason, ...(skill.availability.detail ? { detail: skill.availability.detail } : {}) },
        usage: used ? { kind: "recent" as const, count: used.count, last_at: used.last_at, kept: { rows_per_key: USES_KEPT } } : { kind: "none" as const },
        export: exportable.has(skill.ref.install_id) ? "package" as const : "reference" as const, skill,
        ...(skill.ref.install_id === hostMethodInstallId(skill.pack.plugin_id)
          ? { source: { kind: "system" as const, module: skill.pack.plugin_id, title: skill.pack.title }, pack: "system:builtin" as const }
          : { source: { kind: "plugin" as const, plugin_id: skill.pack.plugin_id, title: skill.pack.title, install_id: skill.ref.install_id,
            publisher_label: skill.pack.publisher_label }, pack: `plugin:${skill.ref.install_id}` }) };
    }), scenes: active };
  }

  /** The trusted round owner calls this only with its acceptance receipt; reads alone never count as use. */
  async recordAcceptedUses(caller: ActionExecutionContext, receipt: { accepted: boolean; refs: readonly SkillSelection[]; run_ref?: string }): Promise<void> {
    if (!receipt.accepted) return;
    const round = caller.skill_round;
    if (!round?.consumer) return;
    const skills = await this.ports.withSkills(caller, skills => skills);
    await caller.beforeEffect();
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    const store = this.ports.definitions.skills, scope = scopeOf(caller), seen = new Set<string>();
    const settings = store.effectiveSettings(scope);
    for (const ref of receipt.refs) {
      const id = settingKey(ref.install_id, ref.skill_id);
      if (seen.has(id)) continue;
      seen.add(id);
      const skill = skills.find(value => isDeepStrictEqual(value.ref, ref));
      try { skill?.assertCurrent(); } catch { continue; }
      if (this.refusal(skill, ref, caller, settings.get(id))) continue;
      store.recordUse({ ref, name: skill!.declaration.name, scope_ref: scope, caller: round.consumer,
        ...(receipt.run_ref ? { run_ref: receipt.run_ref } : {}), at: new Date().toISOString() });
    }
  }

  async setScene(caller: ActionExecutionContext, input: SkillSceneSetRequest) {
    const scope = scopeOf(caller);
    if (input.skills === "inherit" && scope === "home")
      throw skillErrors.scope_mismatch("Only projects inherit scene selections", { key: "workbench.skill-catalog.error.project-required" });
    const refs = input.skills === "inherit" ? "inherit" : parseSkillRefs(input.skills);
    await caller.beforeEffect();
    return this.withSnapshot(caller, (skills, settings, scenes) => {
      caller.assert_authority_current?.();
      caller.signal?.throwIfAborted();
      if (input.scene !== "assistant" && (!scenes.has(input.scene) || scope === "home" && scenes.get(input.scene)?.scope === "project"))
        throw skillErrors.scope_mismatch("Scene is not active in this scope", { key: "workbench.scene.scope_mismatch" });
      const store = this.ports.definitions.skills;
      if (refs !== "inherit") {
        const kept = store.scene(scope, input.scene).skills;
        for (const ref of refs) {
          // Keep an unavailable choice until the person removes it, just as in a character.
          if (kept.some(item => isDeepStrictEqual(item, ref))) continue;
          const skill = skills.find(item => item.ref.source.plugin_id === ref.source.plugin_id && item.ref.skill_id === ref.skill_id
            && (scope !== "home" || item.pack.scope === "home") && item.availability.available
            && settings.get(skillUseKey(item.ref))?.state !== "off");
          if (!skill) throw skillErrors.not_found("No available skill for this scene", { key: "workbench.skill-catalog.error.not-found" });
          skill.assertCurrent();
        }
      }
      return store.setScene(scope, { ...input, skills: refs });
    }, catalogView(caller));
  }

  async setState(caller: ActionExecutionContext, input: SkillSettingsSetRequest): Promise<SkillCatalogEntry> {
    if (input.scope === "project" && !caller.project_id) throw skillErrors.scope_mismatch("Project skill requires a project", { key: "workbench.skill-catalog.error.project-required" });
    const scoped = input.scope === "home" ? { ...caller, project_id: null } : caller;
    const skills = await this.ports.withSkills(scoped, skills => skills, catalogView(caller));
    await caller.beforeEffect();
    caller.assert_authority_current?.();
    caller.signal?.throwIfAborted();
    const skill = skills.find(item => item.ref.install_id === input.install_id && item.ref.skill_id === input.skill_id);
    if (!skill) throw skillErrors.not_found("Skill missing in selected scope", { key: "workbench.skill-catalog.error.not-found" });
    skill.assertCurrent();
    if (input.scope === "home" && skill.pack.scope !== "home") throw skillErrors.scope_mismatch("Project skill cannot be configured at Home scope", { key: "workbench.scene.scope_mismatch" });
    const availability = skill.availability;
    if (!availability.available && SKILL_SETTINGS_LOCKED_REASONS.some(reason => reason === availability.reason))
      throw skillErrors.settings_locked("Skill settings locked by plugin state", { key: "workbench.skill-catalog.error.restore-plugin" }, { reason: availability.reason });
    const store = this.ports.definitions.skills, scope = scopeOf(scoped);
    const record = skillSettingReceipt(caller, input);
    const previous = record ? store.setting(scope, input.install_id, input.skill_id) : undefined;
    store.set(scope, input.install_id, input.skill_id, input.state, caller.actor_id);
    const result = entry(skill, store.effectiveSettings(scope).get(skillUseKey(skill.ref)), scope);
    try { record?.(result, previous?.state); }
    catch (error) {
      store.set(scope, input.install_id, input.skill_id, previous?.state ?? "inherit", caller.actor_id);
      throw error;
    }
    return result;
  }
}
