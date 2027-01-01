import type { ArrangementState } from "@molis-ai/molis-work-contracts/services/arrangement";
import { randomUUID } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { Readable } from "node:stream";
import { ActionError, assertCallerCurrent, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition, type ActionExecutionContext, type BoundActionClient, type HostOfferedOriginalFile } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable, hostLog } from "@molis-ai/molis-work-host-base";
import { ARTIFACTS_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { SESSIONS_ORGANIZE } from "./agent-definitions/system-prompts.js";
import { draftMaterials } from "./model-draft.js";
import {
  CONTEXT_ONBOARDING_HOME_STORE, contextFailure, contextOnboardingErrors, diskFull, isStagedDigest, presentContextJourney, proposalOf, readStagedText,
  removeJourneyStaging, secretDecision, stageContextUpload, stagedJourneyIds, withContextJourneys,
  type ContextJourney, type ContextReference, type ScenePick, type SecretDecision,
} from "./context-onboarding-store.js";
import { codeRoot, contextFilePath, contextSources, sessionReadRefusal, type readContextSource } from "./context-onboarding-sources.js";
import {
  classifyContextModelFailure, commitHeldSecretDecision, deduplicateSelectedReferences,
  mergeSourceIncrementally, prepareHeldSecretDecision, stageHeldSecretDecision,
} from "./context-onboarding-documents.js";
import {
  adoptedReferences, bindSessionSelection, verifyAdoptedSessions, draftFromMaterials, draftPartition, handToTaker, importAdoptedMaterialsAndSummary, keepDrafts, linkChosenFolders, openCodeFolder, passFolders, readContextMaterials, verifySessionReview,
  type OnboardingCallerGuard, type SessionReadGuard,
} from "./context-onboarding-adopt.js";
import { editSessionReview, hasSessionSelection, selectSessionKeys, SESSION_PROPOSAL_SCHEMA, sessionReview, sessionReviewModel, type TextModelPort } from "./context-onboarding-session-review.js";
import { assertOnboardingWritable, completeMolisWorkOnboarding, type OnboardingMaterialKind, type OnboardingTaker } from "./onboarding.js";
import { descriptionFromSummary, setProjectDescription } from "./project-arrival.js";
import { ProjectDeletedDeferred, projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { readCatalogAccess, teamPolicyDenied, teamReadOnlyError } from "./team-spaces.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import type { PeriodicTasks } from "./periodic-tasks.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export interface ArrangementMessage { text: string; request_id: string; purpose?: boolean }

export interface ContextOnboardingPorts {
  withCatalog: LocalWebCatalogRunner;
  /** The person's actions in the new project; with `original_file`, for one import that comes with a file the Host staged. */
  actions?: (home: string, projectId: string, original_file?: HostOfferedOriginalFile) => Promise<BoundActionClient>;
  model?: (home: string) => Promise<TextModelPort>;
  /**
   * What the person says in a round's own conversation (118-2), sent to the Assistant as their own message. The conversation is made with the
   * first one, in the space `project_id` names, and belongs to this arrangement from then on.
   */
  converse?: (home: string, said: { readonly arrangement: string; readonly project_id: string; readonly work_id?: string; readonly text: string; readonly request_id: string;
    readonly beforeStart: () => Promise<void>; readonly assertBeforeStart: () => void }) => Promise<{ work_id: string; run_id?: string }>;
  /** The person went on without the round's conversation: a question it still waits on is not asked any more. */
  endConversation?: (home: string, work_id: string) => Promise<void>;
  /**
   * Where the person's own adoption of a scene landed (`blueprints.library.read`), as `projectId`'s space knows it, or as no project's when
   * the scene made its own; null when it made or changed none.
   */
  adopted?: (home: string, adoptionId: string, projectId: string | null) => Promise<{ project_id: string; title: string } | null>;
  /** The person's own folder actions in one space (`projects.directories.*`), whose access the permission service keeps. */
  folders?: (home: string, projectId: string) => Promise<BoundActionClient>;
  /** What a space the person has looks like now: what is open in it, its roles and what it is told. */
  space?: (home: string, projectId: string) => Promise<NonNullable<ArrangementState["space"]>>;
  /** The system's own folder window on this computer: the folder the person chose, null when they closed it. */
  pickFolder?: (signal?: AbortSignal) => Promise<string | null>;
  readSource?: typeof readContextSource;
  /**
   * The actions of an existing project's AI (not the person): the round reads the external sessions filed to that project through them,
   * so the project's AI read permit decides (batch 35 item 1, sessions-rebuild contract design §7.4). None offered without it.
   */
  sessions?: (home: string, projectId: string, signal: AbortSignal) => Promise<BoundActionClient>;
  /** The plugins that declare they take a kind of onboarding material (`onboardingTakers`, contract-design §2.5); none offered without it. */
  takers?: <K extends OnboardingMaterialKind>(kind: K) => readonly OnboardingTaker<K>[];
  /**
   * The person's call of one taker's own declared action in one partition, with that action's permissions only (§7.7 C1): the new project
   * once it is made, and the personal space for the drafts made before it is (`draftPartition`).
   */
  take?: (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal) => Promise<BoundActionClient>;
  /**
   * The person's adoption at their own onboarding page is their agreement to the plugins it turns on in the project (batch 113 P3, user 12-05
   * popup 「两条路都算」): recorded as if they had enabled each one themselves. Only the page's route offers it; nothing else adopts a round.
   */
  consent?: (home: string, projectId: string, enabled: readonly string[]) => Promise<void>;
}

/**
 * What this Host is doing for a round: reading its materials, or adopting it. The local Host is the single writer, and a round's record
 * survives a restart; what was running does not, so a round left `reading` is read again from where it stopped. Only reading can be
 * stopped (`stop`), and a stopped reading writes nothing more: every write of it asks its own signal first.
 */
interface RoundJob { readonly done: Promise<void>; readonly stop?: AbortController; finished?: boolean }
const jobs = homeSlot("context-onboarding-jobs", () => new Map<string, RoundJob>(), { lifetime: "process" });
const runningJob = (home: string, id: string) => existingHomeTable(home, jobs)?.get(id);
const clearJob = (home: string, id: string, only?: RoundJob) => {
  const map = existingHomeTable(home, jobs);
  if (!map || (only && map.get(id) !== only)) return;
  map.delete(id);
  if (map.size === 0) dropHomeTable(home, jobs, map);
};
function stopReading(home: string, id: string): boolean {
  const job = runningJob(home, id);
  if (!job) return false;
  job.stop?.abort();
  clearJob(home, id, job);
  return true;
}
/** Two reads of one session review are the same review: nobody chose again, reopened it or finished it in between. */
export const sameSessionReview = (left: ContextJourney, right: ContextJourney) =>
  left.phase === right.phase && left.session_revision === right.session_revision && JSON.stringify(left.session_keys) === JSON.stringify(right.session_keys);

export function readContextJourney(home: string, id: string, expectedProject?: string | null): ContextJourney {
  return presentContextJourney(loadContextJourney(home, id, expectedProject));
}

function loadContextJourney(home: string, id: string, expectedProject?: string | null): ContextJourney {
  const journey = withContextJourneys(home, store => store.get(id));
  if (expectedProject !== undefined && (journey.existing ? journey.project_id : null) !== expectedProject) {
    throw contextOnboardingErrors.invalid("Journey project mismatch", { key: "common.error.invalid" });
  }
  if (journey.staging_removed && journey.phase !== "complete") {
    journey.requires_reselection = true;
    journey.failure = { code: "actions.expired", text_key: "common.error.conflict" };
    return journey;
  }
  if (journey.oauth_status === "pending" && Date.now() > (journey.oauth_expires_at ?? Date.parse(journey.updated_at) + 10 * 60_000)) {
    journey.oauth_status = "failed";
    journey.auto_start = false;
    journey.failure = { code: "actions.reauthorize", text_key: "common.error.connection-required" };
    withContextJourneys(home, store => store.save(journey));
  }
  if (!runningJob(home, id)) {
    const stopped = { code: "actions.stopped", text_key: "common.error.unavailable" }, reading = ["reading", "adopting"].includes(journey.phase), drafting = journey.drafts?.status === "pending";
    if (reading) { journey.phase = "failed"; journey.failure = stopped; }
    if (drafting) { journey.drafts!.status = "failed"; journey.drafts!.failure = stopped; }
    if (reading || drafting) withContextJourneys(home, store => store.save(journey));
  }
  return journey;
}

const IDLE_STAGING_MS = 30 * 24 * 60 * 60_000;
/**
 * What onboarding keeps on disk for rounds that will not use it (user 2026-10-22): the staging of a round left unfinished for 30
 * days (its files can be gigabytes), of a finished round whose cleanup did not go through, and of one whose record is gone, at once:
 * a round is recorded before anything is staged for it, so nothing can use those files again (its project was deleted). A round's
 * record stays; opened again, it asks for its files to be chosen anew. Rounds running in this process are left alone.
 */
export async function removeIdleJourneyStaging(home: string, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const id of await stagedJourneyIds(home)) {
    if (!isUuid(id) || runningJob(home, id)) continue;
    const journey = withContextJourneys(home, store => store.find(id));
    if (journey && journey.phase !== "complete" && now - Date.parse(journey.updated_at) < IDLE_STAGING_MS) continue;
    await removeJourneyStaging(home, id); removed++;
    if (journey && journey.phase !== "complete") { journey.staging_removed = true; withContextJourneys(home, store => store.save(journey)); }
  }
  return removed;
}

/**
 * Project-deletion staging cleanup: never swallow DB/FS errors and never mark the step complete while a deleted
 * project's journey row still exists or a staging job for an orphaned journey is still running in this process.
 */
async function clearDeletedProjectJourneyStaging(home: string, projectId: string): Promise<void> {
  const root = join(home, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys");
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return;
    throw error;
  }
  let deferred: string | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory() || !isUuid(entry.name)) continue;
    const id = entry.name;
    const journey = withContextJourneys(home, store => store.find(id));
    if (journey && journey.project_id === projectId) {
      deferred ??= "Onboarding journeys for deleted project have not been cleared yet";
      continue;
    }
    if (journey !== null) continue;
    if (runningJob(home, id)) {
      deferred ??= "Onboarding staging cleanup awaits a running job";
      continue;
    }
    await removeJourneyStaging(home, id);
  }
  if (deferred) throw new ProjectDeletedDeferred(deferred);
}
/**
 * The cleanup above, when the Host starts, every six hours and when a project is deleted: the project's rounds are forgotten first (the
 * Home's own owners run before this one), so the copies of the person's files they staged go with it. Without a running Host the
 * deletion only forgets the rounds, and the next start removes the files.
 */
