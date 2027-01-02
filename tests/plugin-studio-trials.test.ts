import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PluginPackageStore, pluginStudioSandboxFor, pluginTrialRenewalOf } from "@molis-ai/molis-work-app-local-host/testing";
import { BUILDER_PLUGIN_ID, StudioQa } from "@molis-ai/molis-work-plugin-studio";
import { studioSandboxPreviewHandle } from "../apps/local-host/dist/plugin-studio/sandbox.js";
import { pluginStudioTrials } from "../apps/local-host/dist/plugin-studio/trials.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { studioHome } from "./fixtures/studio-home.js";
import { filesOf, studioSpace } from "./fixtures/studio-space.js";

const notesPlugin = (extra = "") => ({
  code: `export default {
  start({ services }: any) {
    const db = services.database;
    return {
      views: [],
      actions: [
        { capability_id: "notes.add", async handle(_c: any, { text }: any) {
          await db.transaction((tx: any) => tx.run("INSERT INTO notes (text) VALUES (?)", [text]));
          return { added: text };
        } },
        { capability_id: "notes.list", handle() {
          return { notes: db.all("SELECT id, text FROM notes ORDER BY id").map((r: any) => ({ id: r.id, text: r.text${extra} })) };
        } },
      ],
    };
  },
};
`,
  manifest: (extraPermissions: { permission: string; reason: string }[] = []) => ({
    permissions: [
      { permission: "storage:private", reason: "notes" },
      { permission: "expenses:read", reason: "notes" },
      { permission: "expenses:write", reason: "notes" },
      ...extraPermissions,
    ],
    databases: {
      partition: {
        version: 1,
        schema: "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)",
        read_permission: "expenses:read",
        write_permission: "expenses:write",
      },
    },
    actions: [
      declaredAction("notes.add", { permissions: ["expenses:write"] }),
      declaredAction("notes.list", { query: true, permissions: ["expenses:read"] }),
    ],
  }),
});

