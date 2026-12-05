import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineInstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeAgentDefinitions, pluginAgentRegistration, registerPluginAgentDefinitions, updatePluginAgentDefinitions, withPendingPluginEnable } from "../apps/local-host/src/plugin-instructions.js";
import { packageManifest } from "./fixtures/code-package.js";

// An installed plugin's instructions reach the Home's register the way every plugin's do: the instructions its definition carries,
// projected by the platform. (The old sandbox release's prompt list, its version counting and its prompt broker went with that
// format in X-2a; the register's own behaviour stands here.)
const SIGNATURE = "ed25519:sha256:fixture-publisher";
const PLUGIN = "b1";
const instructions = (version: number, body: string) => [defineInstructionPrompt({ owner_id: PLUGIN, prompt_id: "summary", version, title: "要点提炼", purpose: "p", used_by: [{ literal: "笔记助手" }], body })];
function definitionOf(version: number, body: string, pluginVersion: string): PluginDefinition {
  const manifest = packageManifest(SIGNATURE, { pluginId: PLUGIN, name: "笔记助手", version: pluginVersion });
  return { manifest, execution: "sandbox", instructions: instructions(version, body), start() { throw new Error("these definitions are registered, never started"); } };
}
function registration(definition: PluginDefinition, state: "enabled" | "disabled") {
  const made = pluginAgentRegistration(definition)!;
  return { ...made, source: { ...made.source, state } } as typeof made;
}

test("developer diagnostics say what each source registered and what is not in effect, and list calls that bypass the register", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-prompt-diagnostics-"));
  try {
    const registry = homeAgentDefinitions(home);
    registry.register(registration(definitionOf(1, "A", "1.0.0"), "disabled"));
    registry.save("b1/summary", "B", null, "person");
    registry.register(registration(definitionOf(2, "A2", "2.0.0"), "disabled"));

    const report = registry.diagnostics();
    const generated = report.owners.find(owner => owner.owner_id === "b1")!;
    assert.deepEqual([generated.instructions, generated.edited], [1, 1]);
    assert.ok(generated.issues.some(issue => /插件已停用/.test(issue.text)));
    assert.ok(generated.issues.some(issue => /基于旧默认/.test(issue.text)), "the default moved from A to A2 under the person's edit");
    const assistant = report.owners.find(owner => owner.owner_id === "system.assistant")!;
    assert.ok(assistant.prompts > 0 && assistant.roles > 0);
    assert.ok(assistant.issues.some(issue => issue.level === "info" && /还没有被调用过/.test(issue.text)));
    // IUI-15: diagnostics localize cleanly in English and Japanese without Chinese leaks.
    const enReport = registry.diagnostics("en");
    const enGenerated = enReport.owners.find(owner => owner.owner_id === "b1")!;
    assert.ok(enGenerated.issues.some(issue => /Plugin is disabled/i.test(issue.text)));
    assert.ok(enGenerated.issues.some(issue => /older default/i.test(issue.text)));
    assert.ok(enGenerated.issues.every(issue => !/、/.test(issue.text)));
    const jaReport = registry.diagnostics("ja");
    const jaGenerated = jaReport.owners.find(owner => owner.owner_id === "b1")!;
    assert.ok(jaGenerated.issues.some(issue => /プラグインは無効/.test(issue.text)));
    assert.ok(jaGenerated.issues.some(issue => /古い既定値/.test(issue.text)));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("updatePluginAgentDefinitions writes disabled fallback even when only a pendingGeneration hold exists", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-prompt-pending-disable-"));
  try {
    const definition = definitionOf(1, "V1", "1.0.0");
    const installId = "install-pending-only";
    const platformHome = { directory: home } as Parameters<typeof updatePluginAgentDefinitions>[0];
    const releaseHold = await withPendingPluginEnable("gen-pending", async () =>
      registerPluginAgentDefinitions(platformHome, definition, installId, { installation_generation: "gen-pending" } as PluginInstanceRecord));
    assert.ok(releaseHold);
    assert.equal(homeAgentDefinitions(home).hasPrompt(PLUGIN, "summary"), false, "pending hold is not visible while enabling");
    updatePluginAgentDefinitions(platformHome, definition, installId, "disabled");
    const disabled = homeAgentDefinitions(home).prompt(`${PLUGIN}/summary`);
    assert.equal(disabled.source.kind === "plugin" && disabled.source.state, "disabled", "disabled fallback is registered and remembered despite pending hold");
    releaseHold!();
    const afterRelease = homeAgentDefinitions(home).prompt(`${PLUGIN}/summary`);
    assert.equal(afterRelease.source.kind === "plugin" && afterRelease.source.state, "disabled", "releasing the failed pending hold preserves the disabled fallback");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