export function registerOnboardingStagingCleanup(home: string, periodic: PeriodicTasks): void {
  const run = () => removeIdleJourneyStaging(home);
  const disposeOwner = projectDeletedRegistrar(home).register({
    id: "onboarding-staging",
    label: null,
    clear: projectId => clearDeletedProjectJourneyStaging(home, projectId),
  });
  periodic.every({ id: "onboarding-staging-cleanup", title: { key: "workbench.periodic-tasks.onboarding-staging-cleanup" }, owner: "onboarding", intervalMs: 6 * 60 * 60_000, run, onStop: disposeOwner,
    onError: error => hostLog.warn("onboarding", "staging_cleanup_failed", error) });
  void run().catch(error => hostLog.warn("onboarding", "staging_cleanup_failed", error));
}

function selectingJourney(home: string, id: string): ContextJourney {
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase !== "selecting" || journey.adoption) throw contextOnboardingErrors.invalid("Cannot change the selection after processing started", { key: "common.error.invalid" });
  return journey;
}

/** A selection made in the workbench is accepted only with a grant for the exact rows the person saw. */
export async function selectAuthorizedContextSources(home: string, id: string, input: Record<string, unknown>, ports: Pick<ContextOnboardingPorts, "sessions" | "folders">,
  signal: AbortSignal = new AbortController().signal, assertCurrent?: () => void, beforeEffect?: () => Promise<void>): Promise<ContextJourney> {
  const current = () => { assertCurrent?.(); signal.throwIfAborted(); };
  if (!hasSessionSelection(input)) {
    current();
    selectContextSources(home, id, input);
    await linkChosenFolders(home, loadContextJourney(home, id), ports, { signal, assertCurrent: current, beforeEffect: beforeEffect ?? (async () => {}) });
    return readContextJourney(home, id);
  }
  const journey = selectingJourney(home, id), before = structuredClone(journey);
  const selected = selectSessionKeys(journey, input);
  journey.session_revision = await bindSessionSelection(home, journey, ports, selected, signal, current);
  await beforeEffect?.();
  current();
  const latest = selectingJourney(home, id);
  if (!sameSessionReview(latest, before) || (!latest.session_keys && latest.sources.length)) {
    throw new ActionError("actions.conflict", "Session selection superseded", { text_key: "workbench.sessions.organize-changed" });
  }
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)));
}

/** The scene the page says was picked, with the answer as the person gave it: which option, or their own words. */
function scenePick(value: unknown): ScenePick | undefined {
  if (!isRecord(value) || typeof value.scene_id !== "string") return undefined;
  const { scene_id, answer, title, first_task, personal } = value;
  const pick: ScenePick = { scene_id };
  if (typeof title === "string" && title.trim()) pick.title = title.trim();
  if (typeof first_task === "string") pick.first_task = first_task;
  if (typeof personal === "boolean") pick.personal = personal;
  if (answer === null) return { ...pick, answer };
  if (!isRecord(answer) || typeof answer.question !== "number") return pick;
  const { question, indexes, other, value: words } = answer;
  return { ...pick, answer: { question, ...(Array.isArray(indexes) ? { indexes: indexes.filter(index => typeof index === "number") } : {}),
    ...(typeof other === "string" ? { other } : {}), ...(typeof words === "string" ? { value: words } : {}) } };
}

