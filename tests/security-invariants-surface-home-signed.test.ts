import { settingsFrameInitial } from "./fixtures/plugin-settings-frame.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { pluginInstallActions, type MolisWorkProjectRuntime, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition, PluginInstanceRecord, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SurfaceDescription, SurfaceInstallationRef, SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { presentingPackage } from "./fixtures/surface-home-sandbox.js";

const sandboxTimeout = { timeout: 90_000 };
const endpoint = "/api/host/surface-home";
const owner = PACKAGE_PLUGIN_ID;

async function body<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json() as T;
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

type Navigation = { kind: "stage"; installation: SurfaceInstallationRef; frame_path: string; shell_key: string; selection: { surface: string; id: string; panel?: string; intent: "open" } };

// A signed package is installed into a project's partition (batch 109-3): every signed card here is a project installation's. Its notes are
// kept through its own actions (the old component-tree forms went with the sandbox format, batch 113 X-2a).
async function fixture(t: TestContext, distinctForms = false, objectCard = false, startPanel = false) {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Signed homepage"), prefix = "/projects/" + project.project_id;
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);
  const bundle: PluginPackageBundle = presentingPackage("project", { editorDialog: distinctForms || objectCard, distinctForms, objectCard, startPanel });
  const install = async () => {
    const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string; runtime_scope: string };
    assert.equal(preview.runtime_scope, "project");
    await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  };
  await install();
  const post = (path: string, value: unknown, headers?: Record<string, string>) => f.request(prefix + path, { method: "POST", body: value, headers });
  const description = () => post(endpoint, {}).then(answer => body<SurfaceDescription>(answer));
  const card = async (): Promise<SurfacePluginCard> => {
    const result = await description(), group = result.groups.find(item => item.owner_plugin_id === owner);
    assert.ok(group?.plugin_card, JSON.stringify(result));
    return group.plugin_card;
  };
  const click = (target: unknown) => post(endpoint + "/click", { owner_plugin_id: owner, target });
  const call = async (id: string, input: Record<string, unknown>) => {
    const reader = { ...caller, permissions: ["storage:private"] };
    const view = (await client.discover(reader)).find(entry => entry.provider.plugin_id === owner && entry.capability_id === id);
    assert.ok(view?.availability.available, id + " is offered in the project");
    return client.invoke(reader, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
  };
  const notes = () => call(PACKAGE_ACTIONS.list, {});
  const keep = (text: string) => call(PACKAGE_ACTIONS.add, { text });
  // The installed stage's document: the exact installation's page, which loads the package's own page code.
  const open = async (navigation: Navigation) => {
    const response = await f.request(navigation.frame_path), html = await response.text();
    assert.equal(response.status, 200, html.slice(0, 420));
  };
  return { ...f, project, prefix, post, description, card, click, open, notes, keep, install };
}

test("S-surface-composition Home opens a packaged start form only on the declared overlay of the displayed installation", async t => {
  const f = await fixture(t, false, false, true);
  const card = await f.card(), start = card.start?.find(target => target.kind === "form");
  assert.ok(start);
  const navigation = await body<Navigation>(await f.click(start));
  assert.equal(navigation.shell_key, owner);
  assert.deepEqual(navigation.installation, start.installation);
  assert.deepEqual(navigation.selection, { surface: "workbench", id: "app", panel: "editor", intent: "open" });
  await f.open(navigation);
  await refuseChanged(await f.click({ ...start, panel: "another-panel" }));
});

test("S-surface-composition a Home form click follows the running descriptor and keeps the displayed installation", async t => {
  const { manifest } = presentingPackage("project", { startPanel: true }).payload;
  const contribution_id = manifest.ui.contributions[0]!, summary = { literal: "Write a note" };
  const start = [{ capability_id: PACKAGE_ACTIONS.add }];
  const fixture: PluginDefinition = { manifest, start() {
    return { views: [{ descriptor: { contribution_id, kind: "primary-page", label: "Notes", slots: [], surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "editor", target_slot_id: "workbench.overlay", format: "declarative-html" },
    ] }, render: () => "" }], actions: [
      { capability_id: "fixture.notes.overview", handle: () => ({ summary, start, items: [], next_cursor: null }) },
      { capability_id: PACKAGE_ACTIONS.list, handle: () => [] },
      { capability_id: PACKAGE_ACTIONS.add, handle() { assert.fail("opening the editor invoked the write"); } },
    ] };
  } };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
  const project = await f.project("Start forms"), endpointInProject = "/projects/" + project.project_id + endpoint;
  await f.host.inspectActions(person(project.project_id), project.reference);
  const post = (path: string, input: unknown) => f.request(path, { method: "POST", body: input });
  const display = await body<SurfaceDescription>(await post(endpointInProject, {}));
  const form = display.groups.find(group => group.owner_plugin_id === owner)?.plugin_card?.start?.find(item => item.kind === "form");
  assert.ok(form);
  const click = (target: unknown) => post(endpointInProject + "/click", { owner_plugin_id: owner, target });
  const result = await body<Navigation>(await click(form));
  assert.deepEqual(result.installation, form.installation);
  assert.deepEqual(result.selection, { surface: "workbench", id: "app", intent: "open", panel: "editor" });
  await refuseChanged(await click({ ...form, panel: "missing" }));
});

