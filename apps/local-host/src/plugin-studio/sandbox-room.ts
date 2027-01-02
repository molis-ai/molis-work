import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type ActionClient, ActionError, actionReachesAudience, type ActionView, isSubjectReader, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MAINLINE_PROVIDER_ID, mainlineActions, type ObjectOpenResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { type HostCompleteText, hostTextGeneration, textModelRequired } from "@molis-ai/molis-work-service-models";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { copyHomes } from "../copy-homes.js";
import type { PluginPlatformHome } from "../home-side.js";
import { molisWorkHostProjectReference } from "../host-project-reference.js";
import { pluginRoomInstallOf } from "../plugin-install-composition.js";
import { PluginPackageStore } from "../plugin-package-store.js";
import { preinstalledPackageOf } from "../preinstalled-packages.js";
import { MolisWorkProjectCatalog } from "../project-catalog.js";
import type { RoomHost } from "../room-host.js";
import { untriedInRoom } from "../room-reach.js";
import { installHostUiText } from "../ui-text-provider.js";
import type { LocalWebCatalogRunner } from "../web-project-settings.js";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import type { CopiedSpace } from "./sandbox-copy.js";
import { quietly } from "./sandbox-space.js";

/** The kinds of object a plugin keeps: those it declares for the workbench to draw, and those it reads for whoever refers to one. */
export const kindsOf = ({ presentation, actions }: PluginManifest): readonly string[] =>
  [...new Set([...(presentation?.objects ?? []).map(({ kind }) => kind), ...(actions ?? []).flatMap(({ action }) => action && isSubjectReader(action) ? action.subject_kinds : [])])];

/** An installed plugin as a draft's sandbox takes it along: which one, and the exact contents it is installed with. */
export interface InstalledPackageRef { readonly manifest: PluginManifest; readonly package_digest: string }

/** One of them, running in the room, or why it does not. */
export interface RoomPlugin {
  readonly manifest: PluginManifest;
  readonly problem?: unknown;
  call(capability_id: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  /** The entry of its own that goes by this id, as the workbench names it where it opens; null where there is none. */
  entry(id: string, signal?: AbortSignal): Promise<{ readonly title: string } | null>;
}

/** A part of the platform (`system.*`), as the platform of the room does it. `wanted`: the draft calls it; the others are reads that a plugin is offered too, for whoever tests it to see what came of that. */
export interface RoomPlatform {
  readonly provider_id: string;
  readonly title: string;
  readonly actions: readonly (Pick<ActionView, "capability_id" | "operation" | "action"> & { readonly wanted: boolean; call(input: unknown, signal?: AbortSignal): Promise<unknown> })[];
}

/**
 * What makes a room that of a copy (`space-copy.ts`): its one project goes by the id of the space of the person's that is copied, and the plugins in
 * it find what they keep there. Nothing of it is told outside, and it is closed with the copy.
 */
export interface RoomCopy {
  readonly space: Pick<CopiedSpace, "partition_id">;
  /** Puts the copy into the room's empty Home, before anything runs on it. */
  fill(home: string): Promise<void>;
}

/** Outside every call: the room serves the sandboxes after the one whose call made it, and nothing it starts is a part of that call. */
const outsideCalls = AsyncLocalStorage.snapshot();

/** How long the room stands empty before it is taken down: a build that is tested again and again finds it standing. */
const EMPTY_MS = 5 * 60_000;

interface Opened { readonly host: RoomHost; readonly home: string; readonly withCatalog: LocalWebCatalogRunner; readonly released?: () => void }

/**
 * Where the plugins a draft works with run while it is tried (S-studio-sandbox-contained): a Host like the person's own, in a Home that is
 * empty and temporary. There they have the services they have when installed, but for what reaches beyond the room: no network, no other program
 * and nothing of this computer (`pluginRoomInstallOf`). Nothing of the person's is there: no account, no secret, no file, no data. Each sandbox
 * gets a project of its own in it, which goes with the sandbox, so what one of them does never shows in another. There is one room for a Home;
 * it is made when a draft first needs a plugin beside it.
 */
export class SandboxRoom {
  #opened: Promise<Opened> | undefined;
  #using = 0;
  #empty: NodeJS.Timeout | undefined;
  #closed = false;

