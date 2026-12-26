import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SKILL_AUTHORED_PLUGIN_UUIDS, skillAuthoringActions, type SkillAuthoredSaveResult, type SkillCatalogEntry, type SkillSourceFields } from "@molis-ai/molis-work-contracts/services/skills";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PluginInstallService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCALE_COOKIE } from "@molis-ai/molis-work-app-workbench";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { sandboxTimeout } from "./fixtures/installed-package-host.js";
import { runtimeStore } from "./fixtures/home-sandbox.js";

// Saving a Skill of one's own installs the scope's package of own Skills (decision 70: saving takes effect). What goes with a save — a
// copy's source — is recorded inside the install's own commit, so a refused record leaves the Skill as it was; a disconnect has the
// effect of the install's actual commit boundary; another project's switch-off during the install is kept as it is.

const fields = { name: "保存期间的技能", description: "整理任务时使用。", applies_to: "assistant", body: "# 原来的正文" };
const api = (f: Awaited<ReturnType<typeof serveHomeRuntime>>, locale: "zh" | "en" = "zh") => async <Result>(project: string, route: string, body: object, signal?: AbortSignal) => {
  const response = await f.request(`/projects/${project}/api/${route}`, { method: "POST", body, signal, headers: { cookie: `${LOCALE_COOKIE}=${locale}` } });
  return { status: response.status, body: await response.json() as Result };
};

/** The installation a save makes: a Skill pack is installed in the project it is saved from, through the install service's confirm. */
const install = PluginInstallService.prototype.confirm;

type HomeRuntime = Awaited<ReturnType<typeof serveHomeRuntime>>;

/**
 * The personal Skill pack's row in the Home's one install table. A Home-scoped Skill pack is installed once, as that row, and is part of
 * every project; the Home's plugin host has no installation of it.
 */
const personalPack = (f: HomeRuntime) => existsSync(join(f.home, "home", "home.db"))
  ? runtimeStore(f.home, db => new SqlitePluginRuntimeRepository(db).list()
    .find(record => record.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.home && record.state !== "uninstalled"))
  : undefined;

type CatalogRunner = Parameters<MolisWorkLocalHost["configurePersonalPlanning"]>[1];
type CatalogRead = { after?: (value: unknown) => Promise<void> };

/**
 * The Home runtime, with each read of its project catalog visible once it returned: a partition's installed packages read their membership
 * there (`readPartitionMembership`), the final directory refresh of an install included.
 */
async function serveReadHome(t: Parameters<typeof serveHomeRuntime>[0], options?: Parameters<typeof serveHomeRuntime>[1]) {
  const reads: CatalogRead = {}, configure = MolisWorkLocalHost.prototype.configurePersonalPlanning;
  t.mock.method(MolisWorkLocalHost.prototype, "configurePersonalPlanning", function (this: MolisWorkLocalHost, home: string, run: CatalogRunner) {
    const read: CatalogRunner = async (input, operation) => {
      const value = await run(input, operation);
      await reads.after?.(value);
      return value;
    };
    return configure.call(this, home, read);
  });
  return { ...await serveHomeRuntime(t, options), reads };
}

const isMembership = (value: unknown) => typeof value === "object" && value !== null
  && Array.isArray((value as { plugins?: unknown }).plugins) && Array.isArray((value as { disabled?: unknown }).disabled);

/**
 * Hold the final directory refresh for the running candidate once its membership read returned. The pack is installed by the saving
 * project's installed packages, which refresh that project's directory before the save settles (`finishInstalledPackage`): with the row
 * at the candidate edition, that refresh's membership read is the first (the candidate's start reads the catalog, not the membership).
 */
function holdHomeSkillRefresh(f: HomeRuntime & { reads: CatalogRead }, priorDigest?: string) {
  const entered = deferred(), release = deferred();
  let held = false;
  f.reads.after = async value => {
    const current = personalPack(f);
    if (held || !isMembership(value) || !current || current.package_digest === priorDigest) return;
    held = true;
    entered.resolve();
    await release.promise;
  };
  return { entered: entered.promise, release: release.resolve, restore: () => { f.reads.after = undefined; release.resolve(); } };
}

