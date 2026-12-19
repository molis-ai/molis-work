import { imagesCollection } from "./replication.js";
import { createImagesSyncContent } from "./sync-files.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createImagesActionHandlers } from "./actions.js";
import { bindImagePublications } from "./publication.js";
import { imagesManifest } from "./manifest.js";
import { IMAGES_FILES_READ, IMAGES_FILES_WRITE } from "./owner-files.js";
import { imagesRoutes } from "./routes.js";
import { ImagesService } from "./service.js";
import { ImagesConnections, IMAGES_CONNECTIONS_SETTING } from "./connections.js";
import { IMAGES_DIRECTORY_TOPIC } from "./refresh.js";
import { imagesUiContribution } from "./ui.js";

export function createImagesPlugin(): PluginDefinition {
  const services = new WeakMap<Parameters<PluginDefinition["start"]>[0], ImagesService>();
  return { manifest: imagesManifest,
    syncProjection(_id, scope) {
      if (!scope.files) throw new ActionError("actions.unredeemed", "Images sync needs the file service", { text_key: "common.error.unavailable" });
      return { records: imagesCollection(scope.files, scope.projectId), content: createImagesSyncContent(scope, scope.files) };
    },
    async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const { database, ownerFiles, imageGeneration, background, personSettings, due, ui, fixedVersions, artifacts } = context.services ?? {};
    if (!database || !ownerFiles || !imageGeneration || !background || !personSettings || !fixedVersions || !artifacts) throw new ActionError("actions.unredeemed", "Images is missing required runtime services", { text_key: "common.error.unavailable" });
    const connections = new ImagesConnections(personSettings);
    if (!context.project_id) throw new ActionError("actions.unredeemed", "Images needs a project at startup", { text_key: "common.error.unavailable" });
    const current = new ImagesService({ installationGeneration: context.installation_generation, projectId: context.project_id, database, connections, ...(due ? { due } : {}), files: ownerFiles, imageGeneration, background, ui, sync:context.sync, syncClient:context.services?.sync });
    services.set(context, current);
    let recovering = true;
    const control = (...needed: string[]) => {
      const check = () => {
        if (!recovering || services.get(context) !== current) throw new ActionError("actions.plugin_unavailable", "Images startup recovery has ended", { text_key: "common.error.unavailable" });
        for (const permission of needed) context.requireGrant(permission);
      };
      return { beforeEffect: async () => check(), assert_authority_current: check };
    };
    try {
      await current.recover(control("storage:private"));
      // Clearing unreferenced files is tidying that can wait: an installation the person switched `images:read` off for still starts (its routes
      // are refused by their own gate). Whether it holds it is the Host's answer now (`requireGrant`), not the list it was installed with.
      // `images:files:write` is a required grant, so the Runtime has already refused a start without it.
      if (holds(context, IMAGES_FILES_READ)) await current.reclaimAssets(control("storage:private", IMAGES_FILES_WRITE));
    }
    catch (error) {
      services.delete(context);
      current.close();
      throw error;
    }
    finally { recovering = false; }
    // The services this instance may use for a caller that may not read them (an Agent's generation): read once now, as the plugin itself.
    personSettings.onChange(() => {
      connections.list();
      ui?.invalidate({ topics: [IMAGES_DIRECTORY_TOPIC], subjects: [{ kind: "person_setting", id: IMAGES_CONNECTIONS_SETTING }] });
    });
    try { connections.list(); } catch { /* None to remember: a generation then asks the person to add one. */ }
    return { views: [imagesUiContribution], actions: [
        ...createImagesActionHandlers({ service: () => current, directory: context.services?.actions?.directory }),
        ...bindImagePublications(current, context.project_id, fixedVersions, artifacts),
      ],
      routes: imagesRoutes(context),
      onDue: (entry, due) => current.due(entry.entry_key, { signal: due.signal, beforeEffect: async () => due.beforeEffect(), assert_authority_current: () => due.beforeEffect() }) };
  }, async stop(context) {
    services.get(context)?.close();
    services.delete(context);
  } };
}

/** Whether the activation holds `permission` now, as the Host answers its `requireGrant`. */
function holds(context: PluginStartContext, permission: string): boolean {
  try { context.requireGrant(permission); return true; }
  catch (error) { if ((error as { code?: unknown } | null)?.code === "plugin.grant_denied") return false; throw error; }
}
