import { ISOLATED_OWNERS } from "./isolated-host.js";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionDefinition, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, PluginHostExecutor, type PluginReviewsHostPorts, hostDependencyCheck, servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import { runsOutsideSupervisors } from "./outside-supervisors.js";
import { holdServicesAsGranted } from "./home-runtime.js";
import { pluginHomeFor } from "../../apps/local-host/dist/home-side.js";

/** Command actions a fixture plugin provides itself, with their handlers made from its started context (`services.reviews` is asked from inside one). */
export interface ProvidedActions {
  readonly definitions: readonly ActionDefinition[];
  handlers(context: PluginStartContext): readonly ActionHandlerBinding[];
  /** The programs it runs itself (`services.vcs`); it needs `vcs:run` and a Home. */
  readonly vcs?: PluginManifest["vcs"];
}

/*
 * A Host operation a person reviews is asked for by a plugin through its SDK, with the caller the Host issued its session, and
 * the Host checks `review:<kind>` against that installation (PG-009, S-50). A test asks the way a plugin does: it starts a plugin
 * here and calls through the plugin's own services. Nothing here makes a caller: only the Host issues one.
 */

/** Plugins calling `host`'s actions in `reference`, started the way the Host starts them; their store is `databasePath`. */
/**
 * Manifest `reviews` for the kinds `permissions` name (batch 109-2: a plugin declares each kind it starts next to its `review:<kind>`
 * permission; the platform keeps no list). Nothing when no permission names one, so a plugin that asks for none declares none.
 */
export function declaredReviews(name: string, permissions: PluginManifest["permissions"]): Pick<PluginManifest, "reviews"> {
  const kinds = permissions.filter(entry => entry.permission.startsWith("review:") && entry.permission.length > "review:".length)
    .map(entry => ({ kind: entry.permission.slice("review:".length), document: "operation" as const, title_text: { key: `${name}.review.title` }, writes_workspace: true }));
  return kinds.length ? { reviews: { kinds } } : {};
}

export function reviewPlugins(host: MolisWorkLocalHost, reference: LocalHostProjectReference, databasePath: string, options: {
  reviewPorts?: () => PluginReviewsHostPorts | undefined;
  /** The Home the platform serves these plugins from, as the product's does; without it a service has no Home to ask about folders. */
  home?: string;
} = {}) {
  const store = new LocalProjectDatabase(databasePath);
  const runtime = new PluginRuntime(undefined, new PluginHostExecutor({ actions: { registry: host.actionRegistry(reference),
    client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, project_id: reference.project_id },
    project_id: reference.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, ui: new UiHost(), dependencyCheck: hostDependencyCheck(host.client(reference)),
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), ...(options.reviewPorts ? { reviewPorts: options.reviewPorts } : {}),
    ...(options.home ? { home: pluginHomeFor(options.home) } : {}) }),
    // What a plugin may use is answered by the Host's permission service, as the product's Runtime asks it (perm-11b).
    { owners: ISOLATED_OWNERS, actions: { registry: host.actionRegistry(reference), project_id: reference.project_id },
      servicePermits: servicePermission(() => host.permissions?.service, reference.project_id) });
  runsOutsideSupervisors(host, reference.project_id, runtime);
  const started = new Map<string, PluginStartContext>(), installs: string[] = [];
  return {
    runtime,
    /** Installs and starts `plugin_id`, declaring `permissions` and granted `grants`; returns its installation. */
    async start(plugin_id: string, permissions: PluginManifest["permissions"], grants: readonly string[], provided?: ProvidedActions): Promise<string> {
      const name = plugin_id.split(".").at(-1)!;
      const { install } = runtime.install({ deployment: "local", grants: [...grants], definition: {
        manifest: { plugin_uuid: plugin_id, name,
          publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
          permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...declaredReviews(name, permissions),
          ...(provided ? { actions: [...provided.definitions] } : {}), ...(provided?.vcs ? { vcs: provided.vcs } : {}) },
        async start(context) { started.set(plugin_id, context); return provided ? { actions: [...provided.handlers(context)] } : {}; } } });
      installs.push(install.install_id);
      // What it was granted that a platform service gives only on a stored allow (`vcs:run` for driving Git's reads) is the person's agreement.
      await holdServicesAsGranted(host, reference.project_id, plugin_id, grants);
      await runtime.start(install.install_id);
      return install.install_id;
    },
    /** The Host's actions as `plugin_id`'s current session calls them: through its SDK, with the caller the Host issued it. */
    actions(plugin_id: string) {
      return started.get(plugin_id)!.services!.actions!;
    },
    async close() {
      for (const install of installs) await runtime.stop(install).catch(() => {});
      store.close();
    },
  };
}
