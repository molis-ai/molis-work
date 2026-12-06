import { syncBindings } from "./sync-binding.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createImagesActionHandlers } from "./actions.js";
import { imagesManifest } from "./manifest.js";
import { IMAGES_FILES_READ, IMAGES_FILES_WRITE } from "./owner-files.js";
import { imagesRoutes } from "./routes.js";
import { ImagesService } from "./service.js";
import { ImagesConnections } from "./connections.js";
import { imagesUiContribution } from "./ui.js";

export function createImagesPlugin(): PluginDefinition {
  // By instance, not by the context object: a context the Host hands across a process boundary is a new object on every call.
  const services = new Map<string, ImagesService>();
  const instanceOf = (context: Parameters<PluginDefinition["start"]>[0]) => `${context.install_id}/${context.project_id ?? ""}`;
  return { manifest: imagesManifest, partitionSync: syncBindings, async start(context) {
    context.requireGrant("storage:private");
    const { database, ownerFiles, imageGeneration, background, personSettings, due } = context.services ?? {};
    if (!database || !ownerFiles || !imageGeneration || !background || !personSettings) throw new ActionError("actions.unredeemed", "宿主未提供图片运行服务");
    const connections = new ImagesConnections(personSettings);
    if (!context.project_id) throw new ActionError("actions.unredeemed", "宿主未提供图片运行服务");
    const current = new ImagesService({ installationGeneration: context.installation_generation, projectId: context.project_id, database, connections, ...(due ? { due } : {}), files: ownerFiles, imageGeneration, background, sync:context.sync, syncClient:context.services?.sync });
    services.set(instanceOf(context), current);
    let recovering = true;
    const control = (...needed: string[]) => {
      const check = () => {
        if (!recovering || services.get(instanceOf(context)) !== current) throw new ActionError("actions.plugin_unavailable", "图片启动恢复已结束");
        for (const permission of needed) context.requireGrant(permission);
      };
      return { beforeEffect: async () => check(), assert_authority_current: check };
    };
    try {
      await current.recover(control("storage:private"));
      // Clearing unreferenced files is tidying that can wait: an installation whose `images:read` was revoked still starts (its routes are refused by their own gate).
      // `images:files:write` is a required grant, so the Runtime has already refused a start without it.
      if (context.grants.includes(IMAGES_FILES_READ)) await current.reclaimAssets(control("storage:private", IMAGES_FILES_WRITE));
    }
    catch (error) {
      services.delete(instanceOf(context));
      current.close();
      throw error;
    }
    finally { recovering = false; }
    // The services this instance may use for a caller that may not read them (an Agent's generation): read once now, as the plugin itself.
    personSettings.onChange(() => { connections.list(); });
    try { connections.list(); } catch { /* None to remember: a generation then asks the person to add one. */ }
    return { kind: "app", sync: syncBindings(context), views: [imagesUiContribution], actions: createImagesActionHandlers({ service: () => current, directory: context.services?.actions?.directory }),
      routes: imagesRoutes(context),
      onDue: (entry, due) => current.due(entry.entry_key, { signal: due.signal, beforeEffect: async () => due.beforeEffect(), assert_authority_current: () => due.beforeEffect() }) };
  }, async stop(context) {
    services.get(instanceOf(context))?.close();
    services.delete(instanceOf(context));
  } };
}