// QEA-118: fail the real source record inside the install's commit. The result is read through the normal catalog routes, followed by
// the same save's actual retry.
for (const scope of ["home", "project"] as const) for (const upgrade of [false, true]) {
  test(`QEA-118 ${scope} Skill copy ${upgrade ? "upgrade" : "creation"} keeps its prior installation when the source record fails and retries once`, { ...sandboxTimeout, timeout: 120_000 }, async t => {
    const f = await serveHomeRuntime(t);
    const project = scope === "project" ? await f.project("保存事务") : undefined;
    const prefix = project ? `/projects/${project.project_id}` : "";
    const post = async <T>(route: string, body: object) => {
      // The Home settings page sends signed installation through its personal-space project entry.
      const entry = !project && route.startsWith("plugin-trust/") ? "/projects/personal" : prefix;
      const response = await f.request(`${entry}/api/${route}`, { method: "POST", body });
      return { status: response.status, body: await response.json() as T };
    };
    const mine = async () => {
      const result = await post<{ skills: SkillCatalogEntry[] }>("skills/list", {});
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body.skills.filter(skill => skill.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS[scope]);
    };
    // A system Skill to copy: its source is recorded with the save.
    const general = (await post<{ skills: SkillCatalogEntry[] }>("skills/list", {})).body.skills.find(skill => !skill.pack.authored_here)!;
    const copied = await post<SkillSourceFields>("skills/sources/read", { scope, ref: general.ref });
    assert.equal(copied.status, 200, JSON.stringify(copied.body));
    const lineage = { source: copied.body.source, replacements: {} };
    const save = (body: object) => post<SkillAuthoredSaveResult>("plugin-trust/skills/authored/save", body);
    let skillId: string | undefined;
    if (upgrade) {
      const first = await save({ scope, fields, lineage });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      skillId = first.body.skill_id;
    }
    const next = { scope, ...(skillId ? { skill_id: skillId } : {}), fields: { ...fields, body: "# 这次要保存的新做法" }, lineage };
    const alter = (sql: string) => {
      const db = openSqliteConnection(homeSqlitePath(f.home, "home"), { fileMustExist: true });
      try { db.exec(sql); } finally { db.close(); }
    };
    alter(`CREATE TRIGGER qea_lineage_insert BEFORE INSERT ON skill_lineage BEGIN SELECT RAISE(ABORT, 'fixture source record refused'); END;
      CREATE TRIGGER qea_lineage_update BEFORE UPDATE ON skill_lineage BEGIN SELECT RAISE(ABORT, 'fixture source record refused'); END;`);
    try {
      const failed = await save(next);
      assert.equal(failed.status, 500, "the actual source record refuses the save");
      const installed = await mine();
      const bodyOf = async (skill: SkillCatalogEntry) => (await post<{ body: string }>("skills/source", { ref: skill.ref })).body.body;
      t.diagnostic(JSON.stringify({ scope, upgrade, response: failed.status, count: installed.length }));
      assert.equal(installed.length, upgrade ? 1 : 0, "a failed save cannot leave a newly created Skill in the actual catalog");
      if (upgrade) {
        assert.equal(await bodyOf(installed[0]!), fields.body, "a failed save keeps the original Skill body");
        assert.equal(installed[0]!.excerpt, fields.body);
      }
    } finally { alter("DROP TRIGGER qea_lineage_insert; DROP TRIGGER qea_lineage_update;"); }
    const retry = await save(next);
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    const installed = await mine();
    assert.equal(installed.length, 1);
    assert.equal((await post<{ body: string }>("skills/source", { ref: installed[0]!.ref })).body.body, next.fields.body);
    assert.equal(installed[0]!.excerpt, next.fields.body);
    assert.deepEqual(installed[0]!.based_on, { source: copied.body.source }, "the retry records the copy's source once");
  });
}

