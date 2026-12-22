import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, renameSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { rollbackPreservingError, scopedMolisWorkHome, withHomeDatabase, type HomeDatabaseResult, type HomeStoreDeclaration, type HomeTables, type openHomeSqliteDatabase, type PartitionLibrary } from "@molis-ai/molis-work-storage";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { OnboardingDocumentsResult, OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { activeLocale, defaultPlatformLocale, pageLocale, platformLanguage, readErrorWord, readWorkbenchRef, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader, matchLocale, SHARED_OWNER, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncIntegrationRegistry } from "./integration-registry.js";
import { pluginIdText, workbenchPlatformText } from "./ui-text-provider.js";

/**
 * What the onboarding summary raises itself when the model's answer cannot be used. The failure screen sorts these by code
 * (`classifyContextModelFailure`), never by re-reading the message.
 */
export const contextOnboardingErrors = defineErrorCodes("onboarding.context", {
  /** A round of notes came back no shorter than what it read, so another round would not end. */
  notes_not_shorter: "upstream",
  /** A step of onboarding the journey's state or the given input does not allow: the text key says why. */
  invalid: "invalid",
  disk_full: "unavailable",
});

/** Only structured facts go into a journey. Its reader supplies the language, even when resuming after a restart. */
export interface ContextFailure {
  code: string;
  text_key: string;
  text_args?: ActionError["text_args"];
}

export function contextFailure(error: unknown): ContextFailure {
  if (error instanceof ActionError) {
    const key = error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "internal"];
    return { code: error.code, text_key: key, ...(error.text_args ? { text_args: error.text_args } : {}) };
  }
  if (error instanceof Error && error.name === "AbortError") return { code: "actions.cancelled", text_key: "common.error.cancelled" };
  return { code: "actions.execution_failed", text_key: "common.error.internal" };
}

/** What the person chose for one held file: its staged digest, how it may be sent, and whether the round organizes again at once. */
export const secretDecision = {
  type: "object",
  required: ["key", "decision"],
  properties: {
    key: { type: "string", minLength: 1, maxLength: 500 },
    decision: { enum: ["strip", "exclude"] },
    reorganize: { type: "boolean" },
  },
} as const;
export type SecretDecision = InferActionInput<typeof secretDecision>;

/** Where one part of a material, or the summary, went: the `documents` taker's object and where it opens (contract-design §2.5). */
export type ContextDocumentPart = OnboardingDocumentsResult["parts"][number];

/** `sessions`: the external AI sessions filed to the round's project, read as that project's AI (batch 35 item 1, SRB-09). */
export type ContextSourceKind = "files" | "directory" | "downloads" | "documents" | "desktop" | "custom" | "browser" | "mail" | "chat" | "sessions";
export type SecretSendDecision = "strip" | "exclude";
export type ContextModelFailureKind = "connection" | "auth" | "rate_limit" | "timeout" | "context_limit" | "invalid_output" | "unknown";

export interface HeldSecretMaterial {
  key: string;
  kind: ContextSourceKind;
  path: string;
  filename: string;
  sha256: string;
  size_bytes: number;
  reason: string;
  preview_names: string[];
}

export interface ContextSkippedReasons {
  ignored: number;
  secret: number;
  unreadable: number;
  time?: number;
}

/**
 * One file of a source: staged in the journey by digest (an upload, a folder read), or bytes the Host itself read for this pass
 * (pasted web text, mail) that are staged before reading, or the reason it was not read. Bytes never reach the journey's row.
 */
