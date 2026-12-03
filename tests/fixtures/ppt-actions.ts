import { ActionService } from "@molis-ai/molis-work-kernel";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { pptManifest, createPptActionHandlers, createPptContentHandlers, PPT_ACTION_PERMISSIONS, type PptStore, type PptActionPorts, type PptStores } from "@molis-ai/molis-work-plugin-ppt";

export function pptTestPorts(store: PptStore, projectId: string, options: Partial<Omit<PptActionPorts, "read" | "write">> = {}) {
  const stores: PptStores = { read: run => run(store), async write(caller, run) { await caller.beforeEffect(); return run(store); } };
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: pptManifest.plugin_uuid, title: "Ppt", kind: "plugin", project_id: projectId }, definitions: pptManifest.actions!,
    handlers: [...createPptActionHandlers({ ...stores, modelAvailability: () => options.complete ? { available: true } : { available: false, code: "actions.connection_required", reason: "请先配置文字模型" }, ...options }),
      ...createPptContentHandlers(stores)] });
  return { projectId, actions: bindActionClient(service, () => ({ actor_id: "test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS })) };
}
