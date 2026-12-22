import { createHash, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type BoundActionClient, type HostOfferedOriginalFile } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type OwnedPrompt, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { activeLocale, hostLog, pageLocale, runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { ARTIFACTS_PLUGIN_ID } from "@molis-ai/molis-work-module-artifacts";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { ONBOARDING_NOTES, ONBOARDING_PROPOSAL } from "./agent-definitions/system-prompts.js";
import { onboardingTextModel, type OnboardingModelAnswer, type TextModelPort } from "./configured-text-port.js";
import {
  contextFailure, contextOnboardingErrors, diskFull, isStagedDigest, presentContextJourney, readStagedNote, readStagedText,
  removeJourneyStaging, secretDecision, stageContextUpload, stageNote, stagedJourneyIds, timedCall, withContextJourneys,
  type ContextJourney, type ContextReference, type SecretDecision,
} from "./context-onboarding-store.js";
import { codeRoot, contextFilePath, contextSources, sessionReadRefusal, type readContextSource } from "./context-onboarding-sources.js";
import {
  classifyContextModelFailure, commitHeldSecretDecision, computeScopeDelta, deduplicateSelectedReferences,
  mergeSourceIncrementally, prepareHeldSecretDecision, readScopePathTags, stageHeldSecretDecision,
} from "./context-onboarding-documents.js";
import {
  bindSessionSelection, draftFromMaterials, handToTaker, importAdoptedMaterialsAndSummary, keepDrafts, readContextMaterials, verifySessionReview,
  type SessionReadGuard,
} from "./context-onboarding-adopt.js";
import { editSessionReview, hasSessionSelection, selectSessionKeys, SESSION_PROPOSAL_SCHEMA, sessionReview } from "./context-onboarding-session-review.js";
import { assertOnboardingWritable, completeMolisWorkOnboarding, type OnboardingMaterialKind, type OnboardingTaker } from "./onboarding.js";
import { descriptionFromSummary, setProjectDescription } from "./project-arrival.js";
import { runBackgroundWorkIn } from "./product-home.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import type { PeriodicTasks } from "./periodic-tasks.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export interface ContextOnboardingPorts {
  withCatalog: LocalWebCatalogRunner;
  /** The person's actions in the new project; with `original_file`, for one import that comes with a file the Host staged. */
  actions?: (home: string, projectId: string, original_file?: HostOfferedOriginalFile) => Promise<BoundActionClient>;
  model?: (home: string) => Promise<TextModelPort>;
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

// The local Host is the single writer. Persistent checkpoints survive restarts;
// these maps prevent duplicate runs in the current process and cancel superseded organize passes (ONB-45, C8, C11).
const running = new Map<string, Promise<void>>();
const controllers = new Map<string, AbortController>();
const key = (home: string, id: string) => home + ":" + id;
const STALE_EPOCH = Symbol("stale_epoch");

export function readContextJourney(home: string, id: string, expectedProject?: string | null): ContextJourney {
  return presentContextJourney(loadContextJourney(home, id, expectedProject), home);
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
  if (["reading", "adopting"].includes(journey.phase) && !running.has(key(home, id))) {
    journey.phase = "failed";
    journey.failure = { code: "actions.stopped", text_key: "common.error.unavailable" };
    withContextJourneys(home, store => store.save(journey));
  }
  return journey;
}

const IDLE_STAGING_MS = 30 * 24 * 60 * 60_000;
/**
 * What onboarding keeps on disk for rounds that will not use it (user 2026-10-22): the staging of a round left unfinished for 30
 * days (its files can be gigabytes), of a finished round whose cleanup did not go through, and of one whose record is gone. A
 * round's record stays; opened again, it asks for its files to be chosen anew. Rounds running in this process are left alone.
 */
export async function removeIdleJourneyStaging(home: string, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const { id, modified_ms } of await stagedJourneyIds(home)) {
    if (running.has(key(home, id))) continue;
    const journey = withContextJourneys(home, store => { try { return store.find(id); } catch { return undefined; } });
    if (journey === undefined) continue; // not a round's id: not this store's directory to remove
    const idle = now - (journey ? Date.parse(journey.updated_at) : modified_ms) >= IDLE_STAGING_MS;
    if (journey?.phase !== "complete" && !idle) continue;
    await removeJourneyStaging(home, id); removed++;
    if (journey && journey.phase !== "complete") { journey.staging_removed = true; withContextJourneys(home, store => store.save(journey)); }
  }
  return removed;
}
/** The cleanup above, when the Host starts and every six hours. */
export function registerOnboardingStagingCleanup(home: string, periodic: PeriodicTasks): void {
  const run = () => removeIdleJourneyStaging(home);
  periodic.every({ id: "onboarding-staging-cleanup", title: { key: "workbench.periodic-tasks.onboarding-staging-cleanup" }, owner: "onboarding", intervalMs: 6 * 60 * 60_000, run,
    onError: error => hostLog.warn("onboarding", "staging_cleanup_failed", error) });
  void run().catch(error => hostLog.warn("onboarding", "staging_cleanup_failed", error));
}

function keepPreviousSummary(journey: ContextJourney): void {
  if (!journey.summary) return;
  const { title, body, truncated } = journey.summary;
  journey.stale_summary = { title, body, truncated, at: journey.updated_at, model: journey.model };
  journey.summary = null;
}

function selectingJourney(home: string, id: string): ContextJourney {
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase !== "selecting" || journey.adoption) throw contextOnboardingErrors.invalid("Cannot change the selection after processing started", { key: "common.error.invalid" });
  return journey;
}

