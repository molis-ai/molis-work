import { createHash, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { WorkspaceFileQuery, WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import {
  AUTOMATION_OFFER_LIMIT, type AutomationCategory, type AutomationGap, type AutomationPreference,
  type AutomationPreferenceInput, type AutomationPreferences, type AutomationReport, type AutomationReportSaveResult,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { SKILL_STATES, type SkillSettingsSetRequest } from "@molis-ai/molis-work-contracts/services/skills";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { createAtomicFileDocument, readVersionedFile, type VersionedFile } from "@molis-ai/molis-work-storage";
import {
  evidenceKey, fitKey, matchProjectAutomation, modelAutomationFit, openCandidates, reportDocument,
  type AutomationCandidate, type AutomationFit, type AutomationFitPort, type AutomationFitQuestion,
} from "./fit.js";
import { scanProjectAutomation, type ScanDirectory, type ScannedCommands, type ScanServiceHints } from "./scan.js";

export type { AutomationCandidate, AutomationFitPort } from "./fit.js";
export type { ScannedCommands, ScanServiceHints } from "./scan.js";

const SCHEMA_VERSION = 1;
export const AUTOMATION_PREFERENCES_PATH = "config/automation-recommendations.json";
export const AUTOMATION_OFFERS_PATH = "config/automation-offers.json";

interface Subject { readonly actor: string; readonly project: string; readonly incarnation: string }
type Control = { beforeEffect(): void | Promise<void>; assertCurrent(): void };
const sameSubject = (a: Subject, b: Subject) => a.actor === b.actor && a.project === b.project && a.incarnation === b.incarnation;
const ID_HEX = /^[a-f0-9]{64}$/;
const NAME = /^[A-Za-z0-9._:-]{1,200}$/;
const nonEmptyText = (value: unknown, max?: number): value is string => typeof value === "string" && value.length > 0 && (max === undefined || value.length <= max);

function openConfigDocument(home: string, relativePath: string, onUnsafe: () => Error) {
  const directory = join(home, "config"), homePath = realpathSync(home);
  return createAtomicFileDocument(join(home, relativePath), () => {
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink() || realpathSync(directory) !== join(homePath, "config"))) throw onUnsafe();
  });
}

function mutateConfigFile<S, R>(
  home: string,
  relativePath: string,
  parse: (value: unknown) => S,
  emptyState: () => S,
  onUnavailable: () => Error,
  onConflict: () => Error,
  change: (state: S, raw: string | null) => { next: S; result: R },
  assertCurrent: () => void,
): R {
  const document = openConfigDocument(home, relativePath, onUnavailable);
  // A deletion in another process may update a different project while the person saves a preference or offer here.
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = document.read();
    let current: S;
    try { current = raw === null ? emptyState() : parse(JSON.parse(raw)); }
    catch { throw onUnavailable(); }
    const { next, result } = change(current, raw);
    if (next === current) return result;
    if (document.compareAndSetChecked(raw, JSON.stringify(next) + "\n", () => { requireSynchronous(assertCurrent()); })) return result;
  }
  throw onConflict();
}

// --- Automation preferences (`config/automation-recommendations.json`) ---

const PREFERENCE_CHOICES = new Set(["ignored", "already-have", "hidden"]);
const EMPTY_PREFERENCES: AutomationPreferences = { revision: "absent", choices: [] };
type PreferenceRow = Subject & AutomationPreferences;
interface PreferencesState { schema_version: typeof SCHEMA_VERSION; rows: readonly PreferenceRow[] }
const preferencesUnavailable = () => new ActionError("actions.service_unavailable", "Recommendation preferences unavailable", { text_key: "workbench.automation.error.preferences-kept" });
const preferencesConflict = () => new ActionError("actions.conflict", "Recommendation preferences changed", { text_key: "workbench.automation.error.preferences-changed" });