test("S-surface-composition SCS-08 an installed owner answers a joint field batch, but each row delivers only its own form fields", sandboxTimeout, async t => {
  const f = await fixture(t, true);
  assert.equal((await f.card()).start?.some(target => target.kind === "form") ?? false, false, "this edition has no editor overlay");
  assert.equal(await f.keep("Stored note"), true);
  const log = f.host.callLog!, record = log.record;
  let valuesCalls = 0;
  log.record = function (caller, action, outcome) {
    if (caller.project_id === f.project.project_id && outcome.ok && action.capability_id.endsWith(".notes.values")) valuesCalls++;
    return record.call(this, caller, action, outcome);
  };
  try {
    const display = await body<SurfaceHomeDisplay>(await f.post(endpoint, {}));
    const rows = display.display.rows.filter(row => row.owner === owner);
    assert.deepEqual(rows.map(row => [row.subject.kind, "values" in row.read ? row.read.values : null]), [
      ["sandbox-home-note", { title: "Stored note" }],
      ["sandbox-home-appendix", { title: "Stored note", summary: "Only the appendix row requested this field" }],
    ]);
    assert.equal(valuesCalls, 2, "one rule batch and one display batch across both subjects");
  } finally { log.record = record; }
});

async function refuseChanged(response: Response) {
  const answer = await body<{ code: string; page_id?: string }>(response, 409);
  assert.equal(answer.code, "actions.provider_changed");
  assert.equal(answer.page_id, undefined);
}

function oppositeScope(path: string, scope: "project" | "home") {
  const url = new URL(path, "http://localhost");
  const expected = JSON.parse(url.searchParams.get("installation")!) as SurfaceInstallationRef;
  url.searchParams.set("installation", JSON.stringify({ ...expected, scope }));
  return url.pathname + url.search;
}

async function interleavedGet(f: Awaited<ReturnType<typeof fixture>>, path: string, atWait: () => void, scope: "project" | "home") {
  const entered = deferred(), release = deferred();
  let restore: () => void;
  if (scope === "project") {
    const original = f.host.withProject, invoke = original.bind(f.host);
    let waiting = true;
    f.host.withProject = function <Result>(reference: LocalHostProjectReference, operation: (runtime: MolisWorkProjectRuntime) => Result | Promise<Result>,
      options?: { activatePlugins?: boolean }): Promise<Result> {
      const run = () => invoke<Result>(reference, operation, options);
      if (!waiting || reference.project_id !== f.project.project_id) return run();
      waiting = false; entered.resolve();
      return release.promise.then(run);
    };
    restore = () => { f.host.withProject = original; };
  } else {
    const shelf = f.host.shelf!, original = shelf.ready;
    let waiting = true;
    shelf.ready = function () {
      if (!waiting) return original.call(this);
      waiting = false; entered.resolve();
      return release.promise.then(() => original.call(this));
    };
    restore = () => { shelf.ready = original; };
  }
  const pending = f.request(path);
  try {
    await Promise.race([entered.promise, pending.then(async answer => assert.fail("The installed GET did not enter its real wait: " + await answer.clone().text()))]);
    atWait();
    release.resolve();
    await refuseChanged(await pending);
  } finally { release.resolve(); restore(); }
}

