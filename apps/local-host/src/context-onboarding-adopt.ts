import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { textArgs, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { ActionError, objectLink, PERSONAL_SPACE_PROJECT_ID, type ActionClientControl, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { EXTERNAL_SESSION_LIST_MAX, sessionsActions, sessionsErrors, type ExternalSessionHistoryAuthorizeInput } from "@molis-ai/molis-work-contracts/services/sessions";
import { ONBOARDING_DRAFT_PART_CHARS, type OnboardingDocumentsInput, type OnboardingDraftBatch, type OnboardingTakeResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import {
  contextFailure, contextOnboardingErrors, diskFull, hasStagedText, partTitle, readStagedText, stageContextText, stageContextUpload, stagedFilePath, stagedFileSize, textParts, timedCall, withContextJourneys,
  type ContextJourney, type ContextReference, type ContextSource, type ImportFile,
} from "./context-onboarding-store.js";
import { deduplicateSelectedReferences, prepareContextDocument } from "./context-onboarding-documents.js";
import { readContextSource, readOnboardingSessions, sessionReadRefusal } from "./context-onboarding-sources.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import type { ContextOnboardingPorts } from "./context-onboarding-service.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { OnboardingMaterialKind, OnboardingTaker } from "./onboarding.js";

export type SessionReadGuard = { revision: string; check: () => Promise<void> };

/** Caller authority forwarded through onboarding writes (`C-09`): checked after every wait and right before each effect. */
export interface OnboardingCallerGuard {
  readonly signal?: AbortSignal;
  readonly beforeEffect: () => Promise<void>;
  readonly assertCurrent: () => void;
}

export function guardControl(guard?: OnboardingCallerGuard): { beforeWrite: () => Promise<void>; control: ActionClientControl | undefined } {
  const beforeWrite = async () => { guard?.assertCurrent(); await guard?.beforeEffect(); guard?.assertCurrent(); };
  const control: ActionClientControl | undefined = guard
    ? { ...(guard.signal ? { signal: guard.signal } : {}), beforeEffect: beforeWrite, assert_authority_current: () => guard.assertCurrent() }
    : undefined;
  return { beforeWrite, control };
}

/**
 * A folder brought to a round whose project is not made yet counts as the person letting their personal space read it (user 2026-12-21):
 * it stays until they take it back, and goes with the round into the project it makes (`passFolders`). `folders` are the ones this round
 * linked, so a folder that was already there is neither taken away nor passed on. A folder that cannot be linked still says why as a source.
 */
export async function linkChosenFolders(home: string, journey: ContextJourney, ports: Pick<ContextOnboardingPorts, "folders">, guard?: OnboardingCallerGuard): Promise<void> {
  const wanted = new Set(await Promise.all(journey.sources.flatMap(source => source.selected && source.path ? [realpath(source.path).catch(() => source.path!)] : [])));
  guard?.assertCurrent();
  if (journey.existing || !ports.folders || (!wanted.size && !journey.folders?.length)) return;
  const { beforeWrite, control } = guardControl(guard);
  const client = await ports.folders(home, PERSONAL_SPACE_PROJECT_ID), mine = new Set(journey.folders);
  guard?.assertCurrent();
  const present = new Map((await client.invoke(projectDirectoryActions.get, {}, control)).directories.map(folder => [folder.canonical_path, folder.workspace_id]));
  guard?.assertCurrent();
  for (const path of mine) if (!wanted.has(path)) {
    const workspace_id = present.get(path);
    if (workspace_id) { await beforeWrite(); await client.invoke(projectDirectoryActions.remove, { workspace_id }, control); }
    mine.delete(path);
  }
  for (const path of wanted) if (!present.has(path)) {
    await beforeWrite();
    try { await client.invoke(projectDirectoryActions.add, { workspace_path: path, access: "read" }, control); mine.add(path); }
    catch (error) { guard?.assertCurrent(); hostLog.warn("onboarding", "folder_not_linked", error); }
  }
  guard?.assertCurrent();
  withContextJourneys(home, store => { const now = store.get(journey.id); now.folders = mine.size ? [...mine] : undefined; store.save(now); });
}

/** The folders this round linked to the personal space go to the project it made, still read-only unless the project already has them. */
export async function passFolders(home: string, journey: ContextJourney, ports: Pick<ContextOnboardingPorts, "folders">, guard?: OnboardingCallerGuard): Promise<void> {
  if (!journey.folders?.length || !ports.folders || journey.project_id === PERSONAL_SPACE_PROJECT_ID) return;
  const { beforeWrite, control } = guardControl(guard);
  guard?.assertCurrent();
  const from = await ports.folders(home, PERSONAL_SPACE_PROJECT_ID), to = await ports.folders(home, journey.project_id);
  guard?.assertCurrent();
  const listed = async (client: BoundActionClient) => new Map((await client.invoke(projectDirectoryActions.get, {}, control)).directories.map(folder => [folder.canonical_path, folder.workspace_id]));
  const [here, there] = [await listed(from), await listed(to)];
  guard?.assertCurrent();
  for (const path of journey.folders) {
    // One that is gone from the disk has nothing to pass on: what was read of it is kept with the round already.
    if (!there.has(path)) {
      await beforeWrite();
      await to.invoke(projectDirectoryActions.add, { workspace_path: path, access: "read" }, control)
        .catch(error => { guard?.assertCurrent(); if (!(error instanceof ActionError && error.code === "projects.directory_missing")) throw error; });
    }
    const workspace_id = here.get(path);
    if (workspace_id) { await beforeWrite(); await from.invoke(projectDirectoryActions.remove, { workspace_id }, control); }
  }
  guard?.assertCurrent();
  journey.folders = undefined;
  withContextJourneys(home, store => store.save(journey));
}

/** The code folder, where this round itself had only opened it to be read, is worked in from here: the plan said it becomes the space's default one. */
export async function openCodeFolder(home: string, journey: ContextJourney, projectId: string, root: string, ports: Pick<ContextOnboardingPorts, "folders">, guard?: OnboardingCallerGuard, beforeMutation?: () => void): Promise<void> {
  const path = await realpath(root).catch(() => null);
  guard?.assertCurrent();
  if (!path || !journey.folders?.includes(path) || !ports.folders || projectId !== PERSONAL_SPACE_PROJECT_ID) return;
  const { beforeWrite, control } = guardControl(guard);
  const client = await ports.folders(home, projectId);
  guard?.assertCurrent();
  const read = (await client.invoke(projectDirectoryActions.get, {}, control)).directories.find(folder => folder.canonical_path === path && folder.access === "read");
  if (read) {
    await beforeWrite();
    beforeMutation?.();
    await client.invoke(projectDirectoryActions.setAccess, { workspace_id: read.workspace_id, access: "read_write" }, control);
  }
}

function sessionClient(home: string, journey: ContextJourney, ports: Pick<ContextOnboardingPorts, "sessions">, signal: AbortSignal) {
  if (!ports.sessions) throw new ActionError("actions.service_unavailable", "External session reader unavailable", { text_key: "workbench.context-onboarding.error.session-access" });
  return ports.sessions(home, journey.project_id, signal);
}

/** Each authorization covers one page of keys. Bind the grant, scope and filing decisions from before the first read through adoption. */
async function authorizeSessions(client: BoundActionClient, keys: string[], current: () => void,
  { scope, expected, selected }: { scope?: string; expected?: string; selected?: ExternalSessionHistoryAuthorizeInput["expected"] } = {}): Promise<SessionReadGuard> {
  const changed = () => sessionsErrors.scope_changed("External session read scope changed", { key: "workbench.sessions.organize-changed" });
  const authorize = async () => {
    const revisions: string[] = [];
    for (let start = 0; start < keys.length; start += EXTERNAL_SESSION_LIST_MAX) {
      current();
      const end = start + EXTERNAL_SESSION_LIST_MAX;
      const result = await client.invoke(sessionsActions.historyAuthorize, { session_keys: keys.slice(start, end),
        ...(selected && { expected: { ...selected, attribution_revisions: selected.attribution_revisions.slice(start, end) } }) });
      current();
      scope ??= result.scope_revision;
      if (result.scope_revision !== scope) throw changed();
      revisions.push(result.revision);
    }
    return JSON.stringify([scope, ...revisions]);
  };
  const revision = await authorize();
  if (expected !== undefined && revision !== expected) throw changed();
  return { revision, check: async () => { if (await authorize() !== revision) throw changed(); } };
}

/** Bind the version shown in the picker before accepting the selection. No session history is read at this step. */
export async function bindSessionSelection(home: string, journey: ContextJourney, ports: Pick<ContextOnboardingPorts, "sessions">,
  selected: NonNullable<ExternalSessionHistoryAuthorizeInput["expected"]>, signal: AbortSignal, current: () => void): Promise<string> {
  const client = await sessionClient(home, journey, ports, signal);
  return (await authorizeSessions(client, journey.session_keys!, current, { selected })).revision;
}

/** Reopen the original permit with a fresh project AI client. A new grant never makes an old review current. */
export async function verifySessionReview(home: string, journey: ContextJourney, ports: Pick<ContextOnboardingPorts, "sessions">,
  signal: AbortSignal = new AbortController().signal, assertCurrent?: () => void): Promise<SessionReadGuard> {
  if (!journey.session_keys?.length || !journey.session_revision) throw sessionsErrors.scope_changed("No authorized review", { key: "workbench.sessions.organize-changed" });
  return authorizeSessions(await sessionClient(home, journey, ports, signal), journey.session_keys, () => {
    assertCurrent?.();
    signal.throwIfAborted();
  }, { expected: journey.session_revision });
}

async function finalizeSessionGuard(
  journey: ContextJourney,
  sessionSource: ContextSource | undefined,
  selectionGuard: SessionReadGuard | undefined,
  clientForRead: () => Promise<BoundActionClient>,
  readScope: string | undefined,
  signal: AbortSignal,
  assertCurrent: () => void,
  beforePublish: () => void,
): Promise<SessionReadGuard | undefined> {
  if (selectionGuard && sessionSource && journey.session_keys) {
    if (sessionSource.held_secrets?.length) sessionSource.failure = { code: "onboarding.context.invalid", text_key: "workbench.sessions.organize-secret" };
    sessionSource.failure ??= sessionSource.issues?.[0]?.failure;
    if (sessionSource.references?.length !== journey.session_keys.length || sessionSource.references.some((ref, i) => !ref.session_positions || ref.session_key !== journey.session_keys![i])) {
      sessionSource.failure ??= { code: "actions.source_unavailable", text_key: "workbench.sessions.organize-partial" };
    }
    if (sessionSource.failure) {
      sessionSource.sessions_interrupted = true;
      return undefined;
    }
    return selectionGuard;
  }
  if (!sessionSource?.references?.length || sessionSource.sessions_interrupted || (readScope && sessionSource.failure)) return undefined;
  try {
    const client = await clientForRead();
    const keys = [...new Set(sessionSource.references.map(ref => {
      if (!ref.session_key) throw sessionsErrors.scope_changed("Missing session origin for material", { key: "common.error.forbidden" });
      return ref.session_key;
    }))];
    const guard = await authorizeSessions(client, keys, beforePublish, { scope: readScope });
    sessionSource.failure = undefined;
    return guard;
  } catch (error) {
    signal.throwIfAborted();
    assertCurrent();
    sessionSource.failure = sessionReadRefusal(error) ?? contextFailure(error);
    return undefined;
  }
}

/** Stage permitted originals for the person and give the organizer a fence for any sessions it will actually use. */
export async function readContextMaterials(home: string, journey: ContextJourney, sessionSource: ContextSource | undefined, signal: AbortSignal,
  ports: Pick<ContextOnboardingPorts, "sessions" | "readSource">, save: () => void, assertCurrent: () => void): Promise<SessionReadGuard | undefined> {
  let boundSessions: Promise<BoundActionClient> | undefined;
  const clientForRead = () => boundSessions ??= sessionClient(home, journey, ports, signal);
  let readScope: string | undefined;
  const beforePublish = () => { signal.throwIfAborted(); assertCurrent(); };
  let selectionGuard: SessionReadGuard | undefined;
  if (journey.session_keys) {
    if (!journey.session_revision) throw sessionsErrors.scope_changed("Session selection was not authorized", { key: "workbench.sessions.organize-changed" });
    selectionGuard = await authorizeSessions(await clientForRead(), journey.session_keys, beforePublish, { expected: journey.session_revision });
  }
  const readSessionsSource = async () => {
    const client = await clientForRead();
    if (!selectionGuard) readScope = (await client.invoke(sessionsActions.historyAuthorize, { session_keys: [] })).scope_revision;
    const read = await readOnboardingSessions(client, signal, async bytes => (await stageContextUpload(home, journey.id, bytes, beforePublish)).sha256,
      journey.session_keys && selectionGuard ? { keys: journey.session_keys, project_id: journey.project_id, beforeNextPage: selectionGuard.check,
        stagePositions: positions => stageContextText(home, journey.id, JSON.stringify(positions), beforePublish) } : undefined);
    if ("refused" in read) throw new ActionError(read.refused.code, "Session read refused", read.refused);
    return read;
  };
  // Bytes, not files, say how far reading has come (2026-10-22): one large file can be most of the wait. Staged files are counted
  // from the disk before reading starts, what the Host reads itself (mail, pasted text) as it is read; every pass counts again,
  // so a restart never counts a file twice.
  const stagedSize = (file: ImportFile) => file.staged ? stagedFileSize(home, journey.id, file.staged) : Promise.resolve(0);
  const bytes = journey.reading_bytes = { done: 0, total: 0 };
  for (const source of journey.sources.filter(s => s.selected)) {
    if (source.references) { const read = source.references.reduce((sum, ref) => sum + ref.original.size_bytes, 0); bytes.done += read; bytes.total += read; }
    else for (const file of source.files ?? []) bytes.total += await stagedSize(file);
  }
  save();
  // Reading is a queue: one file at a time, each saved as it is read, so a restart resumes after the last one (no limits, 2026-10-22).
  for (const source of journey.sources.filter(s => s.selected)) {
    signal.throwIfAborted();
    if (source.references && !source.sessions_interrupted) continue;
    // A new project has no sessions filed to it and no permit yet: the person chose them for the step after the project is made.
    if (source.kind === "sessions" && !journey.existing) continue;
    source.failure = undefined; save();
    try {
      const sessions = source === sessionSource ? await readSessionsSource() : null;
      source.failure = sessions?.notice;
      const titles: Record<string, string> = sessions?.titles ?? {};
      const input = sessions ?? await (ports.readSource ?? readContextSource)(home, source, signal);
      const current = "current" in input ? input.current : undefined;
      signal.throwIfAborted();
      current?.();
      // Session order can change between runs, even with the same count. Resume those by key and staged digest below.
      const reusedByPath = new Map((source.reused_references ?? []).map(r => [r.path, r]));
      if (sessions) {
        for (const ref of source.references ?? []) reusedByPath.set(ref.path, ref);
        for (const ref of source.reading?.references ?? []) reusedByPath.set(ref.path, ref);
      }
      // Only a frozen upload has stable ordering and identities. Live readers may return
      // a different set of messages or files with exactly the same count on retry.
      const reading = !sessions && source.files?.length && source.reading?.total === input.files.length
        ? source.reading
        : { done: 0, total: input.files.length, references: [], issues: [], held_secrets: [] };
      const counted = Boolean(source.files?.length);
      const sizeOf = async (file: ImportFile) => { if (counted) return stagedSize(file); const size = file.bytes?.length ?? await stagedSize(file); bytes.total += size; return size; };
      for (const file of input.files.slice(0, reading.done)) bytes.done += await sizeOf(file);
      current?.();
      source.reading = reading; save();
      // The checkpoint is written every 100 files or every second, whichever comes first: the row holds every reference so far, so a
      // write per file would cost the square of the file count. A restart reads those few files again, which staging makes cheap.
      let saved = Date.now();
      for (const file of input.files.slice(reading.done)) {
        signal.throwIfAborted();
        const prevRef = !file.bytes && !file.failure && !file.reason ? reusedByPath.get(file.path) : undefined;
        const canReuse = prevRef
          && (!file.staged || prevRef.original.sha256 === file.staged)
          && await hasStagedText(home, journey.id, prevRef.text);
        if (canReuse && prevRef) {
          if (file.session_positions) prevRef.session_positions = file.session_positions;
          reading.references.push(prevRef);
        } else {
          current?.();
          const read = await prepareContextDocument(home, journey.id, source.kind, file, signal, journey.secret_decisions, beforePublish);
          if ("reference" in read) {
            if (sessions) read.reference.title = titles[file.path] ?? read.reference.title;
            if (file.session_positions) read.reference.session_positions = file.session_positions;
            reading.references.push(read.reference);
          } else if ("secret_hold" in read) (reading.held_secrets ??= []).push(read.secret_hold);
          else if ("issue" in read) reading.issues.push(read.issue);
        }
        bytes.done += await sizeOf(file); current?.(); reading.done++;
        if (reading.done % 100 === 0 || Date.now() - saved >= 1000) { save(); saved = Date.now(); }
      }
      current?.();
      source.sessions_interrupted = sessions?.notice ? true : undefined;
      source.references = source.sessions_interrupted && !reading.references.length ? undefined : reading.references;
      source.issues = reading.issues;
      source.skipped = reading.issues.length;
      source.held_secrets = reading.held_secrets?.length ? reading.held_secrets : undefined;
      source.reused_references = undefined;
      source.reading = undefined;
      source.files = undefined;
      source.text = undefined;
    } catch (error) {
      if (signal.aborted) throw error;
      assertCurrent();
      // The disk is full: the whole round stops at this file, and 继续整理 goes on from it.
      if (diskFull(error)) throw contextOnboardingErrors.disk_full("Disk full while staging materials", { key: "workbench.context-onboarding.error.disk-full" });
      if (source.kind === "mail") source.reading = undefined;
      source.failure = sessionReadRefusal(error, !!journey.session_keys) ?? contextFailure(error);
    }
    save();
  }
  bytes.done = bytes.total;
  return finalizeSessionGuard(journey, sessionSource, selectionGuard, clientForRead, readScope, signal, assertCurrent, beforePublish);
}

/**
 * Every material for the drafts taker, which takes 50 materials a call and reads ONBOARDING_DRAFT_PART_CHARS characters of each:
 * long ones in parts of that size, so all of the text is read, 50 a batch.
 */
async function* draftBatches(home: string, id: string, references: ContextReference[]): AsyncGenerator<{ title: string; text: string }[]> {
  const batchSize = 50;
  let batch: { title: string; text: string }[] = [];
  for (const ref of references) {
    const parts = textParts(await readStagedText(home, id, ref.text), ONBOARDING_DRAFT_PART_CHARS, "characters");
    for (const [index, text] of parts.entries()) {
      if (!text.trim()) continue;
      batch.push({ title: partTitle(ref.title, index + 1, parts.length, 200), text });
      if (batch.length === batchSize) { yield batch; batch = []; }
    }
  }
  if (batch.length) yield batch;
}

/**
 * Drafts from every material, beside the overview (user 2026-10-22: no 50-material cap), by the `drafts` taker: one call per batch,
 * each kept as it lands (the platform-shaped batch, as the page shows it), so a retry goes on after the last one; the batches' drafts are
 * one list to confirm. A failure never stops the overview; with no plugin that drafts, the round goes on without drafts.
 */
export async function draftFromMaterials(
  home: string,
  journey: ContextJourney,
  references: ContextReference[],
  signal: AbortSignal,
  ports: Pick<ContextOnboardingPorts, "withCatalog" | "take">,
  chosen: OnboardingTaker<"drafts"> | undefined,
  save: () => unknown,
  sessionGuard?: SessionReadGuard,
): Promise<void> {
  if (!ports.take) return;
  // Batches belong to the materials they came from; after the person chose again, the drafts start over.
  const bKey = createHash("sha256").update(JSON.stringify(references.map(r => [r.source_id, r.version]))).digest("hex").slice(0, 16);
  // Drafts are made by a taker the drafting partition has (batch 108): the platform adds no plugin there on its own (V6), so a personal
  // space without Todo drafts nothing.
  const present = chosen && await ports.withCatalog({ homeDirectory: home }, catalog => catalog.listProjectPlugins(draftPartition(journey)).some(id => id === chosen.plugin_id));
  const taker = present ? chosen : undefined;
  if (journey.drafts?.key === bKey && journey.drafts.status === "ready" && journey.drafts.plugin_id === (taker?.plugin_id ?? null)) return;
  let total = 0;
  for await (const _ of draftBatches(home, journey.id, references)) total++;
  const same = journey.drafts?.key === bKey && journey.drafts.plugin_id === taker?.plugin_id;
  if (!taker) { journey.drafts = { plugin_id: null, surface: null, status: "none", key: bKey, batches: [], total, error: null, timing: { ms: 0, calls: 0 } }; save(); return; }
  const drafts: NonNullable<ContextJourney["drafts"]> = journey.drafts = { plugin_id: taker.plugin_id, surface: taker.surface, status: "pending", key: bKey,
    batches: same ? journey.drafts!.batches : [], total, error: null, timing: same ? journey.drafts!.timing : { ms: 0, calls: 0 } }; save();
  try {
    const completed = drafts.batches.length;
    if (total > completed) {
      let index = 0;
      for await (const materials of draftBatches(home, journey.id, references)) {
        signal.throwIfAborted();
        if (++index <= completed) continue;
        // Caller cancellation ends drafting; no arbitrary wall-clock cap kills a healthy batch (Decision 70, D-30).
        const client = await ports.take(home, draftPartition(journey), taker.take, signal);
        // The journey id and the batch number make a retried pass return the same drafts instead of drafting twice.
        const { batch } = await timedCall(drafts.timing, () => client.invoke(
          taker.take,
          { origin: "onboarding",
            title: total > 1 ? uiText.text("workbench.context-onboarding-service.todos-found-while-getting-started-batch-k-n", { k: index, n: total }) : uiText.text("workbench.context-onboarding-service.todos-found-while-getting-started"),
            request_id: `onboarding:${journey.id}:${bKey}:${index}`, materials },
          sessionGuard ? { beforeEffect: sessionGuard.check } : undefined,
        ));
        await sessionGuard?.check();
        const live = existingPartitionPluginHost(home)?.platform(taker.plugin_id, draftPartition(journey))?.installRecords.list()
          .find(item => item.plugin_id === taker.plugin_id && item.state !== "uninstalled");
        if (live) {
          drafts.install_id = live.install_id;
          drafts.installation_generation = live.installation_generation;
          drafts.manifest_digest = live.manifest_digest;
        }
        drafts.batches.push({ batch_id: batch.batch_id, snapshot: batch }); save();
      }
    }
    drafts.status = "ready";
  } catch (error) {
    if (signal.aborted) return;
    drafts.status = "failed"; drafts.failure = contextFailure(error);
  }
  save();
}

/** What an adoption brings into the project: a session review's kept sessions, else every material the round read once. */
export function adoptedReferences(journey: ContextJourney): ContextReference[] {
  if (journey.adoption?.blank) return [];
  // External sessions whose reading was refused or stopped are kept for the person to see why; the round has no right to use them.
  return journey.summary?.references ?? journey.sources.filter(source => source.selected && !(source.kind === "sessions" && source.failure))
    .flatMap(source => (source.references ?? []).filter(ref => !ref.duplicate_of));
}

/**
 * The project's external sessions as an adoption may still use them: a guard that asks again before each write, or none when the round has
 * no session. One the project's AI may no longer read stays out by itself (the source says why when none is left) and the rest goes on.
 */
export async function verifyAdoptedSessions(
  home: string,
  journey: ContextJourney,
  ports: Pick<ContextOnboardingPorts, "sessions">,
  signal?: AbortSignal,
  assertCurrent?: () => void,
): Promise<SessionReadGuard | undefined> {
  const activeSignal = signal ?? new AbortController().signal;
  const current = () => { assertCurrent?.(); activeSignal.throwIfAborted(); };
  if (journey.session_keys) return verifySessionReview(home, journey, ports, activeSignal, assertCurrent);
  const source = journey.sources.find(one => one.selected && one.kind === "sessions" && !one.failure);
  const keys = [...new Set((source?.references ?? []).flatMap(ref => ref.session_key ?? []))];
  if (!source || !keys.length || journey.adoption?.blank) return undefined;
  try {
    const client = await sessionClient(home, journey, ports, activeSignal), allowed: string[] = [];
    let refused: unknown;
    for (const key of keys) {
      current();
      try { await client.invoke(sessionsActions.historyAuthorize, { session_keys: [key] }); allowed.push(key); }
      catch (error) { current(); if (!(error instanceof ActionError)) throw error; refused = error; }
    }
    if (!allowed.length) throw refused;
    if (refused) {
      source.references = source.references!.filter(ref => !ref.session_key || allowed.includes(ref.session_key));
      deduplicateSelectedReferences(journey.sources.filter(one => one.selected));
    }
    return await authorizeSessions(client, allowed, current);
  } catch (error) {
    current();
    source.failure = sessionReadRefusal(error) ?? contextFailure(error);
    return undefined;
  }
}

/**
 * The materials and the summary, kept by the `documents` taker (contract-design §2.5): one call per material and one for the summary, each
 * by its own request id, so a retry after the taker kept one and before the journey noted it gets the same documents back. The taker cuts a
 * long material into parts and titles them; the Host hands over the title whole.
 */
export async function importAdoptedMaterialsAndSummary(options: {
  readonly home: string;
  readonly id: string;
  readonly journey: ContextJourney;
  readonly actions: BoundActionClient & { forOriginal(path: string): Promise<BoundActionClient> };
  /** Recheck the caller and selected sessions at each actual write, including on a retry of an interrupted adoption. */
  readonly beforeEffect?: () => Promise<void>;
  readonly assertCurrent?: () => void;
  readonly signal?: AbortSignal;
  /** The `documents` taker's action, and the person's client bound to it alone. */
  readonly documents: { readonly client: BoundActionClient; readonly action: OnboardingTaker<"documents">["take"] };
}): Promise<{ version: ArtifactReference; title: string }[]> {
  const { home, id, journey, actions } = options;
  const beforeWrite = async () => { await options.beforeEffect?.(); options.assertCurrent?.(); };
  const control: ActionClientControl | undefined = options.beforeEffect || options.signal || options.assertCurrent
    ? { ...(options.signal ? { signal: options.signal } : {}), beforeEffect: beforeWrite, ...(options.assertCurrent ? { assert_authority_current: options.assertCurrent } : {}) }
    : undefined;
  const keepDocuments = async (input: OnboardingDocumentsInput) => {
    await beforeWrite();
    return options.documents.client.invoke(options.documents.action, input, control);
  };
  const handed: { version: ArtifactReference; title: string }[] = [];
  const refs = adoptedReferences(journey);
  journey.artifact_references = refs.flatMap(ref => ref.artifact ? [ref.artifact] : []);
  for (const ref of refs) {
    // A material from an external session is that session's in the project, whichever round read it: the same text comes back as the
    // same material (Artifacts reuses an unchanged version) and the same source page, so importing again records nothing new (SRB-09).
    const session = ref.session_key ? createHash("sha256").update(JSON.stringify([ref.session_key, ref.original.sha256])).digest("hex") : null;
    const sourceId = ref.session_key ? "sessions:" + ref.session_key : "onboarding:" + id + ":" + ref.source_id;
    if (!ref.artifact) {
      const body = await readStagedText(home, id, ref.text);
      await beforeWrite();
      const registered = ref.secret_mode === "strip"
        ? await actions.invoke(artifactsActions.importFile, {
            source: "file",
            filename: "material.md",
            title: ref.title,
            source_id: sourceId,
            content: body,
          }, control)
        : await (async () => {
            const client = await actions.forOriginal(await stagedFilePath(home, id, ref.original.sha256));
            await beforeWrite();
            return client.invoke(artifactsActions.importFile, {
              source: "file",
              filename: "material.md",
              title: ref.title,
              source_id: sourceId,
              // Keep long headings in the material's text as well when the original stores them outside its body.
              content: ref.title.length > 200 && !body.includes(ref.title) ? `${ref.title}\n\n${body}` : body,
              original_file: { filename: ref.original.filename, mime: ref.original.mime },
            }, control);
          })();
      options.assertCurrent?.();
      ref.artifact = { version_uuid: registered.version_uuid };
      journey.artifact_references.push(ref.artifact);
      withContextJourneys(home, store => store.save(journey));
    }
    if (!ref.parts) {
      // The id and the hash are the ones the Host gave before the taker cut parts itself: a document kept then is found again. A session's
      // material is keyed by the session and its text, whichever round reads it (SRB-09).
      const markdown = `${readWorkbenchText("workbench.context-onboarding.adopted-source-header", undefined, textArgs({ title: ref.title, path: ref.path, version: String(ref.version) }))}\n\n${await readStagedText(home, id, ref.text)}`;
      ref.parts = [...(await keepDocuments({ request_id: session ? "sessions:" + session : id + ":sources:" + ref.label, request_hash: session ?? id,
        title: `[${ref.label}] ${ref.title}`,
        markdown })).parts];
      options.assertCurrent?.();
      ref.adopted = true;
      withContextJourneys(home, store => store.save(journey));
    } else {
      ref.adopted = true;
    }
    if (ref.artifact) handed.push({ version: ref.artifact, title: ref.title });
  }
  // An arranged round has no written summary: its materials are the documents, and the project's own first task goes on from them.
  if (!journey.summary) return handed;
  // C-05: brackets in a title are escaped so it stays one link's text; the title itself is kept as given.
  const sources = refs.map(r => readWorkbenchText("workbench.context-onboarding.adopted-source-link", undefined, textArgs({
    label: r.label,
    title: r.title.replace(/[\\[\]]/gu, "\\$&"),
    link: objectLink(journey.project_id, { surface: r.parts![0]!.open.surface, id: r.parts![0]!.open.id, title: r.title }),
    path: r.path,
    version: String(r.version),
  }))).join("\n\n");
  const text = journey.adoption!.body + (sources ? "\n\n## " + uiText.text("workbench.context-onboarding-service.sources") + "\n\n" + sources : "");
  const summaryTitle = uiText.text("workbench.context-onboarding-service.title-work-summary", { title: journey.adoption!.title });
  // The accepted text and the fixed references identify an import across journeys. Draft selections are a separate write.
  const sameSessionImport = refs.some(ref => ref.session_key) ? createHash("sha256").update(JSON.stringify([
    journey.project_id, journey.adoption!.title, journey.adoption!.body,
    refs.map(ref => [ref.label, ref.artifact, ref.parts]),
  ])).digest("hex") : null;
  const summaryRequest = (sameSessionImport ? "sessions:" + sameSessionImport : id) + ":summary";
  const summaryHash = createHash("sha256").update(JSON.stringify({
    title: journey.adoption!.title,
    body: journey.adoption!.body,
    blank: journey.adoption!.blank,
    keep: journey.adoption!.keep ?? [],
  })).digest("hex");
  const summary = (await keepDocuments({
    request_id: summaryRequest,
    request_hash: sameSessionImport ?? summaryHash,
    title: summaryTitle,
    markdown: text,
  })).parts[0]!;
  options.assertCurrent?.();
  journey.summary_open = summary.open;
  if (text.trim()) {
    await beforeWrite();
    const artifact = await actions.invoke(artifactsActions.importFile, {
      source: "file",
      filename: "summary.md",
      title: summaryTitle,
      source_id: "onboarding:" + summaryRequest,
      content: text,
    }, control);
    options.assertCurrent?.();
    journey.artifact_references.push({ version_uuid: artifact.version_uuid });
    handed.push({ version: { version_uuid: artifact.version_uuid }, title: summaryTitle });
  }
  return handed;
}

export interface OnboardingHandoffPorts {
  withCatalog: LocalWebCatalogRunner;
  takers?: <K extends OnboardingMaterialKind>(kind: K) => readonly OnboardingTaker<K>[];
  take?: (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal) => Promise<BoundActionClient>;
  /** The person's `placement.move` of one object to another partition: the platform carries it through its owner's own actions. */
  move?: (home: string, object: PlacedObject, to: string, control?: ActionClientControl) => Promise<void>;
}

/**
 * Where a round's drafts are made (batch 108): an existing project's own partition, or for a new project, which does not exist yet, the
 * personal space, where onboarding runs (U11). Adoption moves them into the new project before keeping them (`keepDrafts`).
 */
export function draftPartition(journey: Pick<ContextJourney, "existing" | "project_id">): string {
  return journey.existing ? journey.project_id : PERSONAL_SPACE_PROJECT_ID;
}

/**
 * The folder goes to the plugin the person picked, by that plugin's own declared action, called as the person with its permissions
 * only (batch12-design §7.3, §7.7 C1). Once it answered, a retry does not call it again. Only the folder the person picked goes: when
 * the project's default directory is no longer it, nothing is handed. A plugin that is gone or refuses does not hold the round: the project and
 * its materials are already made, so the round completes, `take_result.not_taken` says why, and the person lands on the plugin's page.
 */
export async function handToTaker(
  home: string,
  journey: ContextJourney,
  handed: readonly { version: ArtifactReference; title: string }[],
  ports: OnboardingHandoffPorts,
  guard?: OnboardingCallerGuard,
): Promise<void> {
  const take = journey.adoption?.take;
  if (!take || journey.take_result) return;
  const { control } = guardControl(guard);
  const done = (result: NonNullable<ContextJourney["take_result"]>) => {
    guard?.assertCurrent();
    journey.take_result = result;
    withContextJourneys(home, store => store.save(journey));
  };
  const notTaken = (why: "unavailable" | "moved" | "refused") => done({ open: null, materials: 0, of: handed.length, not_taken: why });
  const taker = ports.takers?.("code_root").find(one => one.plugin_id === take.plugin_id);
  if (!taker || !ports.take) return notTaken("unavailable");
  guard?.assertCurrent();
  const output = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(journey.project_id).directories.find(folder => folder.default));
  guard?.assertCurrent();
  if (!output || output.canonical_path !== await realpath(take.code_root).catch(() => null)) return notTaken("moved");
  const materials = handed.map(item => ({ ref: { subject: { kind: "artifact", id: artifactSubjectId(item.version) }, pin: { mode: "fixed" as const, version: item.version } }, title: item.title }));
  let answered: OnboardingTakeResult;
  try {
    await guard?.beforeEffect();
    guard?.assertCurrent();
    const client = await ports.take(home, journey.project_id, taker.take, guard?.signal);
    await guard?.beforeEffect();
    guard?.assertCurrent();
    answered = await client.invoke(taker.take,
      { request_id: `onboarding:${journey.id}:take`, code_root: { workspace_id: output.workspace_id }, materials, first_task: take.first_task }, control);
  } catch (error) {
    guard?.assertCurrent();
    // A plugin's own refusal is final; a temporary failure or cancellation can be retried and is not called a refusal.
    const refused = error instanceof ActionError && (error.kind === "conflict" || error.kind === "forbidden");
    return notTaken(refused ? "refused" : "unavailable");
  }
  done({ open: answered.open, materials: materials.length, of: handed.length });
}

/**
 * The drafts the person kept, from every batch, go to the drafts taker in the new project; the rest wait there (in Todo's 「待你确认」).
 * Each batch is read again first for its current revision, and each part of a keep goes on from the revision the last one returned, so a
 * retry after a keep that stopped part way does not meet a stale revision; the taker skips a draft already decided. Safe to repeat.
 */
export async function keepDrafts(home: string, journey: ContextJourney, ports: OnboardingHandoffPorts, guard?: OnboardingCallerGuard): Promise<void> {
  const keep = new Set(journey.adoption?.keep ?? []), drafts = journey.drafts;
  if (!drafts?.batches.length || !keep.size || drafts.added || !drafts.plugin_id) return;
  const { control } = guardControl(guard);
  const taker = ports.takers?.("drafts").find(one => one.plugin_id === drafts.plugin_id);
  if (!taker?.drafts || !ports.take) throw new ActionError("actions.plugin_unavailable", "Draft plugin unavailable during adoption", { text_key: "workbench.context-onboarding.error.draft-save", recovery: "retry_save" });
  const from = draftPartition(journey);
  if (from !== journey.project_id) {
    // Drafted in the personal space before the project was made: each batch goes to the project first, as the person's own move. A retry
    // finds a batch already there (`placement.same_location`) and goes on.
    if (!ports.move) throw new ActionError("actions.plugin_unavailable", "Draft plugin unavailable during adoption", { text_key: "workbench.context-onboarding.error.draft-save", recovery: "retry_save" });
    for (const batch of drafts.batches) {
      await guard?.beforeEffect();
      guard?.assertCurrent();
      await ports.move(home, { kind: taker.drafts.item_kind, id: batch.batch_id, project_id: from }, journey.project_id, control)
        .catch(error => {
          guard?.assertCurrent();
          if (!(error instanceof ActionError && error.code === "placement.same_location")) throw error;
        });
    }
  }
  const { get, keep: keeper } = taker.drafts;
  guard?.assertCurrent();
  const reading = await ports.take(home, journey.project_id, get, guard?.signal);
  guard?.assertCurrent();
  const keeping = await ports.take(home, journey.project_id, keeper, guard?.signal);
  const ids = drafts.batches.map(batch => batch.batch_id), latest: OnboardingDraftBatch[] = [];
  const batchSize = 50;
  for (let start = 0; start < ids.length; start += batchSize) {
    guard?.assertCurrent();
    latest.push(...(await reading.invoke(get, { ids: ids.slice(start, start + batchSize) }, control)).batches);
  }
  const kept: OnboardingDraftBatch[] = [];
  for (let batch of latest) {
    const chosen = batch.candidates.filter(candidate => keep.has(candidate.candidate_id) && !candidate.decision).map(candidate => candidate.candidate_id);
    for (let start = 0; start < chosen.length; start += batchSize) {
      await guard?.beforeEffect();
      guard?.assertCurrent();
      batch = (await keeping.invoke(keeper, { id: batch.batch_id, keep: chosen.slice(start, start + batchSize) }, control)).batch;
    }
    kept.push(batch);
  }
  guard?.assertCurrent();
  drafts.added = kept.flatMap(batch => batch.candidates.flatMap(candidate => keep.has(candidate.candidate_id) && candidate.decision?.item_id ? [candidate.decision.item_id] : []));
}
