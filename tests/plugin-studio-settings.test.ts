import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { simulatedPrincipal } from "./fixtures/principals.js";
import {
  effectiveStudioSettings, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, renderStudioStandardsPrompt,
  STUDIO_LEAD, STUDIO_STANDARDS, type PluginStudioAdvancedSettings, type StudioSettingsView,
} from "@molis-ai/molis-work-plugin-studio";

// Spec §5.5 pillar two (SLIM-17): the Studio's Advanced Settings are guidance the builder's prompt carries. Every standard can be turned
// off, set to another level or rewritten, per role too; the person's own rules come last; saving never refuses a shape.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

const textOf = (id: string, level?: string) => {
  const standard = STUDIO_STANDARDS.find(item => item.id === id)!;
  return typeof standard.text === "string" ? standard.text : standard.text.levels[level ?? standard.text.level]!;
};

test("SLIM-17 every built-in standard is on by default and reaches the builder's prompt", () => {
  const effective = effectiveStudioSettings();
  assert.equal(effective.standards.length, STUDIO_STANDARDS.length);
  assert.ok(effective.standards.every(item => item.enabled && !item.custom_text));
  assert.equal(effective.agent.max_turns, null, "as many as the work takes");
  assert.equal(effective.agent.model, null);
  const prompt = renderStudioStandardsPrompt();
  for (const item of effective.standards) assert.ok(prompt.includes(item.text), item.id);
  // P1-22: the default standards name the real build and sandbox actions, never nonexistent sandbox_* aliases.
  for (const action of STUDIO_LEAD.actions.filter(id => /build$|sandbox/u.test(id))) assert.ok(prompt.includes(action), `prompt must reference real action ${action}`);
  for (const bogus of ["sandbox_build", "sandbox_test", "sandbox_invoke", "sandbox_preview", "sandbox_reset"]) {
    assert.equal(prompt.includes(bogus), false, `prompt must not reference nonexistent tool ${bogus}`);
  }
});

test("SLIM-17 a role's layer changes only what it names, over the Studio-wide one", () => {
  const settings: PluginStudioAdvancedSettings = {
    standards: { "dark-mode": { enabled: false }, "state-machines": { level: "strict" }, "accessibility": { text: "Studio-wide wording." } },
    custom_instructions: ["Use the word Notebook, not Notes."],
    agent: { max_turns: 80, reasoning_effort: "high" },
    roles: { reviewer: {
      standards: { "dark-mode": { enabled: true }, "state-machines": { level: "off" } },
      custom_instructions: ["Only read; report what you find."],
      agent: { max_turns: 10 },
    } },
  };
  const studio = effectiveStudioSettings(settings);
  const byId = (list: typeof studio.standards) => new Map(list.map(item => [item.id, item]));
  assert.equal(byId(studio.standards).get("dark-mode")!.enabled, false);
  assert.equal(byId(studio.standards).get("state-machines")!.text, textOf("state-machines", "strict"));
  assert.equal(byId(studio.standards).get("accessibility")!.text, "Studio-wide wording.");
  assert.deepEqual(studio.agent, { model: null, reasoning_effort: "high", max_turns: 80 });

  const reviewer = effectiveStudioSettings(settings, "reviewer");
  assert.equal(byId(reviewer.standards).get("dark-mode")!.enabled, true);
  assert.equal(byId(reviewer.standards).get("state-machines")!.level, "off");
  assert.equal(byId(reviewer.standards).get("accessibility")!.custom_text, true);
  assert.deepEqual(reviewer.custom_instructions, ["Use the word Notebook, not Notes.", "Only read; report what you find."]);
  assert.deepEqual(reviewer.agent, { model: null, reasoning_effort: "high", max_turns: 10 });

  // A standard turned off is not in the prompt; the person's own rules come after every standard.
  const prompt = renderStudioStandardsPrompt(settings);
  assert.ok(!prompt.includes(textOf("dark-mode")));
  assert.ok(prompt.indexOf("Use the word Notebook") > prompt.lastIndexOf(textOf("pagination-and-streaming")));
});

// Decision 91: a standard the person rewrote and the person's own rules reach the builder's prompt as written, line breaks and length included.
test("decision 91: the person's rewritten standard and own rules reach the builder's prompt verbatim", () => {
  const rule = `第一条规则\n  - 子项保留缩进\n\n${"😀 规则\t内容\r\n".repeat(6000)}结尾`;
  const id = STUDIO_STANDARDS[0]!.id;
  const prompt = renderStudioStandardsPrompt({ custom_instructions: [`  ${rule}  `], standards: { [id]: { text: rule } } });
  assert.equal(prompt.split(`- ${rule}\n`).length, 3, "the rewritten standard and the own rule each appear whole");
});

test("SLIM-17 saving takes any shape and reads it back as saved; nothing is refused, reset goes back to the built-in standards", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-settings-"));
  try {
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, () => join(home, "projects", "personal")));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
    const call = (capability: string, input: Record<string, unknown>) =>
      service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capability }, input) as Promise<StudioSettingsView>;

    const empty = await call("plugin_builder.settings.get", {});
    assert.deepEqual(empty.settings, {});
    assert.equal(empty.updated_at, null);
    assert.equal(empty.prompt, renderStudioStandardsPrompt());

    // A level the standard does not have, a standard a later Studio adds, and odd values are kept and fall back to the defaults.
    const odd = { standards: { "state-machines": { level: "sometimes" }, "future-standard": { enabled: false }, "abort-signal": "yes" },
      agent: { max_turns: -3, reasoning_effort: "max" }, custom_instructions: ["", "Keep it short."], roles: { "plugin-builder": { agent: { max_turns: 60 } } } };
    const saved = await call("plugin_builder.settings.save", { settings: odd });
    assert.deepEqual(saved.settings, odd);
    assert.ok(saved.updated_at);
    const read = await call("plugin_builder.settings.get", { role_id: "plugin-builder" });
    assert.deepEqual(read.settings, odd);
    assert.equal(read.effective.standards.find(item => item.id === "state-machines")!.level, "when-needed");
    assert.equal(read.effective.standards.find(item => item.id === "abort-signal")!.enabled, true);
    assert.deepEqual(read.effective.custom_instructions, ["Keep it short."]);
    assert.deepEqual(read.effective.agent, { model: null, reasoning_effort: null, max_turns: 60 });

    const reset = await call("plugin_builder.settings.reset", {});
    assert.deepEqual(reset.settings, {});
    assert.equal(reset.prompt, renderStudioStandardsPrompt());
  } finally { rmSync(home, { recursive: true, force: true }); }
});
