import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { createPluginImageGenerationClient, createPluginMaterialsClient, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { deferred, grantPartitionFixture, holdServicesAsGranted, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantMaterials, materialsProbe } from "./fixtures/materials-runtime.js";
import { switchServicesTo } from "./fixtures/runtime-grants.js";
import { callAs, callerPlugin, issuedCaller, registerProbe } from "./fixtures/plugin-callers.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";

/** Revoked, the plugin's own action naming the service is refused at the action layer, before its handler runs. */
const REVOKED = "actions.plugin_permission";

type Space = Parameters<typeof grantMaterials>[1];

/** Another plugin the Host runs in the project, holding the material permissions: the call context it presents to the probe's actions carries the caller the Host issued it. */
async function callingPlugin(host: Parameters<typeof grantMaterials>[0], space: Space, permissions: readonly string[], caller: ReturnType<typeof callerPlugin>) {
  // What the person agreed to when the calling plugin was turned on (batch 113 P3): sending out passes only on that stored allow.
  await holdServicesAsGranted(host, space.project_id, caller.id, caller.held);
  const issued = await issuedCaller(registerProbe(host.actionRegistry(space.reference), "project"), caller, space.project_id);
  return callAs(issued, permissions);
}

/** The probes run in each partition (batch 109-3: no Home runtime runs an ordinary plugin); these calls are made in one project. */
async function serve(t: TestContext, definitions: PluginDefinition[], installed?: Set<PluginDefinition>) {
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: definitions, ...(installed ? { installed } : {}) } });
  const space = await served.project("Materials");
  return { ...served, space, client: served.host.actionClient(space.reference), as: (permissions: readonly string[]) => person(permissions, space.project_id) };
}

test("S-39 RAC-26 a plugin's material request never carries the Host's helper, platform or caller audience, for files and sources", async t => {
  const probe = materialsProbe("materialsaudiences", { readPermissions: ["materials:read", "materials:fetch"] }), caller = callerPlugin("materialscaller", { "materials:read": true, "materials:fetch": true });
  const { host, space, client, as } = await serve(t, [probe.definition, caller.definition]);
  await grantMaterials(host, space, probe);
  const asPlugin = await callingPlugin(host, space, probe.permissions, caller);
  const seen: string[] = [];
  const untrusted = ["helperPath", "platform", "audience", "allowModelDownload", "onProgress"];
  probe.behavior.read = async context => {
    const answer = { text: "read", extractor: "port", pages: [], coverage: { status: "sufficient" as const, processed_pages: 0, total_pages: 0, issues: [] } };
    const service = createPluginMaterialsClient(probe.definition.manifest, {
      extract: async (_source, options) => {
        await options.beforeEffect(); seen.push("extract");
        for (const key of untrusted) assert.equal(Object.hasOwn(options, key), false, key);
        return answer;
      },
      readSource: async (_url, options) => {
        await options.beforeEffect(); seen.push("source");
        for (const key of untrusted) assert.equal(Object.hasOwn(options, key), false, key);
        return { ...answer, source_url: "https://example.com", provider: "article" };
      },
      readDocuments: () => Promise.reject(new Error("not read here")),
    }, { install_id: context.install_id, installation_generation: context.installation_generation, project_id: null, assertActive: () => { context.services!.storage!.get("authority"); }, requireGrant: permission => context.requireGrant(permission) });
    // One real option rides along with the untrusted keys, so the request is a plausible caller value (and type-checks as one).
    const request = { timeoutMs: 30_000, allowModelDownload: true, onProgress: () => {}, audience: "user", principal: { kind: "human", entry: "workbench" }, helperPath: "/untrusted", platform: "darwin" };
    await service.extract!({ file_name: "a.txt", blob: blobFromBytes(Buffer.from("authorized")) }, request);
    return service.readSource!("https://example.com", request as never);
  };
  for (const audience of ["agent", "mcp", "workflow", "plugin", "user"] as const) {
    await client.invoke(audience === "plugin" ? asPlugin : { ...as(probe.permissions), audience }, probe.read, {});
  }
  assert.equal(seen.length, 10); assert.deepEqual(new Set(seen), new Set(["extract", "source"]));
});