function parsePreferences(value: unknown): PreferencesState {
  if (!isRecord(value) || value.schema_version !== SCHEMA_VERSION || !Array.isArray(value.rows) || value.rows.length > 10_000) throw preferencesUnavailable();
  const rows: PreferenceRow[] = [];
  for (const row of value.rows) {
    if (!isRecord(row) || !Array.isArray(row.choices) || typeof row.actor !== "string" || typeof row.project !== "string"
      || typeof row.incarnation !== "string" || !isUuid(row.revision)) throw preferencesUnavailable();
    const preferences: AutomationPreference[] = [];
    const seen = new Set<string>();
    for (const choice of row.choices) {
      if (!isRecord(choice) || typeof choice.id !== "string" || !ID_HEX.test(choice.id)
        || typeof choice.title !== "string" || typeof choice.choice !== "string" || !PREFERENCE_CHOICES.has(choice.choice)
        || seen.has(choice.id)) throw preferencesUnavailable();
      seen.add(choice.id);
      preferences.push({ id: choice.id, title: choice.title, choice: choice.choice as AutomationPreference["choice"] });
    }
    const current = { actor: row.actor, project: row.project, incarnation: row.incarnation, revision: row.revision, choices: preferences };
    if (rows.some(previous => sameSubject(previous, current))) throw preferencesUnavailable();
    rows.push(current);
  }
  return { schema_version: SCHEMA_VERSION, rows };
}

export const AUTOMATION_PREFERENCES_FILE: VersionedFile<PreferencesState> = { version: SCHEMA_VERSION, field: "schema_version", parse: parsePreferences };

export function readAutomationPreferences(home: string, subject: Subject): AutomationPreferences {
  const result = readVersionedFile(AUTOMATION_PREFERENCES_FILE, join(home, AUTOMATION_PREFERENCES_PATH));
  if (result.status === "absent") return EMPTY_PREFERENCES;
  if (result.status !== "current") throw preferencesUnavailable();
  const saved = result.value.rows.find(row => sameSubject(row, subject));
  return saved ? { revision: saved.revision, choices: saved.choices } : EMPTY_PREFERENCES;
}

const mutatePreferences = (home: string, change: (state: PreferencesState) => PreferencesState, assertCurrent: () => void): void => {
  mutateConfigFile(home, AUTOMATION_PREFERENCES_PATH, parsePreferences, (): PreferencesState => ({ schema_version: SCHEMA_VERSION, rows: [] }),
    preferencesUnavailable, preferencesConflict, state => ({ next: change(state), result: undefined }), assertCurrent);
};

export async function changeAutomationPreference(home: string, subject: Subject, input: AutomationPreferenceInput, title: string, control: Control): Promise<AutomationPreferences> {
  await control.beforeEffect();
  let next = EMPTY_PREFERENCES;
  mutatePreferences(home, state => {
    const current = state.rows.find(candidate => sameSubject(candidate, subject)) ?? EMPTY_PREFERENCES;
    const choices = current.choices.filter(choice => choice.id !== input.suggestion_id);
    if (input.choice !== "show") choices.push({ id: input.suggestion_id, title, choice: input.choice });
    next = { revision: randomUUID(), choices };
    return parsePreferences({ schema_version: SCHEMA_VERSION, rows: [...state.rows.filter(candidate => !sameSubject(candidate, subject)), { ...subject, ...next }] });
  }, control.assertCurrent);
  return next;
}

export function forgetAutomationPreferences(home: string, project: string): void {
  mutatePreferences(home, state => {
    const rows = state.rows.filter(row => row.project !== project);
    return rows.length === state.rows.length ? state : { ...state, rows };
  }, () => undefined);
}

/**
 * Hide suggestions in a project without a report in hand (the Assistant's card: 「以后别再提」, AUT-07): each becomes a `hidden` choice,
 * kept with its title, under a new revision. One already chosen keeps the newer choice.
 */
export function hideAutomationSuggestions(home: string, subject: Subject, items: readonly { id: string; title: string }[], assertCurrent: () => void = () => undefined): void {
  mutatePreferences(home, state => {
    const current = state.rows.find(candidate => sameSubject(candidate, subject)) ?? EMPTY_PREFERENCES;
    const choices = [...current.choices.filter(choice => !items.some(item => item.id === choice.id)),
      ...items.map(item => ({ id: item.id, title: item.title, choice: "hidden" as const }))];
    return parsePreferences({ schema_version: SCHEMA_VERSION, rows: [...state.rows.filter(candidate => !sameSubject(candidate, subject)), { ...subject, revision: randomUUID(), choices }] });
  }, assertCurrent);
}

// --- Assistant offer history (`config/automation-offers.json`) ---