for (const stage of ["new", "upgrade", "committed"] as const) test(`QEA-119 disconnect during Home Skill save at ${stage} has the effect of its actual commit boundary`, { ...sandboxTimeout, timeout: 120_000 }, async t => {
  const f = await serveReadHome(t), project = await f.project("保存断连"), post = api(f);
  const controller = new AbortController();
  const save = (body: string, skillId?: string, signal?: AbortSignal) => post<SkillAuthoredSaveResult>(project.project_id, "plugin-trust/skills/authored/save",
    { scope: "home", ...(skillId ? { skill_id: skillId } : {}), fields: { ...fields, body } }, signal);
  const mine = async () => {
    const result = await post<{ skills: SkillCatalogEntry[] }>(project.project_id, "skills/list", {});
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.skills.filter(item => item.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.home);
  };
  const old = stage === "upgrade" ? await save(fields.body) : undefined;
  if (old) assert.equal(old.status, 200);
  const priorDigest = personalPack(f)?.package_digest;
  const body = "# 此次要保存的正文";
  const committed = stage === "committed";
  const refresh = committed ? undefined : holdHomeSkillRefresh(f, priorDigest);
  const entered = deferred(), release = deferred(), abortSeen = deferred(), settled = deferred();
  const delayReceipt = committed ? t.mock.method(PluginInstallService.prototype, "confirm", async function (this: PluginInstallService, ...args: Parameters<typeof install>) {
    const result = await install.apply(this, args);
    entered.resolve();
    await release.promise;
    return result;
  }) : undefined;
  const actionClient = f.host.actionClient;
  const observe = t.mock.method(f.host, "actionClient", (...args: Parameters<typeof actionClient>) => {
    const client = actionClient.apply(f.host, args);
    return { ...client, invoke(...call: Parameters<typeof client.invoke>) {
      const [caller, action] = call;
      if (action.capability_id !== skillAuthoringActions.save.capability_id) return client.invoke(...call);
      assert.ok(caller.signal, "the actual HTTP invocation carries a disconnect signal");
      caller.signal.addEventListener("abort", abortSeen.resolve, { once: true });
      return client.invoke(...call).finally(settled.resolve);
    } };
  });
  const pending = save(body, old?.body.skill_id, controller.signal);
  const cancelled = assert.rejects(pending, /fixture disconnect after start/);
  try {
    await (refresh?.entered ?? entered.promise);
    assert.ok(personalPack(f) && personalPack(f)!.package_digest !== priorDigest, "the real installation already reached its candidate edition");
    controller.abort(new Error("fixture disconnect after start"));
    await Promise.all([cancelled, abortSeen.promise]);
    refresh?.release();
    release.resolve();
    await settled.promise;
    observe.mock.restore();
    delayReceipt?.mock.restore();
    refresh?.restore();
    const bodyOf = async (item: SkillCatalogEntry) => (await post<{ body: string }>(project.project_id, "skills/source", { ref: item.ref })).body.body;
    const installed = await mine();
    if (committed) {
      assert.deepEqual(await Promise.all(installed.map(async item => [await bodyOf(item), item.excerpt])), [[body, body]], "losing the HTTP reply does not undo the committed save");
    } else {
      assert.deepEqual(await Promise.all(installed.map(async item => [await bodyOf(item), item.excerpt])), old ? [[fields.body, fields.body]] : [], "a disconnect before the commit leaves the Skill as it was");
      const retry = await save(body, old?.body.skill_id);
      assert.equal(retry.status, 200, JSON.stringify(retry.body));
      assert.deepEqual(await Promise.all((await mine()).map(async item => [await bodyOf(item), item.excerpt])), [[body, body]]);
    }
  } finally {
    controller.abort(); refresh?.release(); release.resolve();
    await Promise.allSettled([pending, cancelled]);
  }
});

test("QEA-119 a real Home settings disable during a new install's final refresh is not turned into an uninstall", { ...sandboxTimeout, timeout: 120_000 }, async t => {
  // A signed package, the personal Skill pack included, is switched off at a project's settings door, and that project keeps the
  // switch-off: the Home's install row is not touched, and the pack goes on running in the other projects. Since #3588 (P2-8b)
  // serializes control() behind confirm()'s exclusive withInstallation lock, start another project's switch-off during the saving
  // project's final refresh, verify it waits rather than interleaving, then release refresh so both settle without turning the
  // switch-off into an uninstall or undoing it.
  const f = await serveReadHome(t), project = await f.project("保存期间停用"), other = await f.project("别处停用"), post = api(f);
  const pluginId = SKILL_AUTHORED_PLUGIN_UUIDS.home;
  const refresh = holdHomeSkillRefresh(f);
  const pending = post<SkillAuthoredSaveResult>(project.project_id, "plugin-trust/skills/authored/save", { scope: "home", fields });
  const doorOf = (projectId: string) => `/projects/${projectId}/api/plugin-trust`;
  const listed = async (projectId: string) => {
    const response = await f.request(doorOf(projectId) + "/overview", { headers: { cookie: `${LOCALE_COOKIE}=en` } });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as { plugins: ProjectPluginInstalledView[] }).plugins.find(item => item.plugin_id === pluginId);
  };
  let disabling: ReturnType<typeof f.request> | undefined;
  try {
    await refresh.entered;
    const installing = personalPack(f);
    assert.ok(installing, "the Home installation row exists before refresh settles");
    assert.equal((await listed(other.project_id))?.state, "running", "the pack the save is installing is already part of the other project");
    let disableSettled = false;
    disabling = f.request(doorOf(other.project_id) + "/installed/disable", { method: "POST", body: { plugin_id: pluginId },
      headers: { cookie: `${LOCALE_COOKIE}=en` } });
    void disabling.finally(() => { disableSettled = true; });
    // Give the HTTP request time to queue behind confirm()'s exclusive withInstallation lock (P2-8b, #3588).
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(disableSettled, false, "P2-8b: project disable waits while the Home install holds withInstallation");
    refresh.release();
    const [saved, response] = await Promise.all([pending, disabling]);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json() as { state: string }).state, "disabled");
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.ok(saved.body.skill_id);
    const kept = personalPack(f);
    assert.ok(kept, "cleanup of the older attempt cannot turn a later disable into an uninstall");
    assert.equal(kept.installation_generation, installing.installation_generation);
    assert.equal(kept.manifest_digest, installing.manifest_digest);
    assert.equal((await listed(other.project_id))?.state, "disabled", "and the other project keeps its switch-off");
    assert.equal((await listed(project.project_id))?.state, "running", "while the saving project runs the pack it installed");
  } finally {
    refresh.release();
    await Promise.allSettled([pending, ...(disabling ? [disabling] : [])]);
    refresh.restore();
  }
});