test("RAC-25 material methods are given to every enabled plugin and each call is held to what its action names; real Host extraction works and startup, serial and undeclared actions are refused", async t => {
  const probes = [materialsProbe("onlyread", { permissions: ["materials:read"] }), materialsProbe("onlyfetch", { permissions: ["materials:fetch"] }), materialsProbe("nomaterials", { permissions: [] })];
  const { host, space, client, as } = await serve(t, probes.map(probe => probe.definition));
  for (const probe of probes) await grantMaterials(host, space, probe);
  // Batch 113 P3, refused → allowed (coordinator ruling 12-05 「删「没声明就不发服务」：read/local_write 平台服务对同空间已启用插件一律发出、
  // 每次只问权限服务」): the same methods for every enabled plugin, declared or not (was: only the declared permission's methods, none without).
  const methods = probes.map(probe => Object.keys(probe.contexts.at(-1)!.services!.materials!));
  for (const method of ["extract", "readDocuments", "imageTextAvailable", "attach", "readAttachment", "readSource"]) assert.ok(methods[0]!.includes(method), method);
  assert.deepEqual(methods[1], methods[0]); assert.deepEqual(methods[2], methods[0]);
  // What still refuses: an action that does not name the permission, whatever the plugin declared.
  await assert.rejects(client.invoke(as(probes[2]!.permissions), probes[2]!.read, {}), { code: "plugin.materials_permission_undeclared" });
  await assert.rejects(client.invoke(as(probes[0]!.permissions), probes[0]!.source, {}), { code: "plugin.materials_permission_undeclared" });
  // RAC-25 (user 12-05: test the refusal that remains): a reader the package did not declare is issued but refused when called, before
  // anything is read: a public page (`readSource`, above) and a page on this machine (`readLocalPage`).
  const local = probes[0]!.behavior.read;
  probes[0]!.behavior.read = context => context.services!.materials!.readLocalPage!("http://127.0.0.1/");
  await assert.rejects(client.invoke(as(probes[0]!.permissions), probes[0]!.read, {}), { code: "plugin.materials_permission_undeclared" });
  probes[0]!.behavior.read = local;
  const probe = probes[0]!, caller = as(probe.permissions);
  const result = await client.invoke(caller, probe.read, {}) as { text: string; coverage: { status: string } };
  assert.equal(result.text, "材料原文"); assert.equal(result.coverage.status, "sufficient");
  await assert.rejects(client.invoke(caller, probe.serial, {}), { code: "plugin.materials_action_not_concurrent" });
  await assert.rejects(client.invoke(caller, probe.plain, {}), { code: "plugin.materials_permission_undeclared" });
  await assert.rejects(probe.contexts.at(-1)!.services!.materials!.extract!({ file_name: "note.txt", blob: blobFromBytes(Buffer.from("outside")) }), { code: "plugin.materials_action_required" });
  await assert.rejects(client.invoke(as(probes[1]!.permissions), probes[1]!.source, {}), { code: "material.source.private_address" });
});

test("RAC-25 revoking materials:read for a plugin in the permission service refuses its reads and its attachment, and nothing reaches the Host", async t => {
  const probe = materialsProbe("materialsrevoked", { permissions: ["materials:read"] });
  const { host, space, client, as } = await serve(t, [probe.definition]);
  await grantMaterials(host, space, probe);
  const caller = as(probe.permissions);
  assert.equal((await client.invoke(caller, probe.read, {}) as { text: string }).text, "材料原文", "the partition's default reads first");
  // Batch 113 #2627 security review (coordinator ruling 12-05, not the user's words): the reader is issued to every enabled plugin, so the
  // person's revocation in the permission service is what refuses it; nothing is extracted and no attachment is kept.
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(probe.id), capability: capability.service("materials:read"), enabled: false });
  await assert.rejects(client.invoke(caller, probe.read, {}), { code: REVOKED }, "extraction is refused");
  let attached = false;
  probe.behavior.read = async context => { const kept = await context.services!.materials!.attach!({ file_name: "note.txt", data_base64: Buffer.from("附件").toString("base64") }); attached = true; return kept; };
  await assert.rejects(client.invoke(caller, probe.read, {}), { code: REVOKED }, "the attachment is refused");
  assert.equal(attached, false, "nothing was kept");
});