export interface ImportFile { path: string; staged?: string; bytes?: Buffer; reason?: string; reason_ref?: OwnedTextRef; failure?: ContextFailure; session_positions?: StagedText }
export interface ContextReadIssue { path: string; failure: ContextFailure; reason?: string; reason_ref?: OwnedTextRef }
export interface ContextFileMetadata { path: string; size: number; modified_ms: number; identity: string }
/** A read material: its text and its original are staged in the journey, named here by digest. */
export interface ContextReference {
  source_id: string; /** @record-revision First revision of an immutable staged source. */ version: 1; label: string; title: string; path: string;
  text: { sha256: string; bytes: number; chars: number };
  original: { filename: string; mime: string; sha256: string; size_bytes: number };
  artifact?: ArtifactReference;
  /** The documents adoption made from it, one per part of a long text, as the `documents` taker answered. */
  parts?: ContextDocumentPart[];
  /** True when the file had no standard document suffix and was recognized as readable text by its content (ONB-37). */
  recognized_by_content?: boolean;
  /** True when the proposal included this material’s label in `cited` (ONB-38, C3). */
  used_in_summary?: boolean;
  /** True once adoption imported this material into the project (ONB-38). */
  adopted?: boolean;
  /** Path of an earlier selected material with identical content digest (ONB-35). */
  duplicate_of?: string;
  /** The external session this material was read from: adoption keeps one material per session in the project, so a re-import is not a new one. */
  session_key?: string;
  /** Offsets of actual messages in this staged transcript, separate from headings and other generated text. */
  session_positions?: StagedText;
  /** How a secret-like file was explicitly approved by the person (C2, S-onboarding-secret-hold). */
  secret_mode?: "strip";
}
export interface ContextSource {
  kind: ContextSourceKind; selected: boolean; path?: string; files?: ImportFile[];
  /** Staged digests by relative path so browser uploads survive refresh and scope toggles before start (ONB-36, C6, C7). */
  staged_digests?: Record<string, string>;
  text?: string; url?: string; service_id?: string; connection_id?: string; days?: 0 | 7 | 30 | 90;
  metadata?: {
    files: ContextFileMetadata[];
    skipped: number;
    truncated: boolean;
    cancelled?: boolean;
    total_entries?: number;
    skipped_reasons?: ContextSkippedReasons;
    ignored_rules?: string[];
  };
  excluded?: string[];
  references?: ContextReference[]; skipped?: number; issues?: ContextReadIssue[]; failure?: ContextFailure; error?: string;
  /** A permission change stopped history reads. Keep the partial references for inspection and relist on retry. */
  sessions_interrupted?: true;
  /** Secret-like files held before model synthesis until the person chooses strip or exclude (C2). */
  held_secrets?: HeldSecretMaterial[];
  /** Already-read references retained for unchanged files when scope expands (ONB-40, C7). */
  reused_references?: ContextReference[];
  /** Reading in progress, one file at a time: what is read so far survives a restart, and reading resumes after it. */
  reading?: { done: number; total: number; references: ContextReference[]; issues: ContextReadIssue[]; held_secrets?: HeldSecretMaterial[] };
}
/** How long the model calls of a phase took so far, so the page can say how long the rest may take. */
export interface CallTiming { ms: number; calls: number }
export interface ContextScopeDelta {
  added: string[];
  added_count: number;
  removed: string[];
  removed_count: number;
  reused: number;
}
export interface SessionSummaryItem extends Pick<ExternalSessionEntry, "position" | "at" | "role"> {
  kind: "decision" | "next"; text: string; keep: boolean; label: string; quote: string;
}
export interface ContextJourney {
  id: string; phase: "selecting" | "reading" | "review" | "failed" | "adopting" | "complete";
  sources: ContextSource[]; model: string | null; error: string | null; failure?: ContextFailure;
  summary: { title: string; body: string; truncated: boolean; references: ContextReference[];
    items?: SessionSummaryItem[]; kept?: "structure_invalid" | "truncated" } | null;
  /** Set only for a workbench selection. Its original read authorization also binds review and adoption after restart. */
  session_keys?: string[];
  session_revision?: string;
  documents_taker?: string;
  project_id: string; updated_at: string;
  /** Where the work summary opens once adoption kept it (the `documents` taker's answer); none before. */
  summary_open?: ContextDocumentPart["open"] | null;
  /** The round adds to a project that already exists (batch 35 item 1): adoption makes no project and writes into this one. */
  existing?: true;
  /** Monotonic generation incremented when starting or reopening so late responses from older passes never overwrite newer scope (ONB-45, C11). */
  epoch?: number;
  /** Classified model/service failure kind for recovery guidance independent of the displayed words (ONB-41, C9). */
  failure_kind?: ContextModelFailureKind | null;
  /** Per-file decisions (`strip` | `exclude`) keyed by `(kind, path, sha256)` digest (C2). */
  secret_decisions?: Record<string, SecretSendDecision>;
  /** Paths included in the most recent read pass, used to compute incremental scope deltas (ONB-40, C7). */
  last_read_paths?: string[];
  /** Incremental work summary when scope or model changes ("这次只做这些", ONB-40, ONB-42). */
  scope_delta?: ContextScopeDelta | null;
  /** Previous summary kept dimmed as non-adoptable reference while re-organizing after a scope/model change (ONB-40, ONB-42). */
  stale_summary?: { title: string; body: string; truncated: boolean; at: string; model: string | null } | null;
  /** Recorded when an outdated pass's model response arrived late and was discarded (ONB-45, C11). */
  late_ignored?: { at: string; model: string | null } | null;
  /**
   * `take`: the person's own code folder, made the project's output and handed to the plugin they picked among those that declare they
   * take one (ONB-44, batch12-design §7); `code_root` is the folder as this round read it, never a path from a request.
   */
  adoption?: {
    title: string; body: string; blank: boolean;
    /** The drafts the person kept. Kept as given once adoption starts, so a retry adds the same ones (a retry takes no new input). */
    keep?: string[];
    /** The plugin that keeps the materials and the summary as documents: installed in the new project. */
    documents?: { plugin_id: string };
    take?: { plugin_id: string; surface: string; code_root: string; default_set?: true };
  };
  /** What that plugin answered: where the person goes on, and how many of the round's materials went with the folder; `not_taken` when nothing was handed (the plugin gone, the output no longer the folder, or the plugin refused). */
  take_result?: { open: { item_id: string; title: string } | null; materials: number; of: number; not_taken?: "unavailable" | "moved" | "refused" };
  /** The plugin the person chose to draft from the materials, when more than one can (contract-design §2.5); with one, that one. */
  drafts_taker?: string;
  /**
   * Drafts from the same materials, by the `drafts` taker (`plugin_id`, opened at `surface`): one batch per 50 materials (or parts of long
   * ones), each kept as the platform-shaped snapshot it was drafted as (null for a batch drafted before version 2, read again by id when
   * shown); `total` is how many the round needs, `key` the material set they came from (another set starts over). `none`: no plugin drafts.
   */
  drafts?: {
    plugin_id: string | null; surface: string | null; status: "pending" | "ready" | "failed" | "none"; key: string;
    install_id?: string | null; installation_generation?: string | null; manifest_digest?: string | null;
    batches: { batch_id: string; snapshot: OnboardingDraftBatch | null }[]; total: number; error: string | null; failure?: ContextFailure; added?: string[]; timing: CallTiming;
  };
  auto_start?: boolean;
  previewed?: boolean;
  artifact_references?: ArtifactReference[];
  requires_reselection?: boolean;
  /** The round sat unfinished for 30 days and its staged files were removed (user 2026-10-22); its files must be chosen again. */
  staging_removed?: boolean;
  needs_model?: boolean;
  oauth_status?: "pending" | "connected" | "cancelled" | "failed";
  oauth_state?: string;
  oauth_expires_at?: number;
  /** The authorization was started from the first run, where its callback returns. */
  oauth_first_run?: true;
  /**
   * The summary's batches: the round, its batches done and in all; `notes` are the batches whose notes are staged (by digest).
   * `batches` counts every call of the summary, done and still to come (later rounds estimated from how much the notes shrink).
   * `redo` are staged notes no shorter than their batch: kept, and asked for again on the next pass.
   */
  synthesis?: { key: string; stage: number; completed: number; total: number; notes: string[]; redo?: string[]; batches: { done: number; all: number }; timing: CallTiming };
  /** Bytes of the chosen materials read so far and in all; a source read at the start (mail, pasted text) adds its own when read. */
  reading_bytes?: { done: number; total: number };
}