/** A selection made in the workbench is accepted only with a grant for the exact rows the person saw. */
export async function selectAuthorizedContextSources(home: string, id: string, input: Record<string, unknown>, ports: Pick<ContextOnboardingPorts, "sessions">,
  signal: AbortSignal = new AbortController().signal, assertCurrent?: () => void): Promise<ContextJourney> {
  if (!hasSessionSelection(input)) return selectContextSources(home, id, input);
  const journey = selectingJourney(home, id);
  const selected = selectSessionKeys(journey, input);
  const current = () => { signal.throwIfAborted(); assertCurrent?.(); };
  journey.session_revision = await bindSessionSelection(home, journey, ports, selected, signal, current);
  current();
  const latest = selectingJourney(home, id);
  if (latest.epoch !== journey.epoch || (!latest.session_keys && latest.sources.length)) {
    throw new ActionError("actions.conflict", "Session selection superseded", { text_key: "workbench.sessions.organize-changed" });
  }
  journey.epoch = (journey.epoch ?? 0) + 1;
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)), home);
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
  journey.scope_delta = computeScopeDelta(home, journey);
  if (journey.summary && journey.scope_delta && (journey.scope_delta.added_count > 0 || journey.scope_delta.removed_count > 0)) {
    keepPreviousSummary(journey);
  }
  journey.auto_start = input.auto_start === true;
  journey.previewed = input.previewed === true;
  // Which plugin drafts, when several declare it (contract-design §2.5); kept by its id and checked against the takers when the round runs.
  if (typeof input.drafts_taker === "string" && input.drafts_taker.length <= 200) journey.drafts_taker = input.drafts_taker;
  if (journey.oauth_status === "pending" && !journey.sources.some(s => s.kind === "mail" && s.selected)) {
    journey.oauth_status = "cancelled";
    journey.auto_start = false;
  }
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)), home);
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
  const k = key(home, id);
  const wasRunning = running.has(k);
  if (wasRunning) {
    controllers.get(k)?.abort();
    controllers.delete(k);
    running.delete(k);
  }
  const journey = wasRunning ? withContextJourneys(home, store => store.get(id)) : loadContextJourney(home, id);
  if (journey.staging_removed && journey.phase !== "complete") {
    journey.requires_reselection = true;
    journey.failure = { code: "actions.expired", text_key: "common.error.conflict" };
  }
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.adoption || journey.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  journey.epoch = (journey.epoch ?? 0) + 1;
  commitHeldSecretDecision(journey, sKey, decision, staged);
  const selected = journey.sources.filter(s => s.selected);
  const remainingHeld = selected.some(s => (s.held_secrets?.length ?? 0) > 0 || (s.reading?.held_secrets?.length ?? 0) > 0);
  const hasReadable = selected.some(s => (s.references?.length ?? 0) > 0 || !s.references);
  const reorganize = wasRunning || (input.reorganize !== false && journey.phase !== "selecting" && (
    decision === "strip" || (decision === "exclude" && journey.phase === "failed" && !remainingHeld && hasReadable)
  ));
  if (reorganize && journey.summary) {
    keepPreviousSummary(journey);
    journey.phase = "failed";
  } else if (!reorganize && decision === "exclude" && journey.phase === "failed" && !remainingHeld && !hasReadable) {
    journey.failure = { code: "onboarding.context.invalid", text_key: "common.error.invalid" };
    journey.failure_kind = null;
  }
  withContextJourneys(home, store => store.save(journey));
  return reorganize ? startContextJourney(home, id, ports) : readContextJourney(home, id);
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
 * Returns a round to source selection (`ONB-40`, `ONB-45`, `C8`, `C11`):
 * - Refuses only when adoption is already accepted/saving or the project is complete.
 * - When `organize()` is actively running in `reading`, cancels the active pass and bumps `epoch` so any late response from the
 *   cancelled pass is discarded and never overwrites the new scope.
 */
