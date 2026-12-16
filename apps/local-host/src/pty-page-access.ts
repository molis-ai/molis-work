import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertCapturedPluginActionCurrent, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { pluginCatalogFor } from "./home-side.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { projectPluginJudge } from "./project-action-availability.js";

type Owner = { install_id: string; project_id: string | null; actor_id: string };
export interface PageTerminalAccess {
  assertPanel(panelId: string): Promise<void>;
}

/** A server-side Runtime invocation establishes ownership; browser messages can only attach to that established panel. */
export function pageTerminalOwnership(home?: string) {
  const owners = new Map<string, Owner>();
  return {
    record(panelId: string, attachOnly: boolean, alive: boolean) {
      const invocation = currentPluginInvocation();
      if (!invocation) return;
      assertCapturedPluginActionCurrent(invocation, invocation);
      const owner: Owner = { install_id: invocation.install_id, project_id: invocation.caller.project_id, actor_id: invocation.caller.actor_id };
      const existing = owners.get(panelId);
      if (!existing && (attachOnly || alive)) throw new ActionError("actions.forbidden", "Terminal belongs to a different entry", { text_key: "common.error.forbidden" });
      if (existing && (existing.install_id !== owner.install_id || existing.project_id !== owner.project_id || existing.actor_id !== owner.actor_id))
        throw new ActionError("actions.forbidden", "Terminal belongs to another plugin call", { text_key: "common.error.forbidden" });
      owners.set(panelId, owner);
    },
    connect(pageId: string): PageTerminalAccess {
      if (!home) throw new ActionError("actions.unavailable", "Plugin terminal requires a Home", { text_key: "common.error.unavailable" });
      const page = pluginPagesFor(home).terminalAccess(pageId);
      return { async assertPanel(panelId) {
        await page.assertCurrent();
        const owner = owners.get(panelId);
        if (!owner || owner.install_id !== page.install_id || owner.actor_id !== page.actor_id)
          throw new ActionError("actions.forbidden", "Terminal belongs to another plugin page", { text_key: "common.error.forbidden" });
        if (owner.project_id === page.project_id) return;
        // A Home-scoped plugin page (`page.project_id === null`) may attach to a terminal it opened in a project
        // only while that plugin is proven enabled/visible in `owner.project_id`; no catalog or an undecided judge refuses (fails closed).
        if (page.project_id === null && owner.project_id !== null) {
          const catalog = pluginCatalogFor(home);
          const allowed = catalog
            ? await catalog({ homeDirectory: home }, projects => projectPluginJudge(projects, owner.project_id!)(page.plugin_id) === true)
            : false;
          if (allowed) return;
        }
        throw new ActionError("actions.forbidden", "Terminal belongs to another plugin page", { text_key: "common.error.forbidden" });
      } };
    },
    ownerOf(panelId: string): Owner | undefined { return owners.get(panelId); },
    release(panelId: string, expected?: Owner) {
      if (expected === undefined || owners.get(panelId) === expected) owners.delete(panelId);
    },
    clear() { owners.clear(); },
  };
}