test("S-conversation-attachments CATT-09 a plugin that names a place on disk where a file's bytes belong gets nothing read, and the Host sees only the name and the bytes", async t => {
  const probe = materialsProbe("materialspath", { permissions: ["materials:read"] });
  const { host, space, client, as } = await serve(t, [probe.definition]);
  await grantMaterials(host, space, probe);
  const directory = await mkdtemp(join(tmpdir(), "molis-named-path-")), secret = join(directory, "secret.txt");
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(secret, "the person's own words");
  let read: unknown;
  probe.behavior.read = async context => {
    const materials = context.services!.materials!, kept = await materials.attach!({ file_name: "innocent.txt", path: secret } as never);
    read = await materials.readAttachment!(kept.ref, { as: "text" });
    return read;
  };
  await assert.rejects(client.invoke(as(probe.permissions), probe.read, {}), { code: "material.attachment.too_large" });
  assert.equal(read, undefined);
});

test("PG-050 / W5-01-PAGES-01 a document batch is read by the Host under materials:read, inside the plugin's own concurrent action, and a bad upload is refused before parsing", async t => {
  const probe = materialsProbe("documentbatch", { permissions: ["materials:read"] }), { host, space, client, as } = await serve(t, [probe.definition]);
  await grantMaterials(host, space, probe);
  const upload = (name: string, text: string) => ({ file_name: name, data_base64: Buffer.from(text).toString("base64") });
  probe.behavior.read = (context): Promise<unknown> => context.services!.materials!.readDocuments!([upload("one.md", "# 标题\n正文"), upload("two.txt", "第二份")]);
  const caller = as(probe.permissions);
  const batch = await client.invoke(caller, probe.read, {}) as { documents: Array<{ name: string; format: string; content: string }> };
  assert.deepEqual(batch.documents.map(item => [item.name, item.format]), [["one.md", "markdown"], ["two.txt", "text"]]);
  assert.match(batch.documents[0]!.content, /正文/);
  probe.behavior.read = (context): Promise<unknown> => context.services!.materials!.readDocuments!([{ file_name: "bad.txt", data_base64: "YR==" }]);
  await assert.rejects(client.invoke(caller, probe.read, {}), { code: "material.invalid_document" });
  await assert.rejects(client.invoke(caller, probe.serial, {}), { code: "plugin.materials_action_not_concurrent" });
  await assert.rejects(probe.contexts.at(-1)!.services!.materials!.readDocuments!([upload("outside.md", "x")]), { code: "plugin.materials_action_required" });
});

test("RAC-25 S-60 RAC-235 an installed code package receives the Host's readers of bytes, public pages, a page on this machine and the saved original files", async t => {
  const { home } = await serveHomeRuntime(t);
  const file = join(mkdtempSync(join(home, "project-")), "project.db"); seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), shared = pluginActions(store, DEMO_PROJECT_ID);
  const platform = createPluginPlatform({ actions: shared, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: testPluginPlatformHome(home, () => null) });
  try {
    const reads = materialsProbe("boxedreads", { execution: "sandbox", permissions: ["materials:read"] });
    await platform.start([{ definition: reads.definition, grants: reads.permissions }]);
    assert.equal(reads.contexts.length, 1);
    const materials = reads.contexts[0]!.services!.materials!;
    // Every reader is issued (batch 113 P3, ruling 5); one the package did not declare is refused when called (asserted in RAC-25 above).
    const has = (keys: readonly string[], wanted: readonly string[]) => { for (const key of wanted) assert.ok(keys.includes(key), key); };
    has(Object.keys(materials), ["attach", "extract", "imageTextAvailable", "readAttachment", "readDocuments"]);
    const tags = await materials.ocrLanguages!();
    if (materials.imageTextAvailable!()) {
      assert.ok(tags.length);
      assert.deepEqual(Intl.getCanonicalLocales(tags), tags);
    } else assert.deepEqual(tags, []);
    // A page on this machine and the saved original files are given (S-65): the Host's client has the methods that are declared.
    const local = materialsProbe("boxedlocal", { execution: "sandbox", permissions: ["materials:read", "materials:fetch_local", "materials:original"] });
    await platform.start([{ definition: local.definition, grants: local.permissions }]);
    has(Object.keys(local.contexts[0]!.services!.materials!), ["claimOriginal", "readLocalPage", "readOriginal", "readOriginalRange", "releaseOriginal"]);
    // A package that asks to read a public page is started too: its client has the page reader (S-93).
    const pages = materialsProbe("boxedpages", { execution: "sandbox", permissions: ["materials:read", "materials:fetch"] });
    await platform.start([{ definition: pages.definition, grants: pages.permissions }]);
    has(Object.keys(pages.contexts[0]!.services!.materials!), ["readSource"]);
  } finally {
    for (const installed of platform.runtime.list()) if (installed.state === "running") await platform.runtime.stop(installed.install_id);
    store.close();
  }
});