  /** `folder`: the sandbox's own temporary folder, which only this user can enter. */
  constructor(private readonly person: PluginPlatformHome, private readonly folder: () => string, private readonly copy?: RoomCopy) {}

  /** What is done on a copy is told nobody, and takes the room for the Home it is in, in whosever call it is done. */
  #in<T>(home: string, work: () => T): T { return this.copy ? quietly(() => runWithMolisWorkHome(home, work)) : work(); }

  /**
   * A new project with these plugins in it. One that cannot be there says why; the others are. `wanted`: what the draft calls besides, which the room's
   * own platform does where it offers it to a plugin: on what is in the room, and never where it would reach out of it or look at this computer.
   */
  async project(packages: readonly InstalledPackageRef[], signal?: AbortSignal, wanted: ReadonlySet<string> = new Set()): Promise<{ readonly plugins: readonly RoomPlugin[]; readonly platform: readonly RoomPlatform[]; close(): void }> {
    clearTimeout(this.#empty);
    this.#using += 1;
    let left = false, leave = () => {};
    const close = () => {
      if (left) return;
      left = true;
      this.#using -= 1;
      leave();
      if (this.#using || this.#closed) return;
      this.#empty = setTimeout(() => { void this.#takeDown(); }, EMPTY_MS);
      this.#empty.unref();
    };
    try {
      const opened = await (this.#opened ??= outsideCalls(() => this.copy ? quietly(() => this.#open()) : this.#open()).catch(error => { this.#opened = undefined; throw error; }));
      signal?.throwIfAborted();
      const { host, withCatalog, home } = opened;
      return await this.#in(home, async () => {
        const reference = await withCatalog({ homeDirectory: home }, async catalog => {
          const project_id = this.copy?.space.partition_id ?? (await catalog.createProject({ display_name: "Sandbox", actor_id: LOCAL_PERSON_ACTOR_ID })).project_id;
          return molisWorkHostProjectReference({ projectId: project_id, databasePath: catalog.getProject(project_id).database_path });
        });
        if (!this.copy) leave = () => { void this.#forget(opened, reference); };
        // A package is put only into a project that is open, and nothing else of the room's opens this one before the first of them is there.
        await host.withProject(reference, () => undefined);
        signal?.throwIfAborted();
        const plugins: RoomPlugin[] = [];
        const invoke = (provider_id: string, capability_id: string, input: unknown, asked?: AbortSignal) => this.#in(home, async () =>
          (host.actionClient(reference) as ActionClient).invoke(await host.localPersonContext(reference, asked), { capability_id, provider_id }, input));
        for (const { manifest, package_digest } of packages) {
          const at: Pick<RoomPlugin, "call" | "entry"> = {
            call: (capability_id, input, asked) => invoke(manifest.plugin_uuid, capability_id, input, asked),
            entry: async (id, asked) => {
              // An id is of one kind. Under the others there is nothing by it; anything else that goes wrong is not the same as nothing there.
              for (const kind of kindsOf(manifest)) {
                const found = await invoke(MAINLINE_PROVIDER_ID, mainlineActions.open.capability_id, { subject: { kind, id } }, asked)
                  .catch((error: unknown) => { if (error instanceof ActionError && actionErrorKind(error) === "not_found") return null; throw error; }) as ObjectOpenResult | null;
                if (found?.target) return { title: found.title };
              }
              return null;
            },
          };
          try {
            await this.#add(opened, reference, manifest, package_digest);
            await this.#answers(opened, reference, manifest);
            plugins.push({ manifest, ...at });
          } catch (error) { plugins.push({ manifest, ...at, problem: error }); }
          signal?.throwIfAborted();
        }
        const offered = wanted.size && !this.copy ? (await host.actionClient(reference).discover(await host.localPersonContext(reference, signal))).filter(view => view.provider.kind === "system" && actionReachesAudience(view.action, "plugin") && !untriedInRoom(view)) : [];
        const calls = new Set(offered.filter(({ capability_id }) => wanted.has(capability_id)));
        const platform = [...new Map([...calls].map(({ provider: { provider_id, title } }) => [provider_id, title]))].map(([provider_id, title]): RoomPlatform => ({ provider_id, title,
          actions: offered.filter(view => view.provider.provider_id === provider_id && (calls.has(view) || view.operation === "query")).map(view => ({
            capability_id: view.capability_id, operation: view.operation, action: view.action, wanted: calls.has(view), call: (input, asked) => invoke(provider_id, view.capability_id, input, asked) })) }));
        return { plugins, platform, close };
      });
    } catch (error) { close(); throw error; }
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#empty);
    await this.#takeDown();
  }

  async #open(): Promise<Opened> {
    if (this.#closed) throw new ActionError("actions.host_closed", "The sandbox is closed", { text_key: "common.error.unavailable" });
    // The Host makes the Studio, which makes this: the Host's own class is asked for when a room is opened, not as the modules load.
    const { RoomHost } = await import("../room-host.js");
    installHostUiText();
    const home = realpathSync(mkdtempSync(join(this.folder(), "room-"))), { person, copy } = this, given = person.completeText();
    // What they ask a model goes to the person's own, as the draft's does: all they hold is what the draft was given.
    const completeText: HostCompleteText | null = given === undefined ? async (prompt, options) => {
      const generate = hostTextGeneration({ homeDirectory: person.directory });
      if (!generate) throw textModelRequired();
      return (await generate(prompt, options)).value;
    } : given;
    const released = copy && copyHomes.bind(home, person), gone = () => { released?.(); rmSync(home, { recursive: true, force: true }); };
    // All there is to be of theirs is there before anything can run on it.
    try { await copy?.fill(home); } catch (error) { gone(); throw error; }
    const host = this.#in(home, () => new RoomHost({ homeDirectory: home, completeText }, new Set(), action =>
      new ActionError("plugin_builder.sandbox_not_sent", `Nothing leaves the sandbox: ${action.capability_id}`, { kind: "unavailable", text_key: "workbench.plugin-studio.error.sandbox-not-sent" })));
    try {
      return { host, home, ...(released ? { released } : {}), withCatalog: host.configurePersonalPlanning(home, host.ensureWebCatalog(home, options => MolisWorkProjectCatalog.open(options)).withCatalog) };
    } catch (error) {
      await host.close().catch(() => undefined);
      gone();
      throw error;
    }
  }