/**
 * What the Assistant has told the person about a project's automation, and what they turned on from it (specs/automation-recommender
 * §7): the suggestions already said (so each is said once), the latest card's items (the only ones adopting accepts), when the project
 * was last looked at for the Assistant, and the adoptions that can still be undone. A row per person and project incarnation; nothing
 * from the project's files is kept here, only suggestion ids, titles and the refs adopting needs.
 */
export type OfferedItem =
  | { readonly id: string; readonly title: string; readonly kind: "skill"; readonly install_id: string; readonly skill_id: string }
  | { readonly id: string; readonly title: string; readonly kind: "connection"; readonly service_id: string };
export interface AdoptedSkill { readonly install_id: string; readonly skill_id: string; readonly title: string; readonly revision: number; readonly restore: SkillSettingsSetRequest["state"] }
export interface Adoption { readonly adoption_id: string; readonly at: string; readonly skills: readonly AdoptedSkill[]; readonly undone: boolean }
export interface OfferRecord {
  readonly told: readonly string[];
  readonly offered: readonly OfferedItem[];
  readonly looked_at: string | null;
  readonly adoptions: readonly Adoption[];
}
type OfferRow = Subject & OfferRecord;
/** `quiet`: the people who turned the Assistant's own project suggestions off, in every project. */
interface OffersState { schema_version: typeof SCHEMA_VERSION; rows: readonly OfferRow[]; quiet: readonly string[] }

const offersUnavailable = () => new ActionError("actions.service_unavailable", "Recommendation records unavailable", { text_key: "workbench.automation.error.records-unavailable" });
const offersConflict = () => new ActionError("actions.conflict", "Recommendation data being updated", { text_key: "workbench.automation.error.updating" });
const EMPTY_OFFER_RECORD: OfferRecord = { told: [], offered: [], looked_at: null, adoptions: [] };

function parseOfferedItem(value: unknown): OfferedItem {
  if (!isRecord(value) || !nonEmptyText(value.id, 64) || !ID_HEX.test(value.id) || !nonEmptyText(value.title)) throw offersUnavailable();
  if (value.kind === "skill" && nonEmptyText(value.install_id, 200) && NAME.test(value.install_id) && nonEmptyText(value.skill_id, 200) && NAME.test(value.skill_id))
    return { id: value.id, title: value.title, kind: "skill", install_id: value.install_id, skill_id: value.skill_id };
  if (value.kind === "connection" && nonEmptyText(value.service_id, 100) && /^[a-z0-9-]+$/.test(value.service_id)) return { id: value.id, title: value.title, kind: "connection", service_id: value.service_id };
  throw offersUnavailable();
}

function parseAdoption(value: unknown): Adoption {
  if (!isRecord(value) || !nonEmptyText(value.adoption_id, 36) || !isUuid(value.adoption_id) || !nonEmptyText(value.at, 40) || !Array.isArray(value.skills)
    || value.skills.length > AUTOMATION_OFFER_LIMIT || typeof value.undone !== "boolean") throw offersUnavailable();
  const skills = value.skills.map((row): AdoptedSkill => {
    if (!isRecord(row) || !nonEmptyText(row.install_id, 200) || !nonEmptyText(row.skill_id, 200) || !nonEmptyText(row.title) || !Number.isSafeInteger(row.revision)) throw offersUnavailable();
    const restore = row.restore === "inherit" ? row.restore : SKILL_STATES.find(state => state === row.restore);
    if (!restore) throw offersUnavailable();
    return { install_id: row.install_id, skill_id: row.skill_id, title: row.title, revision: row.revision as number, restore };
  });
  return { adoption_id: value.adoption_id, at: value.at, skills, undone: value.undone };
}

function parseOffers(value: unknown): OffersState {
  if (!isRecord(value) || value.schema_version !== SCHEMA_VERSION || !Array.isArray(value.rows)
    || !Array.isArray(value.quiet) || value.quiet.length > 100 || value.quiet.some(actor => !nonEmptyText(actor, 200))) throw offersUnavailable();
  const rows: OfferRow[] = [];
  for (const row of value.rows) {
    if (!isRecord(row) || !nonEmptyText(row.actor, 200) || !nonEmptyText(row.project, 200) || !nonEmptyText(row.incarnation, 1000) || !Array.isArray(row.told)
      || row.told.some(id => typeof id !== "string" || !ID_HEX.test(id)) || !Array.isArray(row.offered) || row.offered.length > AUTOMATION_OFFER_LIMIT
      || !(row.looked_at === null || nonEmptyText(row.looked_at, 40)) || !Array.isArray(row.adoptions)) throw offersUnavailable();
    const current: OfferRow = { actor: row.actor, project: row.project, incarnation: row.incarnation, told: [...new Set(row.told as string[])],
      offered: row.offered.map(parseOfferedItem), looked_at: row.looked_at as string | null, adoptions: row.adoptions.map(parseAdoption) };
    if (rows.some(previous => sameSubject(previous, current))) throw offersUnavailable();
    rows.push(current);
  }
  return { schema_version: SCHEMA_VERSION, rows, quiet: [...new Set(value.quiet as string[])] };
}