export function reopenContextJourney(home: string, id: string): ContextJourney {
  const existing = withContextJourneys(home, store => store.get(id));
  if (existing.adoption || existing.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  const k = key(home, id);
  if (running.has(k)) {
    controllers.get(k)?.abort();
    controllers.delete(k);
    running.delete(k);
  }
  const journey = loadContextJourney(home, id);
  if (journey.adoption || journey.phase === "complete") throw contextOnboardingErrors.invalid("Cannot change sources during or after adoption", { key: "common.error.invalid" });
  journey.epoch = (journey.epoch ?? 0) + 1;
  journey.phase = "selecting";
  if (journey.session_keys) {
    // Keep the selection for the picker. Only a fresh, explicit selection can start another read.
    journey.sources = [];
    journey.session_revision = undefined;
    journey.summary = null;
    journey.synthesis = undefined;
    journey.last_read_paths = undefined;
  }
  journey.failure = undefined;
  journey.failure_kind = null;
  journey.auto_start = false;
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)), home);
}

export function startContextJourney(home: string, id: string, ports: ContextOnboardingPorts): ContextJourney {
  const k = key(home, id);
  if (running.has(k)) return readContextJourney(home, id);
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase === "complete" || (journey.phase === "review" && journey.summary)) return presentContextJourney(journey, home);
  if (journey.adoption) throw contextOnboardingErrors.invalid("Project adoption already confirmed", { key: "common.error.invalid" });
  if (!journey.sources.some(s => s.selected)) throw contextOnboardingErrors.invalid("No source selected", { key: "common.error.invalid" });
  const runEpoch = (journey.epoch ?? 0) + 1;
  journey.epoch = runEpoch;
  keepPreviousSummary(journey);
  journey.phase = "reading";
  journey.failure = undefined;
  journey.failure_kind = null;
  journey.late_ignored = null;
  journey.auto_start = false;
  journey.needs_model = false;
  withContextJourneys(home, store => store.save(journey));
  const locale = activeLocale() ?? pageLocale();
  const working = structuredClone(journey);
  const controller = new AbortController();
  controllers.set(k, controller);
  const job = Promise.resolve()
    .then(() => locale
      ? runBackgroundWork(locale, () => organize(home, working, runEpoch, controller.signal, ports))
      : runBackgroundWorkIn(home, () => organize(home, working, runEpoch, controller.signal, ports)))
    .finally(() => {
      if (running.get(k) === job) running.delete(k);
      if (controllers.get(k) === controller) controllers.delete(k);
    });
  running.set(k, job);
  return presentContextJourney(journey, home);
}

export async function waitContextJourney(home: string, id: string): Promise<ContextJourney> {
  await running.get(key(home, id)); return readContextJourney(home, id);
}

async function organize(home: string, journey: ContextJourney, runEpoch: number, signal: AbortSignal, ports: ContextOnboardingPorts): Promise<void> {
  const isCurrent = () => {
    const latest = withContextJourneys(home, store => store.find(journey.id));
    return Boolean(latest && (latest.epoch ?? 0) === runEpoch);
  };
  const assertCurrent = () => { if (!isCurrent()) throw STALE_EPOCH; };
  const save = () => {
    assertCurrent();
    return withContextJourneys(home, store => store.save(journey));
  };
  let reachedModel = false;
  const sessionSource = journey.existing ? journey.sources.find(source => source.selected && source.kind === "sessions") : undefined;
  try {
    const sessionGuard = await readContextMaterials(home, journey, sessionSource, signal, ports, save, assertCurrent);
    const selectedSources = journey.sources.filter(s => s.selected);
    journey.last_read_paths = readScopePathTags(home, selectedSources);
    if (sessionSource && !sessionGuard) {
      for (const ref of sessionSource.references ?? []) ref.used_in_summary = false;
      if (sessionSource.failure) journey.drafts = undefined;
    }
    const unique = deduplicateSelectedReferences(selectedSources.filter(source => source !== sessionSource || sessionGuard));
    save();
    if (!unique.length) {
      // The sessions were the round's material and could not be read (the permit is off, say): the organizing does not run, and says why.
      const refused = selectedSources.find(s => s.kind === "sessions" && s.failure);
      if (refused?.failure && journey.existing) throw new ActionError(refused.failure.code, "Session source refused", refused.failure);
      if (selectedSources.some(s => s.held_secrets?.length)) {
        throw contextOnboardingErrors.invalid("Secret handling choice required", { key: "common.error.invalid" });
      }
      throw contextOnboardingErrors.invalid("No readable source text", { key: "common.error.invalid" });
    }
    const ai = await onboardingTextModel(home, ports.model);
    signal.throwIfAborted();
    journey.model = ai.runtimeLabel ?? null; save();
    if (!ai.completeText) { journey.needs_model = true; throw new ActionError("actions.model_required", "No text model for onboarding", { text_key: "common.error.model-required" }); }
    reachedModel = true;
    // Drafts come from the same materials, beside the overview; a failure there never stops the overview.
    const drafts = journey.session_keys ? undefined : draftFromMaterials(home, journey, unique, signal, ports, chosenTaker(ports, "drafts", journey.drafts_taker), save, STALE_EPOCH, sessionGuard);
    const { answer, truncated } = await summarizeContext(home, unique, ai, journey, signal, save, sessionGuard).finally(() => drafts);
    const review = journey.session_keys ? await sessionReview(home, journey.id, unique, answer, truncated) : undefined;
    await sessionGuard?.check();
    signal.throwIfAborted();
    if (!isCurrent()) throw STALE_EPOCH;
    answer.validateResult();
    // The Host checks the proposal schema. A paid reply outside it stays whole for the person to review (decision 70).
    const proposal = answer.structured as OnboardingProposal | undefined;
    const citedLabels = new Set(review ? review.items!.map(item => item.label) : proposal?.cited);
    for (const source of selectedSources) {
      for (const ref of source.references ?? []) {
        ref.used_in_summary = (source !== sessionSource || Boolean(sessionGuard)) && !ref.duplicate_of && citedLabels.has(ref.label);
      }
    }
    const summary = review ?? { title: proposal?.title ?? "", body: proposal?.body ?? answer.value, truncated };
    journey.summary = { ...summary, references: unique.map(ref => ({ ...ref, used_in_summary: citedLabels.has(ref.label) })) };
    journey.stale_summary = null;
    journey.scope_delta = null;
    journey.failure_kind = null;
    journey.phase = "review";
    journey.failure = undefined;
    save();
  } catch (error) {
    if (error === STALE_EPOCH || !isCurrent()) {
      // Late response from a superseded scope/model pass is discarded and noted without touching the current round (ONB-45, C11).
      if (reachedModel) {
        withContextJourneys(home, store => {
          const cur = store.find(journey.id);
          if (cur && (cur.epoch ?? 0) !== runEpoch && cur.phase !== "complete") {
            cur.late_ignored = { at: new Date().toISOString(), model: journey.model ?? null };
            store.save(cur);
          }
        });
      }
      return;
    }
    if (signal.aborted) return;
    const sessionError = sessionSource && sessionReadRefusal(error, !!journey.session_keys);
    if (sessionError) {
      sessionSource.failure = sessionError;
      journey.drafts = undefined;
    }
    journey.phase = "failed";
    journey.failure_kind = classifyContextModelFailure(error, journey.needs_model === true);
    journey.failure = sessionError ?? contextFailure(error);
    withContextJourneys(home, store => {
      const cur = store.find(journey.id);
      if (cur && (cur.epoch ?? 0) === runEpoch) store.save(journey);
    });
  }
}

