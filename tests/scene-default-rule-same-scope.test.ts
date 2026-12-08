import assert from "node:assert/strict";
import test from "node:test";
import { seedSceneRules, withFunctionsService } from "@molis-ai/molis-work-app-local-host";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";
import { DECLARED_RULE_OPTIONS as OPTIONS, declaredRule, declaredScene } from "./fixtures/declared-rules.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Kept rule data belongs to one plugin UUID across reinstalls. */
const KEY = "scope_shared";

function rules(home: string, pluginId: string) {
  const declare = (plugin: string) => seedSceneRules(home, { provider_id: `${plugin}.provider`, plugin_id: plugin, title: "插件", kind: "plugin" }, [declaredScene(`scene.${KEY}`, declaredRule(KEY))], OPTIONS);
  declare(pluginId);
  const sample = withFunctionsService(home, service => service.addSample(service.getByKey(KEY)!.id, { input: "同一作用域里留下的示例" }), OPTIONS);
  const rule = () => withFunctionsService(home, service => service.getByKey(KEY), OPTIONS);
  assert.deepEqual(rule(), sample);
  assert.equal(rule()?.id, `declared:${pluginId}:${KEY}`);
  assert.equal(rule()?.samples.length, 1);
  return { declared: sample, rule, takenBy: (plugin: string) => assert.throws(() => declare(plugin), (error: { code?: string }) => error.code === "functions.rule_key_taken", "another plugin still cannot claim the key") };
}

// A plugin is installed only into partitions (batch 109-3): the Home variant went with the Home runtime.
test("RAC-504a keeping a UUID’s data retains its rule and samples until the person discards them", { timeout: 120_000 }, async t => {
  const probe = ownerFilesProbe("samescopeproject", "project"), third = ownerFilesProbe("samescopethirdproject", "project");
  const definition = probe.withoutFiles();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "rule-uuid-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = ownerFilesProject(home);
  t.after(() => project.close());
  const runtime = project.platform.runtime;
  const install = runtime.install({ definition, deployment: "local", grants: [] }).install;
  const r = rules(home, probe.id);
  await runtime.uninstall(install.install_id, { retain_private_data: true });
  assert.deepEqual(r.rule(), r.declared);
  r.takenBy(third.id);
  // Decision 70 / 113-5: reinstalling the same UUID preserves kept data; uninstalling without retaining drops the rule and frees the key.
  runtime.install({ definition, deployment: "local", grants: [] });
  assert.deepEqual(r.rule(), r.declared);
  await runtime.uninstall(install.install_id, { retain_private_data: false });
  assert.equal(r.rule(), null);
  assert.doesNotThrow(() => rules(home, third.id));
});