export function selectContextSources(home: string, id: string, input: Record<string, unknown>): ContextJourney {
  const journey = selectingJourney(home, id);
  if (journey.session_keys || hasSessionSelection(input)) {
    throw contextOnboardingErrors.invalid("Session selections require authorization", { key: "workbench.sessions.organize-changed" });
  }
  journey.sources = contextSources(input.sources).map(next => {
    const previous = journey.sources.find(s => s.kind === next.kind);
    return mergeSourceIncrementally(previous, next);
  });
  journey.auto_start = input.auto_start === true;
  journey.previewed = input.previewed === true;
  // Which plugin drafts, when several declare it (contract-design §2.5); kept by its id and checked against the takers when the round runs.
  if (typeof input.drafts_taker === "string" && input.drafts_taker.length <= 200) journey.drafts_taker = input.drafts_taker;
  const wish = typeof input.wish === "string" ? input.wish : "";
  journey.wish = wish.trim() === (journey.arrangement?.wish ?? "") ? undefined : wish;
  journey.pick = scenePick(input.pick);
  if (journey.oauth_status === "pending" && !journey.sources.some(s => s.kind === "mail" && s.selected)) {
    journey.oauth_status = "cancelled";
    journey.auto_start = false;
  }
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)));
}

/**
 * Records the person's explicit choice (`strip` | `exclude`) for a held secret-like file (`C2`, `S-onboarding-secret-hold`).
 * Unapproved secret-like files never enter `references` or model synthesis; `"strip"` stages variable names without values and
 * applies only to that exact `(kind, path, sha256)` digest; `"raw"` is always refused (3C #23). `guard` is the original call: it is asked
 * again once every wait is over, right before the first thing that changes (the pass that is running, then the journey), so a call
 * cancelled or withdrawn meanwhile changes neither (C-09).
 */
export async function decideContextSecret(
  home: string,
  id: string,
  input: SecretDecision,
  ports: ContextOnboardingPorts,
  guard: { readonly signal?: AbortSignal; readonly beforeEffect: () => Promise<void>; readonly assertCurrent: () => void },
): Promise<ContextJourney> {
  guard.assertCurrent();
  const { key: sKey, decision } = input;
  if (!isStagedDigest(sKey) || (decision !== "strip" && decision !== "exclude")) throw contextOnboardingErrors.invalid("Invalid secret handling choice", { key: "common.error.invalid" });
  const snapshot = loadContextJourney(home, id);
  if (snapshot.session_keys) throw contextOnboardingErrors.invalid("Select sessions without held credentials", { key: "workbench.sessions.organize-secret" });
  if (snapshot.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (snapshot.adoption || snapshot.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  const { prepared } = await prepareHeldSecretDecision(home, snapshot, sKey, decision, guard.signal);
  await guard.beforeEffect();
  const staged = prepared ? await stageHeldSecretDecision(home, id, prepared, guard.assertCurrent) : undefined;
  guard.assertCurrent();
  const wasReading = stopReading(home, id);
  const journey = wasReading ? withContextJourneys(home, store => store.get(id)) : loadContextJourney(home, id);
  if (journey.staging_removed && journey.phase !== "complete") {
    journey.requires_reselection = true;
    journey.failure = { code: "actions.expired", text_key: "common.error.conflict" };
  }
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.adoption || journey.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  commitHeldSecretDecision(journey, sKey, decision, staged);
  if (!wasReading) deduplicateSelectedReferences(journey.sources.filter(source => source.selected));
  withContextJourneys(home, store => store.save(journey));
  // A material read before the decision joins the round as it is; one decided while the round was being read is read with the rest.
  return wasReading ? startContextJourney(home, id, ports) : readContextJourney(home, id);
}

/**
 * The person's words in the round's conversation (118-2). Nothing is started for them before they speak: the first message makes the
 * conversation, in the project the round is for, or in the personal space while its project is not made yet.
 */
export async function sayToArrangement(home: string, id: string, said: ArrangementMessage, ports: ContextOnboardingPorts,
  guard: { readonly beforeEffect: () => Promise<void>; readonly assertCurrent: () => void }): Promise<ContextJourney> {
  const text = said.text.trim(), journey = loadContextJourney(home, id);
  if (!text) throw contextOnboardingErrors.invalid("Empty message", { key: "common.error.invalid" });
  if (!ports.converse) throw new ActionError("actions.service_unavailable", "No Assistant to talk to", { text_key: "common.error.unavailable" });
  // Chosen materials are read first, so the conversation never starts without what the person brought.
  if (journey.session_keys || journey.adoption || !["selecting", "arranging"].includes(journey.phase)
    || (journey.phase === "selecting" && journey.sources.some(source => source.selected))) {
    throw contextOnboardingErrors.invalid("This round is not open for a conversation", { key: "common.error.invalid" });
  }
  await guard.beforeEffect(); guard.assertCurrent();
  const open = withContextJourneys(home, store => {
    const now = store.get(id);
    now.arrangement ??= { target: now.existing ? "project" : "new_project", proposal: null };
    now.phase = "arranging"; now.failure = undefined; now.failure_kind = null;
    // The person says it in their own words now, so the scene they had picked is no longer what the round is about.
    delete now.pick;
    return store.save(now);
  });
  const { work_id } = await ports.converse(home, { arrangement: id, project_id: draftPartition(open), ...(open.arrangement!.work_id ? { work_id: open.arrangement!.work_id } : {}),
    text, request_id: said.request_id, beforeStart: guard.beforeEffect, assertBeforeStart: guard.assertCurrent });
  withContextJourneys(home, store => {
    const now = store.get(id);
    if (!now.arrangement) return;
    now.arrangement.work_id = work_id;
    if (said.purpose) {
      now.arrangement.wish = text;
      if (now.phase !== "selecting" || now.wish?.trim() === text) delete now.wish;
    }
    store.save(now);
  });
  return readContextJourney(home, id);
}

/**
 * One file the person chose, sent as the raw body while the round is still being chosen: staged in the journey under its digest,
 * any size. The selection then names it by that digest; its bytes never pass through the selection or the journey's row.
 * `assertCurrent` is the original call, asked again once the whole file is here (C-09).
 */
export async function stageContextFile(home: string, id: string, path: unknown, body: Readable | Buffer, assertCurrent?: () => void): Promise<{ path: string; staged: string; size_bytes: number }> {
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase !== "selecting" || journey.adoption) throw contextOnboardingErrors.invalid("Cannot change the selection after processing started", { key: "common.error.invalid" });
  const name = contextFilePath(path);
  const staged = await stageContextUpload(home, id, body, assertCurrent).catch(error => {
    throw diskFull(error) ? contextOnboardingErrors.invalid("Disk full while staging upload", { key: "common.error.invalid" }) : error;
  });
  return { path: name, staged: staged.sha256, size_bytes: staged.size_bytes };
}
/** The whole text read out of one of this round's materials (the cite dialog shows it); only a material of this journey. */
export async function contextReferenceText(home: string, id: string, sha256: string): Promise<string> {
  const journey = loadContextJourney(home, id);
  // Workbench citations open the actual session through its owner, under today's scope. Never serve a staged copy as live history.
  if (journey.session_keys) throw new ActionError("actions.forbidden", "Open the selected session through Sessions", { text_key: "common.error.forbidden" });
  const refs = [...journey.summary?.references ?? [], ...journey.sources.flatMap(s => [...(s.references ?? []), ...(s.reused_references ?? [])])];
  const ref = isStagedDigest(sha256) ? refs.find(r => r.text?.sha256 === sha256) : undefined;
  if (!ref) throw contextOnboardingErrors.invalid("Material reference missing", { key: "common.error.invalid" });
  return readStagedText(home, id, ref.text);
}

/**
 * The folder for the code of what the round sets up, chosen in the system's own window; closing it answers null and changes nothing. It is
 * not read as material, so any folder will do except one inside this Home, and the round stays where it is. A project the person has keeps its folders.
 */
export async function chooseCodeFolder(home: string, id: string, ports: Pick<ContextOnboardingPorts, "pickFolder">,
  guard: { readonly signal?: AbortSignal; readonly beforeEffect: () => Promise<void>; readonly assertCurrent: () => void }): Promise<{ code_folder: string | null }> {
  const changeable = () => {
    const journey = loadContextJourney(home, id);
    if (journey.existing || journey.session_keys || journey.adoption || journey.phase === "complete") throw contextOnboardingErrors.invalid("The code folder of this round cannot change", { key: "common.error.invalid" });
    return journey;
  };
  changeable();
  if (!ports.pickFolder) throw new ActionError("actions.service_unavailable", "No folder window", { text_key: "workbench.settings-skills.directory-unavailable" });
  const path = await ports.pickFolder(guard.signal);
  if (path === null) return { code_folder: null };
  const inHome = relative(await realpath(home), await realpath(path));
  if (!inHome.startsWith("..") && !isAbsolute(inHome)) throw contextOnboardingErrors.invalid("The folder is inside the Home", { key: "workbench.arrange.plan.folder-app-data" });
  await guard.beforeEffect();
  guard.assertCurrent();
  const journey = changeable();
  journey.code_folder = path;
  withContextJourneys(home, store => store.save(journey));
  return { code_folder: path };
}

/**
 * Returns a round to source selection (`ONB-40`, `ONB-45`, `C8`, `C11`): refused once adoption was accepted. A reading under way stops
 * there and what it had read stays for the next one.
 */
export function reopenContextJourney(home: string, id: string): ContextJourney {
  const adopted = (journey: ContextJourney) => {
    if (journey.adoption || journey.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  };
  adopted(withContextJourneys(home, store => store.get(id)));
  stopReading(home, id);
  const journey = loadContextJourney(home, id);
  adopted(journey);
  journey.phase = "selecting";
  if (journey.session_keys) {
    // Keep the selection for the picker. Only a fresh, explicit selection can start another read.
    journey.sources = [];
    journey.session_revision = undefined;
    journey.summary = null;
  }
  journey.failure = undefined;
  journey.failure_kind = null;
  journey.auto_start = false;
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)));
}