export const AUTOMATION_OFFERS_FILE: VersionedFile<OffersState> = { version: SCHEMA_VERSION, field: "schema_version", parse: parseOffers };

export function readOfferRecord(home: string, subject: Subject): OfferRecord {
  const result = readVersionedFile(AUTOMATION_OFFERS_FILE, join(home, AUTOMATION_OFFERS_PATH));
  if (result.status === "absent") return EMPTY_OFFER_RECORD;
  if (result.status !== "current") throw offersUnavailable();
  const row = result.value.rows.find(candidate => sameSubject(candidate, subject));
  return row ? { told: row.told, offered: row.offered, looked_at: row.looked_at, adoptions: row.adoptions } : EMPTY_OFFER_RECORD;
}

const emptyOffersState = (): OffersState => ({ schema_version: SCHEMA_VERSION, rows: [], quiet: [] });

/**
 * Change one project's record, compare-and-set against what was read: `change` sees the record as it is now and returns the next one
 * (the same object for no change). Throws a conflict after a few lost races.
 */
export function changeOfferRecord<T>(home: string, subject: Subject, change: (record: OfferRecord) => { next: OfferRecord; result: T }, assertCurrent: () => void = () => undefined): T {
  return mutateConfigFile(home, AUTOMATION_OFFERS_PATH, parseOffers, emptyOffersState, offersUnavailable, offersConflict, state => {
    const current = state.rows.find(row => sameSubject(row, subject));
    const record = current ? { told: current.told, offered: current.offered, looked_at: current.looked_at, adoptions: current.adoptions } : EMPTY_OFFER_RECORD;
    const { next, result } = change(record);
    if (next === record) return { next: state, result };
    const row: OfferRow = { ...subject, told: next.told, offered: next.offered, looked_at: next.looked_at, adoptions: next.adoptions };
    return { next: parseOffers({ ...state, rows: [...state.rows.filter(candidate => !sameSubject(candidate, subject)), row] }), result };
  }, assertCurrent);
}

/** Whether this person turned the Assistant's own project suggestions off. */
export function offersQuiet(home: string, actor: string): boolean {
  const result = readVersionedFile(AUTOMATION_OFFERS_FILE, join(home, AUTOMATION_OFFERS_PATH));
  if (result.status === "absent") return false;
  if (result.status !== "current") throw offersUnavailable();
  return result.value.quiet.includes(actor);
}

export function setOffersQuiet(home: string, actor: string, quiet: boolean, assertCurrent: () => void = () => undefined): void {
  mutateConfigFile(home, AUTOMATION_OFFERS_PATH, parseOffers, emptyOffersState, offersUnavailable, offersConflict, state => {
    if (state.quiet.includes(actor) === quiet) return { next: state, result: undefined };
    return { next: parseOffers({ ...state, quiet: quiet ? [...state.quiet, actor] : state.quiet.filter(row => row !== actor) }), result: undefined };
  }, assertCurrent);
}

/** A project deleted: its records go with it. */
export function forgetAutomationOffers(home: string, project: string): void {
  mutateConfigFile(home, AUTOMATION_OFFERS_PATH, parseOffers, emptyOffersState, offersUnavailable, offersConflict, (state, raw) => {
    if (raw === null) return { next: state, result: undefined };
    const rows = state.rows.filter(row => row.project !== project);
    return { next: rows.length === state.rows.length ? state : { ...state, rows }, result: undefined };
  }, () => undefined);
}

// --- AutomationRecommender ---