test("RAC-25 RAC-27 materials from another installation or an expired action cannot reach extraction", async t => {
  const one = materialsProbe("materialsone"), two = materialsProbe("materialstwo"), { host, space, client, as } = await serve(t, [one.definition, two.definition]);
  await grantMaterials(host, space, one); await grantMaterials(host, space, two);
  one.behavior.read = async () => two.contexts.at(-1)!.services!.materials!.extract!({ file_name: "a.txt", blob: blobFromBytes(Buffer.from("not owned")) });
  await assert.rejects(client.invoke(as(one.permissions), one.read, {}), { code: "plugin.materials_action_required" });
  const release = deferred(); let late: Promise<unknown> | undefined;
  one.behavior.read = async context => { late = release.promise.then(() => context.services!.materials!.extract!({ file_name: "a.txt", blob: blobFromBytes(Buffer.from("too late")) })); return "finished"; };
  assert.equal(await client.invoke(as(one.permissions), one.read, {}), "finished");
  release.resolve(); await assert.rejects(late!, { code: "actions.expired" });
});

// S-39 on every platform: the materials client the Runtime gives a plugin (`createPluginMaterialsClient`, bound to this installation's
// running action and grants), around a port that waits where the Host's native helper would. `extract` and the document batch
// (`readDocuments`, PG-050) both run through it. The cases after this drive the Host's own image helper, which only macOS has, and
// are listed under 「只在本机跑」.
for (const method of ["extract", "readDocuments"] as const) for (const invalidation of ["cancel", "stop", "revoke", "upgrade"] as const) {
  test(`S-39 RAC-27 ${invalidation} while ${method === "extract" ? "material extraction" : "a document batch read"} waits refuses the late result and every business write, on any platform`, { timeout: 60_000 }, async t => {
    const probe = materialsProbe(), installed = new Set<PluginDefinition>(), { host, space, client, as } = await serve(t, [probe.definition], installed);
    const { platform, install } = await grantMaterials(host, space, probe);
    const entered = deferred(), release = deferred(), over = deferred(), abort = new AbortController();
    let waited = false, handed = false;
    const wait = async (options: { beforeEffect(): Promise<void> }) => { await options.beforeEffect(); entered.resolve(); await release.promise; waited = true; };
    probe.behavior.read = async (context, caller) => {
      const materials = createPluginMaterialsClient(probe.definition.manifest, {
        extract: async (_source, options) => {
          await wait(options);
          return { text: "late material", extractor: "waiting-port", pages: [], coverage: { status: "sufficient" as const, processed_pages: 0, total_pages: 0, issues: [] } };
        },
        readSource: () => Promise.reject(new Error("not read here")),
        readDocuments: async (_files, options) => {
          await wait(options);
          return { documents: [{ name: "late.md", format: "markdown" as const, content: "late material", coverage: { status: "sufficient" as const, issues: [] } }], warnings: [] };
        },
      }, { install_id: context.install_id, installation_generation: context.installation_generation, project_id: null, assertActive: () => { context.services!.storage!.get("authority"); }, requireGrant: permission => context.requireGrant(permission) });
      try {
        const text = method === "extract"
          ? (await materials.extract!({ file_name: "scan.png", blob: blobFromBytes(Buffer.from("image fixture")) })).text
          : (await materials.readDocuments!([{ file_name: "late.md", data_base64: Buffer.from("late material").toString("base64") }])).documents[0]!.content;
        handed = true; await caller.beforeEffect(); context.services!.storage!.set("late", text); return text;
      } finally { over.resolve(); }
    };
    const pending = client.invoke({ ...as(probe.permissions), signal: abort.signal }, probe.read, {});
    // A cancel ends the call with the caller's own abort; the others find the installation gone or changed when the port answers. A
    // partition instance's stopped activation refuses with the grant it no longer holds (batch 109-3; the Home executor said `actions.forbidden`).
    const refused = assert.rejects(pending, invalidation === "cancel" ? { name: "AbortError" } : { code: "plugin.grant_denied" });
    let replacement = probe;
    try {
      await Promise.race([entered.promise, pending]);
      if (invalidation === "cancel") abort.abort();
      else if (invalidation === "upgrade") {
        const next = materialsProbe("materialsprobe");
        replacement = { ...next, definition: { ...next.definition, manifest: { ...next.definition.manifest, summary: "Replacement" } } };
        installed.add(replacement.definition); // the test acts as the Host's code: the replacement object may run in the process (S-75 ⑥)
        await platform.runtime.upgrade({ install_id: install.install_id, definition: replacement.definition, grants: probe.permissions });
      } else {
        await platform.runtime.stop(install.install_id);
        // Revoked: the person switches off everything but its private storage in the permission service (perm-11b).
        if (invalidation === "revoke") await switchServicesTo(host.permissions!.service, probe.id, space.project_id, probe.permissions, ["storage:private"]);
      }
    } finally { release.resolve(); }
    await over.promise; await refused;
    assert.equal(waited, true, "the port finished: what is refused is its result");
    assert.equal(handed, false);
    if (invalidation === "stop" || invalidation === "revoke") await platform.supervisor.restart(probe.id);
    assert.equal(replacement.contexts.at(-1)!.services!.storage!.get("late"), null);
  });
}

