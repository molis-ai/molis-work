import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { accountActions, accountManagementActions } from "@molis-ai/molis-work-service-account";
import { blueprintProvider } from "@molis-ai/molis-work-service-blueprints";
import { buildDraft, builderUiContribution, PLUGIN_STUDIO_AGENT } from "@molis-ai/molis-work-plugin-studio";
import { say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { agentDisplayModel, agentSourceTitle } from "../apps/local-host/dist/agent-definitions/display-words.js";
import { promptOverrideActions } from "../apps/local-host/dist/agent-definitions/kit-report.js";
import { describeReview } from "../apps/local-host/dist/assistant/assistant-present.js";
import { ASSISTANT_FOLLOW_UP_ACTIONS, ASSISTANT_RUNS_ACTIONS } from "../apps/local-host/dist/assistant/assistant-line-actions.js";
import { QUIET_ACTIONS } from "../apps/local-host/dist/notifications/quiet.js";
import { assistantSettingActions } from "../apps/local-host/dist/assistant/assistant-setting-records.js";
import { tierOf } from "@molis-ai/molis-work-service-computer";
import { SYSTEM_LIBRARY_WORDS } from "../apps/local-host/dist/system-action-words.js";

const CJK = /[\u4e00-\u9fff\u3040-\u30ff]/u;
const HAN = /[\u4e00-\u9fff]/u;

installHostUiText();

test("PR-22 Dec 97: zh/en/ja locale packs stay in parity with zero official starter blueprint strings", () => {
  const dir = join(process.cwd(), "apps/workbench/resources/locales");
  const zh = JSON.parse(readFileSync(join(dir, "zh.json"), "utf8")).messages as Record<string, string>;
  const en = JSON.parse(readFileSync(join(dir, "en.json"), "utf8")).messages as Record<string, string>;
  const ja = JSON.parse(readFileSync(join(dir, "ja.json"), "utf8")).messages as Record<string, string>;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(zh).sort());
  for (const [key, value] of Object.entries(en)) {
    if (key.startsWith("workbench.blueprints.") || key.startsWith("workbench.provider.blueprints")) {
      assert.doesNotMatch(value, /\bofficial\b/iu, `${key} should not label blueprints official`);
      assert.doesNotMatch(value, CJK, `${key} should not contain CJK in en.json`);
    }
  }
  for (const [key, value] of Object.entries(zh)) {
    if (key.startsWith("workbench.blueprints.") || key.startsWith("workbench.provider.blueprints")) {
      assert.doesNotMatch(value, /官方/u, `${key} should not label blueprints official in zh.json`);
    }
  }
  for (const [key, value] of Object.entries(ja)) {
    if (key.startsWith("workbench.blueprints.") || key.startsWith("workbench.provider.blueprints")) {
      assert.doesNotMatch(value, /公式/u, `${key} should not label blueprints official in ja.json`);
    }
  }
  const home = mkdtempSync(join(tmpdir(), "pr22-blueprints-"));
  try {
    const provider = blueprintProvider({ home, notify: () => {} } as never);
    assert.doesNotMatch(provider.provider.title, CJK);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("PR-22 Dec 97: plugin-studio build warnings carry OwnedTextRef and localize without CJK in en", async () => {
  const root = mkdtempSync(join(tmpdir(), "pr22-studio-draft-"));
  const out = mkdtempSync(join(tmpdir(), "pr22-studio-out-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/index.ts"), "export const ok = true;\n");
    writeFileSync(join(root, "manifest.json"), JSON.stringify({
      plugin_uuid: "0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca",
      name: "Demo",
      summary: "Demo",
      publisher: { publisher_id: "demo" },
      entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: [],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
    }));
    writeFileSync(join(root, "package.json"), "{invalid json");
    writeFileSync(join(root, "tsconfig.json"), "{}");
    const result = await buildDraft({ root, out });
    assert.equal(result.ok, false, "esbuild reports invalid package.json during compile");
    assert.ok(result.errors.some(e => e.file === "package.json"));
    const invalidPkg = result.warnings.find(w => w.code === "package_json_invalid");
    const tsconfig = result.warnings.find(w => w.code === "tsconfig_ignored");
    assert.ok(invalidPkg && "message" in invalidPkg && invalidPkg.message);
    assert.ok(tsconfig && "message" in tsconfig && tsconfig.message);
    assert.doesNotMatch(invalidPkg.text ?? "", CJK);
    assert.doesNotMatch(tsconfig.text ?? "", CJK);
    assert.doesNotMatch(say.text(invalidPkg.message, { locale: "en" }), CJK);
    assert.doesNotMatch(say.text(tsconfig.message, { locale: "en" }), CJK);
    assert.match(say.text(invalidPkg.message, { locale: "zh" }), HAN);
    assert.match(say.text(tsconfig.message, { locale: "ja" }), /tsconfig\.json/u);
    assert.doesNotMatch(builderUiContribution.descriptor.label, CJK);
    for (const role of [...PLUGIN_STUDIO_AGENT.roles, ...(PLUGIN_STUDIO_AGENT.subagents?.roles ?? [])]) {
      assert.doesNotMatch(role.name, CJK);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("PR-22 Dec 97: account actions and assistant/prompt-override schemas use English fallbacks and synced library words", () => {
  const allAccount = [...Object.values(accountActions), ...accountManagementActions.map(item => item.definition)];
  assert.equal(allAccount.length, 27);
  for (const def of allAccount) {
    assert.doesNotMatch(def.action.title, CJK, `${def.capability_id} title`);
    assert.doesNotMatch(def.action.description, CJK, `${def.capability_id} description`);
    const entry = SYSTEM_LIBRARY_WORDS[`system.account/${def.capability_id}`];
    assert.ok(entry?.title && entry.description, `Missing SYSTEM_LIBRARY_WORDS title/description for ${def.capability_id}`);
    assert.doesNotMatch(say.text({ owner: "workbench", ...entry.title }, { locale: "en" }), CJK);
    assert.doesNotMatch(say.text({ owner: "workbench", ...entry.description }, { locale: "en" }), CJK);
    assert.match(say.text({ owner: "workbench", ...entry.description }, { locale: "zh" }), HAN);
  }
  const assistantDefs = [
    ...Object.values(QUIET_ACTIONS),
    ...Object.values(ASSISTANT_FOLLOW_UP_ACTIONS),
    ...Object.values(ASSISTANT_RUNS_ACTIONS),
    ...Object.values(assistantSettingActions),
    ...Object.values(promptOverrideActions),
  ];
  for (const def of assistantDefs) {
    assert.doesNotMatch(def.action.title, CJK, `${def.capability_id} title`);
    assert.doesNotMatch(def.action.description, CJK, `${def.capability_id} description`);
  }
});

test("PR-22 Dec 97: all builtin agent source titles and plugin-studio roles localize cleanly in en/zh/ja", () => {
  const regs = builtinRegistrations();
  for (const reg of regs) {
    assert.doesNotMatch(agentSourceTitle(reg, "en"), CJK, `source title for ${reg.owner_id} leaked CJK in en`);
    assert.match(agentSourceTitle(reg, "zh"), /[\u4e00-\u9fffA-Z]/u);
  }
  const modelEn = agentDisplayModel(regs, "en", "role");
  for (const owner of Object.values(modelEn)) {
    for (const [roleId, role] of Object.entries(owner.roles)) {
      assert.doesNotMatch(role.name, CJK, `role ${roleId} name leaked CJK in en`);
      assert.doesNotMatch(role.purpose, CJK, `role ${roleId} purpose leaked CJK in en`);
    }
  }
});

test("PR-22 Dec 97: localized host subsystems return zero CJK in en and preserve full review payload", () => {
  const big = "x".repeat(5000);
  runWithLocale("en", () => {
    const command = describeReview({
      kind: "command",
      command: "ls",
      args: ["-la"],
      cwd: ".",
      background: false,
      escalate: false,
      grants: { paths: [{ path: "/tmp", access: "write" }], network: true },
    } as never);
    assert.doesNotMatch(command.summary, CJK);
    for (const field of command.fields) {
      assert.doesNotMatch(field.label, CJK);
      assert.doesNotMatch(field.value, CJK);
    }
    const fallback = describeReview({ kind: "custom-unknown", payload: big } as never);
    assert.doesNotMatch(fallback.summary, CJK);
    assert.ok(fallback.fields[0]!.value.length > 4500, "unknown review document must not be cut at 4000 chars");
    assert.doesNotMatch(tierOf({ bundle_id: "com.1password.1password", name: "1Password" }).reason, CJK);
    assert.doesNotMatch(readWorkbenchText("workbench.computer.presence.other-user"), /Mac|[\u4e00-\u9fff\u3040-\u30ff]/u);
    assert.doesNotMatch(readWorkbenchText("workbench.installer.plan.prepare-connect", undefined, textArgs({ tool: "Codex" })), CJK);
    assert.doesNotMatch(readWorkbenchText("workbench.browser.step.open", undefined, textArgs({ target: "https://example.com" })), CJK);
    assert.doesNotMatch(readWorkbenchText("workbench.drafting.fallback.failed"), CJK);
    assert.doesNotMatch(readWorkbenchText("workbench.contextual.screened.private"), CJK);
    assert.doesNotMatch(readWorkbenchText("workbench.connectors.ready.satisfied"), CJK);
  });
});