/** A model call, its time added to the phase's: the page divides the rest by the calls done to say how long it may take. */
export async function timedCall<T>(timing: CallTiming, call: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const result = await call();
  timing.ms += Date.now() - started; timing.calls++;
  return result;
}

function ownedReasonText(ref: OwnedTextRef | undefined, home?: string): string | null {
  if (!ref) return null;
  if ("literal" in ref) return ref.literal;
  const locale = activeLocale() ?? pageLocale() ?? defaultPlatformLocale();
  if (ref.owner === workbenchPlatformText.owner || ref.key.startsWith(`${SHARED_OWNER}.`)) {
    return readWorkbenchRef(ref, locale);
  }
  const effectiveHome = home ?? scopedMolisWorkHome();
  const reader = pluginIdText(ref.owner, effectiveHome) ?? syncIntegrationRegistry(effectiveHome)?.localeReader(ref.owner) ?? null;
  if (!reader) return null;
  const target = matchLocale(locale, reader.available, reader.default);
  const packs = [...new Set([reader.default, target])].flatMap(tag => reader.pack(tag) ?? []);
  const pack = reader.pack(target) ?? reader.pack(reader.default);
  if (!packs.length || !pack || !Object.hasOwn(pack.messages, ref.key)) return null;
  return createTextReader({ locale: target, packs, intlLocale: tag => platformLanguage(tag)?.intl }).text(ref);
}

