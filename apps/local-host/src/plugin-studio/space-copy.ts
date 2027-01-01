import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { installIdentity, platformRefusal } from "@molis-ai/molis-work-plugin-runtime";
import { ensureStorageSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import { copyHomes } from "../copy-homes.js";
import { type PluginPlatformHome, pluginCatalogFor } from "../home-side.js";
import { readPartitionReachSync } from "../partition-plugin-scope.js";
import { spaceName } from "../personal-space.js";
import { readProjectArrival } from "../project-arrival.js";
import { MolisWorkProjectCatalog } from "../project-catalog.js";
import { projectPluginJudge } from "../project-plugin-state.js";
import { catalogAuthorities, visibleProjects } from "../team-project-scope.js";
import { pluginPackageText } from "../ui-text-provider.js";
import { isWebLocale } from "../web-locale.js";
import { packageWords } from "./package-words.js";
import { type CopiedPlugin, type CopiedSpace, copyPlugin, copyTakes, NoRoomForCopy, type PluginCopy } from "./sandbox-copy.js";
import { type InstalledPackageRef, type RoomPlugin, SandboxRoom } from "./sandbox-room.js";
import { quietly, sandboxStopped } from "./sandbox-space.js";

// A copy of one of the person's spaces, for them to try a draft on (S-studio-sandbox-contained, decided 2027-01-01). What the draft's own plugin
// keeps in that space is in a Home of its own, where the draft runs as on any copy (`SandboxSpace`). What the plugins it declares it works with
// keep there is in a room of its own (`SandboxRoom`), which has that one project and goes with the copy. `sandbox.ts` holds the one that stands.

const asPlugin = ({ plugin_uuid }: PluginManifest): CopiedPlugin => ({ plugin_uuid, install_id: installIdentity({ plugin_uuid }) });
export const nameOf = (home: string, manifest: PluginManifest, locale: string | null): string => packageWords(manifest, pluginPackageText(manifest, home), locale)(manifest.name, manifest.name_text);

// ---- whose spaces ------------------------------------------------------------------------------------------------------------------------

/** A space the person may open now. `uses`: those of the plugins asked about that are on in it. */
export interface OpenSpace extends CopiedSpace { readonly uses: ReadonlySet<string> }

/** The one they were in last stands first. */
export async function openSpaces(home: string, locale: string | null, plugins: readonly PluginManifest[]): Promise<OpenSpace[]> {
  const { projects } = readProjectArrival(home), opened = (id: string) => Date.parse(projects[id]?.last_opened_at ?? "") || 0;
  const spaces = await pluginCatalogFor(home)?.({ homeDirectory: home }, catalog => visibleProjects(home, catalog.listPartitions()).map((row): OpenSpace => {
    const reaches = projectPluginJudge(catalog, row.project_id), named = () => spaceName(row);
    return { partition_id: row.project_id, name: isWebLocale(locale) ? runWithLocale(locale, named) : named(), uses: new Set(plugins.flatMap(({ plugin_uuid }) => reaches(plugin_uuid) === true ? [plugin_uuid] : [])) };
  }));
  return (spaces ?? []).sort((a, b) => opened(b.partition_id) - opened(a.partition_id));
}

/** Whether they may open it still. What cannot be found out is no. */
export function mayOpen(home: string, partitionId: string): boolean {
  try { return readPartitionReachSync(home, partitionId)?.recycled === false && visibleProjects(home, [{ project_id: partitionId }]).length > 0; }
  catch { return false; }
}

// ---- what they press for -----------------------------------------------------------------------------------------------------------------

const calls = new AsyncLocalStorage<{ pressed: boolean }>();

/**
 * One call of the page that looks at a copy. Whatever a plugin does in it comes back to the Host inside it (`HostCall`), however many plugins it
 * goes through. It is over once it is answered: what a plugin goes on with after that is its own doing, and so is all that no call is behind.
 */
export async function asPageCall<T>(pressed: boolean, call: () => Promise<T>): Promise<T> {
  const own = { pressed };
  try { return await calls.run(own, call); } finally { own.pressed = false; }
}

const mayAskModel = (): void => {
  if (calls.getStore()?.pressed !== true) throw platformRefusal(new ActionError("plugin_builder.copy_model_press", "On a copy a model answers only a call the person pressed for", { kind: "unavailable", text_key: "workbench.plugin-studio.error.copy-model-press" }));
};

// ---- the copy ----------------------------------------------------------------------------------------------------------------------------

/** In the copy nobody's leave is asked for what is done to it. Whether the person may have it at all is asked of their own Home (`mayOpen`). */
const onTheCopy = (status: TeamSpaceStatus, projectId: string): TeamSpaceStatus => ({
  ...status, readOnly: false, abilities: Object.fromEntries(Object.keys(status.abilities).map(name => [name, true])) as unknown as TeamSpaceStatus["abilities"],
  projectAccess: [{ projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 0 }],
});

/** An empty Home that is that of the person's for what is copied into it: it has their space's identity, which every library carries, and the one project. Nothing is on in it. */
async function takePlace(person: string, { partition_id, name }: CopiedSpace, home: string): Promise<void> {
  const descriptor = readStorageSpace(person);
  if (descriptor) ensureStorageSpace(home, descriptor);
  const catalog = await MolisWorkProjectCatalog.open({ homeDirectory: home });
  try {
    if (partition_id !== PERSONAL_SPACE_PROJECT_ID) await catalog.ensureCopiedProject({ project_id: partition_id, display_name: name, actor_id: LOCAL_PERSON_ACTOR_ID });
    const { plugins } = catalog.projectPluginMembershipWithRevision(partition_id);
    if (plugins.length) catalog.setPartitionPlugins(partition_id, LOCAL_PERSON_ACTOR_ID, { changes: plugins.map(plugin_id => ({ plugin_id, enabled: false })) });
  } finally { catalog.close(); }
}

/** The plugins beside the draft, the room they run in, and its Home. */
interface Peers { readonly room: SandboxRoom; readonly home: string; readonly plugins: readonly RoomPlugin[]; readonly release: () => void }

export class SpaceCopy {
  /** The Home in which the draft finds what its own plugin keeps in the space. */
  readonly home: string;
  /** Nothing was kept there yet. */
  empty = true;
  readonly #released: () => void;
  #peers: Peers | undefined;
  #closed = false;

  /** `folder`: an empty one of the copy's own, which whoever made it removes. */
  constructor(private readonly person: PluginPlatformHome, readonly space: OpenSpace, private readonly folder: string) {
    this.home = join(folder, "own");
    mkdirSync(this.home, { mode: 0o700 });
    this.#released = copyHomes.bind(this.home, { person, mayAskModel });
  }

  get beside(): readonly RoomPlugin[] { return this.#peers?.plugins ?? []; }

  /** Throws `NoRoomForCopy` before anything is made where the disk `at` would not hold all of it. */
  static assertFits(home: string, space: OpenSpace, own: CopiedPlugin, beside: readonly PluginManifest[], at: string): void {
    const taken = [own, ...beside.filter(({ plugin_uuid }) => space.uses.has(plugin_uuid)).map(asPlugin)].reduce((sum, plugin) => sum + copyTakes(home, plugin, space), 0);
    const { bavail, bsize } = statfsSync(at), short = taken - bavail * bsize;
    if (short > 0) throw new NoRoomForCopy(short);
  }

  async take(own: CopiedPlugin, signal: AbortSignal): Promise<void> {
    this.empty = !existsSync((await this.#copy(this.person.directory, own, this.home, signal)).library);
  }

  /**
   * Has these plugins beside the draft, and no other. The room they run in stands for as long as they are the same. With others there is a new one,
   * into which those that stay bring what they keep in the copy by now, and those that come what they keep in the space.
   */
  async bring(packages: readonly InstalledPackageRef[], signal: AbortSignal): Promise<void> {
    const ids = (plugins: readonly { readonly manifest: PluginManifest }[]) => plugins.map(({ manifest }) => manifest.plugin_uuid), had = new Set(ids(this.beside)), before = this.#peers;
    if (packages.length === had.size && ids(packages).every(id => had.has(id))) return;
    this.#peers = packages.length ? await this.#open(packages, had, signal) : undefined;
    await this.#leave(before);
  }

  async #open(packages: readonly InstalledPackageRef[], had: ReadonlySet<string>, signal: AbortSignal): Promise<Peers> {
    const { person, space } = this, { partition_id } = space, before = this.#peers?.home;
    let home = "", release = () => {};
    const room = new SandboxRoom(person, () => this.folder, { space, person, mayAskModel, fill: async into => {
      home = into;
      const authority = catalogAuthorities.get(person.directory), status = () => { const now = authority!.currentStatus?.(); return now ? onTheCopy(now, partition_id) : null; };
      if (authority) release = catalogAuthorities.bind(into, { assertCurrent: () => authority.assertCurrent(), currentStatus: status, readStatus: async () => onTheCopy(await authority.readStatus(), partition_id) });
      await takePlace(person.directory, space, into);
      for (const { manifest } of packages) {
        const from = had.has(manifest.plugin_uuid) ? before : space.uses.has(manifest.plugin_uuid) ? person.directory : undefined;
        if (from) await this.#copy(from, asPlugin(manifest), into, signal);
      }
    } });
    const opened = (plugins: readonly RoomPlugin[]): Peers => ({ room, home, plugins, release });
    try {
      if (this.#closed) throw sandboxStopped();
      return opened((await quietly(() => room.project(packages, signal))).plugins);
    } catch (error) { await this.#leave(opened([])); throw error; }
  }

  /** What was made sure to fit in and does not any more is not there in part. */
  async #copy(from: string, plugin: CopiedPlugin, into: string, signal: AbortSignal): Promise<PluginCopy> {
    signal.throwIfAborted();
    const copy = await copyPlugin(from, plugin, this.space, into, signal, 1);
    if (copy.files_left_out) throw new NoRoomForCopy(1);
    return copy;
  }

  async #leave(peers: Peers | undefined): Promise<void> {
    await peers?.room.close();
    peers?.release();
  }

  /** Nothing of it runs any more; its folder may go. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#leave(this.#peers);
    this.#released();
  }
}