/** Reads what the person chose, in the background. An external-session round then prepares its review; any other goes on in its conversation. */
export function startContextJourney(home: string, id: string, ports: ContextOnboardingPorts): ContextJourney {
  if (runningJob(home, id)) return readContextJourney(home, id);
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase === "complete" || (journey.phase === "review" && journey.summary)) return presentContextJourney(journey);
  if (journey.adoption) throw contextOnboardingErrors.invalid("Project adoption already confirmed", { key: "common.error.invalid" });
  if (!journey.sources.some(s => s.selected)) throw contextOnboardingErrors.invalid("No source selected", { key: "common.error.invalid" });
  journey.phase = "reading";
  journey.summary = null;
  journey.failure = undefined;
  journey.failure_kind = null;
  journey.auto_start = false;
  journey.needs_model = false;
  withContextJourneys(home, store => store.save(journey));
  const working = structuredClone(journey), stop = new AbortController();
  const job: RoundJob = { stop, done: Promise.resolve().then(() => readRound(home, working, stop.signal, ports)).finally(() => { job.finished = true; clearJob(home, id, job); }) };
  homeTable(home, jobs).set(id, job);
  return presentContextJourney(journey);
}

export async function waitContextJourney(home: string, id: string): Promise<ContextJourney> {
  await runningJob(home, id)?.done; return readContextJourney(home, id);
}

async function readRound(home: string, journey: ContextJourney, signal: AbortSignal, ports: ContextOnboardingPorts): Promise<void> {
  const assertCurrent = () => signal.throwIfAborted();
  // The round's conversation may go on while more is read, and `arrangement` is its own: what it kept there is never written over.
  const keep = () => withContextJourneys(home, store => {
    const { arrangement } = store.get(journey.id);
    if (arrangement) journey.arrangement = arrangement;
    return store.save(journey);
  });
  const save = () => { assertCurrent(); return keep(); };
  const sessionSource = journey.existing ? journey.sources.find(source => source.selected && source.kind === "sessions") : undefined;
  try {
    const sessionGuard = await readContextMaterials(home, journey, sessionSource, signal, ports, save, assertCurrent);
    if (sessionSource && !sessionGuard) {
      for (const ref of sessionSource.references ?? []) ref.used_in_summary = false;
      if (sessionSource.failure) journey.drafts = undefined;
    }
    const selectedSources = journey.sources.filter(s => s.selected);
    const unique = deduplicateSelectedReferences(selectedSources.filter(source => source !== sessionSource || sessionGuard));
    save();
    if (journey.session_keys) {
      if (!unique.length) {
        // The sessions were the round's material and could not be read (the permit is off, say): there is nothing to review, and it says why.
        const refused = sessionSource?.failure;
        if (refused) throw new ActionError(refused.code, "Session source refused", refused);
        throw contextOnboardingErrors.invalid("No readable source text", { key: "common.error.invalid" });
      }
      await reviewSessions(home, journey, unique, signal, ports, save, sessionGuard);
    } else {
      // The materials are ready for the round's conversation, which reads them as it needs them. Nothing readable is no failure: the
      // person can still say what they want, and each source keeps what it could not read.
      journey.arrangement ??= { target: journey.existing ? "project" : "new_project", proposal: null };
      journey.phase = "arranging";
      save();
      // The conversation is open from here on and writes the round too: drafting keeps its own field and nothing else.
      const saveDrafts = () => { assertCurrent(); withContextJourneys(home, store => { const now = store.get(journey.id); now.drafts = journey.drafts; store.save(now); }); };
      try { await draftFromMaterials(home, journey, unique, signal, ports, chosenTaker(ports, "drafts", journey.drafts_taker), saveDrafts, sessionGuard); }
      catch (error) {
        // To-dos that could not be drafted are said in the plan. The round itself is read, and its conversation may already be under way.
        if (signal.aborted) return;
        journey.drafts = { plugin_id: null, surface: null, key: "", batches: [], total: 0, error: null, timing: { ms: 0, calls: 0 }, ...journey.drafts, status: "failed", failure: contextFailure(error) };
        saveDrafts();
      }
    }
  } catch (error) {
    if (signal.aborted) return;
    const sessionError = sessionSource && sessionReadRefusal(error, !!journey.session_keys);
    if (sessionError) {
      sessionSource.failure = sessionError;
      journey.drafts = undefined;
    }
    journey.phase = "failed";
    journey.failure_kind = classifyContextModelFailure(error, journey.needs_model === true);
    journey.failure = sessionError ?? contextFailure(error);
    keep();
  }
}

