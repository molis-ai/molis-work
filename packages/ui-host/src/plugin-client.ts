import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { uiHostErrors } from "./ui-errors.js";
import type { PluginManifest, PluginStartContext, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { declaresOwner, ownedContribution, type UiContribution, type UiHostApi } from "@molis-ai/molis-work-contracts/platform/ui";

/** The Host's side of `PluginUiClient.invalidate` for one activation (PG-061). */
export interface PluginUiViews {
  /** Bumps the revision the pages of `context.plugin_id` watch; the Host ignores it while that plugin is not running. */
  invalidate(target?: InvalidateTarget): void;
  /** False from the moment this activation stops, before its `stop` hook runs. */
  active(): boolean;
  /** Runs the contribution with this exact activation's text context. */
  draw?(render: () => string): string;
}

/** Host owns disposal; Plugin code receives only client. */
export function createPluginUiClient(host: UiHostApi, context: PluginStartContext, input: PluginManifest, views: PluginUiViews): {
  client: PluginUiClient;
  dispose(): void;
} {
  if (input.plugin_uuid !== context.plugin_id) {
    throw uiHostErrors.plugin_denied("Manifest does not match the installation", { key: "common.error.forbidden" });
  }
  const canRegister = input.permissions.some(item => item.permission === "ui:register");
  const contributions = [...input.ui.contributions], hasViews = !!input.ui.views?.length;
  const registrations = new Set<string>();
  let disposed = false;
  const authorize = () => {
    if (disposed || !canRegister) {
      throw uiHostErrors.plugin_denied("Plugin UI permission is missing or the plugin has stopped", { key: "common.error.forbidden" });
    }
    context.requireGrant("ui:register");
  };
  return {
    client: {
      register<TModel>(contribution: UiContribution<TModel>) {
        authorize();
        // Whose it is comes from the Manifest the Host trusts, never from the contribution: one that names an owner is refused.
        if (declaresOwner(contribution.descriptor)) throw uiHostErrors.plugin_denied("UI contribution cannot supply its own plugin identity", { key: "common.error.forbidden" });
        const descriptor = structuredClone(contribution.descriptor);
        if (!contributions.includes(descriptor.contribution_id)) {
          throw uiHostErrors.plugin_denied("Plugin can register only its own declared UI contributions", { key: "common.error.forbidden" });
        }
        host.register<TModel>(ownedContribution({ descriptor, render(request) {
          authorize();
          const draw = () => contribution.render(request);
          return views.draw ? views.draw(draw) : draw();
        } }, context.plugin_id));
        registrations.add(descriptor.contribution_id);
      },
      unregister(contributionId) {
        authorize();
        if (!registrations.has(contributionId)) throw uiHostErrors.plugin_denied("Plugin cannot remove another plugin\u2019s UI contribution", { key: "common.error.forbidden" });
        host.unregister(contributionId);
        registrations.delete(contributionId);
      },
      invalidate(target) {
        // Its own pages only, so no permission: the plugin id is the activation's, and every page reads again as its reader.
        if (disposed || !views.active()) throw uiHostErrors.plugin_denied("Stopped plugin cannot request a page refresh", { key: "common.error.forbidden" });
        if (hasViews) {
          views.invalidate(target);
        } else if (target?.topics?.length) {
          // No pages of its own: only the aggregate slices it names (home, overview, search, mainline, badges) read again.
          const topics = target.topics.filter(topic => topic !== "self" && !topic.startsWith("view:"));
          if (topics.length) views.invalidate({ ...target, topics });
        }
      },
    },
    dispose() {
      disposed = true;
      for (const id of registrations) host.unregister(id);
      registrations.clear();
    },
  };
}
