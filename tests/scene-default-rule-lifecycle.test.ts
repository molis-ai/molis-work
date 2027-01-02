import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectRetained, seedUseRules, withFunctionsService } from "@molis-ai/molis-work-app-local-host/testing";
import { isReadyToEvaluate, ruleFunctionReference } from "@molis-ai/molis-work-module-judgment-rules";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";
import { DECLARED_RULE_OPTIONS as OPTIONS, declaredRule, declaredUse } from "./fixtures/declared-rules.js";
import { openTestHome, type TestProject } from "./fixtures/test-home.js";

/**
 * A plugin's default rules and the slots that use them go with its data (FI-2 round 2, RAC-502, RAC-503): an uninstall that keeps
 * nothing and a reinstall that drops what an uninstall kept both take them; an uninstall that keeps the data leaves them in the library,
 * with no provider to run them. What other plugins declared, the person's own rules and another project's binding are never touched, and
 * a rule stays while another installation of the plugin is installed or kept (RAC-504a). An installation is the Home's (batch 109: one install
 * table), so its uninstall and a reinstall that drops kept data are Home-wide and every project's instance follows (RAC-504); taking the plugin
 * out of one project is that project's 移除, which cleans nothing and leaves another project's rule (RAC-505).
 */
function ruleTools(home: string) {
  const declare = (plugin: string, key: string) => seedUseRules(home, { provider_id: `${plugin}.provider`, plugin_id: plugin, title: "插件", kind: "plugin" }, [declaredUse(`use.${key}`, declaredRule(key))], OPTIONS);
  const bind = (key: string, projectId: string) => withFunctionsService(home, service => service.saveJudgmentSlot(`use.${key}`, projectId, { rule: ruleFunctionReference(service.getByKey(key)!), enabled: true }), OPTIONS);
  const rule = (key: string) => withFunctionsService(home, service => service.getByKey(key), OPTIONS);
  const bound = (key: string, projectId: string) => withFunctionsService(home, service => service.judgmentSlot(`use.${key}`, projectId), OPTIONS) !== null;
  return { declare, bind, rule, bound };
}

function fixture(t: test.TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "declared-rules-lifecycle-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const probe = ownerFilesProbe("rulelife", "project"), other = ownerFilesProbe("ruleother", "project");
  const project = ownerFilesProject(home);
  t.after(() => project.close());
  const runtime = project.platform.runtime;
  const install = (discard = false) => runtime.install({ definition: probe.withoutFiles(), deployment: "local", ...(discard ? { discard_kept_data: true } : {}) }).install;
  return { home, probe, other, project, runtime, install, ...ruleTools(home) };
}

test("RAC-502 an uninstall that keeps nothing takes the plugin's rules and this project's bindings, and spares what is not its own", { timeout: 60_000 }, async t => {
  const r = fixture(t), otherProject = "other-project";
  const installId = r.install().install_id;
  r.declare(r.probe.id, "life_own"); r.bind("life_own", r.project.projectId);
  r.declare(r.probe.id, "life_shared"); r.bind("life_shared", r.project.projectId); r.bind("life_shared", otherProject);
  r.declare(r.other.id, "life_neighbour"); r.bind("life_neighbour", r.project.projectId);
  withFunctionsService(r.home, service => service.create({ function_key: "life_person" }), OPTIONS);

  await r.runtime.uninstall(installId, { retain_private_data: false });
  assert.equal(r.rule("life_own"), null, "the rule the plugin declared goes");
  assert.equal(r.bound("life_own", r.project.projectId), false, "and the binding that named it");
  assert.ok(r.rule("life_shared"), "a rule another project's binding still names stays");
  assert.equal(r.bound("life_shared", r.project.projectId), false, "while this project's binding to it goes");
  assert.equal(r.bound("life_shared", otherProject), true, "and the other project's stays");
  assert.ok(r.rule("life_neighbour") && r.bound("life_neighbour", r.project.projectId), "another plugin's rule and binding are untouched");
  assert.ok(r.rule("life_person"), "the person's own rule is untouched");
});

