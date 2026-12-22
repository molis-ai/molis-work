import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { intakeMaterial, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  OnboardingCodeRootTake, OnboardingDocumentsInput, OnboardingDocumentsResult, OnboardingDraftBatch,
  OnboardingDraftGetInput, OnboardingDraftInput, OnboardingDraftKeepInput, OnboardingTakeResult,
} from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { assertVersionedFileWritable, type VersionedFile } from "@molis-ai/molis-work-storage";
import { readVersionedFileOr } from "./directory-access.js";
import { effectiveManifestText, effectivePluginManifests } from "./effective-plugin-manifests.js";
import { resolveConfiguredHome } from "./product-home.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { pluginDisplayName } from "./ui-text-provider.js";

export const ONBOARDING_STATE_RELATIVE_PATH = path.join("config", "onboarding.json");

export type FirstRunJourneyState = "pending" | "completed" | "dismissed";

const ONBOARDING_SCHEMA_VERSION = 1;

export interface MolisWorkOnboardingState {
  schema_version: typeof ONBOARDING_SCHEMA_VERSION;
  first_run: FirstRunJourneyState;
  completed_project_id: string | null;
  last_presented_step: number;
  last_seen_app_version: string | null;
  started_at: string | null;
  dismissed_at: string | null;
  completed_at: string | null;
  updated_at: string | null;
}

export interface MolisWorkOnboardingStatus {
  state: MolisWorkOnboardingState;
  current_version: string | null;
  first_run_required: boolean;
  update_required: boolean;
}

const DEFAULT_ONBOARDING_STATE: MolisWorkOnboardingState = Object.freeze({
  schema_version: ONBOARDING_SCHEMA_VERSION,
  first_run: "pending",
  completed_project_id: null,
  last_presented_step: 0,
  last_seen_app_version: null,
  started_at: null,
  dismissed_at: null,
  completed_at: null,
  updated_at: null,
});

function molisWorkHome(homeDirectory?: string): string {
  return resolveConfiguredHome(homeDirectory);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function validFirstRun(value: unknown): FirstRunJourneyState {
  return value === "completed" || value === "dismissed" ? value : "pending";
}

function normalizeState(value: unknown): MolisWorkOnboardingState {
  if (!value || typeof value !== "object") return { ...DEFAULT_ONBOARDING_STATE };
  const record = value as Record<string, unknown>;
  const rawStep = Number(record.last_presented_step ?? 0);
  return {
    schema_version: ONBOARDING_SCHEMA_VERSION,
    first_run: validFirstRun(record.first_run),
    completed_project_id: optionalString(record.completed_project_id),
    last_presented_step: Number.isInteger(rawStep) && rawStep >= 0 && rawStep <= 8 ? rawStep : 0,
    last_seen_app_version: optionalString(record.last_seen_app_version),
    started_at: optionalString(record.started_at),
    dismissed_at: optionalString(record.dismissed_at),
    completed_at: optionalString(record.completed_at),
    updated_at: optionalString(record.updated_at),
  };
}

export const ONBOARDING_FILE: VersionedFile<MolisWorkOnboardingState> = { version: ONBOARDING_SCHEMA_VERSION, field: "schema_version", parse: normalizeState };

export function readMolisWorkOnboardingState(homeDirectory?: string): MolisWorkOnboardingState {
  const statePath = path.join(molisWorkHome(homeDirectory), ONBOARDING_STATE_RELATIVE_PATH);
  return readVersionedFileOr(ONBOARDING_FILE, statePath, () => ({ ...DEFAULT_ONBOARDING_STATE }), molisWorkHome(homeDirectory));
}

export function readInstalledMolisWorkVersion(homeDirectory?: string): string | null {
  const manifestPath = path.join(molisWorkHome(homeDirectory), "config", "installation.json");
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    return optionalString(manifest.version);
  } catch {
    // A checkout run from source has no installation record: no installed version.
    return null;
  }
}

/**
 * Whether `config/onboarding.json` may be replaced (upgrade-chain-design §2.6): one too new for this build, not yet upgraded or unreadable
 * refuses, and the file is left as it is. Every write below asks it, and so does every way in that makes something before it writes: a
 * first run's project, the personal space. They ask before they make anything, so a refusal leaves nothing behind to undo.
 *
 * Between that question and the write at the end of the run only this Host writes the file: a newer build, the only writer of a newer one,
 * cannot open the Home while this Host holds it, and the person's own dismissal writes the current version. What passed is still writable
 * then. A file damaged on disk in the meantime is still refused at the write, and that run then fails like any other failure there.
 */
export function assertOnboardingWritable(homeDirectory: string | undefined): void {
  const home = molisWorkHome(homeDirectory);
  assertVersionedFileWritable(ONBOARDING_FILE, path.join(home, ONBOARDING_STATE_RELATIVE_PATH), home);
}

export function writeMolisWorkOnboardingState(
  homeDirectory: string | undefined,
  state: MolisWorkOnboardingState,
): MolisWorkOnboardingState {
  const home = molisWorkHome(homeDirectory);
  const configDirectory = path.join(home, "config");
  const statePath = path.join(home, ONBOARDING_STATE_RELATIVE_PATH);
  const tempPath = path.join(configDirectory, `.onboarding-${process.pid}-${randomUUID()}.tmp`);
  const normalized = normalizeState(state);
  assertOnboardingWritable(homeDirectory);
  mkdirSync(configDirectory, { recursive: true });
  writeFileSync(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, statePath);
  return normalized;
}

