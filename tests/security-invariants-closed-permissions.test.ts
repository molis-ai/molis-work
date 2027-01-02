import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ClosedPluginPermission, ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { AuthorizationList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codeBundle, PACKAGE_PLUGIN_ID, packageAuthor } from "./fixtures/code-package.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { openTestHome } from "./fixtures/test-home.js";
import { currentProjectPluginPlatforms } from "../apps/local-host/dist/project-plugin-state.js";
import { packageInstallHtml, packageInstallTiles, type PackageInstallSheet } from "../apps/workbench/dist/package-install-card.js";

const GIT = builtinPluginUuid("git");
type Overview = { plugins: ProjectPluginInstalledView[]; restorable?: RestorablePlugin[] };

/** One project of an isolated Home, and the steps a person takes on its plugins through the product's own routes. */
async function person(t: TestContext, plugins: string[]) {
  const home = await openTestHome(t), project = (await home.createProject("Closed permissions", plugins)).project_id;
  const base = `/projects/${encodeURIComponent(project)}/api/plugin-trust`;
  // Each call carries what the product's own page sends; a case takes away or changes one of them.
  const send = async (path: string, body: object, headers: Record<string, string | undefined> = {}) => {
    const all = Object.entries({ "content-type": "application/json", origin: home.origin, "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...headers })
      .filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await fetch(home.origin + path, { method: "POST", headers: all, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as { code?: string; permissions?: ClosedPluginPermission[] } };
  };
  const overview = () => home.web.get<Overview>(base + "/overview");
  const row = async (id: string) => (await overview()).plugins.find(item => item.plugin_id === id && item.state !== "uninstalled");
  const off = async (id: string) => (await row(id))?.closed_permissions?.map(item => item.permission).sort() ?? [];
  const holds = (id: string, permission: string, effect: "exec" | "external_send") =>
    home.host.permissions!.service.holdsService({ plugin_uuid: id, space: project, permission, effect });
  return { home, project, base, send, overview, row, off, holds,
    /** 卸载并保留数据, then 设置 › 权限与放行 › 撤销: every agreement the plugin left is taken back. */
    async uninstallAndRevoke(id: string) {
      await home.web.post(base + "/installed/uninstall", { plugin_id: id, keep_data: true, target: (await row(id))!.uninstall_target });
      const answer = await fetch(home.origin + "/api/settings/authorizations?owner=uninstalled-plugin", { headers: { "x-molis-work-control-token": home.controlToken } });
      const entry = (await answer.json() as AuthorizationList).entries.find(item => item.id === id);
      assert.ok(entry, "the uninstalled plugin's agreements are listed");
      await home.web.post("/api/settings/authorizations", { owner: "uninstalled-plugin", id, expected: entry.expected, answer: null });
    },
    async restore(id: string) {
      const choice = (await overview()).restorable!.find(item => item.plugin_id === id)!;
      await home.web.post(base + "/installed/restore", { plugin_id: id, target: choice.target, package_digest: choice.package_digest });
    },
    deny: (id: string, permission: string) => home.host.permissions!.service.patchToggleSync({ principal: { kind: "human", entry: "workbench" }, project_id: project },
      { scope: { kind: "partition", partitionId: project }, subjectKey: `plugin:${id}`, capability: `service:${permission}`, enabled: false }) };
}

test("C-09 C-11 what the person took back stays off through a restore, is named, and only their press turns that one on again", { timeout: 90_000 }, async t => {
  const f = await person(t, [GIT]);
  await f.uninstallAndRevoke(GIT);
  await f.restore(GIT);
  assert.deepEqual(await f.off(GIT), ["connections:use", "sources:pull_connector", "vcs:run", "workspace:read"], "the restored plugin's row names them all");
  const { install_id, installation_generation, manifest_digest, uninstall_target: target } = (await f.row(GIT))!;
  await f.home.web.post(f.base + "/installed/disable", { plugin_id: GIT });
  await f.home.web.post(f.base + "/installed/enable", { plugin_id: GIT, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
  assert.deepEqual(await f.off(GIT), ["connections:use", "sources:pull_connector", "vcs:run", "workspace:read"], "switching the plugin off and on turns nothing on");
  assert.deepEqual([f.holds(GIT, "vcs:run", "exec"), f.holds(GIT, "connections:use", "external_send")], [false, false]);

  const shown = (await f.row(GIT))!.closed_permissions!.find(item => item.permission === "vcs:run")!;
  assert.deepEqual(shown.scopes, ["project"]);
  const opened = await f.send(f.base + "/installed/permissions", { plugin_id: GIT, target, open: [{ permission: shown.permission, expected: shown.expected }] });
  assert.deepEqual([opened.status, opened.body.permissions?.map(item => item.permission)], [200, ["vcs:run"]], JSON.stringify(opened.body));
  assert.deepEqual([f.holds(GIT, "vcs:run", "exec"), f.holds(GIT, "connections:use", "external_send")], [true, false], "only the one they pressed");
  assert.deepEqual(await f.off(GIT), ["connections:use", "sources:pull_connector", "workspace:read"]);

  // 「撤销」 takes the press back, and what is running on it hears so at once.
  const told: string[] = [];
  t.after(f.home.host.permissions!.service.onRevoked(event => { told.push(event.capability); }));
  assert.equal((await f.send(f.base + "/installed/permissions", { plugin_id: GIT, target, close: [{ permission: "vcs:run", scopes: ["project"] }] })).status, 200);
  assert.deepEqual([f.holds(GIT, "vcs:run", "exec"), told], [false, ["service:vcs:run"]]);
  assert.deepEqual(await f.off(GIT), ["connections:use", "sources:pull_connector", "vcs:run", "workspace:read"]);
});

test("C-09 C-11 a permission comes on again only where it was off: this project never agrees for the whole Home, and taking the press back leaves what was there", { timeout: 90_000 }, async t => {
  const coding = builtinPluginUuid("coding"), f = await person(t, [coding]), service = f.home.host.permissions!.service, subjectKey = `plugin:${coding}`;
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: f.project } as const;
  const stored = (name: string) => service.listGrantsSync({ subjectKey, capabilityPrefix: `service:${name}` }).map(row => `${row.effect} ${row.scope.kind}`).sort();
  // Reading this computer's command files is off for this project alone; the side panel is off for the whole Home, by its own switch in settings.
  f.deny(coding, "commands:read");
  service.patchToggleSync(me, { scope: { kind: "home" }, subjectKey, capability: "service:agent:side-panel", enabled: false });
  const before = { commands: stored("commands:read"), panel: stored("agent:side-panel") }, row = (await f.row(coding))!;
  assert.deepEqual(row.closed_permissions!.map(item => [item.permission, item.scopes]).sort(), [["agent:side-panel", ["home"]], ["commands:read", ["project"]]]);
  const opened = await f.send(f.base + "/installed/permissions", { plugin_id: coding, target: row.uninstall_target, open: row.closed_permissions!.map(({ permission, expected }) => ({ permission, expected })) });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.deepEqual([stored("commands:read"), await f.off(coding)], [["allow partition"], []], "no agreement for the whole Home was written");
  await f.send(f.base + "/installed/permissions", { plugin_id: coding, target: row.uninstall_target, close: opened.body.permissions!.map(({ permission, scopes }) => ({ permission, scopes })) });
  assert.deepEqual({ commands: stored("commands:read"), panel: stored("agent:side-panel") }, before);
});

test("a permission a background job needs brings the plugin up again once it is on, and any other leaves what runs alone", { timeout: 90_000 }, async t => {
  // Feed keeps `feed-reconcile` only while it holds `connections:use` and `evidence:collect`, and settles that when it starts.
  const feed = builtinPluginUuid("feed"), f = await person(t, [feed]);
  await f.uninstallAndRevoke(feed);
  await f.restore(feed);
  const reference = f.home.host.projects().find(item => item.project_id === f.project)!;
  // Starting again makes a new instance of the plugin in this project; the one that runs is told apart by itself.
  const started = () => f.home.host.withProject(reference, runtime => currentProjectPluginPlatforms(runtime.store, f.project).find(platform => platform.supervisor.generation(feed) !== undefined));
  const open = async (permission: string) => {
    const row = (await f.row(feed))!, { expected } = row.closed_permissions!.find(item => item.permission === permission)!;
    assert.equal((await f.send(f.base + "/installed/permissions", { plugin_id: feed, target: row.uninstall_target, open: [{ permission, expected }] })).status, 200);
    return started();
  };
  const before = await started();
  assert.ok(before, "Feed runs");
  assert.ok(await open("sources:pull_query") === before, "a service asked for on every use interrupts nothing");
  const after = await open("connections:use");
  assert.ok(after && after !== before, "it started again, with its job");
});

test("C-05 C-09 nothing but the person's press on what they were shown turns a permission on again", { timeout: 90_000 }, async t => {
  const f = await person(t, [GIT]);
  await f.uninstallAndRevoke(GIT);
  await f.restore(GIT);
  const row = (await f.row(GIT))!, open = row.closed_permissions!.map(({ permission, expected }) => ({ permission, expected })), path = f.base + "/installed/permissions";
  const body = { plugin_id: GIT, target: row.uninstall_target, open };
  assert.ok((await f.send(path, body, { "x-molis-work-control-token": undefined })).status >= 400, "without the control token");
  assert.ok((await f.send(path, body, { origin: "http://127.0.0.1:1" })).status >= 400, "from another origin");
  assert.equal((await f.send(path, body, { "x-molis-plugin-page": "page" })).status, 403, "a plugin's own page");
  for (const audience of ["user", "agent", "mcp"] as const) {
    await assert.rejects(f.home.host.actionClient(f.home.host.projects().find(item => item.project_id === f.project)!).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write"],
      principal: audience === "user" ? { kind: "human", entry: "workbench" } : { kind: "mcp_client", client_id: "agent:prologue" }, project_id: f.project },
    { capability_id: "plugins.installed.permissions" }, body), { code: "actions.forbidden" }, `${audience} without the settings entry`);
  }
  assert.equal((await f.send(path, { ...body, target: { ...row.uninstall_target, installation_generation: "older" } })).body.code, "actions.provider_changed");
  assert.equal((await f.send(path, { plugin_id: GIT, target: row.uninstall_target, close: [{ permission: "terminal:run", scopes: ["project"] }] })).status, 400, "nothing the Manifest does not declare is written");
  // The person took it back once more after the row was drawn: the press on the old row lifts nothing.
  const vcs = open.find(item => item.permission === "vcs:run")!;
  await f.send(path, { ...body, open: [vcs] });
  f.deny(GIT, "vcs:run");
  const late = await f.send(path, { ...body, open: [vcs] });
  assert.deepEqual([late.status, late.body.permissions], [200, []]);
  assert.deepEqual([f.holds(GIT, "vcs:run", "exec"), f.holds(GIT, "connections:use", "external_send")], [false, false]);
});

test("C-09 C-11 agreeing to install again turns on what the sheet marked, and nothing without the mark or taken back since", sandboxTimeout, async t => {
  const f = await person(t, []);
  const bundle = codeBundle(packageAuthor(), (_files, manifest) => {
    (manifest.permissions as unknown as object[]).push({ permission: "vcs:run", reason: "Read the repository" }, { permission: "connections:use", reason: "Use the account" });
  });
  type Shown = { preview_id: string; closed_permissions?: ClosedPluginPermission[] };
  const preview = () => f.home.web.post<Shown>(f.base + "/install/preview", { bundle });
  const confirm = (preview_id: string, more: object = {}) => f.home.web.post(f.base + "/install/confirm", { preview_id, consent: true, ...more });
  const first = await preview();
  assert.equal(first.closed_permissions, undefined, "a first install has nothing to mark");
  await confirm(first.preview_id);
  assert.deepEqual([f.holds(PACKAGE_PLUGIN_ID, "vcs:run", "exec"), await f.off(PACKAGE_PLUGIN_ID)], [true, []]);

  // An entry that shows no mark (the command line installs in one step) leaves them off.
  await f.uninstallAndRevoke(PACKAGE_PLUGIN_ID);
  const again = await preview();
  assert.deepEqual(again.closed_permissions?.map(item => item.permission).sort(), ["connections:use", "vcs:run"]);
  await confirm(again.preview_id);
  assert.deepEqual(await f.off(PACKAGE_PLUGIN_ID), ["connections:use", "vcs:run"]);

  await f.home.web.post(f.base + "/installed/uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true, target: (await f.row(PACKAGE_PLUGIN_ID))!.uninstall_target });
  const marked = await preview();
  // Taken back once more while the sheet was open: that one is not what the person was shown.
  const service = f.home.host.permissions!.service, me = { principal: { kind: "human", entry: "workbench" }, project_id: f.project } as const;
  service.applySync(me, [{ kind: "revoke", grantId: marked.closed_permissions!.find(item => item.permission === "connections:use")!.expected }]);
  f.deny(PACKAGE_PLUGIN_ID, "connections:use");
  await confirm(marked.preview_id, { reopen_permissions: true });
  assert.deepEqual([f.holds(PACKAGE_PLUGIN_ID, "vcs:run", "exec"), f.holds(PACKAGE_PLUGIN_ID, "connections:use", "external_send")], [true, false]);
  assert.deepEqual(await f.off(PACKAGE_PLUGIN_ID), ["connections:use"]);
});

test("C-09 closing a permission awaits onRevoked shutdown promises through both HTTP close and service.apply", { timeout: 90_000 }, async t => {
  const f = await person(t, [GIT]), service = f.home.host.permissions!.service;
  const row = (await f.row(GIT))!;
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: f.project } as const;

  let releaseHttpStop!: () => void;
  const httpStopGate = new Promise<void>(resolve => { releaseHttpStop = resolve; });
  let sawEvent = false, hadWaitUntil = false;
  const offHttp = service.onRevoked((event, waitUntil) => {
    if (event.capability !== "service:vcs:run") return;
    sawEvent = true;
    hadWaitUntil = typeof waitUntil === "function";
    waitUntil?.(httpStopGate);
  });
  t.after(offHttp);

  let settled = false;
  const closing = f.send(f.base + "/installed/permissions", {
    plugin_id: GIT, target: row.uninstall_target, close: [{ permission: "vcs:run", scopes: ["project"] }],
  }).then(result => { settled = true; return result; });
  for (let i = 0; i < 40 && !sawEvent; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sawEvent, true, "onRevoked fires immediately on commit");
  assert.equal(hadWaitUntil, true, "closePluginPermissions passes waitUntil through service.apply");
  assert.equal(f.holds(GIT, "vcs:run", "exec"), false, "permission is already denied while worker stops");
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(settled, false, "HTTP close response waits until registered shutdown finishes");
  releaseHttpStop();
  const response = await closing;
  assert.equal(response.status, 200);
  assert.equal(settled, true);
  offHttp();

  // Transient (once) revocations through service.apply also await waitUntil, and failures propagate rather than being swallowed.
  const { grantId } = await service.recordGrant(me, {
    scope: { kind: "partition", partitionId: f.project },
    subjectKey: `plugin:${GIT}`,
    capability: "service:vcs:run",
    origin: "explicit_grant",
    lifespan: "once",
    call_id: "call-apply-wait",
  });
  let releaseTransient!: () => void;
  const transientGate = new Promise<void>(resolve => { releaseTransient = resolve; });
  let transientDone = false;
  const offTransient = service.onRevoked((event, waitUntil) => {
    if (event.grantId === grantId) waitUntil?.(transientGate);
  });
  const revokingTransient = service.apply(me, [{ kind: "revoke", grantId }]).then(() => { transientDone = true; });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(transientDone, false, "service.apply awaits waitUntil for transient revocations");
  releaseTransient();
  await revokingTransient;
  assert.equal(transientDone, true);
  offTransient();

  const offFail = service.onRevoked((event, waitUntil) => {
    if (event.capability === "service:connections:use") waitUntil?.(Promise.reject(new Error("worker-stop-failed")));
  });
  t.after(offFail);
  await assert.rejects(
    service.apply(me, [{ kind: "store", effect: "deny", input: { scope: { kind: "partition", partitionId: f.project }, subjectKey: `plugin:${GIT}`, capability: "service:connections:use", origin: "explicit_grant", source: "ui_toggle" } }]),
    /worker-stop-failed/,
    "service.apply surfaces shutdown rejection from waitUntil",
  );
});

test("C-09 packageInstallTiles unions closed.scopes when collapsing multiple network:* permissions", () => {
  const makeSheet = (closed: PackageInstallSheet["closed_permissions"]): PackageInstallSheet => ({
    preview_id: "p-1", plugin_id: PACKAGE_PLUGIN_ID, name: "Multi-host", replacing: false, runtime_scope: "project",
    publisher: { label: "Fixture" }, already_installed: false,
    permissions: [
      { permission: "network:a.example", reason: "Reach A", fresh: false },
      { permission: "network:b.example", reason: "Reach B", fresh: false },
    ],
    jobs: [],
    closed_permissions: closed,
  });
  const cases: Array<{ label: string; closed: NonNullable<PackageInstallSheet["closed_permissions"]>; expectedScopes: readonly ("home" | "project")[] }> = [
    {
      label: "home first, project second",
      closed: [
        { permission: "network:a.example", scopes: ["home"], expected: "g-a" },
        { permission: "network:b.example", scopes: ["project"], expected: "g-b" },
      ],
      expectedScopes: ["home", "project"],
    },
    {
      label: "project first, home second",
      closed: [
        { permission: "network:a.example", scopes: ["project"], expected: "g-a" },
        { permission: "network:b.example", scopes: ["home"], expected: "g-b" },
      ],
      expectedScopes: ["home", "project"],
    },
    {
      label: "first closed at home, second not closed",
      closed: [{ permission: "network:a.example", scopes: ["home"], expected: "g-a" }],
      expectedScopes: ["home"],
    },
    {
      label: "first not closed, second closed at home",
      closed: [{ permission: "network:b.example", scopes: ["home"], expected: "g-b" }],
      expectedScopes: ["home"],
    },
  ];
  for (const entry of cases) {
    const sheet = makeSheet(entry.closed);
    const tiles = packageInstallTiles(sheet);
    assert.equal(tiles.length, 1, `${entry.label}: collapses into one network tile`);
    assert.deepEqual(tiles[0]!.addresses?.map(item => item.text), ["a.example", "b.example"], entry.label);
    assert.deepEqual(tiles[0]!.row.closed?.scopes, entry.expectedScopes, entry.label);
    const html = packageInstallHtml(key => key, "Studio", { stage: "review", sheet, step: 0, note: "", busy: false, answered: false });
    assert.ok(html.includes("workbench.closed-permissions.every-project"), `${entry.label}: renders every-project scope warning`);
    assert.ok(html.includes("workbench.closed-permissions.you-took-it-back"), `${entry.label}: renders took-it-back badge`);
  }
});

/** The same package asking for more, as another version of it. */
const asking = (publisher: ReturnType<typeof packageAuthor>, version: string, ...permissions: string[]) => codeBundle(publisher, (_files, manifest) => {
  (manifest.permissions as unknown as object[]).push(...permissions.map(permission => ({ permission, reason: "For the work" })));
}, { version });

test("C-09 C-11 the sheet of a version that takes the installed one's place turns nothing on again, forward or back, whatever the request says", sandboxTimeout, async t => {
  const f = await person(t, []), publisher = packageAuthor(), off = () => f.off(PACKAGE_PLUGIN_ID);
  type Shown = { preview_id: string; replacing: boolean; closed_permissions?: ClosedPluginPermission[] };
  const put = async (given: object) => {
    const shown = await f.home.web.post<Shown>(f.base + "/install/preview", given);
    await f.home.web.post(f.base + "/install/confirm", { preview_id: shown.preview_id, consent: true, reopen_permissions: true });
    return shown;
  };
  await put({ bundle: asking(publisher, "1", "vcs:run") });
  f.deny(PACKAGE_PLUGIN_ID, "vcs:run");
  const next = await put({ bundle: asking(publisher, "2", "vcs:run", "connections:use") });
  assert.deepEqual([next.replacing, next.closed_permissions?.map(item => item.permission)], [true, ["vcs:run"]], "the sheet names it");
  assert.deepEqual([await off(), f.holds(PACKAGE_PLUGIN_ID, "vcs:run", "exec"), f.holds(PACKAGE_PLUGIN_ID, "connections:use", "external_send")], [["vcs:run"], false, true]);
  await put({ previous: { plugin_id: PACKAGE_PLUGIN_ID, target: (await f.row(PACKAGE_PLUGIN_ID))!.uninstall_target } });
  assert.deepEqual([await off(), f.holds(PACKAGE_PLUGIN_ID, "vcs:run", "exec")], [["vcs:run"], false]);
});

test("C-09 C-11 adding the installed plugin to one more space agrees for that space alone: the sheet lists what it still asks there, and every other space is as it was", sandboxTimeout, async t => {
  const f = await person(t, []), publisher = packageAuthor(), id = PACKAGE_PLUGIN_ID, service = f.home.host.permissions!.service;
  const make = async (name: string) => (await f.home.createProject(name, [])).project_id, other = await make("Another one"), third = await make("A third one"), fourth = await make("A fourth one");
  const at = (project: string) => `/projects/${encodeURIComponent(project)}/api/plugin-trust`;
  const rowIn = async (project: string) => (await f.home.web.get<Overview>(at(project) + "/overview")).plugins.find(item => item.plugin_id === id && item.state !== "uninstalled")!;
  const show = (project: string, bundle: object) => f.home.web.post<{ preview_id: string; asks_here?: string[]; already_installed: boolean; replacing: boolean }>(at(project) + "/install/preview", { bundle });
  const put = async (project: string, bundle: object) => { const shown = await show(project, bundle); await f.home.web.post(at(project) + "/install/confirm", { preview_id: shown.preview_id, consent: true }); return shown; };
  const first = asking(publisher, "1"), second = asking(publisher, "2", "commands:read", "vcs:run");
  const held = (project: string) => ["commands:read", "vcs:run"].filter(permission => service.holdsService({ plugin_uuid: id, space: project, permission, effect: "exec" }));
  const home = () => service.listGrantsSync({ subjectKey: `plugin:${id}` }).filter(grant => grant.scope.kind === "home").length;
  await put(f.project, first); await put(other, first);
  await put(f.project, second);
  const before = { unagreed: (await rowIn(other)).unagreed_permissions?.toSorted(), held: held(other), home: home() };
  assert.deepEqual(before, { unagreed: ["commands:read", "vcs:run"], held: [], home: before.home });
  const added = await put(third, second);
  assert.deepEqual([added.already_installed, added.replacing, added.asks_here?.toSorted()], [true, false, ["commands:read", "vcs:run"]], "it is the one installed already, and what it asks here is on the sheet");
  assert.deepEqual([held(third), (await rowIn(third)).unagreed_permissions], [["commands:read", "vcs:run"], undefined]);
  assert.deepEqual({ unagreed: (await rowIn(other)).unagreed_permissions?.toSorted(), held: held(other), home: home() }, before, "where the person did not press, nothing was agreed to");
  // What the person takes back in the space it is added to stays off, and is not asked for as if it were new.
  service.patchToggleSync({ principal: { kind: "human", entry: "workbench" }, project_id: fourth }, { scope: { kind: "partition", partitionId: fourth }, subjectKey: `plugin:${id}`, capability: "service:vcs:run", enabled: false });
  assert.deepEqual([(await put(fourth, second)).asks_here, held(fourth)], [["commands:read"], ["commands:read"]]);
});

test("C-05 C-09 C-11 what a version asks for besides is agreed to where the person pressed; elsewhere its row names it, and only their press there gives it, there alone", sandboxTimeout, async t => {
  const f = await person(t, []), publisher = packageAuthor(), id = PACKAGE_PLUGIN_ID, service = f.home.host.permissions!.service;
  const other = (await f.home.createProject("Another one", [])).project_id, at = (project: string) => `/projects/${encodeURIComponent(project)}/api/plugin-trust`;
  const rowIn = async (project: string) => (await f.home.web.get<Overview>(at(project) + "/overview")).plugins.find(item => item.plugin_id === id && item.state !== "uninstalled")!;
  const put = async (project: string, bundle: object) => { const { preview_id } = await f.home.web.post<{ preview_id: string }>(at(project) + "/install/preview", { bundle }); await f.home.web.post(at(project) + "/install/confirm", { preview_id, consent: true }); };
  const holds = (project: string, permission: string, effect: "exec" | "external_send") => service.holdsService({ plugin_uuid: id, space: project, permission, effect });
  const first = asking(publisher, "1");
  await put(f.project, first);
  await put(other, first);
  assert.deepEqual([(await rowIn(f.project)).unagreed_permissions, (await rowIn(other)).unagreed_permissions], [undefined, undefined]);
  const before = await rowIn(other);
  await put(f.project, asking(publisher, "2", "vcs:run", "connections:use", "terminal:run", "commands:read"));
  // Taken back there before they ever said yes to it: that is an answer, and no question is left.
  service.patchToggleSync({ principal: { kind: "human", entry: "workbench" }, project_id: other }, { scope: { kind: "partition", partitionId: other }, subjectKey: `plugin:${id}`, capability: "service:terminal:run", enabled: false });
  const row = await rowIn(other);
  assert.deepEqual([(await rowIn(f.project)).unagreed_permissions, [...row.unagreed_permissions ?? []].sort(), holds(other, "vcs:run", "exec")], [undefined, ["commands:read", "connections:use", "vcs:run"], false], "what reaches this computer among them");

  const path = at(other) + "/installed/permissions", body = { plugin_id: id, target: row.uninstall_target, agree: ["vcs:run", "terminal:run", "browser:use"] };
  assert.ok((await f.send(path, body, { "x-molis-work-control-token": undefined })).status >= 400, "without the control token");
  assert.ok((await f.send(path, body, { origin: "http://127.0.0.1:1" })).status >= 400, "from another origin");
  assert.equal((await f.send(path, body, { "x-molis-plugin-page": "page" })).status, 403, "a plugin's own page");
  for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
    await assert.rejects(f.home.host.actionClient(f.home.host.projects().find(item => item.project_id === other)!).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write"], principal: simulatedPrincipal(audience), project_id: other },
      { capability_id: "plugins.installed.permissions" }, body), (error: { code?: string }) => ["actions.forbidden", "actions.not_found", "host.plugin_caller_invalid"].includes(error.code ?? ""), `${audience} without the settings entry`);
  }
  assert.equal((await f.send(path, { ...body, target: before.uninstall_target })).body.code, "actions.provider_changed", "the row of the version before");
  assert.equal(holds(other, "vcs:run", "exec"), false);
  const agreed = await f.send(path, body) as { status: number; body: { agreed?: string[] } };
  assert.deepEqual([agreed.status, agreed.body.agreed], [200, ["vcs:run"]], "not what was taken back, nor what it does not ask for");
  assert.deepEqual([holds(other, "vcs:run", "exec"), holds(other, "connections:use", "external_send"), holds(other, "terminal:run", "exec")], [true, false, false]);
  assert.deepEqual([(await rowIn(other)).unagreed_permissions?.toSorted(), service.listGrantsSync({ subjectKey: `plugin:${id}` }).filter(grant => grant.scope.kind === "home")], [["commands:read", "connections:use"], []]);
  // Switched off, it says so still, before the press that switches it on and agrees to the rest (S-84).
  await f.home.web.post(at(other) + "/installed/disable", { plugin_id: id });
  assert.deepEqual([(await rowIn(other)).state, (await rowIn(other)).unagreed_permissions?.toSorted()], ["disabled", ["commands:read", "connections:use"]]);
});
