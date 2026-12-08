import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createLocalHostWorkbenchRenderer, installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderModelSettingsDocument, workbenchClientSource, type MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";

test("D-16 12-asset workbench UI: direct save, zero redundant confirms, undo hooks, and no 7-dropdown matrix", () => {
  installHostUiText();
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const baseView = (section: string): MolisWorkSettingsView => ({
    section,
    runtimes: [],
    projects: [],
    web_service: {
      provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false,
      label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "",
    },
    diagnostics: { home_directory: "/tmp", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
  });

  // ⑥ Memory: no 7-dropdown class matrix and no confirm dialogs on single delete / batch forget / clear / undo-kept.
  const memHtml = runWithLocale("zh", () => renderer.renderMolisWorkSettings(baseView("memory")));
  assert.doesNotMatch(memHtml, /data-memory-classes|data-memory-class-form/);
  const memScript = workbenchClientSource();
  assert.doesNotMatch(memScript, /confirm-forget-selected|confirm-clear-scope|confirm-clear-session/);
  assert.match(memScript, /allowUndo = \(\) => Promise\.resolve\(true\)/);

  // ⑧ Models: primary Save does direct save (check_connection: false), explicit Save & Check remains secondary, 1-step remove + Undo.
  const modelHtml = runWithLocale("zh", () => renderModelSettingsDocument({
    providers: [{
      provider_id: "p1", display_name: "Alpha", base_url: "https://api.example.com", api_format: "openai-chat-completions",
      credential_ref: "cred-1", enabled: true, models: [{ model_id: "m1", enabled: true }],
      created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
    }],
    health: [{ provider_id: "p1", status: "ready", credential_status: "present", detail: "" }],
    templates: [],
    selected_provider_id: "p1",
    primitives: { readText: (k, v) => t.text(k, v), escape: escapeHtml, icon },
  }));
  assert.doesNotMatch(modelHtml, /data-model-delete-confirm|data-model-save-only/, "no 2-step provider remove dialog or legacy save-only button");
  assert.match(modelHtml, /data-model-save=""[^>]*>[\s\S]*?保存/);
  assert.match(modelHtml, /data-model-save-check=""[^>]*>[\s\S]*?保存并检查/);
  const modelScript = workbenchClientSource();
  assert.match(modelScript, /data-model-save-check/);
  assert.match(modelScript, /modelUndoRemove/);

  // ⑫ Plugins: no confirm on disable / uninstall-keep-data / consent revoke / pending default source; C-08 confirm kept on uninstall-delete-data.
  const pluginScript = workbenchClientSource();
  assert.doesNotMatch(pluginScript, /switch-plugin-off/);
  assert.doesNotMatch(pluginScript, /plugin-uninstalled-its-data-kept-installing-same-plugin/);
  assert.doesNotMatch(pluginScript, /kind-agreement-plugin-subject-revoking-takes-effect-once/);
  assert.match(pluginScript, /plugin-uninstalled-its-data-deleted-cannot-be-undone/, "C-08 delete-data confirm retained");
  assert.match(pluginScript, /pluginTrustUndo/, "disable/enable toast offers one-click undo");

  // ③ Prompts & ① Judgment Rules: undo affordances present.
  const promptScript = workbenchClientSource();
  assert.match(promptScript, /promptUndo/);
  const fnEvents = readFileSync("apps/workbench/dist/judgment-rules/client-events.js", "utf8");
  const fnRecords = readFileSync("apps/workbench/dist/judgment-rules/client-records.js", "utf8");
  assert.match(fnEvents, /const offerUndoAction/);
  assert.match(fnRecords, /offerUndoAction\(/);

  // ⑪ Work Records & ④ Characters: compiled bundles omit draftPeriod/savePeriod gate and stop-ask 2-step confirm.
  const wrBundle = readFileSync("apps/workbench/dist/work-records-client.js", "utf8");
  assert.doesNotMatch(wrBundle, /savePeriod|draftPeriod|short-warn-title/);
  const charsBundle = readFileSync("apps/workbench/dist/characters-client.js", "utf8");
  assert.doesNotMatch(charsBundle, /stop-ask|stopAsk|stopQuestion/);
  assert.match(charsBundle, /rolesUndo/);
});