interface OnboardingProposal { title: string; body: string; cited: string[] }
const PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    body: { type: "string", minLength: 1 },
    cited: { type: "array", items: { type: "string" } },
  },
  required: ["title", "body", "cited"],
  additionalProperties: false,
} as const;

type Evidence = { body: string; labels: string[]; title?: string; part?: number };
const BATCH_LIMIT = 80_000;
/** A round's notes are about a tenth of its input until measured. */
const NOTE_SHRINK = 0.1;

/** Calls still to come: the rest of this round, the rounds its notes will make (each about `shrink` of the one before), the final one. */
function summaryCallsLeft(total: number, completed: number, shrink: number): number {
  let left = total - completed + 1;
  for (let next = Math.ceil(total * shrink); next > 1; next = Math.ceil(next * shrink)) left += next;
  return left;
}

/** Every material's text, in parts of at most 12,000 characters, read from the journey's staging one material at a time. */
async function* materialEvidence(home: string, id: string, references: ContextReference[]): AsyncGenerator<Evidence> {
  for (const ref of references) {
    const body = await readStagedText(home, id, ref.text);
    let offset = 0, part = 1;
    while (offset < body.length) {
      const end = cutHead(body, Math.min(offset + 12_000, body.length)).length;
      yield { labels: [ref.label], title: ref.title, part: part++, body: body.slice(offset, end) };
      offset = end;
    }
  }
}
async function* noteEvidence(home: string, id: string, notes: { labels: string[]; key: string }[]): AsyncGenerator<Evidence> {
  for (const note of notes) yield { labels: note.labels, body: (await readStagedNote(home, id, note.key))?.body ?? "" };
}
/**
 * Consecutive evidence in batches whose serialized size stays within one model call. A part that is larger on its own (a long title
 * or many labels around its text) is a batch by itself (SUP-11): the person never shortens a title for it.
 */
async function* batchesOf(items: AsyncIterable<Evidence>): AsyncGenerator<Evidence[]> {
  let batch: Evidence[] = [], size = 2;
  for await (const item of items) {
    const length = JSON.stringify(item).length + 1;
    if (batch.length && size + length > BATCH_LIMIT) { yield batch; batch = []; size = 2; }
    batch.push(item); size += length;
  }
  if (batch.length) yield batch;
}

/**
 * The summary, built in rounds of batches however much there is (no limits, 2026-10-22): the texts are read from staging as the
 * batches need them, each batch's note is staged under the batch's digest, and the checkpoint keeps only the round and counts.
 * A round that is one batch is the final proposal. Batches stay within one call's budget, except a single part larger on its own,
 * which goes alone (SUP-11).
 */