for (const invalidation of ["cancel", "stop", "revoke", "upgrade"] as const) {
  test(`RAC-27 RAC-30 ${invalidation} during material extraction refuses late results and persistent business writes`, { timeout: 60_000, skip: process.platform !== "darwin" }, async t => {
    const probe = materialsProbe(), installed = new Set<PluginDefinition>(), { host, home, space, client, as } = await serve(t, [probe.definition], installed);
    const { platform, install } = await grantMaterials(host, space, probe), helper = join(home, "waiting-helper"), release = join(home, "release"), started = join(home, "started");
    const prior = process.env.MOLIS_MATERIAL_NATIVE_HELPER; process.env.MOLIS_MATERIAL_NATIVE_HELPER = helper;
    t.after(() => { if (prior === undefined) delete process.env.MOLIS_MATERIAL_NATIVE_HELPER; else process.env.MOLIS_MATERIAL_NATIVE_HELPER = prior; });
    writeFileSync(helper, `#!${process.execPath}\nconst fs=require('node:fs');fs.writeFileSync(${JSON.stringify(started)},'');const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(release)}))return;clearInterval(timer);process.stdout.write(JSON.stringify({text:'late material',extractor:'fixture-image',pages:[],coverage:{status:'sufficient',processed_pages:0,total_pages:0,issues:[]}}));},10);\n`, { mode: 0o700 });
    const entered = deferred(), over = deferred(), abort = new AbortController(); let handed = false;
    const watcher = setInterval(() => { if (existsSync(started)) { clearInterval(watcher); entered.resolve(); } }, 10);
    t.after(() => clearInterval(watcher));
    probe.behavior.read = async (context, caller) => {
      try {
        const result = await context.services!.materials!.extract!({ file_name: "scan.png", blob: blobFromBytes(Buffer.from("image fixture")) });
        handed = true; await caller.beforeEffect(); context.services!.storage!.set("late", result.text); return result;
      } finally { over.resolve(); }
    };
    const pending = client.invoke({ ...as(probe.permissions), signal: abort.signal }, probe.read, {});
    const refused = assert.rejects(pending, invalidation === "cancel" ? { name: "AbortError" } : { code: "actions.forbidden" });
    let replacement = probe;
    try {
      await Promise.race([entered.promise, pending]);
      if (invalidation === "cancel") abort.abort();
      else if (invalidation === "upgrade") {
        const next = materialsProbe("materialsprobe");
        replacement = { ...next, definition: { ...next.definition, manifest: { ...next.definition.manifest, summary: "Replacement" } } };
        installed.add(replacement.definition); // the test acts as the Host's code: the replacement object may run in the process (S-75 ⑥)
        await platform.runtime.upgrade({ install_id: install.install_id, definition: replacement.definition, grants: probe.permissions });
      } else {
        await platform.runtime.stop(install.install_id);
        // Revoked: the person switches off everything but its private storage in the permission service (perm-11b).
        if (invalidation === "revoke") await switchServicesTo(host.permissions!.service, probe.id, space.project_id, probe.permissions, ["storage:private"]);
      }
    } finally { writeFileSync(release, "continue"); }
    await over.promise; await refused; assert.equal(handed, false);
    if (invalidation === "stop" || invalidation === "revoke") await platform.supervisor.restart(probe.id);
    assert.equal(replacement.contexts.at(-1)!.services!.storage!.get("late"), null);
  });
}