export interface AutomationScanPorts {
  readonly directories: readonly ScanDirectory[];
  readonly locale?: string;
  /** The request's cancel: it ends the wait for the text model's verdicts. */
  readonly signal?: AbortSignal;
  /** A look the person did not ask for (the Assistant's periodic look): a candidate whose last ask got no verdict is not asked again. */
  readonly background?: boolean;
  read(query: WorkspaceFileQuery): Promise<WorkspaceFileResult>;
  /** What can be suggested, and the services' declared project hints the scan looks for. */
  candidates(): Promise<{ rows: readonly AutomationCandidate[]; /** The checks worth having, from the commands the scan found. */ checks?(commands: readonly ScannedCommands[]): readonly AutomationCandidate[]; gaps: readonly AutomationGap[]; hints?: readonly ScanServiceHints[]; assertCurrent(): void }>;
  assertCurrent(): void;
}
type SavedReport = {
  readonly actor: string;
  readonly input: { readonly title: string; readonly markdown: string; readonly request_id: string };
  readonly offered: ReadonlyMap<string, string>;
  assertSource(): void;
};

/** Verdicts kept in memory, so a project looked at again is not asked about again (a restart asks once more); past this many the oldest goes. */
const MAX_FITS = 4096;
const notHeld = () => new ActionError("actions.conflict", "Recommendation report missing", { text_key: "workbench.automation.error.report-missing" });

export class AutomationRecommender {
  /** Each window can save its original report repeatedly (AUT-07). A new project incarnation or a service restart releases it. */
  readonly #reports = new Map<string, { incarnation: string; byToken: Map<string, SavedReport> }>();
  readonly #fits = new Map<string, AutomationFit>();
  /** Candidates (by the same key) whose last ask got no verdict; only a look the person asked for asks again. */
  readonly #unanswered = new Set<string>();
  /** The judge of whether a skill or role fits a project: the Home's text model, or null when none is set up (tests give their own). */
  constructor(private readonly home: string, private readonly fit: () => AutomationFitPort | null = () => modelAutomationFit(home)) {}

  async scan(subject: Subject, ports: AutomationScanPorts, control: Control): Promise<AutomationReport> {
    const assertCurrent = () => { requireSynchronous(control.assertCurrent()); requireSynchronous(ports.assertCurrent()); };
    // The candidates first: the services among them say which files, dependencies and Git hosts point at them.
    const directory = await ports.candidates();
    const files = await scanProjectAutomation(ports.directories, ports.read, control.assertCurrent, directory.hints ?? []);
    const gaps = [...files.gaps, ...directory.gaps];
    let preferences: AutomationReport["preferences"];
    try { preferences = readAutomationPreferences(this.home, subject); }
    catch { preferences = null; gaps.push({ code: "preferences-unavailable" }); }
    const open = openCandidates([...directory.rows, ...directory.checks?.(files.commands) ?? []], gaps, files.existing);
    const fits = await this.#judge(open, files, gaps, { signal: ports.signal, background: ports.background === true }, assertCurrent);
    const complete = matchProjectAutomation(files.evidence, open, fits);
    const filtered = new Set(preferences?.choices.map(item => item.id));
    const groups = complete.map(group => ({ ...group, suggestions: group.suggestions.filter(item => !filtered.has(item.id)) }));
    const save_token = randomUUID();
    assertCurrent(); directory.assertCurrent();
    const previous = this.#reports.get(subject.project);
    if (previous && previous.incarnation !== subject.incarnation) this.#reports.delete(subject.project);
    // Proactive scans never expose a save operation. They must not evict an open report.
    if (ports.background) return { groups, evidence: files.evidence, gaps, preferences, save_token };
    const reports = this.#reports.get(subject.project) ?? { incarnation: subject.incarnation, byToken: new Map<string, SavedReport>() };
    const offered = new Map([...complete.flatMap(group => group.suggestions), ...preferences?.choices ?? []].map(item => [item.id, item.title]));
    reports.byToken.set(save_token, { actor: subject.actor, offered,
      input: { ...reportDocument(groups, gaps, ports.locale), request_id: "automation-report:" + save_token },
      assertSource: ports.assertCurrent });
    this.#reports.set(subject.project, reports);
    return { groups, evidence: files.evidence, gaps, preferences, save_token };
  }

