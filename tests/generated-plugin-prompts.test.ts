import "./fixtures/host-provisions-source.js";
import { instructionPrompt, declarationsOf, bodiesOf, allowedEditor } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeAgentDefinitions } from "../apps/local-host/src/agent-definitions/instructions.js";
import { forgetPluginAgentDefinitions, pluginAgentRegistration, registerPluginAgentDefinitions, updatePluginAgentDefinitions, withPendingPluginEnable } from "../apps/local-host/src/plugin-instructions.js";
import { packageManifest } from "./fixtures/code-package.js";

// An installed plugin's instructions reach the Home's register the way every plugin's do: the instructions its definition carries,
// projected by the platform. (The old sandbox release's prompt list, its version counting and its prompt broker went with that
// format in X-2a; the register's own behaviour stands here.)
const SIGNATURE = "ed25519:sha256:fixture-publisher";
const PLUGIN = "b1";
const instructions = (body: string) => [instructionPrompt("summary", body)];
function definitionOf(body: string, pluginVersion: string): PluginDefinition {
  const manifest = packageManifest(SIGNATURE, { pluginId: PLUGIN, name: "笔记助手", version: pluginVersion });
  return { manifest: { ...manifest, prompts: declarationsOf(instructions(body)) }, execution: "sandbox", prompt_bodies: bodiesOf(instructions(body)), start() { throw new Error("these definitions are registered, never started"); } };
}
function registration(definition: PluginDefinition, state: "enabled" | "disabled") {
  const made = pluginAgentRegistration(definition)!;
  return { ...made, source: { ...made.source, state } } as typeof made;
}

test("developer diagnostics say what each source registered and what is not in effect, and list calls that bypass the register", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-prompt-diagnostics-"));
  try {
    const registry = homeAgentDefinitions(home);
    registry.register(registration(definitionOf("A", "1.0.0"), "disabled"));
    registry.prompts.save("b1/summary", "B", allowedEditor("person"));
    registry.register(registration(definitionOf("A2", "2.0.0"), "disabled"));

    const prompt = registry.prompts.view("b1/summary");
    assert.deepEqual([prompt.default_body, prompt.body, prompt.default_updated], ["A2", "B", true]);
    const report = registry.diagnostics();
    const generated = report.owners.find(owner => owner.owner_id === "b1")!;
    assert.deepEqual([generated.instructions, generated.edited], [1, 1]);
    assert.ok(generated.issues.some(issue => issue.level === "warning" && /插件已停用.*暂时不会被调用.*修改会保留/u.test(issue.text)));
    assert.ok(generated.issues.some(issue => issue.level === "warning" && /默认提示词已更新.*1 处修改仍基于旧版本：summary/u.test(issue.text)), "the default moved from A to A2 under the person's edit");
    const assistant = report.owners.find(owner => owner.owner_id === "system.assistant")!;
    assert.ok(assistant.prompts > 0 && assistant.roles > 0);
    assert.ok(assistant.issues.some(issue => issue.level === "info" && /已注册的提示词还未被调用/u.test(issue.text)));
    // IUI-15: diagnostics localize cleanly in English and Japanese without Chinese leaks.
    const enReport = registry.diagnostics("en");
    const enGenerated = enReport.owners.find(owner => owner.owner_id === "b1")!;
    assert.ok(enGenerated.issues.some(issue => issue.level === "warning" && /Plugin is disabled.*edits are kept/u.test(issue.text)));
    assert.ok(enGenerated.issues.some(issue => issue.level === "warning" && /Default prompts have been updated.*1 of your edits.*older version: summary/u.test(issue.text)));
    assert.ok(enGenerated.issues.every(issue => !/、/.test(issue.text)));
    const jaReport = registry.diagnostics("ja");
    const jaGenerated = jaReport.owners.find(owner => owner.owner_id === "b1")!;
    assert.ok(jaGenerated.issues.some(issue => issue.level === "warning" && /プラグインは無効.*編集内容は保持/u.test(issue.text)));
    assert.ok(jaGenerated.issues.some(issue => issue.level === "warning" && /既定のプロンプトが更新.*1 件の編集が旧バージョンに基づいています：summary/u.test(issue.text)));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("updatePluginAgentDefinitions writes disabled fallback even when only a pendingGeneration hold exists", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-prompt-pending-disable-"));
  try {
    const definition = definitionOf("V1", "1.0.0");
    const installId = "install-pending-only";
    const platformHome = { directory: home } as Parameters<typeof updatePluginAgentDefinitions>[0];
    const releaseHold = await withPendingPluginEnable("gen-pending", async () =>
      registerPluginAgentDefinitions(platformHome, definition, installId, { installation_generation: "gen-pending" } as PluginInstanceRecord));
    assert.ok(releaseHold);
    assert.equal(homeAgentDefinitions(home).prompts.has(PLUGIN, "summary"), false, "pending hold is not visible while enabling");
    updatePluginAgentDefinitions(platformHome, definition, installId, "disabled");
    const disabled = homeAgentDefinitions(home).prompts.view(`${PLUGIN}/summary`);
    assert.equal(disabled.source.kind === "plugin" && disabled.source.state, "disabled", "disabled fallback is registered and remembered despite pending hold");
    releaseHold!();
    const afterRelease = homeAgentDefinitions(home).prompts.view(`${PLUGIN}/summary`);
    assert.equal(afterRelease.source.kind === "plugin" && afterRelease.source.state, "disabled", "releasing the failed pending hold preserves the disabled fallback");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("PRM-14 a switched-off plugin's prompts stay listed and editable; an uninstall hides them and keeps the edit for a reinstall", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-prompt-switched-off-"));
  try {
    const definition = definitionOf("Shipped", "1.0.0"), installId = "install-1", key = `${PLUGIN}/summary`, by = allowedEditor("person");
    const platformHome = { directory: home } as Parameters<typeof updatePluginAgentDefinitions>[0];
    const { prompts } = homeAgentDefinitions(home), listed = () => prompts.views().some(view => view.key === key);
    registerPluginAgentDefinitions(platformHome, definition, installId)!();
    updatePluginAgentDefinitions(platformHome, definition, installId, "disabled");
    assert.equal(listed(), true);
    prompts.save(key, "Edited while off", by);
    const stop = registerPluginAgentDefinitions(platformHome, definition, installId)!;
    assert.equal(prompts.inForce(PLUGIN, "summary").body, "Edited while off", "the edit is in force once it runs again");
    stop();
    forgetPluginAgentDefinitions(platformHome, installId);
    assert.equal(listed(), false);
    assert.throws(() => prompts.save(key, "Edited while gone", by), { code: "prompts.not_found" });
    registerPluginAgentDefinitions(platformHome, definition, installId);
    assert.equal(prompts.view(key).body, "Edited while off");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