test("S-surface-composition SCS-11 a project package stage opens only its exact installation, and its document writes nothing", sandboxTimeout, async t => {
  const f = await fixture(t);
  const first = await f.card(), open = first.open;
  assert.ok(open, JSON.stringify(first));
  assert.equal(open.installation.scope, "project");
  const navigation = await body<Navigation>(await f.click(open));
  assert.deepEqual(navigation.installation, open.installation);
  await refuseChanged(await f.click({ ...open, installation: { ...open.installation, install_id: "other-installation" } }));
  await refuseChanged(await f.request(oppositeScope(navigation.frame_path, "home")));

  const records = await f.host.withProject(f.project.reference, runtime => pluginInstallRecords(runtime.store.db));
  const record = records.get(open.installation.install_id);
  assert.ok(record?.state === "running");
  try {
    await interleavedGet(f, navigation.frame_path, () => records.save({ ...record, manifest_digest: "0".repeat(64) }), "project");
    await refuseChanged(await f.click(open));
  } finally { records.save(record); }

  await f.open(navigation);
  assert.deepEqual(await f.notes(), [], "the stage document and its page code write nothing");
  assert.equal(await f.keep("one note"), true);
  assert.deepEqual(await f.notes(), [{ id: "1", text: "one note" }]);

  await body(await f.post("/api/plugin-trust/installed/disable", { plugin_id: owner }));
  await refuseChanged(await f.click(open));
  await refuseChanged(await f.request(navigation.frame_path));
  const disabled = await f.card();
  assert.equal(disabled.open, undefined);
  assert.equal(disabled.enable?.kind, "project_installation");
  assert.deepEqual(disabled.enable.installation, open.installation);
  const other = await createProject(f.web, "Without the package");
  assert.equal((await f.request("/projects/" + other.project_id + "/")).status, 200);
  const otherHome = "/projects/" + other.project_id + endpoint;
  const otherDescription = await body<SurfaceDescription>(await f.request(otherHome, { method: "POST", body: {} }));
  assert.equal(otherDescription.groups.some(group => group.owner_plugin_id === owner), false);
  await refuseChanged(await f.request(otherHome + "/click", { method: "POST", body: { owner_plugin_id: owner, target: disabled.enable } }));
  assert.deepEqual(await body(await f.click(disabled.enable)), { kind: "enabled" });
  assert.equal(records.get(record.install_id)?.state, "running");
  const live = records.get(record.install_id)!;
  await body(await f.post("/api/plugin-trust/installed/uninstall", { plugin_id: owner, keep_data: false,
    target: { install_id: live.install_id, installation_generation: live.installation_generation, manifest_digest: live.manifest_digest } }));
  assert.equal((await f.description()).groups.some(group => group.owner_plugin_id === owner), false);
  await refuseChanged(await f.request(navigation.frame_path));
  await f.install();
  const reinstalled = (await f.card()).open;
  assert.ok(reinstalled);
  assert.equal(reinstalled.installation.install_id, open.installation.install_id);
  assert.equal(reinstalled.installation.manifest_digest, open.installation.manifest_digest);
  assert.notEqual(reinstalled.installation.installation_generation, open.installation.installation_generation);
  await refuseChanged(await f.click(open));
  await refuseChanged(await f.request(navigation.frame_path));
  await body(await f.click(reinstalled));
});

// A signed package is installed into a project's partition and runs there (batch 109-3): the Home's own host never runs one, so its card and
// lazy document are the project installation's and neither takes the Home's scope. A reinstall written to the Home's one install table
// during the GET is not adopted.
test("S-surface-composition SCS-11 an installed package’s lazy document never takes the Home's scope or adopts a reinstall during the GET", sandboxTimeout, async t => {
  const f = await fixture(t), card = await f.card();
  assert.ok(card.open, JSON.stringify(card));
  assert.equal(card.open.installation.scope, "project");
  assert.equal(f.host.shelf?.manifestOf(owner), undefined, "the platform Shelf mount does not run an installed package");
  await refuseChanged(await f.click({ ...card.open, installation: { ...card.open.installation, scope: "home" } }));
  const navigation = await body<Navigation>(await f.click(card.open));
  await refuseChanged(await f.request(oppositeScope(navigation.frame_path, "home")));
  const database = new DatabaseSync(join(f.home, "home", "home.db"));
  try {
    const records = new SqlitePluginRuntimeRepository(database), record = records.get(card.open.installation.install_id);
    assert.ok(record);
    const replacement: PluginInstanceRecord = { ...record, installation_generation: randomUUID() };
    try { await interleavedGet(f, navigation.frame_path, () => records.save(replacement), "project"); }
    finally { records.save(record); }
  } finally { database.close(); }
  await f.open(navigation);
  assert.deepEqual(await f.notes(), []);
});