async function summarizeContext(
  home: string,
  references: ContextReference[],
  ai: TextModelPort,
  journey: ContextJourney,
  signal: AbortSignal,
  save: () => unknown,
  sessionGuard?: SessionReadGuard,
): Promise<{ answer: OnboardingModelAnswer; truncated: boolean }> {
  const cacheKey = JSON.stringify([journey.model, references.map(r => [r.source_id, r.version, r.label]), ...(sessionGuard ? [sessionGuard.revision] : [])]);
  if (journey.synthesis?.key !== cacheKey || !Array.isArray(journey.synthesis.notes)) journey.synthesis = { key: cacheKey, stage: 1, completed: 0, total: 0, notes: [], batches: { done: 0, all: 0 }, timing: { ms: 0, calls: 0 } };
  const checkpoint = journey.synthesis;
  // Every call of the summary, done and to come: the rounds before this one, this one, and the estimated rest. Counted again on
  // every pass (notes staged by an earlier pass count as done without a call), so a restart never counts a batch twice.
  let before = 0, shrink = NOTE_SHRINK, notesTruncated = false;
  const count = () => { checkpoint.batches = { done: before + checkpoint.completed, all: before + checkpoint.completed + summaryCallsLeft(checkpoint.total, checkpoint.completed, shrink) }; };
  // Registered instructions (editable in “Prompt 与 Character”), then this batch's materials, fenced under the fixed notice (S-13).
  const wrap = ({ prompt_id }: OwnedPrompt, data: unknown): PromptCall => ({ prompt_id, data: fencedMaterials(data, "MATERIALS_" + randomUUID()) });
  // Only the round's own cancellation travels as the signal. The text model's clock (`onboardingTextModel`) ends only the wait for an
  // answer; an answer that came back is kept however late (decision 70).
  const complete = async (instruction: OwnedPrompt, data: unknown, structured?: PrologueStructuredRequest) => {
    await sessionGuard?.check();
    return ai.completeText!(wrap(instruction, data), { signal, ...(structured ? { structured } : {}), ...(sessionGuard ? { beforeDispatch: sessionGuard.check } : {}) });
  };
  let evidence = () => materialEvidence(home, journey.id, references), stage = 1;
  for (;;) {
    signal.throwIfAborted();
    let total = 0;
    for await (const _ of batchesOf(evidence())) total++;
    if (total <= 1) break;
    checkpoint.stage = stage++; checkpoint.completed = 0; checkpoint.total = total; count(); save();
    const notes: { labels: string[]; key: string; shrank: boolean }[] = [];
    let inSize = 0, outSize = 0;
    for await (const batch of batchesOf(evidence())) {
      signal.throwIfAborted();
      const bKey = createHash("sha256").update(cacheKey + JSON.stringify(batch)).digest("hex");
      const labels = [...new Set(batch.flatMap(item => item.labels))];
      // A note asked for again (`redo`) is used only once it is written anew; until then the earlier one stays staged.
      let note = checkpoint.redo?.includes(bKey) ? null : await readStagedNote(home, journey.id, bKey);
      if (note === null) {
        const answer = await timedCall(checkpoint.timing, () => complete(ONBOARDING_NOTES, batch));
        signal.throwIfAborted();
        // The note is kept as the model wrote it, whatever its shape (decision 70): the final proposal reads it as material.
        note = { body: answer.value, truncated: answer.kept === "truncated" };
        await stageNote(home, journey.id, bKey, note, async () => {
          await sessionGuard?.check();
          signal.throwIfAborted();
          answer.validateResult();
        });
        signal.throwIfAborted();
        if (!checkpoint.notes.includes(bKey)) checkpoint.notes.push(bKey);
        if (checkpoint.redo) checkpoint.redo = checkpoint.redo.filter(k => k !== bKey);
      }
      notesTruncated ||= note.truncated;
      const batchIn = JSON.stringify(batch).length, noteOut = JSON.stringify({ labels, body: note.body }).length;
      notes.push({ labels, key: bKey, shrank: noteOut < batchIn }); inSize += batchIn; outSize += noteOut;
      checkpoint.completed++; shrink = Math.min(0.5, Math.max(0.02, outSize / inSize)); count(); save();
    }
    before += total;
    if (outSize >= inSize) {
      // The round did not get shorter, so another one would not end. Every note stays staged as the model wrote it (decision 70: paid
      // for); a retry, the person's choice, asks again only for the batches whose notes were no shorter than what they read.
      checkpoint.redo = notes.filter(note => !note.shrank).map(note => note.key); checkpoint.completed = 0; save();
      throw contextOnboardingErrors.notes_not_shorter("Summary notes did not shrink", { key: "common.error.upstream" });
    }
    evidence = () => noteEvidence(home, journey.id, notes);
  }
  const final: Evidence[] = [];
  for await (const item of evidence()) final.push(item);
  signal.throwIfAborted();
  checkpoint.stage = stage; checkpoint.completed = 0; checkpoint.total = 1; checkpoint.batches = { done: before, all: before + 1 }; save();
  const schema = journey.session_keys ? SESSION_PROPOSAL_SCHEMA : PROPOSAL_SCHEMA;
  const result = await timedCall(checkpoint.timing, () => complete(ONBOARDING_PROPOSAL, final, { name: "onboarding_proposal", schema }));
  signal.throwIfAborted();
  await sessionGuard?.check();
  checkpoint.completed = 1; checkpoint.batches = { done: before + 1, all: before + 1 }; save();
  return { answer: result, truncated: notesTruncated || result.kept === "truncated" };
}

