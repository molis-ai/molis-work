import fs from "node:fs";
import path from "node:path";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { StorageOwner } from "@molis-ai/molis-work-storage";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { LocalHost } from "./local-host.js";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { createWebCatalogAccess } from "./web-routing.js";
import { projectPluginJudge } from "./project-plugin-state.js";
import { prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import { resolveConfiguredHome } from "./product-home.js";
import { spaceName } from "./personal-space.js";
import { visibleProjects } from "./team-project-scope.js";
import { catalogCallGate } from "./home-storage-lifetime.js";
import { workspacePathAuthorizer, type WorkspacePathCheck } from "./project-capabilities.js";

/** What the Home catalog reads of the Host it belongs to. */
export interface HostCatalogPorts {
  readonly host: Pick<LocalHost<never>, "assertProjectOpenForCatalog" | "projectClosingSignal" | "projects">;
  /** Throws once the Host is closing or closed. */
  assertRunning(): void;
  /** The Host's one storage owner of `home`, held for as long as the Host is. */
  storageOwner(home: string): StorageOwner;
  readonly checkWorkspacePath: WorkspacePathCheck;
  /** The option of the same name, read at each call; `undefined` when the Host was made without one. */
  readonly overviewProjectAccess: (caller: ActionCallContext, projectId: string) => boolean | undefined;
}

/**
 * The Home's project catalog as one Host holds it: the Web transport's borrowed access, the runner the platform's startup injects, and
 * every read of projects, folders and plugin membership that goes through them. Before a runner is injected, a Host with a Home answers
 * from no catalog (an empty list), never from a guess.
 */
export class HostHomeCatalog {
  /** The Home whose catalog this Host serves (personal planning); fixed once a runner is injected. */
  private planningHome?: string;
  private bound?: LocalWebCatalogRunner;
  /** Calls under way through any runner `configure` handed out; the Home is released only after they end. */
  private readonly calls = catalogCallGate();
  private web?: { home: string; access: ReturnType<typeof createWebCatalogAccess> };

  constructor(private readonly ports: HostCatalogPorts, homeDirectory: string | undefined) {
    this.planningHome = homeDirectory ? resolveConfiguredHome(homeDirectory) : undefined;
  }

  /** The Home this Host plans for, whether or not its catalog is bound yet. */
  get home(): string | undefined { return this.planningHome; }

  /** The runner the platform's startup injected, if it has. */
  get runner(): LocalWebCatalogRunner | undefined { return this.bound; }

  /** The injected runner and its Home, once the platform's startup bound one. */
  owner(): { home: string; run: LocalWebCatalogRunner } | undefined {
    return this.planningHome && this.runner ? { home: this.planningHome, run: this.runner } : undefined;
  }

  /** Runs `operation` on the bound catalog; `null` without one. */
  async run<T>(operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>): Promise<T | null> {
    const owner = this.owner();
    return owner ? owner.run({ homeDirectory: owner.home }, operation) : null;
  }

  /** A synchronous read of the Web transport's catalog, when it holds one. */
  read<T>(operation: (catalog: MolisWorkProjectCatalog) => T): T | undefined {
    return this.web?.access.read(operation);
  }

  /** The Web transport's catalog access, when it holds one. */
  get webAccess(): { home: string; access: ReturnType<typeof createWebCatalogAccess> } | undefined { return this.web; }

  /** A borrowed Web transport keeps the shared connection alive until its external Host closes. */
  ensureWebCatalog(home: string, open: Parameters<typeof createWebCatalogAccess>[1]) {
    this.ports.assertRunning();
    const canonicalHome = resolveConfiguredHome(home), storageOwner = this.ports.storageOwner(canonicalHome);
    if (!this.web) prepareMemoryHome(canonicalHome, storageOwner);
    return (this.web ??= { home: canonicalHome, access: createWebCatalogAccess(canonicalHome, options => open({ ...options, storageOwner })) }).access;
  }

  /** Platform startup injects the existing Catalog owner before accepting requests. */
  configure(home: string, withCatalog: LocalWebCatalogRunner): { home: string; run: LocalWebCatalogRunner } {
    this.ports.assertRunning();
    const canonicalHome = resolveConfiguredHome(home);
    if (this.planningHome && this.planningHome !== canonicalHome) throw new ActionError("actions.scope_mismatch", "Personal planning cannot bind to another home", { text_key: "common.error.forbidden" });
    const storageOwner = this.ports.storageOwner(canonicalHome);
    this.planningHome = canonicalHome;
    const run: LocalWebCatalogRunner = (options, operation) => this.calls.run(() => withCatalog({ ...options, storageOwner }, operation));
    this.bound = run;
    return { home: canonicalHome, run };
  }

  /** Keeps an original project incarnation and any current Runtime lease across a management write. */
  holdAuthorizationProject(reference: LocalHostProjectReference): () => void {
    const catalog = this.web;
    const project = (current: MolisWorkProjectCatalog) => {
      const record = current.getProject(reference.project_id);
      if (path.resolve(record.database_path) !== reference.storage_key || current.recycle.isRecycled(reference.project_id)) {
        throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
      }
      return record.created_at;
    };
    const created = catalog?.access.read(project);
    const closing = this.ports.host.projectClosingSignal(reference);
    return () => {
      this.ports.host.assertProjectOpenForCatalog(reference);
      closing?.throwIfAborted();
      if (catalog && catalog.access.read(project) !== created) throw new ActionError("actions.conflict", "Project changed during permission review", { text_key: "workbench.project.error.permissions-changed" });
    };
  }

  /** Which of the project's folders is at that place. It is known by its being put there, so that it is another once it was taken out and added again; the project's own default location only ever makes way for another default. */
  projectFolderAt(projectId: string, canonicalPath: string): { readonly id: string; readonly workspace_id: string } | undefined {
    return this.web?.access.read(current => {
      const folder = current.projectDirectories(projectId).directories.find(one => one.canonical_path === canonicalPath);
      const put = folder && folder.workspace_id !== current.defaultOutputDirectoryId(projectId) ? current.listWorkspaceMemberships().find(one => one.project_id === projectId && one.workspace_id === folder.workspace_id) : undefined;
      return folder && { id: put?.membership_id ?? folder.workspace_id, workspace_id: folder.workspace_id };
    });
  }

  /**
   * The project's folders as they are now and what of them the Assistant may read (C-03), for a look at a file that opens neither the project nor a plugin. The
   * project's own default location is looked in also after it made way for another default: nothing was taken back (`assistantFolderReplaced`). It is no folder of the
   * project any more (`former`), so nobody reads what is in it there.
   */
  assistantFileAccess(projectId: string) {
    const catalog = this.web;
    if (!catalog) throw new ActionError("actions.service_unavailable", "Project catalog unavailable", { text_key: "common.error.unavailable" });
    const folders = catalog.access.read(current => {
      assertPassiveProjectAvailable(catalog.home, projectId);
      const { directories } = current.projectDirectories(projectId), own = current.defaultOutputDirectory(projectId);
      return directories.some(one => one.workspace_id === own.workspace_id) ? directories : [...directories, { ...own, display_name: "", realpath_verified: true, access: "read" as const, default: false, state: "ok" as const, former: true as const }];
    });
    return { folders, authorizePath: workspacePathAuthorizer(this.ports.checkWorkspacePath, projectId, folders, { project_id: projectId, principal: { kind: "assistant" } }) };
  }

  /** The default folder of a project or of the personal space, when the Assistant may read it now. */
  assistantDefaultFolder(projectId: string): string | undefined {
    const id = this.web?.access.read(current => current.projectDirectories(projectId).directories.find(folder => folder.default)?.workspace_id);
    return id !== undefined && this.assistantFolders(projectId, id)[0]?.access ? id : undefined;
  }

  /**
   * The project's own default location, let go because the person made another folder the default: a round already there goes on, while the
   * project is available and the Assistant may still read that place.
   */
  assistantFolderReplaced(projectId: string, { workspace_id, canonical_path }: { workspace_id: string; canonical_path: string }): boolean {
    const catalog = this.web;
    if (!catalog?.access.read(current => current.defaultOutputDirectoryId(projectId) === workspace_id
      && !current.projectDirectories(projectId).directories.some(folder => folder.workspace_id === workspace_id))) return false;
    assertPassiveProjectAvailable(catalog.home, projectId);
    return this.ports.checkWorkspacePath({ projectId, workspaceId: workspace_id, folders: [{ workspace_id, canonical_path, realpath_verified: true, display_name: "" }], resourcePath: canonical_path,
      caller: { project_id: projectId, principal: { kind: "assistant" } } })?.verdict === "allow";
  }

  /**
   * The person can see their folder names. Only the selected project's live, UPS-readable roots are usable. A default location not made
   * yet is one of them, as for every other caller (SSC-17): it is made when a round starts in it (SSC-24), by `prepareFolder`.
   */
  assistantFolders(projectId: string, selected?: string) {
    const catalog = this.web;
    if (!catalog) throw new ActionError("actions.forbidden", "Project catalog unavailable", { text_key: "common.error.forbidden" });
    return catalog.access.read(current => {
      assertPassiveProjectAvailable(catalog.home, projectId);
      const { directories: folders, revision } = current.projectDirectories(projectId);
      const base = folders.find(folder => folder.default);
      const available = folders.filter(folder => !selected || folder.workspace_id === selected).map(folder => {
        const allowed = folder.state !== "missing" && folder.realpath_verified && this.ports.checkWorkspacePath({
          projectId, workspaceId: folder.workspace_id, folders, resourcePath: folder.canonical_path,
          caller: { project_id: projectId, principal: { kind: "assistant" } },
        })?.verdict === "allow";
        return { workspace_id: folder.workspace_id, name: folder.display_name, access: allowed ? folder.access : null,
          ...(selected && allowed && base ? { canonical_path: folder.canonical_path,
            ...(folder.state === "not_created" ? { prepareFolder: async () => { await catalog.access.withCatalog({ homeDirectory: catalog.home }, now => now.prepareWorkspaceDirectory(projectId, folder.workspace_id, "write")); } } : {}), directories: {
            revision, default: { workspace_id: base.workspace_id, canonical_path: base.canonical_path },
            folders: folders.map(({ workspace_id, canonical_path, access }) => ({ workspace_id, canonical_path, access })),
            instructions_trusted: false,
          } } : {}) };
      });
      if (!selected) {
        const known = new Set(available.map(row => row.workspace_id));
        for (const folder of current.listWorkspaceMemberships()) {
          if (known.has(folder.workspace_id) || folder.default) continue;
          known.add(folder.workspace_id);
          available.push({ workspace_id: folder.workspace_id, name: folder.workspace_name, access: null });
        }
      }
      return available;
    });
  }

  /** One read-write folder of the project as the catalog has it now (undefined when it is not one, or is read-only), for holding a command's folder. */
  readAuthorizationFolder(projectId: string, workspaceId: string) {
    const catalog = this.web;
    return catalog?.access.read(current => {
      assertPassiveProjectAvailable(catalog.home, projectId);
      const project = current.getProject(projectId);
      if (current.recycle.isRecycled(projectId)) throw new ActionError("actions.conflict", "Project was recycled", { text_key: "workbench.project.error.recycled" });
      const reference = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
      this.ports.host.assertProjectOpenForCatalog(reference);
      const folder = current.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId && item.access === "read_write");
      return { reference, created: project.created_at, folder };
    });
  }

  /** Read one membership snapshot through the held catalog immediately before delivering an overview. */
  currentProjectPluginReach(partitionId: string): ((pluginId: string) => boolean | undefined) | undefined {
    if (!this.web) return undefined;
    return this.web.access.ready
      ? this.web.access.read(catalog => projectPluginJudge(catalog, partitionId)) : () => false;
  }

  /** A retained passive binding must pass the catalog's current membership even after discovery. */
  partitionSyncMember(partitionId: string, pluginId: string): boolean {
    return this.currentProjectPluginReach(partitionId)?.(pluginId) === true;
  }

  /** Recheck the current catalog and this caller's project access immediately before data or model history is delivered. */
  overviewReadable(caller: ActionCallContext, candidates: readonly string[]): readonly string[] {
    if (this.web && !this.web.access.ready) return [];
    const live = this.web?.access.ready
      ? this.web.access.read(catalog => new Set(catalog.listPartitions().map(row => row.project_id))) : undefined;
    return candidates.filter(id => (!live || live.has(id)) && (this.ports.overviewProjectAccess(caller, id) ?? true));
  }

  /** The Home this Host serves the partitions of, once its catalog is bound; the Home's lists read its overview index. */
  overviewHome(): string | undefined { return this.runner ? this.planningHome : undefined; }

  /** Every partition of this Home, the personal space first, as the Home names them; none without a Home catalog. */
  async partitions(): Promise<Array<{ project_id: string; display_name: string }>> {
    const home = this.planningHome;
    if (!home || !this.runner) return [];
    const rows = await this.runner({ homeDirectory: home }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions()));
    return rows.map(row => ({ project_id: row.project_id, display_name: spaceName(row) }));
  }

  /** The catalog's projects that are not open now, the ones whose library is there; none without a catalog. */
  async closedProjects(): Promise<LocalHostProjectReference[]> {
    const home = this.planningHome;
    if (!home || !this.runner) return [];
    const open = new Set(this.ports.host.projects().filter(project => project.state !== "closing").map(project => project.storage_key));
    const rows = await this.runner({ homeDirectory: home }, catalog => visibleProjects(catalog.homeDirectory, catalog.listPartitions()));
    return rows.map(row => molisWorkHostProjectReference({ databasePath: row.database_path, projectId: row.project_id }))
      .filter(reference => !open.has(reference.storage_key) && fs.existsSync(reference.storage_key));
  }

  /** Does this project reach the plugin behind a provider? The one judgement actions use (`projectPluginJudge`), by the injected catalog. */
  async projectPluginReach(projectId: string): Promise<(pluginId: string) => boolean | undefined> {
    const home = this.planningHome;
    if (!this.runner || !home) throw hostErrors.catalog_unavailable("Project catalog is not ready", { key: "workbench.project.error.catalog-pending" });
    return this.runner({ homeDirectory: home }, catalog => projectPluginJudge(catalog, projectId));
  }

  /** Ends the catalog calls under way, then the Web transport's access. */
  async close(): Promise<void> {
    await Promise.all([this.calls.close(), this.web?.access.close()]);
  }
}