/** The page still receives strings. Only this projection supplies them, after the saved checkpoint was read. */
export function presentContextJourney(journey: ContextJourney, home?: string): ContextJourney {
  const words = (failure: ContextFailure) => resolveActionErrorText(failure) ?? readErrorWord("common.error.internal");
  const reasonOf = (item: { reason_ref?: OwnedTextRef; reason?: string; failure: ContextFailure }) =>
    ownedReasonText(item.reason_ref, home) ?? item.reason ?? words(item.failure);
  const issues = (items: ContextReadIssue[]) => items.map(item => ({ ...item, reason: reasonOf(item) }));
  return { ...journey, error: journey.failure ? words(journey.failure) : null,
    sources: journey.sources.map(source => ({ ...source,
      ...(source.failure && { error: words(source.failure) }),
      ...(source.files?.some(file => file.failure) && {
        files: source.files.map(file => file.failure ? { ...file, reason: reasonOf({ ...file, failure: file.failure }) } : file),
      }),
      ...(source.issues && { issues: issues(source.issues) }),
      ...(source.reading && { reading: { ...source.reading, issues: issues(source.reading.issues) } }),
    })),
    ...(journey.drafts && { drafts: { ...journey.drafts, error: journey.drafts.failure ? words(journey.drafts.failure) : null } }),
  };
}

export function contextJourneyId(value: unknown): string {
  if (!isUuid(value)) throw contextOnboardingErrors.invalid("Invalid onboarding journey id", { key: "common.error.invalid" });
  return value;
}

/** The context onboarding journeys' table in `home.db` (113-4 ②): registered by the Host's list, opened only through `withHomeDatabase`. */
export const CONTEXT_ONBOARDING_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: "CREATE TABLE IF NOT EXISTS context_onboarding_journeys (id TEXT PRIMARY KEY, body TEXT NOT NULL, updated_at TEXT NOT NULL);",
  // The journeys of a deleted project go with it; their staged files go to the Home's blobs/ and are collected there (BL-onboarding-journeys-project-deleted).
  forgetProject: { id: "context-onboarding", label: null, forget: (db, projectId) => {
    db.prepare("DELETE FROM context_onboarding_journeys WHERE json_extract(body, '$.project_id') = ?").run(projectId);
  } },
};

export function withContextJourneys<T>(home: string, run: (store: ContextJourneyStore) => HomeDatabaseResult<T>): T {
  return withHomeDatabase<T>(home, CONTEXT_ONBOARDING_HOME_TABLES, library => run(new ContextJourneyStore(library.writer)));
}