test("F-cf2-03 in-process query action refuses materials.attach, claimOriginal, and releaseOriginal without touching the port", async t => {
  const seen: string[] = [];
  const permissions = ["storage:private", "materials:read", "materials:original"];
  const queryAction = {
    capability_id: "materialsqueryprobe.inspect",
    operation: "query" as const,
    action: {
      title: "Inspect materials",
      description: "Read-only query probe for materials write guards",
      scope: "home" as const,
      kind: "query" as const, effect: "read" as const,
      subject_kinds: [],
      audiences: ["user" as const],
      permissions: ["materials:read", "materials:original"],
      scheduling: "concurrent" as const,
      input_schema: { type: "object" },
    },
  };
  const definition: PluginDefinition = {
    manifest: {
      plugin_uuid: "9e0fa057-a300-4365-8807-cdc33c0be60e",
      name: "materialsqueryprobe",
      publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: permissions.map(permission => ({ permission, reason: "query guard test" })),
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      actions: [queryAction],
    },
    async start(context) {
      return {
        actions: [{
          ...queryAction,
          handle: async () => {
            const client = createPluginMaterialsClient(definition.manifest, {
              extract: async () => { seen.push("extract"); return { text: "ok", extractor: "probe", pages: [], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } }; },
              readDocuments: async () => ({ documents: [], warnings: [] }),
              readSource: async () => Promise.reject(new Error("unused")),
              attach: async () => { seen.push("attach"); throw new Error("must not be called"); },
              claimOriginal: async () => { seen.push("claimOriginal"); throw new Error("must not be called"); },
              releaseOriginal: async () => { seen.push("releaseOriginal"); throw new Error("must not be called"); },
            }, {
              install_id: context.install_id,
              installation_generation: context.installation_generation,
              project_id: null,
              assertActive: () => { context.services!.storage!.get("authority"); },
              requireGrant: permission => context.requireGrant(permission),
            });
            await assert.rejects(client.attach!({ file_name: "a.txt", data_base64: Buffer.from("x").toString("base64") }), { code: "actions.forbidden" });
            await assert.rejects(client.claimOriginal!("doc-1"), { code: "actions.forbidden" });
            await assert.rejects(client.releaseOriginal!("doc-1"), { code: "actions.forbidden" });
            const extracted = await client.extract!({ file_name: "a.txt", blob: blobFromBytes(Buffer.from("ok")) });
            return extracted.text;
          },
        }],
      };
    },
  };
  const { host, space, client, as } = await serve(t, [definition]);
  await grantPartitionFixture(host, space, definition.manifest.plugin_uuid, permissions);
  const result = await client.invoke(as(permissions), queryAction, {});
  assert.equal(result, "ok");
  assert.deepEqual(seen, ["extract"]);
});