/** The decisions and next steps of the chosen conversations, in one call that has every one of them whole: a long one is read as it is needed. */
async function reviewSessions(home: string, journey: ContextJourney, references: ContextReference[], signal: AbortSignal, ports: ContextOnboardingPorts,
  save: () => unknown, sessionGuard: SessionReadGuard | undefined): Promise<void> {
  const ai = await sessionReviewModel(home, ports.model);
  signal.throwIfAborted();
  journey.model = ai.runtimeLabel ?? null; save();
  if (!ai.completeText) { journey.needs_model = true; throw new ActionError("actions.model_required", "No text model for the session review", { text_key: "common.error.model-required" }); }
  const { materials, deliver } = draftMaterials(), sessions: { label: string; title: string; text: ReturnType<typeof deliver> }[] = [];
  for (const ref of references) sessions.push({ label: ref.label, title: ref.title, text: deliver(await readStagedText(home, journey.id, ref.text), `[${ref.label}] ${ref.title}`) });
  await sessionGuard?.check();
  const answer = await ai.completeText({ prompt_id: SESSIONS_ORGANIZE.prompt_id, data: fencedMaterials(sessions, "MATERIALS_" + randomUUID()) }, {
    signal, structured: { name: "sessions_organize", schema: SESSION_PROPOSAL_SCHEMA }, ...(materials.length ? { text_materials: materials } : {}),
    ...(sessionGuard ? { beforeDispatch: sessionGuard.check } : {}) });
  const review = await sessionReview(home, journey.id, references, answer, answer.kept === "truncated");
  await sessionGuard?.check();
  signal.throwIfAborted();
  answer.validateResult();
  const cited = new Set(review.items!.map(item => item.label));
  journey.summary = { ...review, references: references.map(ref => ({ ...ref, used_in_summary: cited.has(ref.label) })) };
  journey.phase = "review";
  save();
}

/**
 * The taker of `kind` this round uses (contract-design §2.5): the only one, or the one the person chose among several. Undefined when
 * there is none, or several and no choice.
 */
export function chosenTaker<K extends OnboardingMaterialKind>(ports: Pick<ContextOnboardingPorts, "takers">, kind: K, chosen: string | undefined): OnboardingTaker<K> | undefined {
  const takers = ports.takers?.(kind) ?? [];
  return takers.length === 1 ? takers[0] : takers.find(one => one.plugin_id === chosen);
}

/** The refusals of Projects that say a folder cannot be a space's default one. */
const NOT_DEFAULT: ReadonlySet<string> = new Set(["projects.directory_missing", "projects.directory_read_only", "projects.directory_duplicate"]);