class ContextJourneyStore {
  constructor(private readonly db: PartitionLibrary["writer"]) {}
  get(id: string): ContextJourney {
    const journey = this.find(id);
    if (!journey) throw contextOnboardingErrors.invalid("Onboarding journey not found", { key: "workbench.context-onboarding.error.journey-missing" });
    return journey;
  }
  find(id: string): ContextJourney | null {
    const row = this.db.prepare("SELECT body FROM context_onboarding_journeys WHERE id=?").get(contextJourneyId(id)) as { body: string } | undefined;
    return row ? JSON.parse(row.body) as ContextJourney : null;
  }
  /** The journey waiting for this authorization state, if one is. */
  waitingForOAuth(state: string): ContextJourney | null {
    const row = this.db.prepare("SELECT body FROM context_onboarding_journeys WHERE json_extract(body, '$.oauth_status') = 'pending' AND json_extract(body, '$.oauth_state') = ?").get(state) as { body: string } | undefined;
    return row ? JSON.parse(row.body) as ContextJourney : null;
  }
  latestIncomplete(projectId?: string | null): Pick<ContextJourney, "id" | "phase" | "updated_at"> & { title: string | null } | null {
    const row = this.db.prepare(`SELECT body FROM context_onboarding_journeys
      WHERE json_extract(body, '$.phase') != 'complete'
      AND json_type(body, '$.session_keys') IS NULL
      AND (CASE WHEN ? IS NULL THEN COALESCE(json_extract(body, '$.existing'), 0) = 0
        ELSE json_extract(body, '$.existing') = 1 AND json_extract(body, '$.project_id') = ? END)
      AND (json_extract(body, '$.adoption') IS NOT NULL
        OR json_extract(body, '$.phase') != 'selecting'
        OR EXISTS (SELECT 1 FROM json_each(json_extract(body, '$.sources'))
          WHERE json_extract(value, '$.selected') = 1))
      ORDER BY updated_at DESC, rowid DESC LIMIT 1`).get(projectId ?? null, projectId ?? null) as { body: string } | undefined;
    if (!row) return null;
    const j = JSON.parse(row.body) as ContextJourney;
    return { id: j.id, phase: j.phase, updated_at: j.updated_at, title: j.adoption?.title ?? j.summary?.title ?? null };
  }
  /** Only the two most recent pointers for this project. Reopened (cancelled) selections never resume on their own. */
  sessionJourneys(projectId: string) {
    const query = this.db.prepare(`SELECT id FROM context_onboarding_journeys
      WHERE json_extract(body, '$.project_id') = ? AND json_type(body, '$.session_keys') = 'array'
      AND (json_extract(body, '$.phase') != 'selecting' OR json_extract(body, '$.sources[0].selected') = 1)
      AND (json_extract(body, '$.phase') = 'complete') = ?
      ORDER BY updated_at DESC, rowid DESC LIMIT 1`);
    const latest = (complete: boolean) => {
      const row = query.get(projectId, Number(complete)) as { id: string } | undefined;
      return row ? { id: row.id } : null;
    };
    return { resume: latest(false), saved: latest(true) };
  }
  /** A new round; with `projectId`, one that adds to that existing project (the caller checked it exists). */
  create(id: string, projectId?: string): ContextJourney {
    contextJourneyId(id);
    this.db.prepare("INSERT OR IGNORE INTO context_onboarding_journeys VALUES (?,?,?)").run(id, JSON.stringify({
      id, phase: "selecting", sources: [], model: null, error: null, summary: null,
      project_id: projectId ?? `project-onboarding-${id}`, ...(projectId ? { existing: true as const } : {}), summary_open: null, updated_at: new Date().toISOString(),
    } satisfies ContextJourney), new Date().toISOString());
    const journey = this.get(id);
    if (journey.existing !== (projectId ? true : undefined) || (projectId && journey.project_id !== projectId)) {
      throw contextOnboardingErrors.invalid("Onboarding journey belongs to another project", { key: "common.error.project-mismatch" });
    }
    return journey;
  }
  save(journey: ContextJourney): ContextJourney {
    // The connector callback also records an expired authorization. Never persist its rendered explanation.
    if (journey.oauth_status === "failed" && journey.phase === "selecting" && (journey.oauth_expires_at ?? Infinity) <= Date.now()) {
      journey.failure = { code: "actions.reauthorize", text_key: "common.error.connection-required" };
    }
    if (journey.oauth_status === "pending" && journey.failure?.code === "actions.reauthorize") journey.failure = undefined;
    journey.error = null;
    journey.updated_at = new Date().toISOString();
    this.db.prepare("UPDATE context_onboarding_journeys SET body=?,updated_at=? WHERE id=?").run(JSON.stringify(journey), journey.updated_at, contextJourneyId(journey.id));
    return journey;
  }
}

/** The journeys' staged files in the Home's store registry (W4-11): `context-onboarding/journeys/<id>/`; the journeys' rows are in `home.db`. */
export const CONTEXT_ONBOARDING_HOME_STORE: HomeStoreDeclaration = { path: "context-onboarding" };

