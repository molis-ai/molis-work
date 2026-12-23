import type { ProjectDeletionRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginTextOwner, say, t, tryOwnedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectDirectoryWords, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { pluginManifestRevision } from "./partition-plugin-scope.js";
import type { HostProjects } from "./project-host-ports.js";
import { directoryWordResolver } from "./ui-text-provider.js";

type CommittedDeletion = Readonly<Pick<ProjectDeletionRecord, "deletion_id" | "project_id">>;

/**
 * An owner cannot clear the project's data in this process right now, though the data is still its to clear: the
 * service that holds it belongs to another process (the Agent runtime, the search index of a running Host), or this
 * process has no such service at all. It is not a failure: the step stays pending in the receipt, and a process that
 * has the service runs it.
 *
 * `elsewhere` tells the two apart. True: the service is another process's for good (a CLI or a forwarding stdio MCP
 * never runs the Agent runtime), so waiting here changes nothing. False: this process would clear it and only has to
 * wait (another process is using the runtime right now), so a retry here can succeed.
 */
export class ProjectDeletedDeferred extends Error {
  readonly code = "host.project_deleted_deferred";
  constructor(message: string, readonly elsewhere = false) { super(message); this.name = "ProjectDeletedDeferred"; }
}

/**
 * The priority of the steps that forget the project's work records (the `observation` block: the records and their evaluation). They run after
 * every other step, since any other step may still record work of the project; the file-level step and a running service that takes it over
 * by id both carry it.
 */
export const WORK_RECORDS_PRIORITY = 10;

export interface ProjectDeletedOwner {
  /** Stable name; the deletion receipt records one step under it. */
  readonly id: string;
  /** What goes with the project; null for internal cleanup such as closing a runtime. */
  readonly label: string | TextRef | null;
  /** Projects the label from this owner's exact source in the request's language. */
  readLabel?(): string;
  /** Owners run in ascending order of this (default 0), those with the same value in registration order. */
  readonly priority?: number;
  /**
   * True when what this owner keeps for the project stays valid while the project stays in the catalog under the same id:
   * the demo's reset keeps its panels and Runtime bindings, and the Sessions they name (a live terminal goes on recording
   * into its Session). Such an owner is left alone by `clearAll(…, { rebuild: true })`; a deletion, and the fixed-id demo made
   * again after one, clear it like the others.
   */
  readonly survivesRebuild?: boolean;
  /** False once the service that registered this owner has been closed; such an owner is dropped, not run. */
  alive?(): boolean;
  /**
   * Throws `ProjectDeletedDeferred` when this owner cannot clear data in this process right now, and changes nothing.
   * Clearing a project id that exists again (the demo's rebuild) asks every owner first, so it refuses before it has
   * cleared a part. The error says whether the service is another process's for good (`elsewhere`) or only busy.
   */
  check?(): void | Promise<void>;
  /**
   * Clears this owner's data of the project. Idempotent: running it again after it succeeded changes nothing, because a
   * failed receipt is retried and the fixed-id demo project is cleared before it is made again. Throws when something is
   * left; the step then stays pending in the receipt. Deletion identity comes only from the Catalog's committed receipt;
   * demo reset has no deletion receipt and must still refer to a current project.
   */
  clear(projectId: string, deletion?: CommittedDeletion): void | Promise<void>;
}

/** What the deletion needs from the owners: who is registered, and a way to run one of them. */
export interface ProjectDeletedPort {
  /** The owners that clear data of a deleted project, in the order they run. */
  owners(): ReadonlyArray<{ id: string; label: string | TextRef | null }>;
  /**
   * Runs one owner. False when no such owner is registered in this process: the step stays pending, with the error it
   * last had, for a process that has the owner.
   */
  clear(ownerId: string, projectId: string, deletion?: CommittedDeletion): Promise<boolean>;
  /**
   * Throws `ProjectDeletedDeferred` naming the owners that cannot clear in this process right now; clears nothing. With
   * `leaveElsewhere`, an owner whose service is another process's for good is not named: only owners that merely have to
   * wait (the service is in use right now, so a retry here can succeed) refuse.
   */
  ready(options?: { leaveElsewhere?: boolean; rebuild?: boolean }): Promise<void>;
  /**
   * Runs every owner for a project id that is not in the catalog, or that stays in it under the same id (the demo's
   * rebuild); collects every failure. Each owner is checked first (`ready`), so a call that cannot clear a part refuses
   * before clearing any. With `skipDeferred`, an owner that cannot clear here is left out instead: for a project id
   * whose earlier deletion already ran that owner. With `leaveElsewhere`, only an owner whose service is another
   * process's for good is left out. With `rebuild`, the project stays in the catalog with its panels and bindings (the
   * demo's reset): owners that declare `survivesRebuild` are neither asked nor cleared, and are not among those left out.
   * Returns the owners left out; the caller says so.
   */
  clearAll(projectId: string, options?: { skipDeferred?: boolean; leaveElsewhere?: boolean; rebuild?: boolean }): Promise<string[]>;
}

/**
 * The owners registered for one Home. An owner registered again under the same id takes over its place (a live service
 * replaces the file-level clean-up of the same data); disposing it brings the earlier one back.
 */
export class ProjectDeletedHooks implements ProjectDeletedPort {
  private readonly stacks = new Map<string, ProjectDeletedOwner[]>();
  private readonly dynamicBase = new Map<string, ProjectDeletedOwner>();
  private lastRevision = -1;
  private hasBase = false;

  constructor(private readDynamicBase?: () => readonly ProjectDeletedOwner[]) {}

  /** Whether the Home's own owners are in it (`projectDeletedHooksFor` puts them there before anything is read or cleared). */
  get based(): boolean { return this.hasBase; }

  /**
   * Puts the Home's own owners in, once: `declared` is read again after each plugin change, `fixed` stays. They take the places they have
   * in a registry that started with them: first in order, and under a service's owner of the same id that was registered before.
   */
  addBase(declared: () => readonly ProjectDeletedOwner[], fixed: readonly ProjectDeletedOwner[]): void {
    if (this.hasBase) return;
    // Read before anything changes: a Home that cannot be read now leaves the registry as it was, to be asked again.
    const first = declared(), registered = [...this.stacks];
    this.stacks.clear();
    this.readDynamicBase = declared;
    this.lastRevision = pluginManifestRevision;
    this.putDynamic(first);
    for (const owner of fixed) this.register(owner);
    for (const [id, stack] of registered) this.stacks.set(id, [...this.stacks.get(id) ?? [], ...stack]);
    this.hasBase = true;
  }

  private syncDynamicBase(): void {
    // The revision advances on every change, even before a grouped notification reaches live subscribers.
    if (!this.readDynamicBase || this.lastRevision === pluginManifestRevision) return;
    this.lastRevision = pluginManifestRevision;
    for (const [id, previous] of this.dynamicBase) {
      const stack = this.stacks.get(id);
      if (!stack) continue;
      const at = stack.indexOf(previous);
      if (at >= 0) stack.splice(at, 1);
      if (!stack.length) this.stacks.delete(id);
    }
    this.dynamicBase.clear();
    this.putDynamic(this.readDynamicBase());
  }

  private putDynamic(owners: readonly ProjectDeletedOwner[]): void {
    for (const owner of owners) {
      const stack = this.stacks.get(owner.id) ?? [];
      stack.unshift(owner);
      this.stacks.set(owner.id, stack);
      this.dynamicBase.set(owner.id, owner);
    }
  }

  register(owner: ProjectDeletedOwner): () => void {
    const stack = this.stacks.get(owner.id) ?? [];
    stack.push(owner);
    this.stacks.set(owner.id, stack);
    return () => {
      const current = this.stacks.get(owner.id);
      if (!current) return;
      const at = current.indexOf(owner);
      if (at >= 0) current.splice(at, 1);
      if (!current.length) this.stacks.delete(owner.id);
    };
  }

  /** The owners a call clears: all of them, or without those whose data stays valid for a project that stays (`rebuild`). */
  private owned(rebuild: boolean | undefined): ReadonlyArray<ProjectDeletedOwner> {
    return rebuild ? this.owners().filter(owner => owner.survivesRebuild !== true) : this.owners();
  }

  owners(): ReadonlyArray<ProjectDeletedOwner> {
    this.syncDynamicBase();
    for (const [id, stack] of this.stacks) {
      for (let at = stack.length - 1; at >= 0; at -= 1) if (stack[at]!.alive?.() === false) stack.splice(at, 1);
      if (!stack.length) this.stacks.delete(id);
    }
    return [...this.stacks.values()].map(stack => stack[stack.length - 1]!)
      .map((owner, position) => ({ owner, position }))
      .sort((a, b) => (a.owner.priority ?? 0) - (b.owner.priority ?? 0) || a.position - b.position)
      .map(item => item.owner);
  }

  async clear(ownerId: string, projectId: string, deletion?: CommittedDeletion): Promise<boolean> {
    const owner = this.owners().find(item => item.id === ownerId);
    if (!owner) return false;
    await owner.clear(projectId, deletion);
    return true;
  }

  async ready(options: { leaveElsewhere?: boolean; rebuild?: boolean } = {}): Promise<void> {
    const waiting: string[] = [];
    let elsewhere = true;
    for (const owner of this.owned(options.rebuild)) {
      try { await owner.check?.(); }
      catch (error) {
        if (!(error instanceof ProjectDeletedDeferred)) throw error;
        if (options.leaveElsewhere && error.elsewhere) continue;
        waiting.push(owner.id);
        elsewhere = elsewhere && error.elsewhere;
      }
    }
    if (waiting.length) throw new ProjectDeletedDeferred(`Project cleanup pending for ${waiting.join(", ")}`, elsewhere);
  }

  async clearAll(projectId: string, options: { skipDeferred?: boolean; leaveElsewhere?: boolean; rebuild?: boolean } = {}): Promise<string[]> {
    if (!options.skipDeferred) await this.ready({ leaveElsewhere: options.leaveElsewhere, rebuild: options.rebuild });
    const failures: Error[] = [], left: string[] = [];
    for (const owner of this.owned(options.rebuild)) {
      try {
        await owner.check?.();
        await owner.clear(projectId);
      } catch (error) {
        if (error instanceof ProjectDeletedDeferred && (options.skipDeferred || (options.leaveElsewhere && error.elsewhere))) { left.push(owner.id); continue; }
        failures.push(new Error(`Project cleanup failed for ${owner.id}`, { cause: error }));
      }
    }
    if (failures.length) throw new AggregateError(failures, "Project cleanup failed");
    return left;
  }
}

// A catalog opened without a Host (the CLI, an MCP call) runs the owners a Host added while it ran (user decision 2026-12-21).
const registries = homeSlot("project-deleted-owners", () => new ProjectDeletedHooks(), { lifetime: "process" });

/** One Home's registry in this process, as `project-deletion-service.ts` completes it. It outlives a Host and needs no per-Home listener. */
export const projectDeletedRegistry = (homeDirectory: string): ProjectDeletedHooks => homeTable(homeDirectory, registries);

/**
 * For a service that only adds what it clears itself. It cannot read or run the owners: the Home's own may not be in yet, and a deletion
 * that ran without them would leave their data (`projectDeletedHooksFor`).
 */
export const projectDeletedRegistrar = (homeDirectory: string): Pick<ProjectDeletedHooks, "register"> => projectDeletedRegistry(homeDirectory);

/**
 * A deleted project's open runtime is closed first, whichever way the project was deleted (the Web page closes it
 * before asking; MCP and the demo's remove and rebuild do not). Closing stops what the project's runtime runs
 * (generated plugins, Plugin Studio's runners) and lets go of its database, so a project made again under the same path
 * never meets the old, unlinked database through a runtime that was left open.
 */
export function registerProjectRuntimeOwner(host: HostProjects, home: string): () => void {
  return projectDeletedRegistrar(home).register({
    id: "project-runtime",
    label: null,
    priority: -10,
    alive: () => host.lifecycle() === "running",
    async clear(projectId) {
      for (const runtime of host.projects().filter(row => row.project_id === projectId)) await host.closeProject(runtime.storage_key);
    },
  });
}

type DeletionLabel = string | TextRef;

/** Platform words and original author text need no plugin reader. A plugin label uses its exact registration below. */
export function ownerLabel(owner: Pick<ProjectDeletedOwner, "label" | "readLabel">): string {
  if (owner.readLabel) return owner.readLabel();
  if (typeof owner.label === "string" || owner.label === null) return owner.label ?? "";
  const ref = tryOwnedTextRef(owner.label, WORKBENCH_TEXT_OWNER);
  return ref ? say.text(ref) : "";
}

function pluginLabel(label: DeletionLabel, manifest: PluginManifest, reader: PluginTextReader | null): string {
  if (typeof label === "string") return label;
  const ref = tryOwnedTextRef(label, pluginTextOwner(manifest));
  if (ref && "literal" in ref) return ref.literal;
  const fallback = t.text("workbench.project-deletion.data");
  return ref && "key" in ref ? directoryWordResolver(reader)(ref, fallback) : fallback;
}

/** Closing this deletion owner's registration releases the reader that came with it. */
export function projectDataLabel(label: DeletionLabel, manifest: PluginManifest, reader: PluginTextReader | null) {
  return { label, readLabel: () => pluginLabel(label, manifest, reader) };
}

/** The wrapping sentence is the platform's; the name and detail each come from this exact declaration. */
export function namedProjectDataLabel(key: string, manifest: PluginManifest, reader: PluginTextReader | null, detail?: DeletionLabel) {
  return {
    label: { key },
    readLabel: () => t.text(key, {
      name: projectDirectoryWords(manifest, directoryWordResolver(reader)).name,
      ...(detail === undefined ? {} : { detail: pluginLabel(detail, manifest, reader) }),
    }),
  };
}