export async function adoptContextJourney(home: string, id: string, input: Record<string, unknown>, ports: ContextOnboardingPorts, caller?: OnboardingCallerGuard & { readonly author?: PermissionCaller }): Promise<ContextJourney> {
  let authorityLost: unknown;
  const assertCaller = () => {
    try { caller?.assertCurrent(); }
    catch (error) { authorityLost = error; throw error; }
  };
  const checkCaller = async () => {
    assertCaller();
    try { await caller?.beforeEffect(); }
    catch (error) { authorityLost = error; throw error; }
    assertCaller();
  };
  assertCaller();
  const under = runningJob(home, id);
  if (under && !under.stop) { await under.done; assertCaller(); return readContextJourney(home, id); }
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase === "complete") return presentContextJourney(journey);
  // Adopting ends the drafting that may still go on beside the conversation; what it drafted so far stays.
  // A ready-made scene needs no conversation: with nothing to read, it is adopted from the first step.
  const open = journey.phase === "arranging" || (journey.phase === "selecting" && !journey.sources.some(source => source.selected));
  const arranged = typeof input.adoption_id === "string" && open && !journey.adoption ? input.adoption_id : undefined;
  if (!journey.adoption && input.blank !== true && !arranged && !(journey.phase === "review" && journey.summary)) throw contextOnboardingErrors.invalid("Onboarding round is not ready for adoption", { key: "common.error.invalid" });
  if (journey.session_keys && !journey.adoption) {
    editSessionReview(journey, input, true);
    input = { title: journey.summary!.title, body: journey.summary!.body, documents_taker: journey.documents_taker };
  }
  // The scene the person adopted already made or changed the space (`blueprints.adoption.apply`); the round brings its materials there.
  const landed = arranged ? await ports.adopted?.(home, arranged, typeof input.space === "string" ? input.space : journey.existing ? journey.project_id : null) : undefined;
  assertCaller();
  if (arranged && (!landed || (journey.existing && landed.project_id !== journey.project_id))) throw contextOnboardingErrors.invalid("The adopted scene is not this round's", { key: "common.error.invalid" });
  const title = journey.adoption?.title ?? landed?.title ?? (typeof input.title === "string" ? input.title.trim() : "");
  const body = journey.adoption?.body ?? (input.blank === true || landed ? proposalOf(journey)?.understanding ?? "" : typeof input.body === "string" ? input.body.trim() : journey.summary?.body ?? "");
  if (!title) throw contextOnboardingErrors.invalid("Project name is required", { key: "common.error.invalid" });
  // A round for an existing project only adds what it read: no blank start, and no folder handed on as a new project's.
  if (journey.existing && !journey.adoption && (input.blank === true || typeof input.take === "string")) throw contextOnboardingErrors.invalid("Existing project requires the organized result", { key: "common.error.invalid" });
  // The round ends by writing down that onboarding is done. A record this build may not replace refuses here, before the accepted text is
  // kept or anything is made: the person stays where they were, with no project left behind (upgrade-chain-design §2.6).
  assertOnboardingWritable(home);
  // Persist the accepted text before creating anything. A retry cannot overwrite
  // edits made later in Pages or change the adopted material set.
  // The materials and the summary are kept as documents by a plugin that declares it does (contract-design §2.5): with none, or several and
  // no choice, nothing is made and the person is told before the project exists.
  const chosen = journey.adoption?.documents ? undefined : chosenTaker(ports, "documents", typeof input.documents_taker === "string" ? input.documents_taker : undefined);
  const documents = journey.adoption?.documents ?? (chosen && { plugin_id: chosen.plugin_id });
  if (journey.session_keys && !journey.adoption && journey.documents_taker && chosen?.plugin_id !== journey.documents_taker) {
    throw contextOnboardingErrors.invalid("Document plugin selection changed", { key: "common.error.invalid" });
  }
  // Whether the sessions may still be used decides what there is to bring; the person's review of chosen sessions is checked as it is written.
  if (!journey.session_keys && input.blank !== true) await verifyAdoptedSessions(home, journey, ports, caller?.signal, assertCaller);
  // A round that read nothing keeps no documents, so it needs no plugin for them.
  const keepsDocuments = !!journey.summary || (input.blank !== true && adoptedReferences(journey).length > 0);
  if (!documents && keepsDocuments) throw contextOnboardingErrors.invalid((ports.takers?.("documents").length ?? 0) > 1 ? "Document plugin selection required" : "No document plugin available", { key: "common.error.invalid" });
  // Only drafts this round made can be kept, however many batches there were.
  const kept = Array.isArray(input.keep) ? input.keep.filter((value): value is string => typeof value === "string") : [];
  const drafted = new Set(journey.drafts?.batches.flatMap(batch => batch.snapshot?.candidates.map(candidate => candidate.candidate_id) ?? []) ?? []);
  const keep = [...new Set(kept.filter(value => drafted.has(value)))];
  // The folder goes to a plugin the person picked among those that declare they take one; the folder is their own chosen folder as this
  // round read it, never a path from the request (ONB-44, batch12-design §7.3).
  const wanted = typeof input.take === "string" && input.blank !== true ? input.take : null;
  const taker = wanted ? ports.takers?.("code_root").find(one => one.plugin_id === wanted) : undefined, root = wanted ? codeRoot(journey) : null;
  if (wanted && !journey.adoption && !(taker && root)) throw contextOnboardingErrors.invalid("Folder does not qualify for handoff", { key: "common.error.invalid" });
  await checkCaller();
  const concurrent = runningJob(home, id);
  if (concurrent && !concurrent.stop) { await concurrent.done; assertCaller(); return readContextJourney(home, id); }
  const previousReading = concurrent?.stop ? concurrent : undefined;
  const pendingAdoption: NonNullable<ContextJourney["adoption"]> = journey.adoption
    ?? { title, body, blank: input.blank === true, keep, ...(arranged ? { scene: arranged } : {}), ...(taker && root ? { take: { plugin_id: taker.plugin_id, surface: taker.surface, code_root: root, first_task: typeof input.first_task === "string" ? input.first_task.trim() : "" } } : {}) };
  if (documents && keepsDocuments) pendingAdoption.documents ??= documents;
  const targetProjectId = landed?.project_id ?? journey.project_id;
  let persistedAdoption = false;
  const persistAdoption = () => {
    if (persistedAdoption) return;
    assertCaller();
    previousReading?.stop?.abort();
    journey.project_id = targetProjectId;
    journey.adoption = pendingAdoption;
    journey.phase = "adopting"; journey.failure = undefined;
    withContextJourneys(home, store => store.save(journey));
    persistedAdoption = true;
  };
  // The person brings their own materials in (design §3「用户导入」): everything this adoption records, the actions it calls included, is an
  // import, kept apart from work done in the project later. The scope ends with the adoption.
  let entry!: RoundJob;
  const done = withObservationSource("imported", () => Promise.resolve().then(async () => {
    try {
      const guard = await verifyAdoptedSessions(home, journey, ports, caller?.signal, assertCaller);
      const beforeWrite = async () => { await checkCaller(); await guard?.check(); assertCaller(); };
      const writeGuard: OnboardingCallerGuard | undefined = caller || guard
        ? { ...(caller?.signal ? { signal: caller.signal } : {}), beforeEffect: beforeWrite, assertCurrent: assertCaller }
        : undefined;
      // A round for an existing project makes no project and leaves its folders and description as they are; the summary still goes to
      // the documents taker this round uses, as a new project's does, so it is added when the project does not have it (adding it twice
      // changes nothing).
      const adoption = pendingAdoption, made = !journey.existing;
      const plugins = [...new Set([adoption.documents?.plugin_id, ...(made && adoption.keep?.length ? [journey.drafts?.plugin_id] : [])])].filter((id): id is string => !!id);
      if (made && adoption.take && !adoption.take.default_set && !journey.take_result) {
        await openCodeFolder(home, journey, targetProjectId, adoption.take.code_root, ports, writeGuard, persistAdoption);
      }
      await beforeWrite();
      const access = await readCatalogAccess(home);
      await ports.withCatalog({ homeDirectory: home }, async catalog => {
        await beforeWrite();
        persistAdoption();
        // Asked before the project is made, as wherever else plugins are switched on: who may make a project may not be who chooses its plugins.
        const existing = catalog.listPartitions().some(row => row.project_id === journey.project_id);
        const known = existing ? catalog.projectPluginMembership(journey.project_id).plugins : [];
        if ([...plugins, ...(made && adoption.take ? [adoption.take.plugin_id] : [])].some(id => !known.includes(id))) {
          access.require("manageProjectPlugins", existing || !made || adoption.scene ? { projectId: journey.project_id } : { newProject: true });
        }
        // A scene made its own project; only an empty start makes one here.
        if (made && !adoption.scene) await catalog.createProject({ display_name: adoption.title, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: journey.project_id }, assertCaller, caller?.author);
        assertCaller();
        for (const plugin_id of plugins) catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
        if (!made) return;
        // Artifact imports use the platform service in every project.
        const take = adoption.take;
        if (take) {
          await beforeWrite();
          catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id: take.plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
          // The person's code folder becomes the project's default directory: their choice, kept by Projects and written here, not by the
          // plugin (and, with it, the project is trusted: batch12-design §3, user 2026-11-13). Once: a retry does not undo a default the person changed since.
          if (!take.default_set && !journey.take_result) {
            try {
              await beforeWrite();
              await catalog.commit(() => {
                assertCaller();
                return catalog.changeDirectories({ project_id: journey.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
                  change: { kind: "set_default", target: { workspace_path: take.code_root } }, expected_revision: catalog.projectDirectories(journey.project_id).revision });
              });
              take.default_set = true;
            } catch (error) {
              if (authorityLost !== undefined) throw authorityLost;
              assertCaller();
              // Gone by now, or kept read-only in this space: the space and what was brought are set up all the same, and the person is told.
              if (!(error instanceof ActionError && NOT_DEFAULT.has(error.code))) throw error;
              journey.take_result = { open: null, materials: 0, of: 0, not_taken: "not_default" };
            }
            assertCaller();
            withContextJourneys(home, store => store.save(journey));
          }
        }
      });
      // An empty start takes nothing the person brought: a folder they had opened to the personal space stays there.
      if (!adoption.blank) { await beforeWrite(); await passFolders(home, journey, ports, writeGuard); }
      // The chooser introduces the new project in the words the person accepted (a blank start has none). Safe to repeat.
      if (adoption.body && made && journey.project_id !== PERSONAL_SPACE_PROJECT_ID) {
        await beforeWrite();
        setProjectDescription(home, journey.project_id, descriptionFromSummary(adoption.body));
      }
      if (!ports.actions) throw new ActionError("actions.service_unavailable", "Adoption requires the action service", { text_key: "common.error.unavailable" });
      const client = await ports.actions(home, journey.project_id);
      assertCaller();
      const actions = Object.assign(client, { forOriginal: (path: string) => ports.actions!(home, journey.project_id, { path, install_id: ARTIFACTS_PLUGIN_ID }) });
      const documentsTaker = adoption.documents && ports.takers?.("documents").find(one => one.plugin_id === adoption.documents!.plugin_id);
      if (adoption.documents && (!documentsTaker || !ports.take)) throw new ActionError("actions.plugin_unavailable", "Document plugin unavailable during adoption", { text_key: "common.error.unavailable", recovery: "retry_save" });
      // The person's press is recorded as their agreement only once every check above passed, so a round that stops here leaves no allow.
      await beforeWrite();
      const agreed = [...plugins, ...(adoption.take && made ? [adoption.take.plugin_id] : [])];
      if (agreed.length) await ports.consent?.(home, journey.project_id, agreed);
      const handed = documentsTaker ? await (async () => {
        await beforeWrite();
        return importAdoptedMaterialsAndSummary({ home, id, journey, actions,
          documents: { client: await ports.take!(home, journey.project_id, documentsTaker.take, caller?.signal), action: documentsTaker.take },
          beforeEffect: beforeWrite, assertCurrent: assertCaller, ...(caller?.signal ? { signal: caller.signal } : {}) });
      })() : [];
      if (journey.session_keys) {
        const refs = journey.summary!.references;
        journey.session_keys = refs.map(ref => ref.session_key!);
        journey.sources = [{ kind: "sessions", selected: true, references: refs }];
        journey.session_revision = undefined;
      } else {
        await keepDrafts(home, journey, ports, writeGuard);
        await handToTaker(home, journey, handed, ports, writeGuard);
      }
      await beforeWrite();
      if (!journey.existing) completeMolisWorkOnboarding(home, journey.project_id);
      journey.phase = "complete"; journey.failure = undefined;
      withContextJourneys(home, store => store.save(journey));
      const { work_id } = journey.arrangement ?? {};
      if (work_id) await ports.endConversation?.(home, work_id).catch(error => hostLog.warn("onboarding", "conversation_not_ended", error));
      // The project now holds the materials; what the round staged goes. The project is made either way: a staging that cannot be
      // removed now is only space, and must not turn a finished project back into a failure.
      await removeJourneyStaging(home, id).catch(error => hostLog.warn("onboarding", "staging_not_removed", error));
    } catch (error) {
      if (authorityLost !== undefined) throw authorityLost;
      assertCaller();
      journey.phase = "failed";
      journey.failure = diskFull(error) ? { code: "onboarding.context.disk_full", text_key: "common.error.unavailable" }
        : (journey.session_keys ? sessionReadRefusal(error, true) : undefined) ?? contextFailure(error);
      withContextJourneys(home, store => store.save(journey));
    }
  })).finally(() => {
    const map = existingHomeTable(home, jobs);
    if (map?.get(id) === entry) {
      if (!persistedAdoption && previousReading?.stop && !previousReading.stop.signal.aborted && !previousReading.finished) map.set(id, previousReading);
      else clearJob(home, id, entry);
    }
  });
  entry = { done };
  homeTable(home, jobs).set(id, entry); await done;
  return readContextJourney(home, id);
}