/**
 * The taker of `kind` this round uses (contract-design §2.5): the only one, or the one the person chose among several. Undefined when
 * there is none, or several and no choice.
 */
export function chosenTaker<K extends OnboardingMaterialKind>(ports: Pick<ContextOnboardingPorts, "takers">, kind: K, chosen: string | undefined): OnboardingTaker<K> | undefined {
  const takers = ports.takers?.(kind) ?? [];
  return takers.length === 1 ? takers[0] : takers.find(one => one.plugin_id === chosen);
}

export async function adoptContextJourney(home: string, id: string, input: Record<string, unknown>, ports: ContextOnboardingPorts): Promise<ContextJourney> {
  if (running.has(key(home, id))) { await running.get(key(home, id)); return readContextJourney(home, id); }
  const journey = loadContextJourney(home, id);
  if (journey.requires_reselection) throw contextOnboardingErrors.invalid("Staged files expired", { key: "common.error.invalid" });
  if (journey.phase === "complete") return presentContextJourney(journey, home);
  if (!journey.adoption && input.blank !== true && !(journey.phase === "review" && journey.summary)
    && !(input.materials_only === true && journey.phase === "failed" && journey.sources.some(s => s.selected && s.references?.length))) throw contextOnboardingErrors.invalid("Onboarding round is not ready for adoption", { key: "common.error.invalid" });
  if (journey.session_keys && !journey.adoption) {
    editSessionReview(journey, input, true);
    input = { title: journey.summary!.title, body: journey.summary!.body, documents_taker: journey.documents_taker };
  }
  const title = journey.adoption?.title ?? (typeof input.title === "string" ? input.title.trim() : "");
  const body = journey.adoption?.body ?? (input.blank === true ? "" : typeof input.body === "string" ? input.body.trim() : journey.summary?.body ?? "");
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
  if (!documents) throw contextOnboardingErrors.invalid((ports.takers?.("documents").length ?? 0) > 1 ? "Document plugin selection required" : "No document plugin available", { key: "common.error.invalid" });
  // Only drafts this round made can be kept, however many batches there were.
  const kept = Array.isArray(input.keep) ? input.keep.filter((value): value is string => typeof value === "string") : [];
  const drafted = new Set(journey.drafts?.batches.flatMap(batch => batch.snapshot?.candidates.map(candidate => candidate.candidate_id) ?? []) ?? []);
  const keep = [...new Set(kept.filter(value => drafted.has(value)))];
  // The folder goes to a plugin the person picked among those that declare they take one; the folder is their own chosen folder as this
  // round read it, never a path from the request (ONB-44, batch12-design §7.3).
  const wanted = typeof input.take === "string" && input.blank !== true ? input.take : null;
  const taker = wanted ? ports.takers?.("code_root").find(one => one.plugin_id === wanted) : undefined, root = wanted ? codeRoot(journey) : null;
  if (wanted && !journey.adoption && !(taker && root)) throw contextOnboardingErrors.invalid("Folder does not qualify for handoff", { key: "common.error.invalid" });
  journey.adoption ??= { title, body, blank: input.blank === true, keep, ...(taker && root ? { take: { plugin_id: taker.plugin_id, surface: taker.surface, code_root: root } } : {}) };
  journey.adoption.documents ??= documents;
  journey.phase = "adopting"; journey.failure = undefined;
  withContextJourneys(home, store => store.save(journey));
  // The person brings their own materials in (design §3「用户导入」): everything this adoption records, the actions it calls included, is an
  // import, kept apart from work done in the project later. The scope ends with the adoption.
  const job = withObservationSource("imported", () => Promise.resolve().then(async () => {
    try {
      const guard = journey.session_keys ? await verifySessionReview(home, journey, ports) : undefined;
      // A round for an existing project makes no project and leaves its folders and description as they are; the summary still goes to
      // the documents taker this round uses, as a new project's does, so it is added when the project does not have it (adding it twice
      // changes nothing).
      if (journey.existing) await ports.withCatalog({ homeDirectory: home }, catalog => {
        catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id: journey.adoption!.documents!.plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
      });
      else await ports.withCatalog({ homeDirectory: home }, async catalog => {
        await catalog.createProject({ display_name: journey.adoption!.title, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: journey.project_id });
        catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id: journey.adoption!.documents!.plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
        // The drafts the person kept go to the plugin that drafted them, in the new project.
        const drafter = journey.drafts?.plugin_id;
        if (journey.adoption!.keep?.length && drafter) catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id: drafter, actor_id: LOCAL_PERSON_ACTOR_ID });
        // Artifact imports use the platform service in every project.
        const take = journey.adoption!.take;
        if (take) {
          catalog.addProjectPlugin({ project_id: journey.project_id, plugin_id: take.plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID });
          // The person's code folder becomes the project's default directory: their choice, kept by Projects and written here, not by the
          // plugin (and, with it, the project is trusted: batch12-design §3, user 2026-11-13). Once: a retry does not undo a default the person changed since.
          if (!take.default_set) {
            await catalog.commit(() => catalog.changeDirectories({ project_id: journey.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
              change: { kind: "set_default", target: { workspace_path: take.code_root } }, expected_revision: catalog.projectDirectories(journey.project_id).revision }));
            take.default_set = true; withContextJourneys(home, store => store.save(journey));
          }
        }
      });
      // The chooser introduces the new project in the words the person accepted (a blank start has none). Safe to repeat.
      if (!journey.adoption!.blank && !journey.existing) setProjectDescription(home, journey.project_id, descriptionFromSummary(journey.adoption!.body));
      if (!ports.actions) throw new ActionError("actions.service_unavailable", "Adoption requires the action service", { text_key: "common.error.unavailable" });
      const client = await ports.actions(home, journey.project_id);
      const adoption = journey.adoption!, drafter = adoption.keep?.length && !journey.existing ? journey.drafts?.plugin_id : undefined;
      const actions = Object.assign(client, { forOriginal: (path: string) => ports.actions!(home, journey.project_id, { path, install_id: ARTIFACTS_PLUGIN_ID }) });
      const documentsTaker = ports.takers?.("documents").find(one => one.plugin_id === journey.adoption!.documents!.plugin_id);
      if (!documentsTaker || !ports.take) throw new ActionError("actions.plugin_unavailable", "Document plugin unavailable during adoption", { text_key: "common.error.unavailable", recovery: "retry_save" });
      // The person's press is recorded as their agreement only once every check above passed, so a round that stops here leaves no allow.
      await guard?.check();
      await ports.consent?.(home, journey.project_id, [adoption.documents!.plugin_id, ...(drafter ? [drafter] : []),
        ...(adoption.take && !journey.existing ? [adoption.take.plugin_id] : [])]);
      const keeper = await ports.take(home, journey.project_id, documentsTaker.take);
      const handed = await importAdoptedMaterialsAndSummary({ home, id, journey, actions, documents: { client: keeper, action: documentsTaker.take }, beforeEffect: guard?.check });
      if (journey.session_keys) {
        const refs = journey.summary!.references;
        journey.session_keys = refs.map(ref => ref.session_key!);
        journey.sources = [{ kind: "sessions", selected: true, references: refs }];
        journey.last_read_paths = undefined;
        journey.synthesis = undefined;
        journey.session_revision = undefined;
      } else {
        await keepDrafts(home, journey, ports);
        await handToTaker(home, journey, handed, ports);
      }
      if (!journey.existing) completeMolisWorkOnboarding(home, journey.project_id);
      journey.phase = "complete"; journey.failure = undefined;
      withContextJourneys(home, store => store.save(journey));
      // The project now holds the materials; what the round staged goes. The project is made either way: a staging that cannot be
      // removed now is only space, and must not turn a finished project back into a failure.
      await removeJourneyStaging(home, id).catch(error => hostLog.warn("onboarding", "staging_not_removed", error));
    } catch (error) {
      journey.phase = "failed";
      journey.failure = diskFull(error) ? { code: "onboarding.context.disk_full", text_key: "common.error.unavailable" }
        : (journey.session_keys ? sessionReadRefusal(error, true) : undefined) ?? contextFailure(error);
      withContextJourneys(home, store => store.save(journey));
    }
  })).finally(() => running.delete(key(home, id)));
  running.set(key(home, id), job); await job;
  return readContextJourney(home, id);
}