test("#35 pluginStudioTrials connects work-done -> real copy rehearsal -> real trial renewal with data intact", { timeout: 180_000 }, async t => {
  const h = await studioHome(t);
  const v1 = notesPlugin();
  const draft = await h.built("Trial Notes", v1.code, v1.manifest());
  const { build_uuid, plugin_uuid } = draft;
  const store = new PluginPackageStore(h.f.home);

  // Install v1 as a trial from the Studio's own page so trial.source matches pluginStudioTrials (BUILDER_PLUGIN_ID).
  const base = `/projects/${PERSONAL_SPACE_PROJECT_ID}`;
  const pageRes = await h.f.request(`${base}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: BUILDER_PLUGIN_ID } });
  assert.equal(pageRes.status, 200, await pageRes.clone().text());
  const { page_id } = await pageRes.json() as { page_id: string };
  const sheet = async <T>(body: unknown): Promise<T> => {
    const res = await h.f.request(`${base}/api/host/plugin-page-install`, { method: "POST", headers: { "x-molis-context-page": page_id }, body });
    assert.equal(res.status, 200, await res.clone().text());
    return await res.json() as T;
  };
  const { preview_id } = await sheet<{ preview_id: string }>({ operation: "preview", bundle: (await h.drafts.package(build_uuid)).bundle, trial: { ref: build_uuid } });
  await sheet({ operation: "confirm", preview_id });
  const beforeRecord = store.record(plugin_uuid)!;
  assert.ok(beforeRecord.trial, "v1 installed as trial");
  assert.deepEqual((await h.drafts.installedFrom(plugin_uuid, beforeRecord.package_digest!))?.payload, (await h.drafts.package(build_uuid)).bundle.payload, "which build it is, is known by what is in it");
  await h.installed(plugin_uuid, "notes.add", { text: "Keep this note" });
  assert.deepEqual(await h.installed(plugin_uuid, "notes.list", {}), { notes: [{ id: 1, text: "Keep this note" }] });

  // Build v2 (adds a derived field without losing existing data), record QA pass, and run the real rehearsal + pluginStudioTrials.renew chain.
  const v2 = notesPlugin(", upper: String(r.text).toUpperCase()");
  await h.built("Trial Notes", v2.code, v2.manifest(), {}, draft);
  const v2Pkg = await h.drafts.package(build_uuid);
  const qa = new StudioQa(h.f.home);
  const [req] = qa.save(build_uuid, [{ via: "action", statement: "Lists notes", expected: "Returns kept notes" }]);
  qa.record(build_uuid, v2Pkg.version!, "qa", [{ requirement_id: req!.requirement_id, result: "passed", evidence: "verified" }]);

  const sandbox = pluginStudioSandboxFor(h.f.home);
  const trials = pluginStudioTrials(h.f.home, () => pluginTrialRenewalOf(h.f.host), () => studioSandboxPreviewHandle(h.f.home));
  const version = { build_uuid, plugin_uuid, bundle: v2Pkg.bundle };
  assert.equal(trials.current(version), false, "v2 is newer than installed v1");

  const tried = await sandbox.rehearse({ build_uuid, plugin_uuid, build: h.drafts.folders(build_uuid).build, locale: "en", needs: [] });
  assert.deepEqual([tried.ok, tried.alike], [true, true], JSON.stringify(tried.problems));

  const outcome = await trials.renew(version, { locale: "en", assertCurrent: () => {} });
  assert.equal(outcome, null, "null outcome means trial was replaced automatically");
  assert.equal(trials.current(version), true, "v2 is now installed");
  const afterRecord = store.record(plugin_uuid)!;
  assert.notEqual(afterRecord.package_digest, beforeRecord.package_digest);
  assert.ok(afterRecord.trial, "still a trial until kept");
  assert.deepEqual(await h.installed(plugin_uuid, "notes.list", {}), { notes: [{ id: 1, text: "Keep this note", upper: "KEEP THIS NOTE" }] });

  // v3 asks for a new permission: pluginStudioTrials reports asks_more and leaves v2 untouched.
  const v3 = notesPlugin(", extra: 1");
  await h.built("Trial Notes", v3.code, v3.manifest([{ permission: "network:api.example.test", reason: "sync" }]), {}, draft);
  const v3Pkg = await h.drafts.package(build_uuid);
  const asked = await trials.renew({ build_uuid, plugin_uuid, bundle: v3Pkg.bundle }, { locale: "en", assertCurrent: () => {} });
  assert.deepEqual(asked, { state: "asks_more" });
  assert.equal(store.record(plugin_uuid)!.package_digest, afterRecord.package_digest);

  // v4 crashes on start: pluginStudioTrials rolls back and reports kept with a localized reason.
  const broken = notesPlugin();
  broken.code = broken.code.replace("const db =", "throw new Error('v4 crash'); const db =");
  await h.built("Trial Notes", broken.code, broken.manifest(), {}, draft);
  const v4Pkg = await h.drafts.package(build_uuid);
  const kept = await trials.renew({ build_uuid, plugin_uuid, bundle: v4Pkg.bundle }, { locale: "en", assertCurrent: () => {} });
  assert.equal(kept?.state, "kept");
  assert.ok(kept && kept.state === "kept" && kept.reason.length > 0 && !kept.lost, JSON.stringify(kept));
  assert.equal(store.record(plugin_uuid)!.package_digest, afterRecord.package_digest);
  assert.deepEqual(await h.installed(plugin_uuid, "notes.list", {}), { notes: [{ id: 1, text: "Keep this note", upper: "KEEP THIS NOTE" }] });

  // The person puts one in themselves that could not be tried and does not start: still on trial, and the Studio has the way back.
  const back = async () => (await h.studio<{ earlier: { previous?: object } | null }>("earlier.get", { build_uuid })).earlier;
  assert.equal(await back(), null, "one on trial that runs is kept or taken away");
  await h.built("Trial Notes", broken.code, { ...broken.manifest(), local_access: { files: true, reason_text: { literal: "Reads receipts" } } }, {}, draft);
  const pressed = await sheet<{ preview_id: string }>({ operation: "preview", bundle: (await h.drafts.package(build_uuid)).bundle, trial: { ref: build_uuid } });
  const failed = await h.f.request(`${base}/api/host/plugin-page-install`, { method: "POST", headers: { "x-molis-context-page": page_id }, body: { operation: "confirm", preview_id: pressed.preview_id } });
  assert.partialDeepStrictEqual(await failed.json(), { details: { install_phase: "start" } });
  assert.partialDeepStrictEqual(await h.studio("drafts.get", { build_uuid }), { installed: { trial: true, stopped: true } });
  assert.ok((await back())?.previous);
});

test("#30 a copy plugin whose stop hook hangs is killed directly without waiting for graceful stop", { timeout: 180_000 }, async t => {
  const h = await studioSpace(t);
  const hangingCode = `export default {
  async stop() { await new Promise(() => {}); },
  start({ services }: any) {
    const db = services.database;
    return {
      actions: [
        { capability_id: "weekly.note", async handle(_c: any, { text }: any) { await db.transaction((tx: any) => tx.run("INSERT INTO notes (text) VALUES (?)", [text])); return {}; } },
        { capability_id: "weekly.notes", handle() { return { notes: db.all("SELECT text FROM notes ORDER BY id").map((r: any) => r.text) }; } },
      ],
    };
  },
};
`;
  const manifest = {
    permissions: [
      { permission: "storage:private", reason: "notes" },
      { permission: "weekly:read", reason: "notes" },
      { permission: "weekly:write", reason: "notes" },
    ],
    databases: {
      partition: {
        version: 1,
        schema: "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)",
        read_permission: "weekly:read",
        write_permission: "weekly:write",
      },
    },
    actions: [
      declaredAction("weekly.note", { permissions: ["weekly:write"] }),
      declaredAction("weekly.notes", { query: true, permissions: ["weekly:read"] }),
    ],
  };
  await h.built("Weekly", hangingCode, manifest, {}, h.draft);
  const { call } = await h.on(PERSONAL_SPACE_PROJECT_ID);
  assert.equal((await call("weekly.notes")).ok, true);
  assert.ok(filesOf(h.f.home, h.draft.build_uuid).length > 0, "copy files exist while running");

  const start = Date.now();
  await h.studio("spaces.leave", { build_uuid: h.draft.build_uuid, space: PERSONAL_SPACE_PROJECT_ID });
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 5_000, `copy with hanging stop() should terminate directly, took ${elapsed}ms`);
  assert.deepEqual(filesOf(h.f.home, h.draft.build_uuid), [], "copy files removed immediately");
});