export function updateContextDraft(home: string, id: string, input: Record<string, unknown>): ContextJourney {
  const journey = loadContextJourney(home, id);
  if (journey.phase !== "review" || !journey.summary || journey.adoption) throw contextOnboardingErrors.invalid("Summary is not editable", { key: "common.error.invalid" });
  if (typeof input.title !== "string" || typeof input.body !== "string") throw contextOnboardingErrors.invalid("Invalid summary fields", { key: "common.error.invalid" });
  editSessionReview(journey, input, false);
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)));
}

/** What the onboarding page's route hands its actions for one request: the Home, the journey's ports and, for a file, the request body itself. */
export interface ContextOnboardingEntry {
  readonly home: string;
  readonly ports: ContextOnboardingPorts;
  /** One chosen file streams from the request into staging as before (no size limit, user 2026-10-22); never an action input. */
  readonly body?: Readable;
}

export const contextOnboardingDoor = webEntryDoor<ContextOnboardingEntry>("onboarding:context");

const journeySchema = { type: "string", minLength: 1, maxLength: 200, pattern: "^[a-z0-9-]+$" } as const;
// A body's fields and the messages about them stay the journey's own checks (selectContextSources, updateContextDraft, adoptContextJourney).
const bodySchema = { type: "object", additionalProperties: true } as const;
const actionScope = "home";

/**
 * The call a handler runs for is still the one it began with; asked after a wait, right before a write.
 * Keeps onboarding's coded `ActionError("actions.cancelled")` on abort (shared `assertCallerCurrent` throws raw `AbortError`),
 * then delegates the synchronous authority check to shared `assertCallerCurrent`.
 */
const assertOnboardingCallerCurrent = (caller: ActionExecutionContext) => {
  if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Onboarding request cancelled", { text_key: "common.error.cancelled" });
  assertCallerCurrent(caller);
};
const checkCallerEffect = async (caller: ActionExecutionContext) => {
  assertOnboardingCallerCurrent(caller);
  await caller.beforeEffect();
  assertOnboardingCallerCurrent(caller);
};
const callerGuard = (caller: ActionExecutionContext): OnboardingCallerGuard & { readonly author: PermissionCaller } => ({
  ...(caller.signal ? { signal: caller.signal } : {}),
  beforeEffect: () => checkCallerEffect(caller),
  assertCurrent: () => assertOnboardingCallerCurrent(caller),
  author: caller,
});

