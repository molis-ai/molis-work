import { contextFailure, contextOnboardingErrors } from "./context-onboarding-errors.js";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_LIST_MAX, sessionsActions, sessionsErrors, type ExternalSessionHistoryAuthorizeInput } from "@molis-ai/molis-work-contracts/services/sessions";
import type { ContextOnboardingPorts } from "./context-onboarding-service.js";
import type { ContextJourney, ContextSource, ImportFile } from "./context-onboarding-store.js";
import { prepareContextDocument } from "./context-onboarding-documents.js";
import { readOnboardingSessions, sessionReadRefusal } from "./context-onboarding-sessions.js";
import { readContextSource } from "./context-onboarding-sources.js";
import { diskFull, hasStagedText, stageContextText, stageContextUpload, stagedFileSize } from "./context-onboarding-staging.js";

export type SessionReadGuard = { revision: string; check: () => Promise<void> };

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
    signal.throwIfAborted();
    assertCurrent?.();
  }, { expected: journey.session_revision });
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
  if (selectionGuard && sessionSource && journey.session_keys) {
    const source = sessionSource;
    if (source.held_secrets?.length) source.failure = { code: "onboarding.context.invalid", text_key: "workbench.sessions.organize-secret" };
    source.failure ??= source.issues?.[0]?.failure;
    if (source.references?.length !== journey.session_keys.length || source.references.some((ref, i) => !ref.session_positions || ref.session_key !== journey.session_keys![i])) {
      source.failure ??= { code: "actions.source_unavailable", text_key: "workbench.sessions.organize-partial" };
    }
    if (source.failure) {
      source.sessions_interrupted = true;
      return undefined;
    }
    return selectionGuard;
  }
  let sessionGuard: SessionReadGuard | undefined;
  if (sessionSource?.references?.length && !sessionSource.sessions_interrupted && (!readScope || !sessionSource.failure)) {
    try {
      const client = await clientForRead();
      const keys = [...new Set(sessionSource.references.map(ref => {
        if (!ref.session_key) throw sessionsErrors.scope_changed("Missing session origin for material", { key: "common.error.forbidden" });
        return ref.session_key;
      }))];
      sessionGuard = await authorizeSessions(client, keys, beforePublish, { scope: readScope });
      sessionSource.failure = undefined;
    } catch (error) {
      signal.throwIfAborted();
      assertCurrent();
      sessionSource.failure = sessionReadRefusal(error) ?? contextFailure(error);
    }
  }
  return sessionGuard;
}