export function molisWorkOnboardingStatus(
  homeDirectory: string | undefined,
  projectCount: number,
): MolisWorkOnboardingStatus {
  const state = readMolisWorkOnboardingState(homeDirectory);
  const currentVersion = readInstalledMolisWorkVersion(homeDirectory);
  return {
    state,
    current_version: currentVersion,
    first_run_required: projectCount === 0 && state.first_run === "pending",
    update_required: projectCount > 0
      && currentVersion !== null
      && currentVersion !== state.last_seen_app_version,
  };
}

export function completeMolisWorkOnboarding(
  homeDirectory: string | undefined,
  projectId: string,
  now = new Date(),
): MolisWorkOnboardingState {
  const current = readMolisWorkOnboardingState(homeDirectory);
  const at = now.toISOString();
  return writeMolisWorkOnboardingState(homeDirectory, {
    ...current,
    first_run: "completed",
    completed_project_id: projectId.trim() || null,
    last_presented_step: 5,
    last_seen_app_version: readInstalledMolisWorkVersion(homeDirectory) ?? current.last_seen_app_version,
    started_at: current.started_at ?? at,
    dismissed_at: null,
    completed_at: at,
    updated_at: at,
  });
}

export function dismissMolisWorkOnboarding(
  homeDirectory: string | undefined,
  kind: "first_run" | "update",
  now = new Date(),
): MolisWorkOnboardingState {
  const current = readMolisWorkOnboardingState(homeDirectory);
  const at = now.toISOString();
  return writeMolisWorkOnboardingState(homeDirectory, {
    ...current,
    first_run: kind === "first_run" ? "dismissed" : current.first_run,
    last_seen_app_version: readInstalledMolisWorkVersion(homeDirectory) ?? current.last_seen_app_version,
    started_at: current.started_at ?? at,
    dismissed_at: kind === "first_run" ? at : current.dismissed_at,
    updated_at: at,
  });
}

/** What onboarding hands a plugin (contract-design §2.5). */
export type OnboardingMaterialKind = "code_root" | "documents" | "drafts";

/** The action each kind of material goes to: the intake a plugin declares says which of these contracts its action answers. */
interface OnboardingTakes {
  code_root: ActionDefinition<OnboardingCodeRootTake, OnboardingTakeResult>;
  documents: ActionDefinition<OnboardingDocumentsInput, OnboardingDocumentsResult>;
  drafts: ActionDefinition<OnboardingDraftInput, { batch: OnboardingDraftBatch }>;
}

/** A plugin that declares it takes a kind of onboarding material (batch12-design §7.3), with the action that takes it. */
export interface OnboardingTaker<K extends OnboardingMaterialKind = OnboardingMaterialKind> {
  readonly plugin_id: string;
  /** The workbench surface for the link to the result. */
  readonly surface: string;
  /** The plugin's name for the page in the current language (`pluginDisplayName`), whoever built the plugin. */
  readonly name: string;
  /** Its own declared action, with its own permissions; the platform calls this one only. */
  readonly take: OnboardingTakes[K];
  /**
   * A `drafts` taker's two other actions, named by its intake: reading batches again and keeping the chosen drafts; and the kind of a
   * batch (the intake's `item_kind`), which the platform moves from the personal space to the new project before both (batch 108).
   */
  readonly drafts?: DraftActions;
}
interface DraftActions {
  readonly get: ActionDefinition<OnboardingDraftGetInput, { batches: OnboardingDraftBatch[] }>;
  readonly keep: ActionDefinition<OnboardingDraftKeepInput, { batch: OnboardingDraftBatch }>;
  readonly item_kind: string;
}

/**
 * The plugins that take `kind` from onboarding, by their intakes that accept it and nothing else (contract-design §2.3): the plugins this build ships
 * (read from their installed Manifest when one is in effect, so an upgrade shows) and the plugins installed on this Host, as the
 * 成果库 reads its producers. A personal registration is still a project plugin (Pages and Todo are), so it is offered when it declares one.
 */
export function onboardingTakers<K extends OnboardingMaterialKind>(kind: K, project?: { id?: string; home: string }): OnboardingTaker<K>[] {
  return effectivePluginManifests(project?.id, project?.home).flatMap(manifest => {
    const action = manifest.actions?.find(item => intakeMaterial(item.action.intake, kind));
    if (!action) return [];
    const own = <D extends ActionDefinition>(ref: { capability_id: string }) => {
      const found = manifest.actions?.find(item => item.capability_id === ref.capability_id);
      return found && { ...found, provider_id: manifest.plugin_uuid } as D;
    };
    const material = intakeMaterial(action.action.intake, "drafts");
    const get = material && own<DraftActions["get"]>(material.get);
    const keep = material && own<DraftActions["keep"]>(material.keep);
    if (material && !(get && keep)) return [];
    return [{
      plugin_id: manifest.plugin_uuid,
      surface: manifest.plugin_uuid,
      name: pluginDisplayName(manifest, effectiveManifestText(manifest, project?.home)),
      take: { ...action, provider_id: manifest.plugin_uuid } as OnboardingTakes[K],
      ...(get && keep ? { drafts: { get, keep, item_kind: (action.action.intake as { item_kind: string }).item_kind } } : {}),
    }];
  });
}

/** The sample project has a fixed id; an older sample keeps the id it was made under. */
export const DEMO_PROJECT_ID = "molis-work-v1-demo";

/**
 * Initializes a bare project database with only the platform's root row and no plugin tables.
 */
export function seedDemoBoard(databasePath: string, projectId = DEMO_PROJECT_ID): void {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const store = new LocalProjectDatabase(databasePath);
  try {
    writeProjectRoot(store.db, projectId, new Date().toISOString());
    store.checkpoint();
  } finally {
    store.close();
  }
}
