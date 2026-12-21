import { withHomeDatabase, type HomeDatabaseResult, type HomeStoreDeclaration, type HomeTables, type PartitionLibrary } from "@molis-ai/molis-work-storage";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { contextOnboardingErrors, type ContextFailure } from "./context-onboarding-errors.js";
import type { OnboardingDocumentsResult, OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import type { StagedText } from "./context-onboarding-staging.js";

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
export interface ImportFile { path: string; staged?: string; bytes?: Buffer; reason?: string; failure?: ContextFailure; session_positions?: StagedText }
export interface ContextReadIssue { path: string; failure: ContextFailure; reason?: string }
export interface ContextFileMetadata { path: string; size: number; modified_ms: number; identity: string }
/** A read material: its text and its original are staged in the journey (context-onboarding-staging.ts), named here by digest. */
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
/** The page still receives strings. Only this projection supplies them, after the saved checkpoint was read. */
export function presentContextJourney(journey: ContextJourney): ContextJourney {
  const words = (failure: ContextFailure) => resolveActionErrorText(failure) ?? readErrorWord("common.error.internal");
  const issues = (items: ContextReadIssue[]) => items.map(item => ({ ...item, reason: item.reason ?? words(item.failure) }));
  return { ...journey, error: journey.failure ? words(journey.failure) : null,
    sources: journey.sources.map(source => ({ ...source,
      ...(source.failure && { error: words(source.failure) }),
      ...(source.files?.some(file => file.failure) && {
        files: source.files.map(file => file.failure ? { ...file, reason: file.reason ?? words(file.failure) } : file),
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