test("RAC-503 an uninstall that keeps the data leaves the rules and bindings, and a reinstall that drops the kept data takes them", { timeout: 60_000 }, async t => {
  const r = fixture(t);
  const installId = r.install().install_id;
  r.declare(r.probe.id, "life_kept"); r.bind("life_kept", r.project.projectId);

  await r.runtime.uninstall(installId, { retain_private_data: true });
  assert.ok(r.rule("life_kept") && isReadyToEvaluate(r.rule("life_kept")!), "the rule stays in the library, in effect");
  assert.equal(r.bound("life_kept", r.project.projectId), true, "with its binding; no provider is registered to run it");
  assert.equal(r.install().install_id, installId, "a reinstall keeping the data finds both");
  assert.ok(r.rule("life_kept") && r.bound("life_kept", r.project.projectId));
  // Decision 70 / 113-5 (d0a392d9ce): kept data belongs to the plugin UUID across reinstalls; dropping it is `retain_private_data: false`.
  await r.runtime.uninstall(installId, { retain_private_data: false });
  assert.equal(r.rule("life_kept"), null, "uninstalling without keeping data takes the rule");
  assert.equal(r.bound("life_kept", r.project.projectId), false, "and the binding");
  assert.equal(r.install().install_id, installId);
  assert.equal(r.rule("life_kept"), null, "reinstalling after discarding data starts clean");
  assert.equal(r.bound("life_kept", r.project.projectId), false);
});

/**
 * One plugin, one installation in the Home's install table, enabled in two catalog projects of one Home, each with its own library: A has a
 * binding to the plugin's rule, B has none but holds the rule and a sample its person added. `stillB` asserts B and the rule as they were, and
 * that another plugin cannot take the key. `remove(a)` is A's 移除 as the partition sees it (the probe is no catalog plugin): A's instance
 * closes, its library and the Home row stay; `open(a)` adds it back.
 */
async function twoInstalls(t: test.TestContext) {
  const testHome = await openTestHome(t, { host: { functions: OPTIONS } });
  const probe = ownerFilesProbe("rulehold", "project"), thirdParty = ownerFilesProbe("rulethird", "project");
  const [a, b] = [await testHome.createProject("项目 A"), await testHome.createProject("项目 B")];
  const open = (entry: TestProject) => ownerFilesProject(testHome.home, { file: entry.database_path, projectId: entry.project_id });
  const opened = new Set<ReturnType<typeof open>>();
  const track = (project: ReturnType<typeof open>) => { opened.add(project); return project; };
  const projectA = track(open(a)), projectB = track(open(b));
  t.after(() => Promise.all([...opened].map(project => project.close())));
  const remove = async (project: typeof projectA) => { opened.delete(project); await project.close(); };
  const install = (project: typeof projectA, discard = false) => project.platform.runtime.install({ definition: probe.withoutFiles(), deployment: "local",
    ...(discard ? { discard_kept_data: true } : {}) }).install;
  const home = testHome.home, tools = ruleTools(home), key = "hold_shared";
  const installA = install(projectA), installB = install(projectB);
  assert.equal(installA.install_id, installB.install_id, "one plugin, one installation id, in both projects");
  tools.declare(probe.id, key);
  tools.bind(key, a.project_id);
  const sample = withFunctionsService(home, service => service.addSample(service.getByKey(key)!.id, { input: "B 的人留下的示例" }), OPTIONS);
  assert.equal(tools.bound(key, b.project_id), false, "B has no binding");
  const declared = tools.rule(key);
  assert.deepEqual(declared, sample);
  assert.equal(declared?.id, `declared:${probe.id}:${key}`);
  assert.equal(declared?.samples.length, 1);
  const stillB = () => {
    assert.deepEqual(tools.rule(key), declared, "B's rule, its owner and its sample are as they were");
    assert.equal(tools.bound(key, b.project_id), false);
    assert.equal(projectB.platform.runtime.get(installB.install_id)?.state, "installed", "B's installation is untouched");
    assert.throws(() => tools.declare(thirdParty.id, key), (error: { code?: string }) => error.code === "functions.rule_key_taken", "another plugin still cannot claim the key");
  };
  return { ...tools, home, key, thirdParty: thirdParty.id, a, b, projectA, projectB, install, installId: installA.install_id, stillB, remove, reopen: (entry: TestProject) => track(open(entry)) };
}