// A signed package is installed into a project's partition (batch 109-3): its card is the project's, and using it in another project is
// the same protected placement a Home card had.
test("S-protected-position-commands IUI-08: preparing and cancelling a real installed card's placement does not write title or belonging", sandboxTimeout, async t => {
  const f = await fixture(t, false, true);
  await createProject(f.web, "Another project");
  assert.equal(await f.keep("Real signed Home note"), true);
  const bootstrap = await f.request(f.prefix + "/", { authorized: false });
  assert.equal(bootstrap.status, 200);
  const cookie = bootstrap.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const token = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await bootstrap.text())?.[1];
  assert.ok(cookie && token);
  const post = (suffix: string, value: unknown) => f.request(f.prefix + endpoint + suffix, { authorized: false, method: "POST", body: value,
    headers: { cookie, "x-molis-work-page-session": token, connection: "close" } });
  const display = await body<SurfaceHomeDisplay>(await post("", {}));
  const original = display.display.rows.find(row => row.owner === owner);
  assert.ok(original?.read.state === "ok" && original.installation.scope === "project", "the signed card is the project installation's");
  await body(await post("", { layout: { change: "save", layout: { blocks: [], row_overrides: [{ subject: original.subject, form: "card" }] } } }));
  const changed = await body<SurfaceHomeDisplay>(await post("", {})), row = changed.display.rows.find(row => row.owner === owner);
  assert.equal(changed.groups.find(group => group.owner_plugin_id === owner)?.items[0]?.form, "card");
  assert.ok(row?.read.state === "ok" && "revision" in row.read);
  const db = new DatabaseSync(homeSqlitePath(f.home, "home"), { readOnly: true });
  t.after(() => db.close());
  const placement = () => ({ titles: db.prepare("SELECT * FROM placement_titles ORDER BY kind,id").all(),
    edges: db.prepare("SELECT * FROM context_edges WHERE scope_id = 'placement' OR relation_type LIKE 'placement.%' ORDER BY scope_kind,scope_id,edge_key,revision").all() });
  const initial = placement();
  assert.deepEqual(initial, { titles: [], edges: [] });
  const prepared = await body<{ kind: string; offers: { prepared: string; choices: { key: string }[] } }>(await post("/click", { owner_plugin_id: owner,
    target: { kind: "place", subject: row.subject, revision: row.read.revision, installation: row.installation } }));
  assert.equal(prepared.kind, "placement", JSON.stringify(prepared));
  assert.ok(prepared.offers?.choices.length > 0, "the original reader reached a real current project choice");
  assert.deepEqual(placement(), initial);
  await body(await post("", { offer: { intent: "cancel", prepared: prepared.offers.prepared } }));
  assert.deepEqual(placement(), initial);
  await body(await post("", { offer: { intent: "confirm", prepared: prepared.offers.prepared, choice: prepared.offers.choices[0]!.key } }), 409);
  assert.deepEqual(placement(), initial);
});

