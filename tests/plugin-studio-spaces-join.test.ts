import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions, PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import type { StudioSpace } from "@molis-ai/molis-work-plugin-studio";
import { person } from "./fixtures/home-sandbox.js";
import { studioSpace, weekly } from "./fixtures/studio-space.js";

// Batch 114-2, decided 2027-01-01: the person tries a draft on a copy of a project, and adds the plugin to it once they keep it. Adding it is the
// platform's own action on that project, with all that it asks.

test("the plugin a person keeps goes into the project they tried it on by their press alone, and works there with what is really there", { timeout: 300_000 }, async t => {
  const h = await studioSpace(t), { build_uuid, plugin_uuid } = h.draft, fair = await h.f.project("Fair", [h.signIn.plugin_uuid]);
  const of = async (space: string) => (await h.list()).find(one => one.space === space)!, join = (space: string, build = build_uuid) => h.studio<{ ok: true }>("spaces.join", { build_uuid: build, space });
  assert.deepEqual([await of(h.trip.project_id), await of(fair.project_id)].map(({ has, stands }) => [has, stands]), [[true, undefined], [undefined, undefined]]);
  const { call } = await h.on(fair.project_id);
  await call("weekly.note", { text: "Only tried" });
  assert.deepEqual([(await of(fair.project_id)).stands, (await of(h.trip.project_id)).stands], [true, undefined], "the page can tell which copy it is on");

  await assert.rejects(h.real(plugin_uuid, "weekly.notes", {}, fair), { code: "actions.missing" }, "it is not there before");
  assert.deepEqual(await join(fair.project_id), { ok: true });
  assert.deepEqual(await h.real(plugin_uuid, "weekly.notes", {}, fair), { notes: [] }, "nothing done on the copy came along");
  assert.equal((await of(fair.project_id)).has, true);
  await h.studio("spaces.leave", { build_uuid, space: fair.project_id });
  assert.equal((await of(fair.project_id)).stands, undefined);

  // What the platform refuses to anyone who adds a plugin there is refused here.
  await assert.rejects(join("11111111-1111-4111-8111-111111111111"), { code: "catalog.project_not_found" });
  const made = weekly(), other = await h.built("Another", made.code, made.manifest, made.prompts);
  await assert.rejects(join(fair.project_id, other.build_uuid), { code: "plugin_builder.not_installed" });
  // Installed in a project alone, it is installed, and is nothing they have in their own space.
  const installer = { ...person(fair.project_id), permissions: PLUGIN_INSTALL_PERMISSIONS }, there = h.f.host.actionClient(fair.reference);
  const { preview_id } = await there.invoke(installer, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: (await h.drafts.package(other.build_uuid)).bundle }) as { preview_id: string };
  await there.invoke(installer, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id, consent: true });
  const { spaces } = await h.studio<{ spaces: StudioSpace[] }>("spaces.list", { build_uuid: other.build_uuid }), has = (id: string) => spaces.find(({ space }) => space === id)!.has;
  assert.deepEqual([has(fair.project_id), has(PERSONAL_SPACE_PROJECT_ID)], [true, undefined]);
  assert.partialDeepStrictEqual(await h.studio("drafts.get", { build_uuid: other.build_uuid }), { installed: { trial: false } });
  // Even after the draft is edited into an unbuilt / failing state, spaces.list still knows where the installed plugin lives.
  writeFileSync(joinPath(h.drafts.folders(other.build_uuid).draft, "manifest.json"), "{");
  await h.drafts.build(other.build_uuid);
  const broken = (await h.studio<{ spaces: StudioSpace[] }>("spaces.list", { build_uuid: other.build_uuid })).spaces;
  assert.deepEqual([broken.find(({ space }) => space === fair.project_id)!.has, broken.find(({ space }) => space === PERSONAL_SPACE_PROJECT_ID)!.has], [true, undefined]);

  const { install_id, installation_generation, manifest_digest } = new PluginPackageStore(h.f.home).record(plugin_uuid)!;
  assert.equal((await h.f.request(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust/installed/uninstall`, { method: "POST", body: { plugin_id: plugin_uuid, keep_data: true, target: { install_id, installation_generation, manifest_digest } } })).status, 200);
  await h.install((await h.drafts.package(build_uuid)).bundle, { ref: build_uuid });
  const later = await h.f.project("Later", []);
  await assert.rejects(join(later.project_id), { code: "plugin.trial_only" });
  assert.equal((await of(later.project_id)).has, undefined);
});