/**
 * What one round of onboarding keeps on disk until its project is adopted (no limits, user 2026-10-22): the files the person handed
 * in, the text read out of each, and the batch notes the summary is built from, each under its content digest. The journey's row
 * names them by digest only, so its checkpoints stay small however many and however large the materials are. The directory goes
 * when the journey completes.
 */
export interface StagedText { sha256: string; bytes: number; chars: number }

const DIGEST = /^[0-9a-f]{64}$/u;
export const isStagedDigest = (value: unknown): value is string => typeof value === "string" && DIGEST.test(value);

function journeyDirectory(home: string, id: string): string {
  return join(home, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys", contextJourneyId(id));
}
function staged(home: string, id: string, kind: "files" | "texts" | "notes", sha256: string): string {
  if (!isStagedDigest(sha256)) throw new ActionError("actions.input_invalid", "Invalid staging digest", { text_key: "common.error.invalid" });
  return join(journeyDirectory(home, id), kind, sha256);
}

/** No room left on the disk: a failure of the machine, not of the file, so reading stops there and goes on at that file later. */
export function diskFull(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

/** Why a file the Host could not hold whole was not read, in the person's words rather than Node's; null for any other failure. */
export function unreadableReason(error: unknown): ContextFailure | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ERR_FS_FILE_TOO_LARGE") return { code, text_key: "workbench.context-onboarding.error.file-size" };
  if (code === "ERR_STRING_TOO_LONG") return { code, text_key: "workbench.context-onboarding.error.text-size" };
  return null;
}

/**
 * Streams one file into the journey's staging under its digest; the same bytes twice are one file. No size limit. `assertCurrent` is asked
 * right before the file is published: a call that stopped counting leaves nothing under the digest, and takes nothing away that was there (C-09).
 */
export async function stageContextUpload(home: string, id: string, body: Readable | Buffer, assertCurrent?: () => void): Promise<{ sha256: string; size_bytes: number }> {
  const directory = join(journeyDirectory(home, id), "files");
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`), hash = createHash("sha256");
  let size = 0;
  try {
    if (Buffer.isBuffer(body)) { hash.update(body); size = body.length; await writeFile(temporary, body, { flag: "wx" }); }
    else await pipeline(body, new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); size += chunk.length; done(null, chunk); } }), createWriteStream(temporary, { flags: "wx" }));
    const sha256 = hash.digest("hex");
    assertCurrent?.();
    renameSync(temporary, join(directory, sha256));
    return { sha256, size_bytes: size };
  } finally { await rm(temporary, { force: true }); }
}

/** Where a staged file is, for a reader that offers it on (the 成果库's import); throws when it is not there. */
export async function stagedFilePath(home: string, id: string, sha256: string): Promise<string> {
  const path = staged(home, id, "files", sha256);
  if (!(await stat(path).catch(() => null))?.isFile()) throw contextOnboardingErrors.invalid("Staged file missing", { key: "workbench.context-onboarding.error.select-again" });
  return path;
}
/** A staged file's size; 0 when it is not there (reading it says so). */
export async function stagedFileSize(home: string, id: string, sha256: string): Promise<number> {
  return (await stat(staged(home, id, "files", sha256)).catch(() => null))?.size ?? 0;
}
export async function readStagedFile(home: string, id: string, sha256: string): Promise<Buffer> {
  return readFile(await stagedFilePath(home, id, sha256));
}

/** The text read out of a file, under its digest; `assertCurrent` is asked right before it is published, as for an upload. */
export async function stageContextText(home: string, id: string, text: string, assertCurrent?: () => void): Promise<StagedText> {
  const bytes = Buffer.from(text, "utf8"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = staged(home, id, "texts", sha256);
  await mkdir(join(journeyDirectory(home, id), "texts"), { recursive: true });
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    assertCurrent?.();
    renameSync(temporary, path);
  } finally { await rm(temporary, { force: true }); }
  return { sha256, bytes: bytes.length, chars: text.length };
}
export async function readStagedText(home: string, id: string, text: StagedText): Promise<string> {
  return readFile(staged(home, id, "texts", text.sha256), "utf8");
}
export async function hasStagedText(home: string, id: string, text: StagedText): Promise<boolean> {
  const item = await stat(staged(home, id, "texts", text.sha256)).catch(() => null);
  return !!item?.isFile() && item.size === text.bytes;
}

/** The answer and its output status are published together, including across a restart. */
interface StagedNote { body: string; truncated: boolean }
export async function readStagedNote(home: string, id: string, key: string): Promise<StagedNote | null> {
  const raw = await readFile(staged(home, id, "notes", key), "utf8").catch(() => null);
  return raw === null ? null : JSON.parse(raw) as StagedNote;
}
export async function stageNote(home: string, id: string, key: string, note: StagedNote, beforePublish: () => Promise<void>): Promise<void> {
  const path = staged(home, id, "notes", key), directory = join(journeyDirectory(home, id), "notes");
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`);
  try {
    await writeFile(temporary, JSON.stringify(note), { flag: "wx" });
    await beforePublish();
    renameSync(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The rounds that have staging on disk, by journey id. */
export async function stagedJourneyIds(home: string): Promise<{ id: string; modified_ms: number }[]> {
  const root = join(home, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => ({ id: entry.name, modified_ms: (await stat(join(root, entry.name))).mtimeMs })));
}

/** The round is adopted: what it staged goes. */
export async function removeJourneyStaging(home: string, id: string): Promise<void> {
  await rm(journeyDirectory(home, id), { recursive: true, force: true });
}

/**
 * A text in parts of at most `size` characters or UTF-16 units (`unit`), cut after a line end where there is one in the second half of
 * the part, and never inside a surrogate pair. A 🟢 is one character and two units. Todo's organizer reads whole characters, so its
 * parts are counted in characters; Pages limits what a body encodes to, so its parts are counted in units. Pages and Todo each take a
 * bounded text per call; a material of any length goes as several.
 */
export function textParts(text: string, size: number, unit: "characters" | "units"): string[] {
  const parts: string[] = [];
  for (let offset = 0; offset < text.length;) {
    const end = unit === "characters" ? partEndByCharacters(text, offset, size) : partEndByUnits(text, offset, size);
    parts.push(text.slice(offset, end)); offset = end;
  }
  return parts;
}
function partEndByUnits(text: string, offset: number, size: number): number {
  let end = Math.min(offset + size, text.length);
  const line = end < text.length ? text.lastIndexOf("\n", end - 1) : -1;
  if (line >= offset + size / 2) end = line + 1;
  else end = cutHead(text, end).length;
  return end;
}
function partEndByCharacters(text: string, offset: number, size: number): number {
  let end = offset, count = 0, line = -1;
  while (count < size && end < text.length) {
    const code = text.codePointAt(end)!;
    if (code === 10 && count >= size / 2) line = end + 1;
    end += code > 0xFFFF ? 2 : 1;
    count += 1;
  }
  return end < text.length && line >= 0 ? line : end;
}
/**
 * A part's title: the name, cut to fit, then which part it is, so the cut never takes the part number. `max` counts whole characters
 * (a 🙂 is one, though two UTF-16 units), the way Todo and Pages count a title, so a cut never ends inside a character.
 */
export function partTitle(title: string, part: number, parts: number, max: number): string {
  const suffix = parts > 1 ? uiText.text("workbench.context-onboarding-service.part-k-n", { k: part, n: parts }) : "";
  const characters = [...title], room = max - [...suffix].length;
  return (characters.length <= room ? title : characters.slice(0, room - 1).join("") + "…") + suffix;
}

/** Adapt the Home SQLite handle to the Ledger, joining an existing transaction. */
export function ledgerDatabase(db: ReturnType<typeof openHomeSqliteDatabase>): ContextLedgerDatabase {
  const run = <T>(operation: () => T): T => {
    if (db.isTransaction) return operation();
    db.exec("BEGIN IMMEDIATE");
    try { const value = operation(); db.exec("COMMIT"); return value; }
    catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  };
  return {
    exec: sql => db.exec(sql),
    prepare: sql => {
      const statement = db.prepare(sql);
      return {
        run: (...values) => statement.run(...values as Parameters<typeof statement.run>),
        get: (...values) => statement.get(...values as Parameters<typeof statement.get>),
        all: (...values) => statement.all(...values as Parameters<typeof statement.all>),
      };
    },
    transaction: <T>(operation: () => T) => Object.assign(() => run(operation), { immediate: () => run(operation) }),
  };
}