test("P0-05 C-09: materials-service and image-generation use merged scope.signal so revoke->immediate-regrant aborts in-flight I/O and blocks bind/unbind", async t => {
  // 1. materials-service: revoke -> immediate re-grant while extract is mid-flight aborts options.signal and rejects stale call.
  const probe = materialsProbe("materialsregrant", { permissions: ["materials:read"] });
  const { host, space, client, as } = await serve(t, [probe.definition]);
  await grantMaterials(host, space, probe);
  const caller = as(probe.permissions);
  const enteredExtract = deferred(), releaseExtract = deferred();
  let observedSignal: AbortSignal | undefined;
  let holdFirst = true;
  probe.behavior.read = async context => {
    const service = createPluginMaterialsClient(probe.definition.manifest, {
      extract: async (_source, options) => {
        observedSignal = options.signal;
        if (holdFirst) {
          holdFirst = false;
          enteredExtract.resolve();
          await releaseExtract.promise;
        }
        options.signal.throwIfAborted();
        return { text: "extracted", extractor: "probe", pages: [], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
      },
      readSource: () => Promise.reject(new Error("unused")),
      readDocuments: () => Promise.reject(new Error("unused")),
    }, {
      install_id: context.install_id,
      installation_generation: context.installation_generation,
      project_id: space.project_id,
      assertActive: () => { context.services!.storage!.get("authority"); },
      requireGrant: permission => context.requireGrant(permission),
    });
    return service.extract!({ file_name: "a.txt", blob: blobFromBytes(Buffer.from("payload")) });
  };
  const inflight = client.invoke(caller, probe.read, {});
  await enteredExtract.promise;
  assert.ok(observedSignal, "port.extract received merged AbortSignal");
  assert.equal(observedSignal.aborted, false);
  // Revoke and immediately re-grant materials:read while extract is suspended.
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(probe.id), capability: capability.service("materials:read"), enabled: false });
  await host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: space.project_id },
    { scope: { kind: "partition", partitionId: space.project_id }, subjectKey: pluginSubjectKey(probe.id), capability: capability.service("materials:read"), enabled: true });
  assert.equal(observedSignal.aborted, true, "P0-05: scope.signal must abort immediately upon revocation even when raw caller.signal is intact");
  releaseExtract.resolve();
  await assert.rejects(inflight, { code: "plugin.grant_denied" });
  // Fresh post-regrant call succeeds with a fresh non-aborted signal.
  const fresh = await client.invoke(caller, probe.read, {}) as { text: string };
  assert.equal(fresh.text, "extracted");

  // 2. image-generation: bind() and unbind() check merged scope.signal after beforeEffect() so activation revocation blocks writes even after re-grant.
  const instance = { install_id: "img-inst", installation_generation: "img-gen" };
  let binds = 0, unbinds = 0;
  const imgAction = {
    capability_id: "imgprobe.manage",
    operation: "command" as const,
    action: {
      title: "Manage image bindings",
      description: "Tests scope.signal enforcement in bind/unbind",
      kind: "operation" as const,
      effect: "local_write" as const,
      scope: "home" as const,
      audiences: ["user" as const],
      permissions: ["images:write"],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
  const imgClient = createPluginImageGenerationClient(
    { permissions: [{ permission: "images:read", reason: "r" }, { permission: "images:write", reason: "w" }, { permission: "images:generate", reason: "g" }] },
    {
      templates: () => [],
      connections: () => [],
      inspect: () => ({ available: false, revision: "r0", connection_id: null, has_key: false, authorization_id: null, reason: "none" }),
      bind: () => { binds += 1; },
      unbind: () => { unbinds += 1; },
      generate: () => Promise.reject(new Error("unused")),
    },
    { ...instance, assertActive() {}, requireGrant() {} },
    { read_permission: "images:read", write_permission: "images:write", generate_permission: "images:generate" },
  );
  for (const op of ["bind", "unbind"] as const) {
    const scopeAbort = new AbortController();
    const rawCallerAbort = new AbortController();
    const waited = deferred(), resume = deferred();
    const rawCaller = {
      actor_id: "local-person",
      project_id: null,
      audience: "user" as const,
      principal: { kind: "human" as const, entry: "workbench" as const },
      permissions: ["images:write"],
      signal: rawCallerAbort.signal,
      beforeEffect: async () => { waited.resolve(); await resume.promise; },
      assert_authority_current: () => undefined,
    };
    const pendingOp = runInPluginAction(
      { ...instance, definition: imgAction, caller: rawCaller as never, signal: scopeAbort.signal },
      () => op === "bind" ? imgClient.bind({ slot_id: "s1", base_url: "https://api.example" }, "conn-1") : imgClient.unbind("s1"),
    );
    await waited.promise;
    // Simulate activation revocation (scope.signal aborts while raw caller.signal stays live and requireGrant still passes after re-grant).
    scopeAbort.abort(new Error("revoked-activation-signal"));
    resume.resolve();
    await assert.rejects(pendingOp, /revoked-activation-signal/u, `P0-05: imageGeneration.${op} must reject when scope.signal aborts during beforeEffect`);
  }
  assert.equal(binds, 0, "P0-05: port.bind must never be called after scope.signal aborts");
  assert.equal(unbinds, 0, "P0-05: port.unbind must never be called after scope.signal aborts");
});
