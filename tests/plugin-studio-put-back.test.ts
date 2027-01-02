import assert from "node:assert/strict";
import { existsSync, rmSync, unlinkSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { readSqliteStore } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person } from "./fixtures/home-sandbox.js";
import { library, SPENT, using } from "./fixtures/studio-money.js";

// Batch 114-4: the person's own plugin has no file they could choose again. When its installed package cannot be read, the same one is put back
// from the build the Studio keeps, in every space that is open, and nothing else passes for it.

const slow = { timeout: 240_000 };
const settings = (space: string) => `/projects/${space}/api/plugin-trust`;

/** Their plugin in two spaces, and the Host started again after something happened to it on disk. */
async function damaged(t: TestContext, harm: (home: string, id: string, h: Awaited<ReturnType<typeof using>>) => Promise<void> | void) {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, trip = await f.project("Trip", [id]);
  await h.installed(id, "money.add", { id: "t1", title: "Ferry", amount: 9 }, trip);
  const record = new PluginPackageStore(f.home).record(id)!;
  await harm(f.home, id, h);
  f.server.close(); f.server.closeAllConnections(); await once(f.server, "close"); await f.host.close();
  const again = await serveHomeRuntime(t, { homeDirectory: f.home });
  const row = async (space: string = PERSONAL_SPACE_PROJECT_ID) => (await (await again.request(settings(space) + "/overview")).json() as { plugins: ProjectPluginInstalledView[] }).plugins.find(one => one.plugin_id === id)!;
  const repair = async (body: object = {}) => {
    const { uninstall_target: target } = await row(), response = await again.request(settings(PERSONAL_SPACE_PROJECT_ID) + "/installed/repair", { method: "POST", body: { plugin_id: id, target, ...body } });
    return { status: response.status, body: await response.json() as { code?: string } };
  };
  const shown = async (space: Awaited<ReturnType<typeof again.personal>>) => {
    return (await again.host.actionClient(space.reference).invoke({ ...person(space.project_id), permissions: ["money:read"] }, { capability_id: "money.list", provider_id: id }, {}) as { items: { id: string }[] }).items.map(one => one.id);
  };
  return { h, id, again, trip, record, row, repair, shown, personal: await again.personal(), page: async () => (await again.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/`, { headers: { "accept-language": "zh" } })).text() };
}
const allGone = (home: string, id: string) => { rmSync(join(home, "plugin-packages", id), { recursive: true }); };

test("114-4 the person's own plugin comes back from the build the Studio keeps, with its data and in every open space", slow, async t => {
  const d = await damaged(t, allGone), { trip } = d;
  const [here, there] = [await d.row(), await d.row(trip.project_id)];
  assert.deepEqual([here.recovery_error, here.puts_back, there.recovery_error, there.puts_back], ["plugin.package_missing", { name: "Money" }, "plugin.package_missing", { name: "Money" }]);
  assert.deepEqual(await d.repair(), { status: 200, body: { plugin_id: d.id } });
  const back = new PluginPackageStore(d.again.home).record(d.id)!;
  assert.deepEqual([back.package_digest, back.install_id, back.installation_generation, back.grants], [d.record.package_digest, d.record.install_id, d.record.installation_generation, d.record.grants], "the same package under the same agreement");
  for (const space of [PERSONAL_SPACE_PROJECT_ID, trip.project_id]) {
    const { state, recovery_error, puts_back } = await d.row(space);
    assert.deepEqual([state, recovery_error, puts_back], ["running", null, undefined]);
  }
  assert.deepEqual(await d.shown(d.personal), SPENT.slice(0, 2).map(([id]) => id), "its first page");
  assert.equal(readSqliteStore(library(d.again.home, d.id), db => db.prepare("SELECT id FROM entries").all().length), SPENT.length, "and all of it is there");
  assert.deepEqual(await d.shown(trip), ["t1"]);
});

test("114-4 what the installation still has of its package comes first, and a file they choose goes before the Studio's", slow, async t => {
  const d = await damaged(t, home => { unlinkSync(join(new PluginPackageStore(home).load(idOf(home)).directory, PLUGIN_PACKAGE_FILES.entry)); });
  rmSync(d.h.drafts.folders(d.h.draft.build_uuid).kept, { recursive: true });
  assert.deepEqual((await d.row()).puts_back, { name: "Money" }, "the package itself can be read");
  assert.match((await d.repair({ bundle: { payload: { manifest: {}, files: [] } } })).body.code ?? "", /^plugin\./u, "another file is refused, whatever else is at hand");
  assert.equal((await d.row()).recovery_error, "plugin.package_missing");
  assert.equal((await d.repair()).status, 200);
  assert.equal((await d.row()).state, "running");
});
const idOf = (home: string) => new PluginPackageStore(home).records().find(({ package_source, package_digest }) => package_digest && package_source !== "release")!.plugin_id;

for (const [what, harm] of [
  ["its draft was deleted", async (_home: string, _id: string, h: Awaited<ReturnType<typeof using>>) => { await h.drafts.remove(h.draft.build_uuid); }],
  ["the kept build is not what was installed", (_home: string, _id: string, h: Awaited<ReturnType<typeof using>>) => { const { kept } = h.drafts.folders(h.draft.build_uuid), { version } = h.drafts.builds(h.draft.build_uuid)[0]!; unlinkSync(join(kept, version, "build", PLUGIN_PACKAGE_FILES.entry)); }],
] as const) test(`114-4 nothing else passes for the installed package: ${what}`, slow, async t => {
  const d = await damaged(t, async (home, id, h) => { allGone(home, id); await harm(home, id, h); });
  const row = await d.row();
  assert.deepEqual([row.recovery_error, row.puts_back], ["plugin.package_missing", undefined], "no press that could not work is offered");
  const refused = await d.repair();
  assert.notEqual(refused.status, 200);
  assert.match(refused.body.code ?? "", /^plugin\.package_/u);
  assert.equal(existsSync(join(d.again.home, "plugin-packages", d.id)), false, "nothing was written");
});