  async change(subject: Subject, input: AutomationPreferenceInput, control: Control): Promise<NonNullable<AutomationReport["preferences"]>> {
    const held = this.#held(subject, input.save_token), title = held.offered.get(input.suggestion_id);
    if (!title) throw new ActionError("actions.input_invalid", "Suggestion not in this report", { text_key: "workbench.automation.error.wrong-report" });
    return changeAutomationPreference(this.home, subject, input, title, {
      beforeEffect: control.beforeEffect, assertCurrent: () => { this.#held(subject, input.save_token); requireSynchronous(control.assertCurrent()); },
    });
  }

  async save(subject: Subject, token: string, control: Control, create: (input: SavedReport["input"], control: Control) => Promise<AutomationReportSaveResult>) {
    const held = this.#held(subject, token);
    const assertCurrent = () => {
      this.#held(subject, token);
      requireSynchronous(control.assertCurrent());
      requireSynchronous(held.assertSource());
    };
    assertCurrent();
    return create(held.input, { beforeEffect: control.beforeEffect, assertCurrent });
  }

  /**
   * The text model's verdict on each open skill and role for this project's evidence, from memory when the same candidate (its words)
   * was judged against the same evidence with the same instruction and reply language. With no model, or a call that fails, the
   * candidates not judged before are not suggested and the report says so (`judgment-unavailable`); there is no other way to match them.
   */
  async #judge(candidates: readonly AutomationCandidate[], { evidence, dependencies, projectDocuments }: Omit<AutomationFitQuestion, "candidates">, gaps: AutomationGap[],
    { signal, background }: { signal: AbortSignal | undefined; background: boolean }, assertCurrent: () => void): Promise<ReadonlyMap<string, AutomationFit>> {
    const judged = candidates.filter(candidate => candidate.purpose);
    const fits = new Map<string, AutomationFit>();
    if (!judged.length || !evidence.length) return fits;
    const unjudged = (rows: readonly AutomationCandidate[]) => {
      for (const category of new Set<AutomationCategory>(rows.map(row => row.category))) {
        if (!gaps.some(gap => gap.code === "judgment-unavailable" && gap.category === category)) gaps.push({ code: "judgment-unavailable", category });
      }
    };
    const port = this.fit();
    if (!port) { unjudged(judged); return fits; }
    const project = sha256Json(evidence.map(entry => {
      const key = evidenceKey(entry);
      return [entry.workspace_id, entry.workspace, entry.path, dependencies.get(key), projectDocuments.get(key)];
    }));
    const wording = port.wording();
    const memoryKey = (candidate: AutomationCandidate) => createHash("sha256")
      .update(JSON.stringify([fitKey(candidate), candidate.title, candidate.purpose, project, wording])).digest("hex");
    const ask: AutomationCandidate[] = [], skipped: AutomationCandidate[] = [];
    for (const candidate of judged) {
      const known = this.#fits.get(memoryKey(candidate));
      if (known) fits.set(fitKey(candidate), known);
      else if (background && this.#unanswered.has(memoryKey(candidate))) skipped.push(candidate);
      else ask.push(candidate);
    }
    unjudged(skipped);
    if (!ask.length) return fits;
    const remember = (key: string) => { if (this.#unanswered.size >= MAX_FITS) this.#unanswered.delete(this.#unanswered.values().next().value!); this.#unanswered.add(key); };
    let refused: unknown;
    try {
      const answered = await port.judge({ candidates: ask, evidence, dependencies, projectDocuments }, { ...signal ? { signal } : {},
        beforeDispatch: () => { try { assertCurrent(); } catch (error) { refused = error; throw error; } } });
      for (const candidate of ask) {
        const verdict = answered.get(fitKey(candidate));
        if (!verdict) { remember(memoryKey(candidate)); unjudged([candidate]); continue; }
        this.#unanswered.delete(memoryKey(candidate));
        if (this.#fits.size >= MAX_FITS) this.#fits.delete(this.#fits.keys().next().value!);
        this.#fits.set(memoryKey(candidate), verdict);
        fits.set(fitKey(candidate), verdict);
      }
    } catch (error) {
      // The project changing, or the person cancelling, ends the scan; any other failure only leaves these candidates unjudged.
      if (refused !== undefined || signal?.aborted) throw refused ?? error;
      for (const candidate of ask) remember(memoryKey(candidate));
      unjudged(ask);
    }
    return fits;
  }

  #held(subject: Subject, token: string): SavedReport {
    const reports = this.#reports.get(subject.project);
    const held = reports?.incarnation === subject.incarnation ? reports.byToken.get(token) : undefined;
    if (!held || held.actor !== subject.actor) throw notHeld();
    return held;
  }
}
