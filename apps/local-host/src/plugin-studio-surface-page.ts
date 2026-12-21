import type { HostActionClients, HostProjects } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROVIDER_ID, builderManifest } from "@molis-ai/molis-work-plugin-studio";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import type { PageActionRequest } from "./plugin-page-actions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { platformSurfaceText } from "./ui-text-provider.js";

/**
 * Registers the Plugin Studio platform surface (`plugin-builder`) in `pluginPagesFor(home)` on first page open
 * so its framed UI client can call `plugin_builder.*` actions via the ONE action chain (`host.invokeAction` ->
 * `/api/host/plugin-page-actions`) and invoke the shell's real install sheet (`host.packageInstall`).
 *
 * Strictly scoped: the page may invoke ONLY `PLUGIN_STUDIO_PROVIDER_ID` (`system.plugin-studio`) actions,
 * and every call executes under the authenticated human caller (`request.person()`) with `beforeEffect` + `signal`.
 */
const registered = new WeakMap<HostActionClients & HostProjects, { readonly release: () => void }>();

export function ensurePluginStudioPageActivation(homeDirectory: string, localHost: HostActionClients & HostProjects): void {
  if (registered.has(localHost)) return;
  const assertRunning = () => {
    if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Studio host closed", { text_key: "common.error.unavailable" });
  };
  const instance: PluginInstance = {
    install_id: PLUGIN_STUDIO_INSTALL_ID,
    installation_generation: randomUUID(),
  };
  const reader = platformSurfaceText(builderManifest);
  const withdrawText = reader ? registerPluginText(reader, { activation: instance, t: true }) : undefined;
  const invoke = async (request: PageActionRequest): Promise<unknown> => {
    assertRunning();
    const { reference } = request;
    if (!reference || reference.provider_id !== PLUGIN_STUDIO_PROVIDER_ID) {
      throw new ActionError("actions.forbidden", "Studio page may only call Studio actions", { text_key: "common.error.forbidden" });
    }
    const person = await request.person?.();
    if (!person) throw new ActionError("actions.forbidden", "Studio requires a person as the caller", { text_key: "workbench.plugin-studio.error.owner-only" });
    const homeCaller = { ...person, project_id: null, signal: request.signal };
    const client = localHost.homeActionClient();
    if (request.mode === "availability") {
      const found = client.discoverOne
        ? await client.discoverOne(homeCaller, reference)
        : (await client.discover(homeCaller)).find(view => view.capability_id === reference.capability_id && view.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID);
      return found?.availability ?? { available: false, code: "actions.missing", reason: "Studio action not found", text_key: "common.error.not-found" };
    }
    await request.beforeEffect();
    return client.invoke(homeCaller, reference, request.input ?? {});
  };
  const withdrawPages = pluginPagesFor(homeDirectory).connect({
    manifest: builderManifest,
    provider_id: PLUGIN_STUDIO_PROVIDER_ID,
    install_id: PLUGIN_STUDIO_INSTALL_ID,
    instance,
    project_id: null,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    assertCurrent: assertRunning,
    invoke,
  });
  const release = () => {
    withdrawText?.();
    withdrawPages();
  };
  registered.set(localHost, { release });
}

export function releasePluginStudioPageActivation(localHost: HostActionClients & HostProjects): void {
  const entry = registered.get(localHost);
  if (!entry) return;
  registered.delete(localHost);
  entry.release();
}