test("RAC-504 an uninstall is the Home's: B's installation follows it, keeping the data is a claim on the rule, and the reinstall that drops it takes the rule from every project", { timeout: 120_000 }, async t => {
  const r = await twoInstalls(t);

  // B27-UN-02: nothing is said to the person about another holder, for there is none: B's installation is the same one (RAC-504a keeps the
  // other_holder note, for another signature of the plugin).
  assert.deepEqual(await collectRetained(r.a.project_id, r.installId, async () => { await r.projectA.platform.runtime.uninstall(r.installId, { retain_private_data: true }); }), []);
  assert.equal(r.projectB.platform.runtime.get(r.installId)?.state, "uninstalled", "B loses the installation too");
  assert.equal(r.bound(r.key, r.a.project_id), true, "A kept its data, binding included");
  assert.ok(r.rule(r.key), "keeping the data is a claim on the rule, though nothing runs it now");

  // Decision 70 / 113-5: reinstalling the same UUID reattaches to its kept data; uninstalling with `retain_private_data: false` drops it across every project.
  r.install(r.projectA);
  assert.equal(r.projectB.platform.runtime.get(r.installId)?.state, "installed", "the reinstall is the Home's as well");
  assert.equal(r.bound(r.key, r.a.project_id), true, "reinstalling over kept data preserves A's binding");
  assert.ok(r.rule(r.key), "and its rule");
  await r.projectA.platform.runtime.uninstall(r.installId, { retain_private_data: false });
  assert.equal(r.projectB.platform.runtime.get(r.installId)?.state, "uninstalled", "uninstalling drops B's installation too");
  assert.equal(r.bound(r.key, r.a.project_id), false, "A dropping what it kept takes A's binding");
  assert.equal(r.rule(r.key), null, "the installation was the last holder: dropping what it kept takes the rule, B's included");
  assert.doesNotThrow(() => r.declare(r.thirdParty, r.key), "the key is free for another plugin once nothing holds it");
});

test("RAC-505 a project's removal cleans nothing: it keeps its own binding, leaves the rule another project holds, and adding the plugin back finds both", { timeout: 120_000 }, async t => {
  const r = await twoInstalls(t);

  assert.deepEqual(await collectRetained(r.a.project_id, r.installId, () => r.remove(r.projectA)), [], "a removal runs no cleanup, so there is nothing to tell");
  assert.equal(r.bound(r.key, r.a.project_id), true, "A's binding stays with A's data");
  r.stillB();

  const again = r.reopen(r.a);
  assert.equal(again.platform.runtime.get(r.installId)?.state, "installed", "the installation is the Home's, untouched by A's removal");
  assert.equal(r.bound(r.key, r.a.project_id), true, "A added back finds its binding");
  r.stillB();
});

// A plugin is installed only into partitions (batch 109-3): the Home variant went with the Home runtime.
test("RAC-504a keeping a UUID’s data retains its rule and samples until the person discards them", { timeout: 120_000 }, async t => {
  const key = "scope_shared";
  const sameScopeRules = (home: string, pluginId: string) => {
    const declare = (plugin: string) => seedUseRules(home, { provider_id: `${plugin}.provider`, plugin_id: plugin, title: "插件", kind: "plugin" }, [declaredUse(`scene.${key}`, declaredRule(key))], OPTIONS);
    declare(pluginId);
    const sample = withFunctionsService(home, service => service.addSample(service.getByKey(key)!.id, { input: "同一作用域里留下的示例" }), OPTIONS);
    const rule = () => withFunctionsService(home, service => service.getByKey(key), OPTIONS);
    assert.deepEqual(rule(), sample);
    assert.equal(rule()?.id, `declared:${pluginId}:${key}`);
    assert.equal(rule()?.samples.length, 1);
    return { declared: sample, rule, takenBy: (plugin: string) => assert.throws(() => declare(plugin), (error: { code?: string }) => error.code === "functions.rule_key_taken", "another plugin still cannot claim the key") };
  };
  const probe = ownerFilesProbe("samescopeproject", "project"), third = ownerFilesProbe("samescopethirdproject", "project");
  const definition = probe.withoutFiles();
  const home = realpathSync(mkdtempSync(join(tmpdir(), "rule-uuid-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = ownerFilesProject(home);
  t.after(() => project.close());
  const runtime = project.platform.runtime;
  const install = runtime.install({ definition, deployment: "local", grants: [] }).install;
  const r = sameScopeRules(home, probe.id);
  await runtime.uninstall(install.install_id, { retain_private_data: true });
  assert.deepEqual(r.rule(), r.declared);
  r.takenBy(third.id);
  // Decision 70 / 113-5: reinstalling the same UUID preserves kept data; uninstalling without retaining drops the rule and frees the key.
  runtime.install({ definition, deployment: "local", grants: [] });
  assert.deepEqual(r.rule(), r.declared);
  await runtime.uninstall(install.install_id, { retain_private_data: false });
  assert.equal(r.rule(), null);
  assert.doesNotThrow(() => sameScopeRules(home, third.id));
});
