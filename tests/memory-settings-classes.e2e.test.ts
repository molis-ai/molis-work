import assert from "node:assert/strict";
import test from "node:test";
import { createLocalHostWorkbenchRenderer, installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";

// D-16 / §5.3: the 7-dropdown per-class memory restriction matrix has been removed from Memory Settings UI.
test("memory settings omits the legacy 7-dropdown class-restriction matrix across all locales", () => {
  installHostUiText();
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const view: MolisWorkSettingsView = {
    section: "memory",
    runtimes: [],
    projects: [],
    web_service: {
      provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false,
      label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "",
    },
    diagnostics: { home_directory: "/tmp", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(locale, () => renderer.renderMolisWorkSettings(view));
    assert.doesNotMatch(html, /data-memory-classes|data-memory-class-form|data-memory-class=/, `${locale} must not render legacy class-restriction matrix`);
    assert.match(html, /data-memory-pref="consumers\.assistant"/, `${locale} keeps simple consumer switches`);
    assert.match(html, /data-memory-clear/, `${locale} keeps one-click clear control`);
  }
});
