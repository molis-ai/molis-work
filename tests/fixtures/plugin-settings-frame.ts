import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { codeBundle, packageAuthor, withActionNamespace } from "./code-package.js";
import assert from "node:assert/strict";
import type { SettingsEditor } from "@molis-ai/molis-work-app-workbench";
import type { UiPageData } from "@molis-ai/molis-work-plugin-sdk";

function frameSource(page: string) {
  const payload = /<script type="application\/json" data-plugin-initial>([\s\S]*?)<\/script>/u.exec(page);
  assert.ok(payload?.[1], "settings page data");
  return JSON.parse(payload[1]) as { initial?: UiPageData; editor?: SettingsEditor };
}

export function settingsEditor(page: string): SettingsEditor {
  const { editor } = frameSource(page);
  assert.ok(editor?.identity.plugin_install_id && editor.identity.manifest_digest && editor.identity.installation_generation && editor.identity.scope);
  return editor;
}

/** The JSON delivered to an explicitly opened settings frame, before its first browser paint. */
export function settingsFrameInitial(page: string): UiPageData {
  const { initial } = frameSource(page);
  assert.ok(initial);
  assert.ok(initial.settings);
  return initial;
}

/** A publisher with only a settings view. A stage-based page grant cannot mount it. */
export function settingsOnlyPlugin(pluginId: string) {
  const settingsContributionId = pluginId + ".settings", snapshotActionId = "extlab.settings.snapshot";
  const obsFact = pluginId + ".sync_step";
  return codeBundle(packageAuthor(), (files, manifest) => {
    withActionNamespace(files, manifest, "extlab.notes");
    manifest.actions = [
      ...(manifest.actions ?? []),
      createActionDefinition(snapshotActionId, "query", {
        audiences: ["user"],
        permissions: [],
        subject_kinds: [],
        title: "Snapshot",
        description: "Return live settings snapshot",
        input_schema: { type: "object", properties: {} },
        output_schema: { type: "object", properties: { mode: { type: "string" }, badge: { type: "string" } } },
      }),
    ];
    manifest.ui = {
      ...manifest.ui,
      contributions: [settingsContributionId],
      views: [{
        view_id: "settings",
        slot: "settings",
        title: "External Lab Settings",
        icon: "sparkles",
        order: 120,
        settings_data: { action: snapshotActionId },
        settings_address: { query: ["tab"], hash: ["#general"] },
      }],
    };
    manifest.observation = {
      coverage: [{ fact: obsFact, entries: ["plugin"], state: "complete", record_kind: "flow" }],
    };
    const descriptor = {
      contribution_id: settingsContributionId,
      kind: "settings-page",
      label: "External Lab Settings",
      surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
      slots: [],
    };
    files[PLUGIN_PACKAGE_FILES.client] = `export default host => {
      const { settings, data } = host.view.initial;
      const button = document.createElement("button");
      button.dataset.mode = data.mode;
      button.textContent = data.badge;
      button.addEventListener("click", async () => {
        try {
          const answer = await host.invokeAction({capability_id: "${snapshotActionId}", version: 1}, {});
          button.textContent = settings.project.name + " " + answer.badge;
        } catch { button.disabled = true; }
      });
      host.root.replaceChildren(button);
    };`;
    files[PLUGIN_PACKAGE_FILES.entry] = `
export default {
  start() {
    return {
      views: [{ descriptor: ${JSON.stringify(descriptor)} }],
      actions: [
        { capability_id: "extlab.notes.list", version: 1, handle: () => [] },
        { capability_id: "extlab.notes.add", version: 1, handle: () => true },
        { capability_id: ${JSON.stringify(snapshotActionId)}, version: 1, handle: () => ({ mode: "strict", badge: "external-live-ok" }) },
      ],
    };
  },
};
`;
  }, { pluginId, name: "External Lab" });
}
