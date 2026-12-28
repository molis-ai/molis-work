import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { PROJECTS_CONTRACT_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectCopyOwner } from "@molis-ai/molis-work-contracts/services/placement";
import { createProjectCopyJournal, executeProjectCopy, previewProjectCopy, type ProjectCopyPreviewView, type ProjectCopyReceipt, type ProjectCopySource } from "@molis-ai/molis-work-service-placement";
import { createAtomicFileDocument, readStorageSpace } from "@molis-ai/molis-work-storage";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

const copyJournalErrors = defineErrorCodes("host", { copy_space_refused: "forbidden" });
const errors = defineErrorCodes("host", { copy_space_invalid: "forbidden", copy_project_invalid: "invalid" });

/** Trusted target Home composition, without starting a Host, Runtime or sync loop. */
export function openProjectCopyJournal(home: string, targetSpaceId: string, authorize: () => void) {
  const root = resolve(home), directory = join(root, "placement");
  let opened = false;
  const check = () => {
    authorize();
    const space = readStorageSpace(root);
    if (space?.kind !== "personal" || space.spaceId !== targetSpaceId) throw copyJournalErrors.copy_space_refused("Copy target is outside the current personal space", { key: "common.error.forbidden" });
    if (opened) {
      try {
        const stat = lstatSync(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(directory) !== join(realpathSync(root), "placement")) throw copyJournalErrors.copy_space_refused("Copy receipt directory changed", { key: "common.error.forbidden" });
      } catch { throw copyJournalErrors.copy_space_refused("Copy receipt directory changed", { key: "common.error.forbidden" }); }
    }
  };
  check();
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw copyJournalErrors.copy_space_refused("Invalid copy receipt directory", { key: "common.error.forbidden" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") { check(); mkdirSync(directory, { mode: 0o700 }); }
    else throw error;
  }
  if (realpathSync(directory) !== join(realpathSync(root), "placement")) throw copyJournalErrors.copy_space_refused("Copy receipts are outside the target space", { key: "common.error.forbidden" });
  opened = true;
  const storage = createAtomicFileDocument(join(directory, "project-copies.json"), check);
  return createProjectCopyJournal(storage, targetSpaceId, check);
}

/** Open the copy journal read-only if it already exists on disk; never creates directories. */
function readExistingProjectCopyJournal(home: string, targetSpaceId: string, authorize: () => void) {
  const root = resolve(home);
  const directory = join(root, "placement");
  const file = join(directory, "project-copies.json");
  const check = () => {
    authorize();
    const space = readStorageSpace(root);
    if (space?.kind !== "personal" || space.spaceId !== targetSpaceId) {
      throw copyJournalErrors.copy_space_refused("Copy target is outside the current personal space", { key: "common.error.forbidden" });
    }
  };
  check();
  let dirStat;
  try { dirStat = lstatSync(directory); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || realpathSync(directory) !== join(realpathSync(root), "placement")) {
    throw copyJournalErrors.copy_space_refused("Invalid copy receipt directory", { key: "common.error.forbidden" });
  }
  try { lstatSync(file); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  return createProjectCopyJournal(createAtomicFileDocument(file, check), targetSpaceId, check);
}

/** Read-only lookup of one copy operation receipt without creating directories on a fresh target Home. */
export function readProjectCopyReceipt(home: string, targetSpaceId: string, operationId: string, authorize: () => void) {
  return readExistingProjectCopyJournal(home, targetSpaceId, authorize)?.get(operationId) ?? null;
}

/** Read-only lookup of target project IDs belonging to incomplete local-to-personal copies (never creates directories). */
export function readUnpublishedCopyProjectIds(home: string, targetSpaceId: string, authorize: () => void): ReadonlySet<string> {
  const journal = readExistingProjectCopyJournal(home, targetSpaceId, authorize);
  const unpublished = new Set<string>();
  if (!journal) return unpublished;
  for (const receipt of journal.list()) {
    if (receipt.state === "complete") continue;
    const published = new Set(receipt.published);
    for (const project of receipt.plan.projects) {
      if (!published.has(project.targetId)) unpublished.add(project.targetId);
    }
  }
  return unpublished;
}

export interface CopyableLocalProject {
  readonly project_id: string;
  readonly display_name: string;
  readonly plugins: readonly string[];
  readonly switched_off?: readonly string[];
}

export interface LocalProjectsCopyContext {
  readonly sourceHome: string;
  readonly targetHome: string;
  readonly targetSpaceId: string;
  readonly actorId: string;
  readonly sourceWithCatalog: LocalWebCatalogRunner;
  readonly targetWithCatalog: LocalWebCatalogRunner;
  readonly extraSources?: () => Promise<{ sources: readonly ProjectCopySource[]; close(): void }>;
  readonly extraTarget?: (ownerId: string, check: () => void) => { owner: ProjectCopyOwner; close(): void } | null;
  authorize(): void;
}

export interface LocalProjectsCopyPreviewResult {
  readonly preview: ProjectCopyPreviewView;
  readonly targetSpaceId: string;
  readonly projects: readonly CopyableLocalProject[];
}

export interface LocalProjectsCopyExecuteResult {
  readonly receipt: ProjectCopyReceipt;
  readonly status: "local_ready_pending_sync";
}

function assertSpaces(sourceHome: string, targetHome: string, targetSpaceId: string, authorize: () => void) {
  authorize();
  const source = readStorageSpace(sourceHome);
  const target = readStorageSpace(targetHome);
  if (!source || source.kind !== "local") throw errors.copy_space_invalid("Project copy source must be local", { key: "workbench.personal.error.local-source" });
  if (!target || target.kind !== "personal" || target.spaceId !== targetSpaceId) {
    throw errors.copy_space_invalid("Project copy destination changed", { key: "workbench.personal.error.target-changed" });
  }
  return { source, target };
}

/** Read-only listing of non-personal local projects eligible for explicit copy into the personal space. */
export async function listCopyableLocalProjects(
  sourceHome: string,
  sourceWithCatalog: LocalWebCatalogRunner,
  authorize: () => void,
): Promise<readonly CopyableLocalProject[]> {
  authorize();
  const source = readStorageSpace(sourceHome);
  if (!source || source.kind !== "local") throw errors.copy_space_invalid("Project copy source must be local", { key: "workbench.personal.error.local-source" });
  return sourceWithCatalog({ homeDirectory: sourceHome }, catalog => {
    authorize();
    return catalog
      .listProjects()
      .filter(project => !catalog.recycle.isRecycled(project.project_id))
      .map(project => {
        // Read both lists in one snapshot. A switch changes the copy even when membership is unchanged.
        const { plugins, switched_off } = catalog.projectPluginMembershipWithRevision(project.project_id);
        return {
          project_id: project.project_id,
          display_name: project.display_name,
          plugins,
          ...(switched_off?.length ? { switched_off } : {}),
        };
      })
      .sort((a, b) => a.project_id.localeCompare(b.project_id));
  });
}

function createProjectMetadataCopyOwner(
  byProject: ReadonlyMap<string, CopyableLocalProject>,
  sourceSpaceId: string,
  targetSpaceId: string,
  authorize: () => void,
): ProjectCopySource {
  const ownerId = PROJECTS_CONTRACT_ID;
  const kind = `${ownerId}:project`;
  const owner: ProjectCopyOwner = {
    kinds: Object.freeze([kind]),
    read(reference) {
      authorize();
      if (reference.kind !== kind) return null;
      const project = byProject.get(reference.id);
      if (!project || project.project_id !== reference.projectId) return null;
      return { key: JSON.stringify([project.project_id, "project"]), value: { spaceId: sourceSpaceId, project } };
    },
    snapshot(projectId) {
      authorize();
      const project = byProject.get(projectId);
      if (!project) throw errors.copy_project_invalid("Local project missing or recycled", { key: "workbench.personal.error.copy-missing" });
      return [{ key: JSON.stringify([project.project_id, "project"]), value: { spaceId: sourceSpaceId, project } }];
    },
    references() { authorize(); return []; },
    fork(asset, identity) {
      authorize();
      const raw = asset.value as { project: CopyableLocalProject };
      return {
        key: JSON.stringify([identity.targetProjectId, "project"]),
        value: {
          spaceId: targetSpaceId,
          project: {
            project_id: identity.targetProjectId,
            display_name: identity.targetTitle,
            plugins: [...raw.project.plugins],
            ...(raw.project.switched_off ? { switched_off: [...raw.project.switched_off] } : {}),
          },
        },
      };
    },
    apply() {
      // Target catalog staging & publishing are handled atomically by prepareProject/publishProject.
      authorize();
    },
  };
  return { ownerId, owner };
}

/**
 * Preview copying one or more local-space projects into the authenticated personal space.
 * Never modifies the local source or target Home, never touches sync policy or device switches.
 */
export async function previewLocalProjectsCopy(
  context: LocalProjectsCopyContext,
  projectIds: readonly string[],
): Promise<LocalProjectsCopyPreviewResult> {
  const { source } = assertSpaces(context.sourceHome, context.targetHome, context.targetSpaceId, context.authorize);
  if (!Array.isArray(projectIds) || projectIds.length === 0) {
    throw errors.copy_project_invalid("No local project selected", { key: "workbench.personal.error.select-project" });
  }
  const all = await listCopyableLocalProjects(context.sourceHome, context.sourceWithCatalog, context.authorize);
  const byId = new Map(all.map(item => [item.project_id, item]));
  const selected: CopyableLocalProject[] = [];
  for (const id of new Set(projectIds)) {
    const project = byId.get(id);
    if (!project) throw errors.copy_project_invalid(`Local project unavailable for copy: ${id}`, { key: "workbench.personal.error.copy-missing" });
    selected.push(project);
  }
  const extra = context.extraSources ? await context.extraSources() : { sources: [], close() {} };
  try {
    const metaSource = createProjectMetadataCopyOwner(byId, source.spaceId, context.targetSpaceId, context.authorize);
    const sources: ProjectCopySource[] = [metaSource, ...extra.sources.filter(item => item.ownerId !== metaSource.ownerId)];
    const preview = previewProjectCopy({
      sourceSpaceId: source.spaceId,
      projectIds: selected.map(item => item.project_id),
      sources,
      authorize: () => assertSpaces(context.sourceHome, context.targetHome, context.targetSpaceId, context.authorize),
    });
    return { preview: preview.view, targetSpaceId: context.targetSpaceId, projects: selected };
  } finally {
    extra.close();
  }
}

/**
 * Execute an explicitly confirmed local-to-personal multi-project copy with hidden staging,
 * atomic catalog publishing, idempotent operation receipts, and strict offline/full-quota support.
 */
export async function executeLocalProjectsCopy(
  context: LocalProjectsCopyContext,
  input: { projectIds: readonly string[]; fingerprint: string; operationId: string },
): Promise<LocalProjectsCopyExecuteResult> {
  const checkSpaces = () => assertSpaces(context.sourceHome, context.targetHome, context.targetSpaceId, context.authorize);
  const { source } = checkSpaces();
  if (typeof input.operationId !== "string" || !input.operationId.trim() || input.operationId.length > 160) {
    throw errors.copy_project_invalid("Invalid copy request identifier", { key: "common.error.invalid" });
  }
  if (typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(input.fingerprint)) {
    throw errors.copy_project_invalid("Copy preview not confirmed", { key: "workbench.personal.error.preview-copy" });
  }
  // A completed copy belongs to the authorized target. Its source may have been recycled since publication.
  // Read read-only before target Home initialization so a fresh personal Home never gets placement/ created prematurely.
  const done = readProjectCopyReceipt(context.targetHome, context.targetSpaceId, input.operationId, checkSpaces);
  if (done?.state === "complete") {
    const selected = new Set(input.projectIds);
    if (done.plan.sourceSpaceId !== source.spaceId || done.plan.targetSpaceId !== context.targetSpaceId
      || done.plan.fingerprint !== input.fingerprint || selected.size !== done.plan.projects.length
      || done.plan.projects.some(project => !selected.has(project.sourceId))) throw errors.copy_project_invalid("Selected projects differ from completed copy", { key: "workbench.personal.error.copy-mismatch" });
    checkSpaces();
    return { receipt: done, status: "local_ready_pending_sync" };
  }
  const all = await listCopyableLocalProjects(context.sourceHome, context.sourceWithCatalog, checkSpaces);
  const byId = new Map(all.map(item => [item.project_id, item]));
  const selected = [...new Set(input.projectIds)].map(id => {
    const project = byId.get(id);
    if (!project) throw errors.copy_project_invalid(`Local project unavailable for copy: ${id}`, { key: "workbench.personal.error.copy-missing" });
    return project;
  });
  if (!selected.length) throw errors.copy_project_invalid("No local project selected", { key: "workbench.personal.error.select-project" });
  const extra = context.extraSources ? await context.extraSources() : { sources: [], close() {} };
  try {
    const metaSource = createProjectMetadataCopyOwner(byId, source.spaceId, context.targetSpaceId, checkSpaces);
    const sources: ProjectCopySource[] = [metaSource, ...extra.sources.filter(item => item.ownerId !== metaSource.ownerId)];
    const preview = previewProjectCopy({
      sourceSpaceId: source.spaceId,
      projectIds: selected.map(item => item.project_id),
      sources,
      authorize: checkSpaces,
    });
    // Ensure the target personal Home baseline is initialized before creating placement/project-copies.json.
    await context.targetWithCatalog({ homeDirectory: context.targetHome }, () => { checkSpaces(); });
    const journal = openProjectCopyJournal(context.targetHome, context.targetSpaceId, checkSpaces);
    const receipt = await executeProjectCopy({
      operationId: input.operationId,
      sourceSpaceId: source.spaceId,
      targetSpaceId: context.targetSpaceId,
      projects: selected.map(project => ({ id: project.project_id, title: project.display_name })),
      fingerprint: input.fingerprint,
      preview,
      sources,
      journal,
      authorize: checkSpaces,
      target(ownerId, check) {
        if (ownerId === metaSource.ownerId) return { owner: metaSource.owner, close() {} };
        const resolved = context.extraTarget?.(ownerId, check);
        if (!resolved) throw new ActionError("actions.unavailable", `Missing target copy owner: ${ownerId}`, { text_key: "workbench.sync-error.project-copy-unsupported" });
        return resolved;
      },
      async prepareProject(project, check) {
        check();
        const sourceProject = byId.get(project.sourceId);
        if (!sourceProject) throw errors.copy_project_invalid("Local project missing or recycled", { key: "workbench.personal.error.copy-missing" });
        await context.targetWithCatalog({ homeDirectory: context.targetHome }, async catalog => {
          check();
          // Atomically create in hidden (recycled) state and reconcile exact plugin membership
          // in one catalog transaction so partial copies never surface (S-122) and retries stay complete.
          await catalog.stageHiddenProject({
            project_id: project.targetId,
            display_name: project.title,
            actor_id: context.actorId,
            plugins: sourceProject.plugins,
            switched_off: sourceProject.switched_off ?? [],
          }, check);
        });
        check();
      },
      async publishProject(project, check) {
        check();
        await context.targetWithCatalog({ homeDirectory: context.targetHome }, async catalog => {
          check();
          if (catalog.recycle.isRecycled(project.targetId)) {
            await catalog.commit(() => catalog.recycle.change({
              project_id: project.targetId,
              recycled: false,
              actor_id: context.actorId,
              operation_id: `copy-publish:${input.operationId}:${project.targetId}`,
            }, check));
          }
        });
        check();
      },
    });
    return { receipt, status: "local_ready_pending_sync" };
  } finally {
    extra.close();
  }
}