export function updateContextDraft(home: string, id: string, input: Record<string, unknown>): ContextJourney {
  const journey = loadContextJourney(home, id);
  if (journey.phase !== "review" || !journey.summary || journey.adoption) throw contextOnboardingErrors.invalid("Summary is not editable", { key: "common.error.invalid" });
  if (typeof input.title !== "string" || typeof input.body !== "string") throw contextOnboardingErrors.invalid("Invalid summary fields", { key: "common.error.invalid" });
  if (journey.session_keys) editSessionReview(journey, input, false);
  else { journey.summary.title = input.title; journey.summary.body = input.body; }
  return presentContextJourney(withContextJourneys(home, store => store.save(journey)), home);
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

/** The call a handler runs for is still the one it began with; asked after a wait, right before a write. */
const assertCallerCurrent = (caller: ActionExecutionContext) => {
  if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Onboarding request cancelled", { text_key: "common.error.cancelled" });
  requireSynchronous(caller.assert_authority_current?.());
};

export const contextOnboardingActions = {
  create: contextOnboardingDoor.define({ capability_id: "onboarding.context.create", scope: actionScope, effect: "local_write",
    title: "开始一轮整理", description: "首次引导：建一轮整理旅程，之后选来源；带上已有项目时，这一轮给那个项目补材料（如外部会话）。",
    input_schema: { type: "object", properties: { id: { type: "string", maxLength: 200 }, project_id: { type: "string", minLength: 1, maxLength: 200 } } } },
  async (entry, input, caller) => {
    // The project is one the person has: read from the catalog, never made here (batch 35 item 1).
    if (input.project_id) await entry.ports.withCatalog({ homeDirectory: entry.home }, catalog => catalog.getProject(input.project_id!));
    assertCallerCurrent(caller);
    return presentContextJourney(withContextJourneys(entry.home, store => store.create(input.id ?? "", input.project_id)), entry.home);
  }),
  stageFile: contextOnboardingDoor.define({ capability_id: "onboarding.context.stage_file", scope: actionScope, effect: "local_write",
    title: "暂存一份原文件", description: "首次引导：把本人选的一份文件按内容摘要存进这一轮的暂存，供选择引用。",
    input_schema: { type: "object", properties: { journey: journeySchema, path: { type: ["string", "null"], maxLength: 4096 } }, required: ["journey", "path"] } },
  async (entry, input, caller) => {
    if (!entry.body) throw new ActionError("actions.input_invalid", "Upload request contains no file", { text_key: "workbench.context-onboarding.error.choose-files" });
    return stageContextFile(entry.home, input.journey, input.path, entry.body, () => assertCallerCurrent(caller));
  }),
  select: contextOnboardingDoor.define({ capability_id: "onboarding.context.select", scope: actionScope, effect: "local_write",
    title: "保存整理来源", description: "首次引导：保存这一轮的来源范围与预览。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  (entry, input, caller) => selectAuthorizedContextSources(entry.home, input.journey, { ...input.body }, entry.ports, caller.signal, () => assertCallerCurrent(caller))),
  start: contextOnboardingDoor.define({ capability_id: "onboarding.context.start", scope: actionScope, effect: "local_write", metered: true,
    title: "开始整理", description: "首次引导：进入读取阶段并在后台整理这一轮的来源。",
    input_schema: { type: "object", properties: { journey: journeySchema }, required: ["journey"] } },
  // The round the start wrote, as it was then: the background job goes on with the same object (and may fail it at once), while the
  // answer is read only after the action returns.
  (entry, input) => structuredClone(startContextJourney(entry.home, input.journey, entry.ports))),
  reopen: contextOnboardingDoor.define({ capability_id: "onboarding.context.reopen", scope: actionScope, effect: "local_write",
    title: "回到选择来源", description: "首次引导：这一轮回到选择阶段。",
    input_schema: { type: "object", properties: { journey: journeySchema }, required: ["journey"] } },
  (entry, input) => reopenContextJourney(entry.home, input.journey)),
  draft: contextOnboardingDoor.define({ capability_id: "onboarding.context.draft", scope: actionScope, effect: "local_write",
    title: "保存整理草稿", description: "首次引导：保存本人改过的摘要标题与正文。", draft: true,
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  async (entry, input, caller) => {
    const round = withContextJourneys(entry.home, store => store.get(input.journey));
    if (round.session_keys) {
      await verifySessionReview(entry.home, round, entry.ports, caller.signal, () => assertCallerCurrent(caller));
      assertCallerCurrent(caller);
      if (withContextJourneys(entry.home, store => store.get(input.journey)).epoch !== round.epoch) {
        throw new ActionError("actions.conflict", "Session review superseded", { text_key: "workbench.sessions.organize-changed" });
      }
    }
    return updateContextDraft(entry.home, input.journey, { ...input.body });
  }),
  adopt: contextOnboardingDoor.define({ capability_id: "onboarding.context.adopt", scope: actionScope, effect: "local_write",
    title: "采用整理结果", description: "首次引导：固定确认的内容，建项目，把材料和摘要交给保存文档的插件、选中的草稿交给起草它们的插件，并存进成果库。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: bodySchema }, required: ["journey", "body"] } },
  (entry, input) => adoptContextJourney(entry.home, input.journey, { ...input.body }, entry.ports)),
  secret: contextOnboardingDoor.define({ capability_id: "onboarding.context.secret", scope: actionScope, effect: "local_write",
    title: "决定疑似密钥材料的发送方式", description: "首次引导：对默认拦截的疑似密钥材料选择只发变量名、原样发送或不发。",
    input_schema: { type: "object", properties: { journey: journeySchema, body: secretDecision }, required: ["journey", "body"] } },
  async (entry, input, caller) => structuredClone(await decideContextSecret(entry.home, input.journey, input.body, entry.ports, {
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => assertCallerCurrent(caller),
  }))),
};

export const contextOnboardingProvider = () => webEntryProvider("system.onboarding", "首次引导", Object.values(contextOnboardingActions), { owner: "workbench", key: "workbench.provider.onboarding" });