  /** What the app ships is in the room already. Anything else is put there with the contents the person has. */
  async #add({ host, home, withCatalog }: Opened, { project_id }: LocalHostProjectReference, manifest: PluginManifest, package_digest: string): Promise<void> {
    const { plugin_uuid: plugin_id } = manifest, install = pluginRoomInstallOf(host);
    if (!preinstalledPackageOf(plugin_id, package_digest) && new PluginPackageStore(home).record(plugin_id)?.package_digest !== package_digest) {
      return install(project_id, manifest, JSON.parse(new PluginPackageStore(this.person.directory).keptText(plugin_id, package_digest)));
    }
    await install(project_id, manifest);
    await withCatalog({ homeDirectory: home }, catalog => { catalog.addProjectPlugin({ project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID }); });
  }

  /** A sandbox is over: what ran for it stops, and its project goes with what it held. */
  async #forget({ host, home, withCatalog }: Opened, reference: LocalHostProjectReference): Promise<void> {
    try {
      await host.closeProject(reference);
      await withCatalog({ homeDirectory: home }, catalog => catalog.deleteProject({ project_id: reference.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, delete_confirmed: true, idempotency_key: randomUUID() }));
    } catch (error) { if (!this.#closed) hostLog.warn("plugin-studio", "sandbox_room_project_close_failed", error); }
  }

  /** A plugin starts when it is first asked for something; one that cannot says so here, before the draft counts on it. */
  async #answers({ host }: Opened, reference: LocalHostProjectReference, { plugin_uuid, actions }: PluginManifest): Promise<void> {
    const person = await host.localPersonContext(reference), offered = await host.actionClient(reference).discover(person);
    if (actions?.length && !offered.some(({ provider }) => provider.plugin_id === plugin_uuid)) {
      throw new ActionError("actions.plugin_unavailable", `${plugin_uuid} did not start in the sandbox`, { text_key: "common.error.plugin-unavailable" });
    }
  }

  async #takeDown(): Promise<void> {
    const opened = await this.#opened?.catch(() => undefined);
    if (!opened || this.#using && !this.#closed) return;
    this.#opened = undefined;
    await this.#in(opened.home, () => opened.host.close().catch(error => hostLog.warn("plugin-studio", "sandbox_room_close_failed", error)));
    opened.released?.();
    rmSync(opened.home, { recursive: true, force: true });
  }
}