export const contextOnboardingActions = {
  create: contextOnboardingDoor.define({ capability_id: "onboarding.context.create", scope: actionScope, effect: "local_write",
    title: "开始一轮整理", description: "首次引导：建一轮整理旅程，之后选来源；带上已有项目时，这一轮给那个项目补材料（如外部会话）。",
    input_schema: { type: "object", properties: { id: { type: "string", maxLength: 200 }, project_id: { type: "string", minLength: 1, maxLength: 200 } } } },
  async (entry, input, caller) => {
    // The project is one the person has: read from the catalog, never made here (batch 35 item 1).
    if (input.project_id) {
      await entry.ports.withCatalog({ homeDirectory: entry.home }, catalog => catalog.getProject(input.project_id!));
      if (readStorageSpace(entry.home)?.kind === "team") {
        const { status } = await readCatalogAccess(entry.home);
        if (!status) throw teamPolicyDenied();
        if (status.readOnly) throw teamReadOnlyError();
        if (input.project_id !== PERSONAL_SPACE_PROJECT_ID) {
          const grant = status.projectAccess.find(project => project.projectId === input.project_id && !project.deleted);
          if (!grant || grant.role === "viewer") throw teamPolicyDenied();
        }
      }
      await checkCallerEffect(caller);
    } else assertOnboardingCallerCurrent(caller);
    return presentContextJourney(withContextJourneys(entry.home, store => store.create(input.id ?? "", input.project_id)));
  }),
  stageFile: contextOnboardingDoor.define({ capability_id: "onboarding.context.stage_file", scope: actionScope, effect: "local_write",
    title: "暂存一份原文件", description: "首次引导：把本人选的一份文件按内容摘要存进这一轮的暂存，供选择引用。",
    input_schema: { type: "object", properties: { journey: journeySchema, path: { type: ["string", "null"], maxLength: 4096 } }, required: ["journey", "path"] } },
  async (entry, input, caller) => {
    if (!entry.body) throw new ActionError("actions.input_invalid", "Upload request contains no file", { text_key: "workbench.context-onboarding.error.choose-files" });
    return stageContextFile(entry.home, input.journey, input.path, entry.body, () => assertOnboardingCallerCurrent(caller));
  }),
  select: contextOnboardingDoor.define({ capability_id: "onboarding.context.select", scope: actionScope, effect: "local_write",
    title: "保存整理来源", description: "首次引导：保存这一轮的来源范围与预览。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  (entry, input, caller) => selectAuthorizedContextSources(entry.home, input.journey, { ...input.body }, entry.ports, caller.signal, () => assertOnboardingCallerCurrent(caller), () => checkCallerEffect(caller))),
  start: contextOnboardingDoor.define({ capability_id: "onboarding.context.start", scope: actionScope, effect: "local_write", metered: true,
    title: "开始整理", description: "首次引导：进入读取阶段并在后台整理这一轮的来源。",
    input_schema: { type: "object", properties: { journey: journeySchema }, required: ["journey"] } },
  // The round the start wrote, as it was then: the background job goes on with the same object (and may fail it at once), while the
  // answer is read only after the action returns.
  (entry, input, caller) => { assertOnboardingCallerCurrent(caller); return structuredClone(startContextJourney(entry.home, input.journey, entry.ports)); }),
  say: contextOnboardingDoor.define({ capability_id: "onboarding.context.say", scope: actionScope, effect: "local_write", metered: true,
    title: "跟助理说想怎么摆", description: "整理会话：把本人说的话原样发给这一轮的助理；第一句话开出这一轮的对话。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: { type: "object", properties: { text: { type: "string", minLength: 1 }, request_id: { type: "string", minLength: 1 }, purpose: { type: "boolean" } }, required: ["text", "request_id"] } }, required: ["journey", "body"] } },
  async (entry, input, caller) => sayToArrangement(entry.home, input.journey, input.body, entry.ports, callerGuard(caller))),
  codeFolder: contextOnboardingDoor.define({ capability_id: "onboarding.context.code_folder", scope: actionScope, effect: "local_write",
    title: "选放代码的文件夹", description: "首次引导：打开系统的文件夹窗口，把本人选的文件夹定为放代码的地方。",
    input_schema: { type: "object", properties: { journey: journeySchema }, required: ["journey"] } },
  (entry, input, caller) => chooseCodeFolder(entry.home, input.journey, entry.ports, callerGuard(caller))),
  reopen: contextOnboardingDoor.define({ capability_id: "onboarding.context.reopen", scope: actionScope, effect: "local_write",
    title: "回到选择来源", description: "首次引导：这一轮回到选择阶段。",
    input_schema: { type: "object", properties: { journey: journeySchema }, required: ["journey"] } },
  (entry, input, caller) => { assertOnboardingCallerCurrent(caller); return reopenContextJourney(entry.home, input.journey); }),
  draft: contextOnboardingDoor.define({ capability_id: "onboarding.context.draft", scope: actionScope, effect: "local_write",
    title: "保存整理草稿", description: "首次引导：保存本人改过的摘要标题与正文。", draft: true,
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  async (entry, input, caller) => {
    const round = withContextJourneys(entry.home, store => store.get(input.journey));
    if (round.session_keys) {
      await verifySessionReview(entry.home, round, entry.ports, caller.signal, () => assertOnboardingCallerCurrent(caller));
      await checkCallerEffect(caller);
      if (!sameSessionReview(withContextJourneys(entry.home, store => store.get(input.journey)), round)) {
        throw new ActionError("actions.conflict", "Session review superseded", { text_key: "workbench.sessions.organize-changed" });
      }
    } else assertOnboardingCallerCurrent(caller);
    return updateContextDraft(entry.home, input.journey, { ...input.body });
  }),
  adopt: contextOnboardingDoor.define({ capability_id: "onboarding.context.adopt", scope: actionScope, effect: "local_write",
    title: "采用整理结果", description: "首次引导：固定确认的内容，建项目，把材料和摘要交给保存文档的插件、选中的草稿交给起草它们的插件，并存进成果库。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  (entry, input, caller) => adoptContextJourney(entry.home, input.journey, { ...input.body }, entry.ports, callerGuard(caller))),
  secret: contextOnboardingDoor.define({ capability_id: "onboarding.context.secret", scope: actionScope, effect: "local_write",
    title: "决定疑似密钥材料的发送方式", description: "首次引导：对默认拦截的疑似密钥材料选择只发变量名、原样发送或不发。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: secretDecision }, required: ["journey", "body"] } },
  async (entry, input, caller) => structuredClone(await decideContextSecret(entry.home, input.journey, input.body, entry.ports, callerGuard(caller)))),
};

export const contextOnboardingProvider = () => webEntryProvider("system.onboarding", "首次引导", Object.values(contextOnboardingActions), { owner: "workbench", key: "workbench.provider.onboarding" });