test("P1-10 external packaged plugin parity: secondary workbench.main surface, project membership re-add card, disabled/crashed settings status (200 not 404), and settings mcp_connections", sandboxTimeout, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("External Parity"), prefix = "/projects/" + project.project_id;
  const otherProject = await createProject(f.web, "Other Project");
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);

  // Build an external packaged plugin with:
  // - a secondary workbench.main surface ("detail-board") referenced by subject context `open.surface`,
  // - a settings view with `settings_mcp_connections: true` to test symmetric `mcp_connections` injection.
  const baseBundle = presentingPackage("project", { editorDialog: true });
  const extUuid = baseBundle.payload.manifest.plugin_uuid;
  const manifest = structuredClone(baseBundle.payload.manifest);
  const settingsContribution = `${extUuid}.settings`;
  manifest.ui = {
    ...manifest.ui,
    contributions: [...manifest.ui.contributions, settingsContribution],
    views: [
      ...(manifest.ui.views ?? []),
      { view_id: "settings", slot: "settings", title: "External Notes Settings", contribution_id: settingsContribution, settings_mcp_connections: true },
    ],
  };
  const files = baseBundle.payload.files.map(file => {
    if (file.path === "manifest.json") {
      return { ...file, content_base64: Buffer.from(JSON.stringify(manifest), "utf8").toString("base64") };
    }
    if (file.path !== "index.mjs") return file;
    let source = Buffer.from(file.content_base64, "base64").toString("utf8");
    source = source.replace(
      '"surfaces":[{"surface_id":"workbench","target_slot_id":"workbench.main","format":"declarative-html"}]',
      '"surfaces":[{"surface_id":"workbench","target_slot_id":"workbench.main","format":"declarative-html"},{"surface_id":"detail-board","target_slot_id":"workbench.main","format":"declarative-html"}]',
    );
    source = source.replace(
      'open: { surface: "workbench", id: note.id }',
      'open: { surface: "detail-board", id: note.id }',
    );
    source = source.replace(
      'return { views: [{ descriptor, render: () => "" }],',
      `return { views: [{ descriptor, render: () => "" }, { descriptor: { contribution_id: ${JSON.stringify(settingsContribution)}, kind: "settings-page", label: "External Notes Settings", surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }], slots: [] } }],`,
    );
    assert.ok(source.includes('"surface_id":"detail-board"'), "test fixture includes secondary workbench.main surface");
    assert.ok(source.includes('open: { surface: "detail-board"'), "test fixture opens secondary workbench.main surface");
    assert.ok(source.includes(settingsContribution), "test fixture includes settings contribution view");
    return { ...file, content_base64: Buffer.from(source, "utf8").toString("base64") };
  });
  const bundle: PluginPackageBundle = { ...baseBundle, payload: { ...baseBundle.payload, manifest, files } };

  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  // 1. External plugin settings view receives `mcp_connections` symmetrically when `settings_mcp_connections: true`.
  const activeSettings = await f.request(`/settings/${extUuid}?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(activeSettings.status, 200);
  const activeSettingsHtml = await activeSettings.text();
  const initial = settingsFrameInitial(activeSettingsHtml);
  assert.ok(Array.isArray((initial.data as { mcp_connections: unknown }).mcp_connections), "external settings receive declared connection metadata");

  // 2. Secondary workbench.main surface ("detail-board") opens cleanly via Home object click.
  const reader = { ...caller, permissions: ["storage:private"] };
  const addView = (await client.discover(reader)).find(entry => entry.provider.plugin_id === extUuid && entry.capability_id === PACKAGE_ACTIONS.add);
  assert.ok(addView);
  await client.invoke(reader, { capability_id: addView.capability_id, provider_id: addView.provider.provider_id }, { text: "Board note" });
  const display = await body<SurfaceHomeDisplay>(await f.request(prefix + endpoint, { method: "POST", body: {} }));
  const row = display.display.rows.find(item => item.owner === extUuid);
  assert.ok(row && row.read.state === "ok");
  const opened = await body<Navigation>(await f.request(prefix + endpoint + "/click", {
    method: "POST",
    body: { owner_plugin_id: extUuid, target: { kind: "object", subject: row.subject, installation: row.installation } },
  }));
  assert.equal(opened.kind, "stage");
  assert.equal(opened.selection.surface, "detail-board", "external packaged plugin opens declared secondary workbench.main surface");

  // 3. Removing the external plugin from project membership yields:
  //    (a) a 200 host-owned disabled status settings page (NOT 404), isolated from other projects;
  //    (b) a Home re-add card (enable.kind === "project_membership") that re-enables cleanly on click (200, NOT 409).
  const projectPluginsRes = await body<{ projects: Array<{ project_id: string; revision: string; plugins: string[] }> }>(await f.request("/api/settings/project-plugins"));
  const currentProjectEntry = projectPluginsRes.projects.find(entry => entry.project_id === project.project_id);
  assert.ok(currentProjectEntry);
  await body(await f.request(`/api/settings/projects/${project.project_id}/plugins`, {
    method: "DELETE",
    body: { plugin_id: extUuid, expected_revision: currentProjectEntry.revision },
  }));

  const disabledSettings = await f.request(`/settings/${extUuid}?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(disabledSettings.status, 200, "disabled external plugin settings renders 200 host status card instead of 404");
  const disabledSettingsHtml = await disabledSettings.text();
  assert.match(disabledSettingsHtml, /data-settings-plugin-disabled|data-settings-plugin-status/);
  const otherProjectSettings = await f.request(`/settings/${extUuid}?project=${encodeURIComponent(otherProject.project_id)}`);
  assert.equal(otherProjectSettings.status, 404, "disabled external plugin never leaks into another project's settings route");

  const homeAfterRemove = await body<SurfaceDescription>(await f.request(prefix + endpoint, { method: "POST", body: {} }));
  const removedGroup = homeAfterRemove.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === extUuid);
  assert.equal(removedGroup?.state, "disabled");
  assert.equal(removedGroup?.plugin_card?.enable?.kind, "project_membership", "removed external plugin offers project_membership re-add card");
  const reenabled = await body<{ kind: string }>(await f.request(prefix + endpoint + "/click", {
    method: "POST",
    body: { owner_plugin_id: extUuid, target: removedGroup!.plugin_card!.enable },
  }));
  assert.deepEqual(reenabled, { kind: "enabled" }, "clicking removed external plugin re-add card restores project membership");
});
