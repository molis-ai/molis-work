import { browserModule } from "./fixtures/workbench-browser-module.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codeClientKey, codeStyleKey, createHostPermissions, hostEnabledPlugins, pluginPageRequest, pluginPagesFor, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { WebSessions, withWebSessionRequest } from "@molis-ai/molis-work-host-base";
import { createHash } from "node:crypto";
import { deferred, homeProbe, pageIssuer, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { partitionProbe, servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { backgroundProbe } from "./fixtures/plugin-background.js";
import { shouldNotifySync } from "../apps/local-host/dist/web-http.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import m_plugin_page_files_assert from "node:assert/strict";
import m_plugin_page_files_test from "node:test";
import { realpath, symlink, writeFile } from "node:fs/promises";
import { join as m_plugin_page_files_join } from "node:path";
import { serveHomeRuntime as m_plugin_page_files_serveHomeRuntime } from "./fixtures/home-runtime.js";
import { grantPartitionFixture, partitionOwnerFiles, partitionOwnerFilesProbe, partitionProbe as m_plugin_page_files_partitionProbe } from "./fixtures/partition-plugin-fixture-b.js";

test("ASR-07 page storage scopes isolate identical installations and projects by Home", () => {
  const homes = [mkdtempSync(join(tmpdir(), "page-scope-a-")), mkdtempSync(join(tmpdir(), "page-scope-b-"))];
  const disconnect: Array<() => void> = [];
  try {
    const manifest = {plugin_uuid: "5b3a6b06-0e92-43f5-a186-c5d26f2c41a0", ui: {}, actions: [], routes: []} as unknown as PluginManifest;
    const activation = {manifest, install_id: "same-install", project_id: "same-project", actor_id: "web-user", assertCurrent() {}};
    for (const home of homes) disconnect.push(pluginPagesFor(home).connect(activation));
    const open = (home: string) => pluginPagesFor(home).open(manifest.plugin_uuid, "same-project", "web-user");
    const a = open(homes[0]!), b = open(homes[1]!);
    assert.notEqual(a.storage_scope, b.storage_scope);
    const reopened = open(homes[0]!);
    assert.equal(reopened.storage_scope, a.storage_scope, "returning to A keeps A's saved drafts");
    for (const home of homes) { assert.equal(a.storage_scope.includes(home), false); assert.equal(b.storage_scope.includes(home), false); }
    pluginPagesFor(homes[0]!).close(a.page_id);
    pluginPagesFor(homes[0]!).close(reopened.page_id);
    pluginPagesFor(homes[1]!).close(b.page_id);
  } finally {
    disconnect.forEach(close => close());
    homes.forEach(home => rmSync(home, {recursive: true, force: true}));
  }
});

test("a page is told which of its plugin's own actions only read, so a lost answer to one is not taken for an unknown write", t => {
  const home = mkdtempSync(join(tmpdir(), "page-reads-")), action = (capability_id: string, operation: string, effect: string, execution?: object) => ({ capability_id, operation, action: { effect, ...(execution ? { execution } : {}) } });
  const manifest = { plugin_uuid: "5b3a6b06-0e92-43f5-a186-c5d26f2c41a0", ui: {}, routes: [], actions: [action("probe.list", "query", "read"), action("probe.save", "command", "local_write"),
    action("probe.ask", "query", "read", { cost: "metered" })] } as unknown as PluginManifest;
  const pages = pluginPagesFor(home), detach = pages.connect({ manifest, install_id: "one", project_id: "project", actor_id: "web-user", assertCurrent() {} });
  t.after(() => { detach(); rmSync(home, { recursive: true, force: true }); });
  assert.deepEqual(pages.open(manifest.plugin_uuid, "project", "web-user").reads, ["probe.list"], "one that costs money is not simply asked again");
});

test("A5 C-10 a page cannot choose between two installations claiming one plugin UUID", t => {
  const home = mkdtempSync(join(tmpdir(), "page-install-owner-"));
  const pages = pluginPagesFor(home);
  const manifest = { plugin_uuid: builtinPluginUuid("coding"), ui: {}, actions: [], routes: [] } as unknown as PluginManifest;
  const original = { manifest, install_id: "original", actor_id: "web-user", project_id: "project", assertCurrent() {} };
  const detach = pages.connect(original);
  t.after(() => { detach(); rmSync(home, { recursive: true, force: true }); });
  const open = () => pages.open(manifest.plugin_uuid, original.project_id, original.actor_id);
  const first = open();
  const withdraw = pages.connect({ ...original, install_id: "replacement" });
  try {
    assert.throws(open, { code: "actions.forbidden" });
    assert.equal(pages.refreshOwner(manifest.plugin_uuid, original.project_id), undefined);
  } finally { withdraw(); }
  pages.close(first.page_id);
  const again = open();
  assert.equal(again.storage_scope, first.storage_scope);
  pages.close(again.page_id);
});

test("SYS-15 S-47 page authority allows declared routes and refuses other plugins, lifecycle and owner services", async t => {
  // The probes run in each partition (batch 109-3): their pages are opened, and their routes asked, in one project.
  const a = partitionProbe("pagea"), b = partitionProbe("pageb");
  a.definition.manifest.routes!.push({ route_id: "collision", method: "POST", path: "/disable" });
  const start = a.definition.start;
  a.definition.start = async context => {
    const contribution = await start(context);
    return { ...contribution, routes: [...(contribution.routes ?? []), { route_id: "collision", handle: () => ({ status: 200, body: {} }) }] };
  };
  const chosen = mkdtempSync(join(tmpdir(), "page-chosen-")), picks: string[] = [];
  t.after(() => rmSync(chosen, { recursive: true, force: true }));
  const f = await servePartition(t, [a.definition, b.definition], {}, undefined, [], { chooseDirectory: async () => { picks.push(chosen); return { status: "picked", path: chosen }; } });
  await f.grant(a); await f.grant(b);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: a.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json(); const headers = { "x-molis-plugin-page": page_id };
  assert.equal((await f.request(`/api/plugins/${a.id}/save`, { method: "POST", body: { text: "owned" }, headers })).status, 200);
  assert.equal((await (await f.request(`/api/plugins/${a.id}/state`, { headers })).json()).value, "owned");
  for (const path of [`/api/plugins/${b.id}/state`, `/api/plugins/${a.id}/disable`, "/api/host/plugin-pages", "/api/assistant/works", "/api/settings/projects", "/settings", "/"]) {
    const send = ["/api/settings/projects", "/settings", "/"].includes(path) ? f.homeRequest : f.request; // the Home's own pages are not the project's
    const response = await send(path, { method: path.endsWith("disable") || path.endsWith("plugin-pages") ? "POST" : "GET", headers });
    assert.equal(response.status, 403, `${path}: ${await response.text()}`);
  }
  // Batch 113 P3 (ruling 5; user 12-05 「改测仍存在的拒绝」, applied by the coordinator to this row): the folder chooser opens for a page of
  // any enabled plugin of the space, declared `directory:read` or not. What stays refused: a page asking for another plugin or another
  // project, a page listing or taking back folder grants, and a path the page names itself.
  const grants = "/api/host/directory-grants";
  assert.equal((await f.request(grants, { method: "POST", body: { plugin_id: b.id }, headers })).status, 403, "a page asks for another plugin's folder");
  assert.equal((await f.homeRequest(grants, { method: "POST", body: { plugin_id: a.id }, headers })).status, 403, "a page asks outside its own project");
  for (const [path, method] of [[grants, "GET"], [`${grants}/plugin/${encodeURIComponent(a.id)}`, "DELETE"]] as const) {
    assert.equal((await f.request(path, { method, headers })).status, 403, `a page cannot ${method === "GET" ? "list" : "take back"} folder grants`);
    assert.equal((await f.homeRequest(path, { method, headers })).status, 403, `nor on the Home's address: ${method}`);
  }
  assert.equal((await f.request(grants, { method: "POST", body: { plugin_id: a.id, path: tmpdir() }, headers })).status, 400, "the page cannot name a path");
  assert.deepEqual(picks, [], "none of those reached the chooser");
  const picked = await f.request(grants, { method: "POST", body: { plugin_id: a.id }, headers });
  assert.equal(picked.status, 200, await picked.clone().text());
  assert.equal((await picked.json()).status, "picked");
  assert.deepEqual(picks, [chosen], "the folder is the one the person picked in the system chooser, and only that");
  // S-plugin-page-person-routes: a plugin page cannot write another plugin's settings, the project's guidance, or start a terminal as the person.
  // Nor can it make the sample project: the person's press there is their agreement to the plugins it turns on (batch 113 P3, user 12-05
  // popup 「算作允许」), so a page's request makes no project and records no allow.
  const projectsBefore = await (await f.homeRequest("/api/settings/projects")).json();
  for (const [path, body] of [
    ["/api/settings/plugin-entries/write", { plugin_id: b.id, key: "k", layer: "home", change: { set: "x" }, expected_revision: "1", request_id: "r" }],
    ["/api/settings/projects", { display_name: "from a plugin page" }],
    ["/api/project-guidance", { kind: "context", content: "from a plugin page" }],
    ["/api/platform/shelf/terminal", {}],
  ] as const) {
    const response = await (path.startsWith("/api/settings/") ? f.homeRequest : f.request)(path, { method: "POST", body, headers });
    assert.equal(response.status, 403, `${path}: ${await response.text()}`);
  }
  assert.deepEqual(await (await f.homeRequest("/api/settings/projects")).json(), projectsBefore, "a page's request cannot create a project");
  assert.equal((await f.request(`/api/plugins/${a.id}/state`, { headers: { "x-molis-plugin-page": "invented" } })).status, 403);
  await f.grant(a);
  assert.equal((await f.request(`/api/plugins/${a.id}/state`, { headers })).status, 403, "same installation after activation restart");
  assert.equal((await f.request(`/api/plugins/${a.id}/state`)).status, 200, "the owner's independent session still works");
});

test("SYS-15 S-47 project page cannot switch project or Home and deletion invalidates its authority", async t => {
  // Cognia and Todo run in each project they are added to (batch 108): both projects have them, so a refusal is the page binding's.
  const f = await serveHomeRuntime(t), p = await f.project("Page owner", ["pages", "cognia", "todo"].map(builtinPluginUuid)), q = await f.project("Other page", ["pages", "cognia", "todo"].map(builtinPluginUuid));
  const prefix = `/projects/${p.project_id}`;
  const response = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6" } });
  assert.equal(response.status, 200, await response.clone().text());
  const { page_id } = await response.json(), headers = { "x-molis-plugin-page": page_id };
  const library = "/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library";
  assert.equal((await f.request(prefix + library, { headers })).status, 200);
  assert.equal((await f.request(`/projects/${q.project_id}` + library, { headers })).status, 403);
  assert.equal((await f.request(library, { headers })).status, 403);
  assert.equal((await f.request(prefix + "/api/host/directory-grants", { method: "POST", body: { plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }, headers })).status, 403);
  await projectDeletedHooksFor(f.home).clear("plugin-pages", p.project_id);
  assert.equal((await f.request(prefix + library, { headers })).status, 403);
});

test("SYS-15 S-47 closing a page cancels a running command without revoking the plugin's other pages", async t => {
  const probe = partitionProbe("closingpage"), entered = deferred(), release = deferred();
  probe.behavior.ask = async context => { entered.resolve(); await release.promise; context.services!.storage!.set("late", "must not be written"); return "late"; };
  const f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  const { page_id } = await opened.json();
  const pending = f.request(`/api/plugins/${probe.id}/ask`, { method: "POST", body: {}, headers: { "x-molis-plugin-page": page_id } });
  await entered.promise;
  assert.equal((await f.request(`/api/host/plugin-pages/${page_id}`, { method: "DELETE" })).status, 200);
  // The person closing the page is a cancellation (`actions.cancelled`, 499; it was 403 before T-218): the command still writes nothing.
  release.resolve(); assert.equal((await pending).status, 499);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null);
  assert.equal((await f.request(`/api/plugins/${probe.id}/state`)).status, 200);
});

test("SYS-15 S-47 toolbar callbacks retain the exact page, project and lifetime; an ordinary page cannot call them", async t => {
  const f = await serveHomeRuntime(t), p = await f.project("Toolbar owner", ["pages", "cognia", "todo"].map(builtinPluginUuid)), q = await f.project("Other toolbar", ["pages", "cognia", "todo"].map(builtinPluginUuid));
  const prefix = `/projects/${p.project_id}`;
  const opened = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6" } });
  assert.equal(opened.status, 200);
  const { page_id } = await opened.json(), headers = { "x-molis-context-page": page_id };
  const post = (path: string, selected = headers) => f.request(path, { method: "POST", headers: selected, body: {} });
  for (const operation of ["prepare", "attach"]) {
    const path = prefix + "/api/contextual/" + operation;
    const selected = await post(path);
    assert.equal(selected.status, 400, await selected.clone().text());
    assert.equal((await selected.json()).code, "contextual.input_invalid", "only the bound callback reaches contextual input validation");
    assert.equal((await f.request(path, { method: "POST", body: {}, headers: { "x-molis-plugin-page": page_id } })).status, 403);
    assert.equal((await f.request(path, { method: "POST", body: {}, headers: { ...headers, "x-molis-plugin-page": page_id } })).status, 403);
    assert.equal((await post(path, { "x-molis-context-page": "invented" })).status, 403);
    assert.equal((await post(`/projects/${q.project_id}/api/contextual/${operation}`)).status, 403);
  }
  assert.equal((await post(prefix + "/api/contextual/create")).status, 403, "the callback does not grant arbitrary owner operations");
  // SYS-15-U4: the shell may hand this page's object to another owner, never a forged source or an ordinary child request.
  for (const [path, body] of [
    ["/api/placement/convert", {source:{kind:"todo_item",id:"foreign"},to:{station:"pages"},to_project_id:p.project_id,request_id:"foreign"}],
    ["/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items", {title:"forged",sources:[{kind:"todo",title:"forged",subject:{kind:"todo_item",id:"foreign"}}]}],
  ] as const) {
    const refused = await f.request(prefix + path, {method:"POST",headers,body});
    assert.equal(refused.status, 403, await refused.clone().text());
    assert.equal((await f.request(prefix + path, {method:"POST",headers:{"x-molis-plugin-page":page_id},body})).status, 403);
    assert.equal((await f.request(`/projects/${q.project_id}` + path, {method:"POST",headers,body})).status, 403);
  }

  await f.request(prefix + "/api/host/plugin-pages/" + page_id, { method: "DELETE" });
  assert.equal((await post(prefix + "/api/contextual/prepare")).status, 403, "closing the page also closes its offered callback");
});

test("SYS-15-U14 S-47 object placement uses the owner's declared scope and rejects forged projects and kinds", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Object scope", [builtinPluginUuid("pages")]);
  const prefix = `/projects/${project.project_id}`;
  const open = async (id: string) => {
    const response = await f.request(prefix + "/api/host/plugin-pages", {method:"POST",body:{plugin_id:id}});
    assert.equal(response.status, 200, await response.clone().text());
    return {"x-molis-plugin-page":(await response.json()).page_id as string};
  };
  const shelf = await open("system.shelf"), pages = await open("94020ba8-1177-4976-a21a-f2ee58b702e2");
  const admitted = await f.request("/api/platform/shelf/items", {method:"POST",body:{text:"Personal material",title:"Personal material"}});
  assert.equal(admitted.status, 200, await admitted.clone().text());
  const item = (await admitted.json()).item;
  const store = openPagesStore(f.home, project.project_id);
  const document = store.create({title:"Project document"}); store.close();
  const describe = (headers: Record<string,string>, object: {kind:string;id:string;project_id:string|null}) =>
    f.request(prefix + "/api/placement/describe", {method:"POST",headers,body:{object}});
  // Placement carries objects between partitions only (batch 110): a Shelf item is Home-level and is not a placed object, so it
  // cannot be named with a Home scope, and a Home plugin page has no placement route of its own.
  const local = {kind:"pages_document",id:document.id,project_id:project.project_id};
  const accepted = await describe(pages,local);
  assert.equal(accepted.status,200,await accepted.clone().text());
  for (const [headers, object] of [[pages,{kind:"shelf_item",id:item.item_id,project_id:project.project_id}],
    [shelf,local], [shelf,{kind:"shelf_item",id:item.item_id,project_id:project.project_id}]] as const)
    assert.equal((await describe(headers,object)).status,403);
  for (const [headers, object] of [[pages,{...local,project_id:"different-project"}], [pages,{...local,project_id:null}],
    [pages,{kind:"shelf_item",id:item.item_id,project_id:null}]] as const)
    assert.equal((await describe(headers,object)).status,403);
  // A Home-level object has no partition to name: the placement contract refuses a null scope before any owner is asked.
  const homeLevel = await describe(shelf,{kind:"shelf_item",id:item.item_id,project_id:null});
  assert.equal(homeLevel.status,400,await homeLevel.clone().text());
  assert.equal((await homeLevel.json()).code,"actions.input_invalid");
});

test("SYS-15 S-47 an opaque frame cannot navigate into owner HTML to recover a token", async t => {
  const f = await serveHomeRuntime(t);
  const refused = await f.request("/", { authorized: false, headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } });
  assert.equal(refused.status, 403); assert.doesNotMatch(await refused.text(), /molis-work-page-session/);
  const owner = await f.request("/", { headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate" } });
  assert.equal(owner.status, 200, "the shell's trusted panes keep their navigation");
});

test("SYS-15 S-47 a raw route cannot return buffered private content after its page closes", async t => {
  const probe = partitionProbe("bufferedpage"), entered = deferred(), release = deferred();
  probe.definition.manifest.routes!.push({ route_id: "buffered", method: "GET", path: "/buffered" });
  const start = probe.definition.start;
  probe.definition.start = async context => {
    const contribution = await start(context);
    return { ...contribution, routes: [...(contribution.routes ?? []), { route_id: "buffered", handle: async () => {
      entered.resolve(); await release.promise; return { status: 200, body: { private: "buffered private content" } };
    } }] };
  };
  const f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  const { page_id } = await opened.json();
  const pending = f.request(`/api/plugins/${probe.id}/buffered`, { headers: { "x-molis-plugin-page": page_id } });
  await entered.promise;
  await f.request(`/api/host/plugin-pages/${page_id}`, { method: "DELETE" });
  // Cancelled by the page closing (499 since T-218, 403 before), and none of the buffered content is sent.
  release.resolve(); const response = await pending;
  assert.equal(response.status, 499); assert.doesNotMatch(await response.text(), /buffered private content/);
});

test("SYS-15 S-47 page actions use the real definition, the permission service and installation grants", async t => {
  const source = partitionProbe("pagesource"), target = partitionProbe("pagetarget");
  (target.state.action.audiences as string[]).push("plugin");
  source.definition.manifest.permissions.push({ permission: target.permissions[1]!, reason: "读取所声明的依赖" });
  const f = await servePartition(t, [source.definition, target.definition]);
  await f.grant(source, [...source.permissions, target.permissions[1]!]); await f.grant(target);
  await f.request(`/api/plugins/${target.id}/save`, { method: "POST", body: { text: "target-owned" } });
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: source.id } });
  const { page_id } = await opened.json();
  const invoke = (reference: { capability_id: string; provider_id?: string }, input: unknown = {}) =>
    f.request("/api/host/plugin-page-actions", { method: "POST", headers: { "x-molis-plugin-page": page_id }, body: { reference, input } });
  // A page may ask the same thing every few seconds: only what can have changed something is a reason to sync.
  const syncs: boolean[] = []; f.server.on("request", (_request, response) => { response.once("finish", () => syncs.push(shouldNotifySync(response))); });
  const own = await invoke(source.save, { text: "own-page" }); assert.equal(own.status, 200, await own.clone().text());
  assert.equal((await (await invoke(source.state)).json()).value, "own-page");
  assert.deepEqual(syncs, [true, false]);
  // 113 W1-e C-05: the page is the plugin's own script, so its own calls speak as the plugin for the person, never as the person acting directly.
  assert.deepEqual(source.seen.at(-1)?.principal, { kind: "plugin", plugin_uuid: source.id });
  assert.equal(source.seen.at(-1)?.audience, "user");
  const consumed = await invoke(target.state); assert.equal(consumed.status, 200, await consumed.clone().text());
  assert.equal((await consumed.json()).value, "target-owned");
  assert.notEqual((await invoke(target.save, { text: "forbidden" })).status, 200, "another plugin's write open only to people is refused, with no Manifest list to open it (batch 113 P 0b)");
  // 113 P 0b: with no Manifest list to name it, an action not open to plugins is simply not found for a plugin's page (still refused, never run).
  const ask = await invoke(target.ask); assert.equal(ask.status, 503); assert.equal((await ask.json()).code, "actions.dependency_missing", "an action not open to plugins");
  assert.equal((await invoke({ ...source.state, provider_id: target.id })).status, 403, "cannot replace an own action's provider");
  assert.equal((await f.request("/api/host/plugin-page-actions", { method: "POST", body: { reference: source.state, input: {} } })).status, 403);
  assert.equal((await (await f.request(`/api/plugins/${target.id}/state`)).json()).value, "target-owned");
});

test("RAC-2518 S-47 page availability uses the same caller and grants, executes nothing and refuses a withdrawal during discovery", { timeout: 30000 }, async t => {
  const source = partitionProbe("pageavailability"), target = partitionProbe("pageavailabletarget"), entered = deferred(), release = deferred();
  let block = false;
  (target.state.action.audiences as string[]).push("plugin");
  source.definition.manifest.permissions.push({ permission: target.permissions[1]!, reason: "Read declared availability" });
  const f = await servePartition(t, [source.definition, target.definition], {
    actionAvailability: async (_caller, view) => { if (block && view.capability_id === target.state.capability_id) { entered.resolve(); await release.promise; } return { available: true }; } });
  await f.grant(target); await f.grant(source, [...source.permissions, target.permissions[1]!]);
  const response = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: source.id } });
  assert.equal(response.status, 200, await response.clone().text());
  const { page_id } = await response.json(), headers = { "x-molis-plugin-page": page_id };
  const availability = (reference: { capability_id: string; provider_id?: string }) => f.request("/api/host/plugin-page-actions", { method: "POST", headers, body: { mode: "availability", reference } });
  const allowed = await availability(target.state); assert.equal(allowed.status, 200, await allowed.clone().text());
  assert.deepEqual(await allowed.json(), { available: true }); assert.equal(target.seen.length, 0, "metadata never calls the state handler");
  const closed = await availability(target.save); assert.equal(closed.status, 503);
  assert.equal((await closed.json()).code, "actions.dependency_missing", "an action not open to plugins is refused before discovery (113 P 0b: not found, no Manifest list names it)");
  assert.equal((await availability({ ...source.state, provider_id: target.id })).status, 403, "an own action cannot select another provider");
  assert.equal((await f.request("/api/host/plugin-page-actions", { method: "POST", headers, body: { mode: "availability", reference: target.state, input: {} } })).status, 400);
  block = true;
  const pending = availability(target.state);
  try { await entered.promise; await f.grant(source, source.permissions); }
  finally { release.resolve(); }
  const refused = await pending; assert.equal(refused.status, 403, await refused.clone().text());
  assert.equal(target.seen.length, 0, "withdrawal during the await releases no business data and executes nothing");
});

test("RAC-2516 S-47 own object presentation checks exactly the selected declaration and grants, while raw Host stage reads remain refused", async t => {
  const probe = partitionProbe("pageobject"), contribution_id = probe.id + ".stage";
  const reader = { ...probe.state, capability_id: "pageobject.reader", action: { ...probe.state.action, input_schema: { type: "object", properties: { object_id: { type: "string" } }, required: ["object_id"] } } };
  (probe.definition.manifest.actions as unknown[]).push(reader);
  probe.definition.manifest.ui = { contributions: [contribution_id], views: [{ view_id: "stage", slot: "stage", title: "Object presentation", stage_data: { action: probe.state.capability_id, object_action: reader.capability_id } }] };
  let reads = 0;
  const start = probe.definition.start;
  probe.definition.start = async context => {
    const value = await start(context);
    return { ...value, actions: [...value.actions ?? [], { ...reader, handle: () => { reads++; return {}; } }], views: [{ descriptor: { contribution_id, kind: "embedded", label: "Object presentation", surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }, { surface_id: "detail", target_slot_id: "workbench.main", format: "declarative-html" }], slots: [] } }] };
  };
  const f = await servePartition(t, [probe.definition], {}, "Object presentation", [builtinPluginUuid("pages")]);
  const prefix = "", mount = { contribution_id, surface: "workbench", target_slot_id: "workbench.main" };
  const open = async () => {
    const response = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id, mount } });
    assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).page_id as string;
  };
  const check = (page: string, object_surface: string) => f.request(prefix + "/api/host/plugin-page-check", { method: "POST", headers: { "x-molis-plugin-page": page }, body: { object_surface } });
  await f.grant(probe);
  const granted = await open();
  assert.equal((await check(granted, "detail")).status, 200);
  assert.equal((await check(granted, "foreign-surface")).status, 403);
  assert.equal((await f.request(prefix + `/api/stage/${probe.id}/objects/one?surface=detail`, { headers: { "x-molis-plugin-page": granted } })).status, 403);
  // GAS-02: the text plugins keep about a Goal is the person's page's to read; a plugin page is refused it like any Host path it was not given.
  assert.equal((await f.request(prefix + "/api/host/subject-context?kind=goal&id=one", { headers: { "x-molis-plugin-page": granted } })).status, 403);
  assert.equal(reads, 0, "a presentation check never executes the object reader");
  await f.grant(probe, probe.permissions.filter(permission => permission !== probe.permissions[1]));
  const limited = await open();
  assert.equal((await check(limited, "detail")).status, 403, "a current page still needs the actual object action's read grant");
});

for (const transport of ["route", "action"] as const) test(`SYS-15 S-47 ${transport} accepted background work outlives the page but retains installation authority`, async t => {
  const probe = backgroundProbe("pagejob" + transport, "project"), entered = deferred(), release = deferred();
  probe.behavior.work = async () => { entered.resolve(); await release.promise; return "accepted work"; };
  const f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  const { page_id } = await opened.json(), headers = { "x-molis-plugin-page": page_id };
  try {
    const response = await f.request(transport === "route" ? `/api/plugins/${probe.id}/background` : "/api/host/plugin-page-actions", {
      method: "POST", headers, body: transport === "route" ? { id: "job" } : { reference: probe.start, input: { id: "job" } },
    });
    assert.equal(response.status, 200, await response.clone().text()); await entered.promise;
    await f.request(`/api/host/plugin-pages/${page_id}`, { method: "DELETE" });
    assert.equal(probe.controls[0]!.signal!.aborted, false);
    release.resolve(); assert.equal(await probe.handles[0]!.result, "accepted work");
    assert.equal(probe.stored("result.job"), "accepted work");
  } finally { release.resolve(); }
});


test("SYS-15-U5 S-47 113 P 0b PW-6 Coding and Git previews use public reads; raw foreign routes stay refused and Diff's compare is the page plugin's own in-space read", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Companion page previews", [builtinPluginUuid("pages")]);
  const prefix = `/projects/${project.project_id}`;
  for (const plugin_id of ["coding", "git", "diff"].map(builtinPluginUuid)) {
    const enabled = await f.request(`/api/settings/projects/${project.project_id}/plugins`, {method: "POST", body: {plugin_id, expected_revision: await projectPluginRevisionAt(f.origin, project.project_id) }});
    assert.equal(enabled.status, 200, await enabled.clone().text());
  }
  const rendered = await f.request(prefix + "/"); assert.equal(rendered.status, 200);
  for (const [source, capabilities] of [["git", ["diff.state"]], ["coding", ["diff.state"]]] as const) {
    const opened = await f.request(prefix + "/api/host/plugin-pages", {method: "POST", body: {plugin_id: builtinPluginUuid(source),
      mount: { contribution_id: `io.molis.work.native.${source}.ui.v1`, surface: "workbench", target_slot_id: "workbench.main" }}});
    assert.equal(opened.status, 200, await opened.clone().text());
    const {page_id, refresh} = await opened.json(), headers = {"x-molis-plugin-page": page_id};
    for (const capability_id of capabilities) {
      const response = await f.request(prefix + "/api/host/plugin-page-actions", {method: "POST", headers, body: {reference: {capability_id}, input: {}}});
      assert.equal(response.status, 200, await response.clone().text());
      // The pinned comparison stays structured for both callers. The Diff frame test exercises the waiting view.
      const result = await response.json();
      assert.equal(result.view.phase, "waiting");
      assert.deepEqual(result.view.rows, []);
      assert.equal(Object.hasOwn(result, "html"), false);
    }
    assert.equal((await f.request(prefix + "/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state", {headers})).status, 403);
    // SYS-15-U7 / C-10: each plugin runs in its own isolated frame without `embedded_plugins`;
    // a page may check refresh only for its own plugin UUID, never another plugin's.
    assert.equal((await f.request(prefix + "/api/host/plugin-page-check", {method: "POST", headers, body: {refresh_activation: refresh.activation, refresh_source: builtinPluginUuid(source)}})).status, 200);
    if (source === "coding") {
      assert.equal((await f.request(prefix + "/api/plugins/920e5488-c8d1-41dc-a336-5bcfd3581a69/state", {headers})).status, 403);
      assert.equal((await f.request(prefix + "/api/host/plugin-page-check", {method: "POST", headers, body: {refresh_activation: refresh.activation, refresh_source: "920e5488-c8d1-41dc-a336-5bcfd3581a69"}})).status, 403);
      assert.equal((await f.request(prefix + "/api/host/plugin-page-check", {method: "POST", headers, body: {refresh_activation: refresh.activation, refresh_source: "94020ba8-1177-4976-a21a-f2ee58b702e2"}})).status, 403);
    }
    // Flip (113 P 0b PW-6): no Manifest list decides; the page plugin's read of Diff's compare in its own space is let through by the permission service.
    const compared = await f.request(prefix + "/api/host/plugin-page-actions", {method: "POST", headers,
      body: {reference: {capability_id: "diff.compare"}, input: {before: "a", after: "b"}}});
    assert.equal(compared.status, 200, await compared.clone().text()); assert.equal((await compared.json()).identical, false);
  }
});


test("SYS-15-U8 S-47 required actions pass on the space default; one the person turned off is a stored deny, lifted only when they turn it back on (batch 113 P 0b, P3 U8)", async t => {
  for (const mode of ["allowed", "turned off"] as const) await t.test(mode, async t => {
    const source = partitionProbe("dependencypage"), target = partitionProbe("dependencyreader"), leaf = partitionProbe("dependencydata");
    (leaf.state.action.audiences as string[]).push("plugin"); (target.state.action.audiences as string[]).push("plugin");
    Object.assign(target.state.action, {required_actions:[{capability_id:leaf.state.capability_id}]});
    target.definition.manifest.permissions.push({permission:leaf.permissions[1]!,reason:"读取明确的依赖"});
    for (const permission of [target.permissions[1]!, leaf.permissions[1]!]) source.definition.manifest.permissions.push({permission,reason:"读取明确的依赖"});
    const start = target.definition.start;
    let ran = 0;
    target.definition.start = async context => {
      const contribution = await start(context);
      return {...contribution, actions:contribution.actions?.map(action => action.capability_id === target.state.capability_id
        ? {...action,handle:() => { ran++; return context.services!.actions!.invoke(leaf.state,{}); }} : action)};
    };
    const f = await servePartition(t, [source.definition,target.definition,leaf.definition]);
    await f.grant(leaf); await f.grant(target,[...target.permissions,leaf.permissions[1]!]);
    await f.grant(source,[...source.permissions,target.permissions[1]!,leaf.permissions[1]!]);
    await f.request(`/api/plugins/${leaf.id}/save`, {method:"POST",body:{text:"declared dependency data"}});
    const opened = await f.request("/api/host/plugin-pages", {method:"POST",body:{plugin_id:source.id}});
    const {page_id} = await opened.json();
    const call = () => f.request("/api/host/plugin-page-actions", {method:"POST",headers:{"x-molis-plugin-page":page_id},
      body:{reference:{capability_id:target.state.capability_id},input:{}}});
    // The person's own toggle on this one action for the page's plugin (batch 113 P3 U8, 统筹 12-05 ruling A).
    const toggle = (enabled: boolean) => f.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: f.space.project_id },
      { scope: { kind: "partition", partitionId: f.space.project_id }, subjectKey: pluginSubjectKey(source.id), capability: capability.action(target.state.capability_id), enabled });
    if (mode === "turned off") {
      await toggle(false);
      const refused = await call();
      assert.equal(refused.status, 403, await refused.clone().text());
      assert.equal((await refused.json()).code, "actions.plugin_permission", "the permission service's refusal");
      assert.equal(ran, 0, "refused before the provider ran: nothing written");
      await toggle(true);
    }
    const result = await call();
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal((await result.json()).value, "declared dependency data");
  });
});


test("SYS-15-L4 S-47 closing cleanup runs once, uses its own current authority and cancels ordinary work", async t => {
  const probe = partitionProbe("pagecleanup"), foreign = partitionProbe("foreigncleanup"), entered = deferred(), release = deferred();
  Object.assign(foreign.save.action, { audiences: [...foreign.save.action.audiences, "plugin"] });
  probe.behavior.ask = async context => { entered.resolve(); await release.promise; context.services!.storage!.set("late", "forbidden"); return "late"; };
  const f = await servePartition(t, [probe.definition, foreign.definition]);
  await f.grant(probe); await f.grant(foreign);
  const open = async () => (await (await f.request("/api/host/plugin-pages", {method:"POST",body:{plugin_id:probe.id}})).json()).page_id as string;
  const finish = (id: string, text: string, reference = {capability_id:probe.save.capability_id}) =>
    f.request("/api/host/plugin-pages/"+id, {method:"DELETE",body:{closing:{reference,input:{text}}}});
  const page = await open(), other = await open();
  const pending = f.request(`/api/plugins/${probe.id}/ask`, {method:"POST",body:{},headers:{"x-molis-plugin-page":page}});
  await entered.promise;
  assert.equal((await finish(page, "cleanup")).status, 200);
  // Closing cancels the ordinary work (`actions.cancelled`, 499 since T-218): it writes nothing.
  release.resolve(); assert.equal((await pending).status, 499);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("note"), "cleanup");
  assert.equal((await finish(page, "duplicate")).status, 200);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("note"), "cleanup");
  assert.equal((await f.request(`/api/plugins/${probe.id}/state`, {headers:{"x-molis-plugin-page":other}})).status, 200);
  assert.equal((await finish(await open(), "foreign", {capability_id:foreign.save.capability_id})).status, 403, "even an action the plugin may call cannot be closing cleanup");
  assert.equal(foreign.contexts.at(-1)!.services!.storage!.get("note"), null);
  const revoked = await open(); await f.grant(probe, probe.permissions.filter(permission => permission !== "pagecleanup:write"));
  assert.equal((await finish(revoked, "revoked")).status, 200);
  assert.equal((await finish(await open(), "missing grant")).status, 403);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("note"), "cleanup");
});


test("SYS-15-L4 S-47 a second close cancels cleanup already waiting before it can write", async t => {
  const probe = partitionProbe("closingrace"), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  probe.behavior.ask = async context => { entered.resolve(); await release.promise; context.services!.storage!.set("late", "forbidden"); return "late"; };
  const f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const {page_id} = await (await f.request("/api/host/plugin-pages", {method:"POST",body:{plugin_id:probe.id}})).json();
  const closing = f.request("/api/host/plugin-pages/"+page_id, {method:"DELETE",body:{closing:{reference:{capability_id:probe.ask.capability_id},input:{}}}});
  await entered.promise;
  assert.equal((await f.request("/api/host/plugin-pages/"+page_id, {method:"DELETE"})).status, 200);
  // The second close cancels the waiting cleanup (`actions.cancelled`, 499 since T-218): it writes nothing.
  release.resolve(); assert.equal((await closing).status, 499);
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("late"), null);
});

/** A probe with one more declared route, `GET /items/:id`, which records the id it was given: a shape that can hold a bad percent-encoding. Asked in its project. */
async function serveItemPage(t: Parameters<typeof serveHomeRuntime>[0], name: string) {
  const probe = partitionProbe(name), answered: string[] = [];
  probe.definition.manifest.routes!.push({ route_id: "item", method: "GET", path: "/items/:id", permission: `${name}:read` });
  const start = probe.definition.start;
  probe.definition.start = async context => {
    const contribution = await start(context);
    return { ...contribution, routes: [...(contribution.routes ?? []), { route_id: "item", handle: request => { answered.push(request.params.id as string); return { status: 200, body: { id: request.params.id } }; } }] };
  };
  const f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  return { f, id: probe.id, page: ((await opened.json()) as { page_id: string }).page_id, answered };
}

test("SYS-15 S-47 RAC-1809 a page's request to a declared route's shape with bad percent-encoding is the caller's invalid path, never an unhandled failure", { timeout: 30_000 }, async t => {
  // The page guard asked the Runtime matcher for the route, which decodes every segment and throws a URIError on a bad one; nothing took it and the
  // Host answered 500 (plugin-page-authority.ts:134). The matcher now answers the plugin's own declared shape with a structured 400 before any handler runs.
  const { f, id, page, answered } = await serveItemPage(t, "pagebad");
  const headers = { "x-molis-plugin-page": page }, route = `/api/plugins/${id}/items/`;
  const plain = await f.request(route + "abc", { headers });
  assert.equal(plain.status, 200, await plain.clone().text());
  assert.equal((await plain.json()).id, "abc", "a well-formed path still reaches the route");
  assert.equal((await (await f.request(route + "%E2%9C%93", { headers })).json()).id, "✓", "a valid percent-encoding is still decoded for the route");
  for (const bad of ["%E0%A4%A", "%zz", "50%"]) {
    const refused = await f.request(route + bad, { headers });
    assert.equal(refused.status, 400, `${bad}: ${await refused.clone().text()}`);
    assert.equal((await refused.json()).code, "actions.input_invalid", bad);
  }
  assert.deepEqual(answered, ["abc", "✓"], "the route's handler did not run for a malformed path");
});

test("SYS-15 S-47 RAC-1810 a page's request with bad percent-encoding outside its declared routes is refused like any undeclared path, and a toolbar callback never reaches the matcher", { timeout: 30_000 }, async t => {
  // An undeclared shape is not the plugin's route: the guard refuses it with 403, as it refuses a well-formed undeclared path (it used to be 500). A toolbar
  // callback (`x-molis-context-page`) is let through only for its own owner choices and never uses a route, so even a declared shape with a bad encoding is 403.
  const { f, id, page } = await serveItemPage(t, "pageundeclared");
  for (const path of [`/api/plugins/${id}/not-declared/%E0%A4%A`, `/api/plugins/%E0%A4%A/state`, `/api/plugins/${id}/items/%zz/more`, `/api/plugins/${id}/state%`]) {
    const refused = await f.request(path, { headers: { "x-molis-plugin-page": page } });
    assert.equal(refused.status, 403, `${path}: ${await refused.clone().text()}`);
    assert.equal((await refused.json()).code, "actions.forbidden", path);
  }
  const declared = `/api/plugins/${id}/items/%E0%A4%A`;
  for (const headers of ([{ "x-molis-context-page": page }, { "x-molis-context-page": page, "x-molis-plugin-page": page }] as Array<Record<string, string>>)) {
    const callback = await f.request(declared, { headers });
    assert.equal(callback.status, 403, `${Object.keys(headers).join("+")}: ${await callback.clone().text()}`);
  }
});

test("SYS-15 S-47 RAC-1811 a plain request with bad percent-encoding is 400 for a declared route's shape and the project's 404 for any other path", { timeout: 30_000 }, async t => {
  // No page header: the guard lets the request by and `dispatchRuntimePluginRoute` decides (T-043, #1391). This already holds on main; it pins the project
  // prefix (a plugin's routes are a partition's, batch 109-3) and the Runtime matcher the dispatch shares with the page guard. A path the plugin did not
  // declare is not its route: the dispatch falls through, and the project's last route answers 404 (the Home plugin host that answered its own 404
  // runs no ordinary plugin since 109-3).
  const { f, id, answered } = await serveItemPage(t, "plainbad");
  const declared = await f.request(`/api/plugins/${id}/items/%E0%A4%A`);
  assert.equal(declared.status, 400, await declared.clone().text());
  assert.equal((await declared.json()).code, "actions.input_invalid");
  const other = await f.request(`/api/plugins/${id}/not-declared/%E0%A4%A`);
  assert.equal(other.status, 404, await other.clone().text());
  assert.deepEqual(await other.json(), { error: pageText("zh")("workbench.project-platform-routes.page-api-not-found"), code: "actions.missing", text_key: "workbench.project-platform-routes.page-api-not-found" });
  assert.deepEqual(answered, [], "the route's handler did not run for a malformed path");
  assert.equal((await f.request(`/api/plugins/${id}/items/abc`)).status, 200, "a well-formed path still reaches the route");
  assert.deepEqual(answered, ["abc"]);
});
// RAC-2442 (T-218 S1): a plugin page ends the requests it has in flight as a cancellation when the person who opened it leaves; only a
// withdrawal ends them as refused. The class is the same production authority
// the HTTP routes use, so the page state and the abort reason are the real ones.
test("RAC-2442 a plugin page cancels its in-flight requests when the person leaves, and refuses them on a withdrawal", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-page-authority-"));
  try {
    const authority = pluginPagesFor(home);
    const manifest = { plugin_uuid: "5a2626f9-f7d8-48cb-9601-e71483954f68", ui: {}, actions: [], routes: [] } as unknown as PluginManifest;
    authority.connect({ manifest, install_id: "inst-leave", project_id: null, actor_id: "web-user", assertCurrent() {} });
    const requestOf = async (pageId: string) => {
      // The availability check is a request every plugin page may make; it stands for any request the page has in flight.
      const request = { headers: { "x-molis-plugin-page": pageId }, method: "POST" } as unknown as IncomingMessage;
      await authority.bind(request, new URL("http://127.0.0.1/api/host/plugin-page-check"));
      return pluginPageRequest(request)!.signal;
    };

    const person = authority.open("5a2626f9-f7d8-48cb-9601-e71483954f68", null, "web-user");
    const left = await requestOf(person.page_id);
    await authority.finish(person.page_id, undefined);
    assert.equal((left.reason as { code?: string } | undefined)?.code, "actions.cancelled",
      "the person leaving ends the request as a cancellation, not a withdrawal");

    const revoked = authority.open("5a2626f9-f7d8-48cb-9601-e71483954f68", null, "web-user");
    const refused = await requestOf(revoked.page_id);
    authority.close(revoked.page_id);
    assert.equal((refused.reason as { code?: string } | undefined)?.code, "actions.forbidden",
      "a withdrawn page still ends its requests as refused");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("P1FX3-01 plugin pages and word grants share slots only within the issuing session or credential", t => {
  const home = mkdtempSync(join(tmpdir(), "plugin-page-slots-"));
  const sessions = new WebSessions(home), pages = pluginPagesFor(home);
  const { definition: { manifest } } = homeProbe();
  const instance = { install_id: "inst-slots", installation_generation: "generation" };
  const source = { ...instance, plugin_id: manifest.plugin_uuid, project_id: null, actor_id: "web-user" };
  const disconnect = pages.connect({ ...source, manifest, instance, assertCurrent() {} });
  t.after(() => { sessions.close(); disconnect(); rmSync(home, { recursive: true, force: true }); });

  const open = () => pages.open(manifest.plugin_uuid, null, source.actor_id);
  const grant = () => pages.grantText(null, source, new Set(["title"]), () => {});
  const full = { code: "actions.unavailable", text_key: "workbench.plugin-page.error.too-many" };
  for (const kind of ["native", "browser"] as const) {
    const issuer = pageIssuer(sessions, kind);
    withWebSessionRequest(issuer, () => {
      const first = open();
      const text = grant();
      assert.ok(text);
      for (let i = 2; i < 256; i++) open();
      assert.throws(open, full);
      assert.equal(grant(), undefined);
      pages.releaseText([text], null);
      open();
      assert.throws(open, full);
      pages.close(first.page_id);
      assert.ok(grant());
      assert.throws(open, full);
    });
  }
  assert.throws(() => withWebSessionRequest(pageIssuer(sessions, "native"), open), full, "the same credential on another socket shares its slots");
  assert.ok(withWebSessionRequest(pageIssuer(sessions, "browser"), open).page_id, "a second WebSession still has room");
  assert.ok(withWebSessionRequest(pageIssuer(sessions, "native", "other-control"), open).page_id, "another control scope still has room");
});

test("B12 S-47 S-web-sessions an idle plugin page follows its original WebSession and refuses effects after logout or session expiry", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const home = mkdtempSync(join(tmpdir(), "molis-work-page-authority-"));
  const lifetime = 2 * 60 * 60_000;
  const sessions = new WebSessions(home, () => Date.now(), lifetime);
  const authority = pluginPagesFor(home);
  const { definition: { manifest }, save } = homeProbe("registered");
  const closingAction = { reference: { capability_id: save.capability_id }, input: { text: "saved on close" } };
  const writes: unknown[] = [];
  const disconnect = authority.connect({ manifest, install_id: "inst-stream", project_id: null, actor_id: "web-user", assertCurrent() {},
    async invoke(call) { await call.beforeEffect(); writes.push(call.input); } });
  try {
    const open = (cookie?: string) => {
      const document = new IncomingMessage(new Socket()), response = new ServerResponse(document);
      document.method = "GET"; document.url = "/"; document.headers.host = "127.0.0.1";
      if (cookie) document.headers.cookie = cookie;
      sessions.bind(document, "workbench", response);
      const page = withWebSessionRequest(document, () => authority.open(manifest.plugin_uuid, null, "web-user"));
      return { document, id: page.page_id, cookie: cookie ?? String(response.getHeader("set-cookie")).split(";")[0]!, proof: sessions.pageToken(document) };
    };
    const send = async (page: ReturnType<typeof open>, reader = page) => {
      const request = new IncomingMessage(new Socket()), response = new ServerResponse(request);
      request.method = "POST"; request.url = "/api/host/plugin-page-check";
      request.headers = { host: "127.0.0.1", cookie: reader.cookie, "x-molis-work-page-session": reader.proof, "x-molis-plugin-page": page.id };
      sessions.bind(request, "workbench");
      await authority.bind(request, new URL(request.url, "http://127.0.0.1"), response);
      const bound = pluginPageRequest(request)!;
      return { request, signal: bound.signal, end: () => response.emit("close"), beforeEffect: bound.beforeEffect };
    };
    const native = (socket: Socket, page?: string, control = "workbench") => {
      const request = new IncomingMessage(socket);
      request.method = "POST"; request.url = page ? "/api/host/plugin-page-check" : "/api/host/plugin-pages";
      request.headers = { host: "127.0.0.1", "x-molis-work-control-token": control, ...(page ? { "x-molis-plugin-page": page } : {}) };
      sessions.bind(request, control);
      return request;
    };
    const issuerSocket = new Socket(), readerSocket = new Socket();
    t.after(() => { issuerSocket.destroy(); readerSocket.destroy(); });
    const nativeId = withWebSessionRequest(native(issuerSocket), () => authority.open(manifest.plugin_uuid, null, "web-user")).page_id;
    const nativeRead = native(readerSocket, nativeId);
    await authority.bind(nativeRead, new URL(nativeRead.url!, "http://127.0.0.1"));
    const nativeBound = pluginPageRequest(nativeRead)!;
    const otherCaller = native(readerSocket, nativeId, "other-control");
    await assert.rejects(authority.bind(otherCaller, new URL(otherCaller.url!, "http://127.0.0.1")), { code: "actions.forbidden" });
    sessions.revokeScope("other-control");
    await nativeBound.beforeEffect();
    const closed = new Promise<void>(resolve => issuerSocket.once("close", () => resolve()));
    issuerSocket.destroy();
    await closed;
    assert.equal(nativeBound.signal.aborted, false, "the issuing request's socket can close while its caller is still authorized");
    // Ending the native caller's credential scope withdraws its pages and their pending effects.
    sessions.revokeScope("workbench");
    assert.ok(nativeBound.signal.aborted, "C-09: revoking the issuing control credential's scope closes its pages and aborts in-flight work");
    await assert.rejects(nativeBound.beforeEffect(), { code: "actions.forbidden" });
    await assert.rejects(authority.bind(nativeRead, new URL(nativeRead.url!, "http://127.0.0.1")), { code: "actions.forbidden" });
    const active = open(), idle = open(), leaving = open();
    const unused = open(active.cookie);
    const neverRead = open(active.cookie);
    const closeFrom = (page: typeof unused, reader: typeof unused) => {
      const request = new IncomingMessage(new Socket());
      request.method = "DELETE"; request.url = "/api/host/plugin-pages/" + page.id;
      request.headers = { host: "127.0.0.1", cookie: reader.cookie, "x-molis-work-page-session": reader.proof };
      sessions.bind(request, "workbench");
      return withWebSessionRequest(request, () => authority.finish(page.id, undefined));
    };
    await assert.rejects(closeFrom(unused, idle), { code: "actions.forbidden" });
    const nativeReader = native(readerSocket, unused.id);
    await assert.rejects(authority.bind(nativeReader, new URL(nativeReader.url!, "http://127.0.0.1")), { code: "actions.forbidden" });
    await closeFrom(unused, active);
    await assert.rejects(send(unused), { code: "actions.forbidden" });
    const terminal = authority.terminalAccess(active.id);
    const stream = await send(active);
    await assert.rejects(send(active, idle), { code: "actions.forbidden" }, "C-11: both sessions are live, only the issuer can use the page");
    await assert.rejects(withWebSessionRequest(idle.document, () => authority.finish(active.id, closingAction)), { code: "actions.forbidden" });
    stream.request.headers["x-molis-work-page-session"] = idle.proof;
    await assert.rejects(stream.beforeEffect(), { code: "actions.forbidden" }, "C-11: effect checks retain the original reader and its proof");
    stream.request.headers["x-molis-work-page-session"] = active.proof;
    await stream.beforeEffect();
    (await send(idle)).end();
    t.mock.timers.tick(45 * 60_000);
    (await send(active)).end();
    (await send(idle)).end();
    await authority.terminalAccess(leaving.id).assertCurrent();
    await withWebSessionRequest(leaving.document, () => authority.finish(leaving.id, closingAction));
    assert.deepEqual(writes, [closingAction.input]);
    stream.end();
    t.mock.timers.tick(45 * 60_000);
    const pending = await send(active);
    sessions.revoke(active.document);
    assert.ok(pending.signal.aborted, "revocation closed the outstanding request before another page opened");
    // A repeated close succeeds only for a missing page. No reader or sweep ran between logout and this close.
    await closeFrom(neverRead, idle);
    await assert.rejects(pending.beforeEffect(), { code: "actions.forbidden" });
    await assert.rejects(send(active), { code: "actions.forbidden" });
    await assert.rejects(send(active, idle), { code: "actions.forbidden" }, "another live WebSession cannot revive the page");
    await assert.rejects(terminal.assertCurrent(), { code: "actions.forbidden" });
    pending.end();
    await assert.rejects(authority.finish(active.id, closingAction), { code: "actions.forbidden" });
    assert.deepEqual(writes, [closingAction.input], "logout prevented a second closing write");
    const other = await send(idle);
    t.mock.timers.tick(lifetime);
    await assert.rejects(other.beforeEffect(), { code: "actions.forbidden" });
    await assert.rejects(send(idle), { code: "actions.forbidden" });
    other.end();
  } finally {
    disconnect(); sessions.close();
    rmSync(home, { recursive: true, force: true });
  }
});

// RAC-2442 BL-1006: the same page with two requests in flight. Each request ends with its own reason and its own error object, for the
// person leaving (with or without a closing action) and for a withdrawal alike, so one request's handler cannot see or change the other's.
test("RAC-2442 BL-1006 two in-flight requests of one page each take their own cancellation on leave and their own refusal on a withdrawal", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-page-authority-"));
  try {
    const authority = pluginPagesFor(home);
    const reference = { capability_id: "io.example.registered.save" };
    const manifest = { plugin_uuid: "5a2626f9-f7d8-48cb-9601-e71483954f68", ui: {}, routes: [],
      actions: [{ ...reference, action: { permissions: [] } }] } as unknown as PluginManifest;
    const invoked: unknown[] = [];
    authority.connect({ manifest, install_id: "inst-two", project_id: null, actor_id: "web-user", assertCurrent() {},
      invoke: async (call: unknown) => { invoked.push(call); } });
    const requestOf = async (pageId: string) => {
      const request = { headers: { "x-molis-plugin-page": pageId }, method: "POST" } as unknown as IncomingMessage;
      await authority.bind(request, new URL("http://127.0.0.1/api/host/plugin-page-check"));
      return pluginPageRequest(request)!.signal;
    };
    const twoOpen = async () => {
      const page = authority.open("5a2626f9-f7d8-48cb-9601-e71483954f68", null, "web-user");
      const signals = [await requestOf(page.page_id), await requestOf(page.page_id)] as const;
      assert.ok(signals.every(signal => !signal.aborted), "both requests are still in flight before the page ends");
      return { page, signals };
    };
    const assertEach = (signals: readonly [AbortSignal, AbortSignal], code: string, label: string) => {
      for (const [index, signal] of signals.entries()) {
        assert.ok(signal.aborted, `${label}: request ${index + 1} is aborted`);
        assert.equal((signal.reason as { code?: string } | undefined)?.code, code, `${label}: request ${index + 1} ends as ${code}`);
      }
      assert.notEqual(signals[0].reason, signals[1].reason, `${label}: the two requests do not share one error object`);
    };

    const left = await twoOpen();
    await authority.finish(left.page.page_id, undefined);
    assertEach(left.signals, "actions.cancelled", "leave");

    const leftWithAction = await twoOpen();
    await authority.finish(leftWithAction.page.page_id, { reference, input: {} });
    assert.equal(invoked.length, 1, "the page's own closing action ran once");
    assertEach(leftWithAction.signals, "actions.cancelled", "leave with a closing action");

    const revoked = await twoOpen();
    authority.close(revoked.page.page_id);
    assertEach(revoked.signals, "actions.forbidden", "withdrawal");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// RAC-2412 (S-47): the workbench keeps only the address parameters and fragments the settings page being opened reads. A page can push any
// address into a settings page through `molis-work:open-settings-path`; undeclared query parameters and an undeclared fragment must not
// reach it, while what the page reads stays. The same table is injected into the shell and into the standalone Home model settings dialog.
import {
  HOME_MODEL_SETTINGS_CLIENT_SCRIPT,
  HOME_SETTINGS_QUERY_EXTRAS,
  PROJECT_ID_HASH_SECTION,
  PROJECT_SETTINGS_QUERY_EXTRAS,
  PLATFORM_SETTINGS_HASHES,
  PLATFORM_SETTINGS_QUERY,
  SETTINGS_ADDRESS_DEFAULTS,
} from "@molis-ai/molis-work-app-workbench/testing";
import vm from "node:vm";

/** The `table` a script injected: `const NAME = {…};` read back out of its source. */
function injectedTable(script: string, name: string): unknown {
  const match = new RegExp(`const ${name} = (\\{.*?\\});`).exec(script);
  assert.ok(match, `${name} is injected`);
  return JSON.parse(match[1]!);
}

/** The string a script injected: `const NAME = "…";` read back out of its source. */
function injectedString(script: string, name: string): string {
  const match = new RegExp(`const ${name} = ("(?:[^"\\\\]|\\\\.)*");`).exec(script);
  assert.ok(match, `${name} is injected`);
  return JSON.parse(match[1]!);
}

type Event = { type: string; detail?: { href?: string } };
type Listener = (event: Event) => void;

import { createSettingsAddressHarness, type SettingsAddressSection } from "./fixtures/settings-address.js";
import { pageText } from "./fixtures/page-text.js";

/** A single address; lifecycle regressions below retain the harness across requests. */
function openSettingsAddress(href: string, pluginSections: readonly SettingsAddressSection[] = [], via: "event" | "link" = "event"): string {
  const address = createSettingsAddressHarness(pluginSections).open(href, via);
  assert.notEqual(address, null, `${href}: one settings page is opened`);
  return address!;
}

/** A Home shell dialog over a page mock: what it asks the Host for after a page hands over an address. */
async function homeModelAddress(href: string): Promise<string> {
  const asked: string[] = [];
  const listeners = new Map<string, Listener[]>();
  const element = (): Record<string, unknown> => ({ dataset: {}, hidden: false, textContent: "", value: "", options: [], open: false,
    querySelector: () => element(), querySelectorAll: () => [], addEventListener: () => {}, replaceChildren: () => {}, append: () => {}, prepend: () => {},
    removeAttribute: () => {}, setAttribute: () => {}, showModal: () => {}, close: () => {} });
  const dialog = element();
  const request = Object.assign((url: string) => { asked.push(url); return Promise.reject(new Error("captured")); }, { show: () => {} });
  const document = {
    querySelector: (selector: string) => selector === "[data-home-model-settings]" ? dialog : null,
    querySelectorAll: () => [],
    addEventListener: (type: string, listener: Listener) => { const list = listeners.get(type) ?? []; list.push(listener); listeners.set(type, list); },
    dispatchEvent: (event: Event) => { for (const listener of listeners.get(event.type) ?? []) listener(event); return true; },
  };
  vm.runInNewContext(HOME_MODEL_SETTINGS_CLIENT_SCRIPT, {
    document, t: { text: pageText("zh") }, location: { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/" }, URL, URLSearchParams, molisWorkRequest: request,
    DOMParser: class {}, AbortController, setTimeout, clearTimeout, requestAnimationFrame: () => 0,
  });
  const swallowed: unknown[] = [];
  const onRejection = (reason: unknown) => swallowed.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    document.dispatchEvent({ type: "molis-work:open-settings-path", detail: { href } });
    await new Promise((resolve) => setImmediate(resolve));
  } finally { process.off("unhandledRejection", onRejection); }
  assert.equal(asked.length, 1, `${href}: the dialog loads once`);
  return asked[0]!;
}

test("RAC-2412 S-47 a settings address keeps only the parameters and fragment its page reads", () => {
  assert.equal(openSettingsAddress("/settings/models?setup=1&template=balanced&provider=second&new=1&x=1#frag"),
    "/settings/models?setup=1&template=balanced&provider=second&new=1", "models keeps setup, template, provider and new; drops x and #frag");
  assert.equal(openSettingsAddress("/settings/connections?connector=image-api&connected=notion&connection_error=cancelled&setup=s-1&x=1"),
    "/settings/connections?connector=image-api&setup=s-1", "connections keeps connector and setup; drops connected, connection_error and x");
  assert.equal(openSettingsAddress("/settings/library?kind=action&action=feed.list@1&version=2&provider=not-read&x=1"),
    "/settings/library?kind=action&action=feed.list%401&version=2", "library keeps kind, action and version; drops provider (only models reads it) and x");
  assert.equal(openSettingsAddress("/settings/diagnostics?call=c-1#agent-diagnostics"),
    "/settings/diagnostics?call=c-1#agent-diagnostics", "diagnostics keeps its call and its fragment");
  assert.equal(openSettingsAddress("/settings/diagnostics?call=c-1#elsewhere"),
    "/settings/diagnostics?call=c-1", "diagnostics drops a fragment it does not read");
  assert.equal(openSettingsAddress("/settings/runtimes?client=agent:prologue&client_custom=acme&q=feed&filter=all&format=html&bad=1"),
    "/settings/runtimes?client=agent%3Aprologue&client_custom=acme&q=feed&filter=all", "the access page keeps its client selector, q and filter; drops format (the page does not read it) and bad");
  assert.equal(openSettingsAddress("/settings/runtimes?client=agent:prologue&client_custom=acme&project=desk-1&q=feed&filter=all&format=html&bad=1", [], "link"),
    "/settings/runtimes?client=agent%3Aprologue&client_custom=acme&project=desk-1&q=feed&filter=all", "the same retention on the full address when a plugin page's link clicks through to the access page");
  assert.equal(openSettingsAddress("/settings/judgment-rules?project=p1&rule=r-1&key=k-1&x=1"),
    "/settings/judgment-rules?project=p1&rule=r-1&key=k-1", "the rules page keeps project, rule and key, drops x");
  assert.equal(openSettingsAddress("/settings/coding-settings?project=p1&x=1", ["coding-settings"]),
    "/settings/coding-settings?project=p1", "a plugin settings page keeps project, drops x");
  // A plugin section may be named like an Object property: only the table's own keys count, so it gets the plugin defaults and no hash.
  assert.equal(openSettingsAddress("/settings/constructor?project=p1&function=not-declared#frag", ["constructor"]),
    "/settings/constructor?project=p1", "a plugin section named constructor keeps project, drops an undeclared parameter and the fragment");
  // Projects reads the picked project's id from the fragment; only a project-id-shaped value is kept, and the page's own project
  // parameter stays while an undeclared one does not.
  assert.equal(openSettingsAddress("/settings/projects?project=p1&x=1#p1.2_x~y-3"),
    "/settings/projects?project=p1#p1.2_x~y-3", "the projects page keeps the picked project's id in the fragment and drops x");
  assert.equal(openSettingsAddress(`/settings/projects?project=p1#${"x".repeat(200)}`),
    `/settings/projects?project=p1#${"x".repeat(200)}`, "a project id of exactly 200 characters is kept");
  for (const bad of ["#.hidden", "#bad id", "#a/b", "#%2e", `#${"x".repeat(201)}`]) {
    assert.equal(openSettingsAddress(`/settings/projects?project=p1${bad}`), "/settings/projects?project=p1",
      `the projects page drops a fragment that is not a project id: ${bad.slice(0, 20)}`);
  }
  assert.equal(openSettingsAddress("/settings/assistant#contributions"),
    "/settings/assistant#contributions", "the assistant page keeps its declared contributions fragment");
  // The Home Kit reads none of these query fields (decision 70: a Skill has no draft to open), so none reaches the page.
  assert.equal(openSettingsAddress("/settings/kit?draft=draft-record&role=not-read&mode=write#other", [], "link"),
    "/settings/kit", "the Home Kit keeps none of these parameters");
});

test("RAC-2412 S-47 the Home model dialog keeps only the parameters its page reads", async () => {
  const models = new URL(await homeModelAddress("/settings/models?setup=1&template=balanced&provider=second&x=1#frag"));
  assert.equal(models.searchParams.get("setup"), "1");
  assert.equal(models.searchParams.get("template"), "balanced");
  assert.equal(models.searchParams.get("provider"), "second", "the providers page's own choice is kept");
  assert.equal(models.searchParams.get("x"), null, "an undeclared parameter is dropped");
  assert.equal(models.searchParams.get("embed"), "1", "the dialog still asks for the embedded document");
  assert.equal(models.hash, "", "the fragment is dropped");
  const connectors = new URL(await homeModelAddress("/settings/connections?setup=s-1&connector=notion&x=1"));
  assert.equal(connectors.searchParams.get("setup"), "s-1");
  assert.equal(connectors.searchParams.get("connector"), "notion");
  assert.equal(connectors.searchParams.get("x"), null);
  const subscription = new URL(await homeModelAddress("/settings/subscription?project=p1&x=1#frag"));
  assert.equal(subscription.pathname, "/settings/subscription");
  assert.equal(subscription.searchParams.get("project"), "p1");
  assert.equal(subscription.searchParams.get("x"), null);
  assert.equal(subscription.searchParams.get("embed"), "1");
  assert.equal(subscription.hash, "");
});

test("RAC-2412 S-47 the access declaration lists exactly what the access page reader reads", async () => {
  // Tie the declaration to the real reader instead of a second copy: every parameter mcpAccessPageModel reads (after the defaults every
  // page gets) must be declared, so a new read there without a new declaration turns this red. The reader runs on an address that records
  // each parameter it asks for; once with no client, once with a blank custom one, so it asks for every parameter without opening a grant.
  const { mcpAccessPageModel } = await import("../apps/local-host/dist/web-mcp-action-settings.js");
  const read = new Set<string>();
  for (const values of [{}, { client: "custom", client_custom: " " }] as Array<Record<string, string>>) {
    const url = { searchParams: { get: (key: string) => { read.add(key); return values[key] ?? null; } } } as unknown as URL;
    await mcpAccessPageModel({ host: {} as never, url, clients: [], projects: [], withCatalog: (() => assert.fail("no project is opened")) as never, home: "" });
  }
  assert.ok(read.has("client") && read.has("client_custom"), "the reader reads the client selector");
  const shared = new Set(SETTINGS_ADDRESS_DEFAULTS.global.split(" "));
  const expected = [...read].filter(key => !shared.has(key)).sort();
  const declared = (PLATFORM_SETTINGS_QUERY.runtimes ?? "").split(" ").filter(Boolean).sort();
  assert.deepEqual(declared, expected, "the access declaration is exactly the reader's own parameters");
});

test("RAC-2412 S-47 both scripts carry the one declaration table", () => {
  const directory = browserModule("shell/settings-directory");
  assert.deepEqual(JSON.parse(JSON.stringify(directory.GLOBAL_QUERY_EXTRAS)), JSON.parse(JSON.stringify(PLATFORM_SETTINGS_QUERY)));
  assert.deepEqual(JSON.parse(JSON.stringify(directory.PROJECT_QUERY_EXTRAS)), JSON.parse(JSON.stringify(PROJECT_SETTINGS_QUERY_EXTRAS)));
  assert.deepEqual(JSON.parse(JSON.stringify(directory.ADDRESS_HASHES)), JSON.parse(JSON.stringify(PLATFORM_SETTINGS_HASHES)));
  assert.equal(directory.GLOBAL_DEFAULTS, SETTINGS_ADDRESS_DEFAULTS.global);
  assert.equal(directory.PROJECT_DEFAULTS, SETTINGS_ADDRESS_DEFAULTS.project);
  assert.equal(directory.PROJECT_ID_HASH_SECTION, PROJECT_ID_HASH_SECTION);
  assert.deepEqual(injectedTable(HOME_MODEL_SETTINGS_CLIENT_SCRIPT, "HOME_QUERY_EXTRAS"), JSON.parse(JSON.stringify(HOME_SETTINGS_QUERY_EXTRAS)));
  assert.equal(injectedString(HOME_MODEL_SETTINGS_CLIENT_SCRIPT, "DEFAULTS"), SETTINGS_ADDRESS_DEFAULTS.global);
});

// RAC-2743 (T-362, BL-543): a plugin settings page keeps the query parameters and fragments its Manifest declares (rendered on its
// settings-directory row as data-settings-address-*), keeps the defaults every page is rendered with, and still drops what it did not
// declare. RAC-2744: a page that declares nothing keeps the defaults only, as before.
test("RAC-2743 S-47 a plugin settings page keeps what its Manifest declares, and RAC-2744 a page without declarations keeps the defaults", () => {
  const declared = [{ id: "roles", query: "tab filter", hash: "#section #members" }];
  assert.equal(openSettingsAddress("/settings/roles?tab=members&filter=active&evil=1#section", declared),
    "/settings/roles?tab=members&filter=active#section", "the declared query names and fragment stay; the undeclared one goes");
  assert.equal(openSettingsAddress("/settings/roles?project=p1&tab=members&evil=1#members", declared),
    "/settings/roles?project=p1&tab=members#members", "the defaults stay beside the declared names");
  assert.equal(openSettingsAddress("/settings/roles?tab=members#other", declared),
    "/settings/roles?tab=members", "a fragment the page did not declare is dropped");
  assert.equal(openSettingsAddress("/settings/plain?tab=members&evil=1#section", ["plain"]),
    "/settings/plain", "a page that declares nothing keeps no parameter, as before");
  assert.equal(openSettingsAddress("/settings/plain?project=p1&tab=members#section", ["plain"]),
    "/settings/plain?project=p1", "a page that declares nothing keeps the defaults only, as before");
  assert.equal(openSettingsAddress("/settings/plain?tab=members#section", [{ id: "plain", query: "", hash: "" }]),
    "/settings/plain", "an empty declaration is the same as none");
});

test("RAC-2743 RAC-2744 S-47 the same factory follows replaced, added, removed and reappearing settings rows", () => {
  const shell = createSettingsAddressHarness([{ id: "shelf", query: "tab", hash: "#old" }]);
  assert.equal(shell.open("/settings/shelf?project=p1&tab=old&filter=new#old"),
    "/settings/shelf?project=p1&tab=old#old");
  shell.replaceNavigation([{ id: "shelf", query: "filter", hash: "#new" }]);
  assert.equal(shell.open("/settings/shelf?project=p1&tab=old&filter=new#new"),
    "/settings/shelf?project=p1&filter=new#new", "replacement uses the current row, not the cached declaration");
  assert.equal(shell.open("/settings/shelf?tab=old&filter=new#old"), "/settings/shelf?filter=new", "old hash is no longer declared");
  shell.replaceNavigation([{ id: "shelf", query: "filter", hash: "#new" }, { id: "added", query: "tab", hash: "#added" }]);
  assert.equal(shell.open("/settings/added?tab=active&evil=1#added"), "/settings/added?tab=active#added", "new row is discovered");
  shell.replaceNavigation([]);
  assert.equal(shell.open("/settings/shelf?filter=new#new"), null, "a removed row does not open");
  assert.equal(shell.open("/settings/added?tab=active#added"), null, "the other removed row does not open");
  shell.replaceNavigation(["shelf"]);
  assert.equal(shell.open("/settings/shelf?project=p1&tab=old&filter=new#new"),
    "/settings/shelf?project=p1", "a reappearing row without declarations keeps only defaults");
});


test("A4-M S-47 the memory settings take no conversation from their address, nor does any other settings page", () => {
  const named = "memory_session_kind=coding&memory_session_plugin=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_provider=4195638c-0ef3-4d89-9f95-e97baad5e8c8&memory_session_id=session-1";
  // What a conversation did with memories is shown beside it, asked with that conversation's own binding.
  assert.equal(openSettingsAddress(`/settings/memory?${named}&session_ref=forged&scope=all&evil=1#raw`), "/settings/memory");
  assert.equal(openSettingsAddress(`/projects/p1/settings/memory?${named}&actor=forged&scope=all&evil=1#raw`), "", "opened by its section alone: nothing of the address goes along");
  assert.deepEqual([PROJECT_SETTINGS_QUERY_EXTRAS.memory, PLATFORM_SETTINGS_QUERY.memory ?? ""], [undefined, ""]);
  assert.equal(openSettingsAddress(`/settings/models?${named}&evil=1`), "/settings/models");
});

test("S-skill-authoring a plugin page cannot call the authored Skills routes through its page authority", async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Skills authoring page", [builtinPluginUuid("pages")]);
  const prefix = `/projects/${project.project_id}`;
  // The project's Pages plugin (94020ba8-…) is the page here: any plugin page is refused the Skills routes.
  const opened = await f.request(prefix + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const headers = { "x-molis-plugin-page": (await opened.json()).page_id as string };
  // Saving is the only way a Skill's content changes (decision 70); the known answers, trying, 「告诉助理怎么改」 and the sources are
  // under `/api/skills/` and are refused the same way.
  for (const route of ["/api/plugin-trust/skills/authored/save", "/api/plugin-trust/skills/authored/draft", "/api/plugin-trust/skills/authored/remove",
    "/api/skills/cases/list", "/api/skills/cases/put", "/api/skills/cases/remove", "/api/skills/trial", "/api/skills/revise", "/api/skills/sources/read"]) {
    const response = await f.request(`${prefix}${route}`, { method: "POST", headers,
      body: { scope: "project", skill_id: "s", case_id: "c", fields: { name: "n", description: "d", applies_to: "assistant", body: "b" }, intent: "i", instruction: "i" } });
    assert.equal(response.status, 403, `${route}: ${await response.text()}`);
  }
});

test("P1-D2 S-47 declared project page route surfaces stageErrorsOf HTTP status instead of 200 HTML shell", async t => {
  const f = await serveHomeRuntime(t, {
    actionAvailability: (_caller, view) => view.capability_id === "goals.stage.read"
      ? { available: false, code: "actions.forbidden", kind: "forbidden", reason: "目标舞台读取被拒绝" }
      : { available: true },
  });
  const project = await f.project("Denied stage page", [builtinPluginUuid("goals")]);
  const response = await f.request(`/projects/${project.project_id}/archive`, {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 403, await response.clone().text());
  const body = await response.json() as { code?: string; error?: string };
  assert.equal(body.code, "actions.forbidden");
});

test("F-hc2-08 S-47 closing an ordinary plugin page during async scope validation refuses the pending request", async () => {
  const home = mkdtempSync(join(tmpdir(), "page-lapse-"));
  const manifest: PluginManifest = Object.assign(Object.create(null), {
    plugin_uuid: "b90db226-2af2-4fcf-b323-ecaeba979d83",
    ui: {},
    actions: [],
    routes: [{ route_id: "read", method: "GET", path: "/read" }],
  });
  const pages = pluginPagesFor(home);
  const disconnect = pages.connect({ manifest, install_id: "inst-lapse", project_id: "proj-lapse", actor_id: "web-user", assertCurrent() {} });
  try {
    const gate = deferred();
    const entered = deferred();
    const opened = pages.open(manifest.plugin_uuid, "proj-lapse", "web-user", async () => {
      entered.resolve();
      await gate.promise;
    });
    const request = new IncomingMessage(new Socket());
    request.method = "GET";
    request.headers = { "x-molis-plugin-page": opened.page_id };
    const binding = pages.bind(request, new URL("http://127.0.0.1/projects/proj-lapse/api/plugins/b90db226-2af2-4fcf-b323-ecaeba979d83/read"));
    await entered.promise;
    const finishing = pages.finish(opened.page_id, undefined);
    gate.resolve();
    await assert.rejects(binding, (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && (error as { code: string }).code === "actions.forbidden"));
    await finishing;
  } finally {
    disconnect();
    rmSync(home, { recursive: true, force: true });
  }
});

// S-extension-host-isolation, C-10: a plugin frame's policy lets in its own page code at its exact path and nothing of another plugin's; it has
// no network of its own, and the one nested frame it may hold is a `blob:` document it made itself, which keeps the frame's sandbox and policy.
test("SEC: C-10 a plugin frame loads only its own page code: another plugin's client.mjs, an inline script and the network are refused by its policy", () => {
  const source = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/frame-io.ts", import.meta.url))], bundle: true, write: false,
    format: "iife", globalName: "FrameDocument", platform: "browser", target: "es2022" }).outputFiles[0]!.text;
  const context = vm.createContext({ URL, encodeURIComponent });
  vm.runInContext(source, context);
  const framePolicy = (context as { FrameDocument: { framePolicy(origin: string, pack: { bundle: string; assets: string[]; static?: boolean }, module?: string, style?: string): string } }).FrameDocument.framePolicy;
  const origin = "http://127.0.0.1:4207", A = "7a1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", B = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
  const directives = (policy: string) => new Map(policy.split(";").map(part => part.trim().split(/\s+/u)).map(([name, ...values]) => [name!, values]));
  const page = directives(framePolicy(origin, { bundle: "installed-plugin", assets: [] }, `${origin}/projects/p1/plugins/${A}/client.mjs?v=abc&k=def`));
  const scripts = page.get("script-src")!;
  assert.ok(scripts.includes(`${origin}/projects/p1/plugins/${A}/client.mjs`), "its own page code, at its exact path");
  assert.equal(scripts.some(value => value.includes(B)), false, "not another plugin's");
  assert.equal(scripts.some(value => value.endsWith("/") || value.includes("*") || value.startsWith("'") || value === origin || value === "blob:" || value === "data:"), false,
    "no folder, wildcard, keyword, whole origin, blob: or data: source: an inline script, a script the page made itself or another plugin's file is refused");
  assert.deepEqual(page.get("default-src"), ["'none'"]);
  assert.deepEqual(page.get("connect-src"), ["'none'"], "no network of its own");
  assert.deepEqual(page.get("frame-src"), ["blob:"], "a nested frame only of a document the page made itself");
  assert.deepEqual(page.get("object-src"), ["'none'"]);
  assert.deepEqual(page.get("form-action"), ["'none'"]);
  const bundle = directives(framePolicy(origin, { bundle: builtinPluginUuid("cognia"), assets: [] }));
  assert.deepEqual(bundle.get("script-src")!.filter(value => value.includes("/molis-work-plugins/")), [`${origin}/assets/molis-work-plugins/${builtinPluginUuid("cognia")}.js`], "a registered bundle names only its own file");
  // C-04 (129-6 ④a): a package's own stylesheet is let in at its exact path beside the Host's assets, and what a sheet loads (`url()`,
  // `@import`, `@font-face`) is held to the same lists: images and fonts only from the Host's assets, sheets only those two; no other origin.
  const sheet = `${origin}/projects/p1/plugins/${A}/client.css`;
  const styled = directives(framePolicy(origin, { bundle: "installed-plugin", assets: [] }, `${origin}/projects/p1/plugins/${A}/client.mjs?v=abc&k=def`, sheet + "?v=ghi&k=jkl"));
  assert.deepEqual(styled.get("style-src"), ["'unsafe-inline'", `${origin}/assets/`, sheet], "its own sheet, at its exact path");
  assert.deepEqual(styled.get("img-src"), ["data:", "blob:", `${origin}/assets/`], "a sheet's url() loads images only from the Host's assets");
  assert.deepEqual(styled.get("font-src"), [`${origin}/assets/`], "and fonts only from the Host's assets");
  assert.deepEqual(styled.get("connect-src"), ["'none'"]);
  assert.deepEqual(styled.get("default-src"), ["'none'"]);
  assert.deepEqual(page.get("style-src"), ["'unsafe-inline'", `${origin}/assets/`], "a page with no sheet of its own lets in none");
  assert.deepEqual(directives(framePolicy(origin, { bundle: "installed-plugin", assets: [], static: true }, undefined, sheet)).get("style-src"),
    ["'unsafe-inline'", `${origin}/assets/`], "a static frame links no package file");
});

// C-01 (129-6 ④a): a package's stylesheet is served as its page code is, preinstalled or installed by the person alike: only at the address its
// page names (this Host's key for the file and its hash), only to its own frame's CORS style load (`Origin: null`), as a sheet nothing may sniff.
test("SEC: C-01 a package's client.css answers only its frame's keyed style load; a wrong key, version or Origin, or the script's key, is 404", { timeout: 60_000 }, async t => {
  const { project, origin } = await serveHomeRuntime(t);
  const cognia = builtinPluginUuid("cognia"), other = builtinPluginUuid("pages");
  const one = await project("Package stylesheet", [cognia]);
  const shell = await fetch(`${origin}/projects/${one.project_id}/`);
  const html = await shell.text();
  const stage = html.split(`data-work-surface="${cognia}"`)[1]?.split("</section>")[0] ?? "";
  const source = /data-plugin-page-source="([^"]+)"/u.exec(stage)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(source, "a preinstalled plugin's stage is framed from its package");
  const session = /name="molis-work-page-session" content="([^"]+)"/u.exec(html)?.[1];
  const cookie = shell.headers.getSetCookie().find(row => row.startsWith("molis-work-web-"))?.split(";")[0];
  const projection = await fetch(origin + source, { headers: { accept: "application/json", ...(cookie ? { cookie } : {}), ...(session ? { "x-molis-work-page-session": session } : {}) } });
  assert.equal(projection.status, 200);
  const { page } = await projection.json() as { page: { client: string; style: string } };
  const address = new URL(page.style, origin), client = new URL(page.client, origin);
  assert.equal(address.pathname, `/projects/${one.project_id}/plugins/${cognia}/client.css`);
  const sha = address.searchParams.get("v")!;
  assert.equal(address.searchParams.get("k"), codeStyleKey(cognia, sha), "the key is this Host's for the sheet's hash");
  const frame = { origin: "null", "sec-fetch-dest": "style" };
  const load = (url: URL | string, headers: Record<string, string> = frame) => fetch(new URL(url, origin), { headers });
  const served = await load(address);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type") ?? "", /^text\/css; charset=utf-8$/u);
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.equal(served.headers.get("access-control-allow-origin"), "null");
  assert.equal(createHash("sha256").update(Buffer.from(await served.arrayBuffer())).digest("hex"), sha, "the bytes its installation recorded");
  const keyed = (key: string, version = sha) => { const url = new URL(address); url.searchParams.set("v", version); url.searchParams.set("k", key); return url; };
  for (const [refused, url, headers] of [
    ["no key", (() => { const url = new URL(address); url.searchParams.delete("k"); return url; })(), frame],
    ["a guessed key", keyed("0".repeat(64)), frame],
    ["the script's key for the same hash", keyed(codeClientKey(cognia, sha)), frame],
    ["another plugin's key", keyed(codeStyleKey(other, sha)), frame],
    ["another version", keyed(codeStyleKey(cognia, "0".repeat(64)), "0".repeat(64)), frame],
    ["the workbench's own origin", address, { origin, "sec-fetch-dest": "style" }],
    ["another site", address, { origin: "https://example.invalid", "sec-fetch-dest": "style" }],
    ["no Origin", address, { "sec-fetch-dest": "style" }],
    ["a script load", address, { origin: "null", "sec-fetch-dest": "script" }],
    ["the sheet's key at the script's address", new URL(client.pathname + address.search, origin), { origin: "null", "sec-fetch-dest": "script" }],
  ] as const) assert.equal((await load(url, headers as Record<string, string>)).status, 404, refused);
});

test("X1-01 C-01/C-10 shell events require same-origin Home authority and reject plugin pages", async t => {
  const probe = partitionProbe("pageevents"), f = await servePartition(t, [probe.definition]);
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200);
  const { page_id } = await opened.json();
  for (const response of [
    await f.homeRequest("/api/events", { authorized: false }),
    await f.homeRequest("/api/events", { headers: { origin: "https://example.invalid" } }),
    await f.homeRequest("/api/events", { headers: { origin: "null" } }),
    await f.homeRequest("/api/events", { headers: { "x-molis-plugin-page": page_id } }),
    await f.request("/api/events", { headers: { "x-molis-plugin-page": page_id } }),
  ]) assert.equal(response.status, 403);
});

test("X1-04 C-11 a page invalidates only its own installation and cannot supply a partition or owner", async t => {
  const one = partitionProbe("pageinvalidateone"), two = partitionProbe("pageinvalidatetwo");
  const f = await servePartition(t, [one.definition, two.definition]);
  await f.grant(one); await f.grant(two);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: one.id } });
  assert.equal(opened.status, 200);
  const { page_id, refresh } = await opened.json();
  assert.notEqual(refresh.origin_page, page_id);
  const frames: import("@molis-ai/molis-work-contracts/platform/shell-events").ShellEventFrame[] = [];
  const events = pluginPagesFor(f.home).events;
  t.after(events.subscribe(events.cursor, frame => { if (frame.kind === "invalidate") frames.push(frame); }));
  const invalidate = (plugin: string, body: unknown, headers?: Record<string, string>) =>
    f.request(`/api/plugins/${plugin}/invalidate`, { method: "POST", body, headers });
  const headers = { "x-molis-plugin-page": page_id };
  assert.equal((await invalidate(two.id, {}, headers)).status, 403);
  assert.equal((await invalidate(one.id, {})).status, 403);
  assert.equal((await invalidate(one.id, { plugin_uuid: two.id }, headers)).status, 403);
  assert.equal((await invalidate(one.id, { partition_id: null }, headers)).status, 403);
  assert.equal((await invalidate(one.id, { topics: ["search"] }, { ...headers, origin: "null" })).status, 403);
  const received = Promise.withResolvers<void>();
  t.after(events.subscribe(events.cursor, frame => { if (frame.kind === "invalidate" && frame.origin_page === refresh.origin_page) received.resolve(); }));
  assert.equal((await invalidate(one.id, { topics: ["search"] }, headers)).status, 200);
  await received.promise;
  assert.deepEqual(frames.map(frame => ({ ...frame, seq: 0 })), [{ seq: 0, kind: "invalidate", topics: ["search"],
    plugin_uuid: one.id, partition_id: f.space.project_id, origin_page: refresh.origin_page }]);
  const wide = Promise.withResolvers<Extract<(typeof frames)[number], { kind: "invalidate" }>>();
  t.after(events.subscribe(events.cursor, frame => { if (frame.kind === "invalidate" && frame.revision === "wide") wide.resolve(frame); }));
  assert.equal((await invalidate(one.id, { topics: ["search"], subjects: [{ kind: "note", id: "界".repeat(6000) }], revision: "wide" }, headers)).status, 200);
  const broad = await wide.promise;
  assert.deepEqual([broad.topics, broad.subjects, broad.partition_id, broad.plugin_uuid], [["search"], undefined, f.space.project_id, one.id]);
  // L5-16 bounds the whole buffered JSON request at 256 KiB.
  const envelope = { topics: ["search"], reason: "" };
  const reason = "x".repeat(256 * 1024 - Buffer.byteLength(JSON.stringify(envelope)));
  assert.equal((await invalidate(one.id, { ...envelope, reason }, headers)).status, 200);
  const cursor = events.cursor;
  const oversized = await invalidate(one.id, { ...envelope, reason: reason + "x" }, headers);
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, "actions.input_too_large");
  assert.equal(events.cursor, cursor);
});

test("X1-04 a page grant identifies its mounted view when several views share the contribution", t => {
  const home = mkdtempSync(join(tmpdir(), "refresh-views-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const probe = partitionProbe("sharedviews"), pages = pluginPagesFor(home), manifest = probe.definition.manifest;
  const shared = { contribution_id: probe.id + ".list", title: "List" };
  const views = [{ ...shared, slot: "navigator" as const, view_id: "directory" },
    { ...shared, slot: "stage" as const, view_id: "items", refresh: { revalidate_on_visible: true } },
    { ...shared, slot: "side" as const, view_id: "capture" }];
  const activation = { manifest: { ...manifest, ui: { ...manifest.ui, views } },
    install_id: "shared", project_id: "p", actor_id: "reader", assertCurrent() {} };
  t.after(pages.connect(activation));
  const stage = pages.open(probe.id, "p", "reader");
  assert.deepEqual(stage.refresh.view, { view_id: "items", refresh: { revalidate_on_visible: true } });
  const side = pages.open(probe.id, "p", "reader", undefined, undefined, "capture");
  assert.equal(side.refresh.view?.view_id, "capture");
  assert.throws(() => pages.open(probe.id, "p", "reader", undefined, undefined, "missing"), { code: "actions.forbidden" });
});

test("X1-06 X1-11 C-09 revocation aborts a running page refresh and refuses late output, fallback delivery and queued calls", async t => {
  const home = mkdtempSync(join(tmpdir(), "refresh-revoke-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const probe = partitionProbe("revokerefresh"), action = probe.state;
  const manifest = { ...probe.definition.manifest, ui: { ...probe.definition.manifest.ui, views: [
    { view_id: "panel", slot: "navigator" as const, title: "Panel", refresh: { action: action.capability_id } },
  ] } };
  const pages = pluginPagesFor(home), started = deferred(), release = deferred();
  let signal: AbortSignal | undefined, writes = 0, calls = 0;
  t.after(pages.connect({ manifest, install_id: "refresh", actor_id: "web-user", project_id: "p", assertCurrent() {},
    async invoke(request) { calls++; signal = request.signal; started.resolve(); await release.promise;
      request.signal.throwIfAborted(); await request.beforeEffect(); writes++; return { changed: true, revision: "late" }; },
  }));
  const grant = pages.open(probe.id, "p", "web-user"), req = new IncomingMessage(new Socket());
  req.method = "POST"; req.headers = { "x-molis-plugin-page": grant.page_id };
  const unbind = await pages.bind(req, new URL("http://127.0.0.1/projects/p/api/host/plugin-page-actions"));
  t.after(() => unbind?.());
  const page = pluginPageRequest(req)!;
  const invoke = () => page.invoke({ reference: action, input: { topics: ["self"], trigger: "manual" },
    project_id: "p", signal: page.signal, assertCurrent: page.assertCurrent, beforeEffect: page.beforeEffect, beforeBackgroundEffect: page.beforeEffect });
  const first = invoke(); await started.promise;
  const next = invoke(), live = pages.refreshOwner(probe.id, "p")!;
  const proving = deferred();
  const unavailable = (): never => { throw new Error("reader unavailable"); };
  t.after(pages.events.bindSubjectReader(frame => {
    if (frame.revision !== "in-flight") return unavailable();
    proving.resolve();
    return release.promise.then(unavailable);
  }));
  const subjects = [{ kind: "note", id: "unreadable" }];
  const published = Promise.withResolvers<number>();
  const stopHistory = pages.events.subscribe(pages.events.cursor, frame => { if (frame.kind === "invalidate") published.resolve(frame.seq); });
  pages.events.invalidate(live.owner, { topics: ["view:panel"], subjects });
  const cursor = await published.promise - 1;
  stopHistory();
  const delivered: import("@molis-ai/molis-work-contracts/platform/shell-events").ShellEventFrame[] = [];
  t.after(pages.events.subscribe(pages.events.epoch + ":" + cursor, frame => delivered.push(frame)));
  assert.deepEqual(delivered, [{ kind: "invalidate", topics: ["view:panel"], partition_id: "p", plugin_uuid: probe.id, seq: cursor + 1 }]);
  const frames: string[] = [];
  t.after(pages.events.subscribe(pages.events.cursor, frame => frames.push(frame.kind)));
  const permissions = createHostPermissions(home, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(permissions.close);
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: null } as const;
  const { grantId } = await permissions.service.recordGrant(me, { scope: { kind: "partition", partitionId: "p" },
    subjectKey: `plugin:${probe.id}`, capability: "action:" + action.capability_id, origin: "explicit_grant" });
  pages.events.invalidate(live.owner, { topics: ["self"], subjects, revision: "in-flight" });
  await proving.promise;
  pages.events.invalidate(live.owner, { topics: ["self"] });
  await permissions.service.revoke(me, grantId);
  assert.equal(signal?.aborted, true);
  release.resolve();
  await Promise.all([assert.rejects(first, { code: "actions.forbidden" }), assert.rejects(next, { code: "actions.forbidden" })]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 1); assert.equal(writes, 0); assert.ok(!frames.includes("invalidate"));
  assert.deepEqual(delivered.filter(frame => frame.kind === "invalidate").map(frame => frame.seq), [cursor + 1]);
  const replayed: string[] = [];
  pages.events.subscribe(pages.events.epoch + ":" + cursor, frame => replayed.push(frame.kind))();
  assert.ok(replayed.includes("directory"));
  assert.equal(replayed.includes("invalidate"), false, "a revoked activation cannot replay a previously delivered frame");
});


// --- Consolidated from tests/security-invariants-plugin-page-files.test.ts ---
{
m_plugin_page_files_test("SYS-15-F2 S-47 native handoff resolves only existing declared owner files and rejects other pages, traversal, links and revoked activation", async t => {
  const probe = m_plugin_page_files_partitionProbe("nofiles"), f = await m_plugin_page_files_serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  // The probe runs in each partition (batch 109-3): its page is opened in a project, as every plugin page is.
  const p = await f.project("File handoff"), q = await f.project("Other file handoff"), prefix = `/projects/${p.project_id}`;
  await grantPartitionFixture(f.host, p, probe.id, probe.permissions);
  await f.host.shelf!.ready(); // Shelf, the owner of the files below, runs as a fixed platform part
  const open = async (pluginId: string, route = "") => {
    const result = await f.request(route + "/api/host/plugin-pages", { method: "POST", body: { plugin_id: pluginId } });
    m_plugin_page_files_assert.equal(result.status, 200, await result.clone().text());
    return { "x-molis-plugin-page": (await result.json()).page_id as string };
  };
  const headers = await open("system.shelf", prefix);
  const check = (route = prefix, page = headers) => f.request(route + "/api/host/plugin-page-check", { method: "POST", headers: page, body: {} });
  m_plugin_page_files_assert.equal((await check()).status, 200);
  m_plugin_page_files_assert.equal((await check(`/projects/${q.project_id}`)).status, 403);
  m_plugin_page_files_assert.equal((await check(prefix, { "x-molis-plugin-page": "invented" })).status, 403);
  m_plugin_page_files_assert.equal((await check(prefix, await open(probe.id, prefix))).status, 200, "the picker is a public page service, independent of owner files");
  const admitted = await f.request(prefix + "/api/platform/shelf/items", {
    method: "POST", headers, body: { filename: "owned.txt", bytes_base64: Buffer.from("only this owner's file").toString("base64") },
  });
  m_plugin_page_files_assert.equal(admitted.status, 200, await admitted.clone().text());
  const { item } = await admitted.json();
  const resolve = (paths: unknown[], route = prefix, page = headers) => f.request(route + "/api/host/plugin-page-files", { method: "POST", headers: page, body: { paths } });
  const allowed = await resolve([item.relative_path]);
  m_plugin_page_files_assert.equal(allowed.status, 200, await allowed.clone().text());
  const [path] = (await allowed.json()).paths; m_plugin_page_files_assert.equal(path, m_plugin_page_files_join(await realpath(f.home), "plugin-files", "system.shelf", item.relative_path));
  await writeFile(m_plugin_page_files_join(f.home, "outside.txt"), "must not be handed off");
  await symlink(m_plugin_page_files_join(f.home, "outside.txt"), m_plugin_page_files_join(f.home, "plugin-files", "system.shelf", "files", "outside-link.txt"));
  for (const paths of [["../outside.txt"], [m_plugin_page_files_join(f.home, "outside.txt")], ["files/outside-link.txt"], ["files/missing.txt"], ["files"], [null], []]) {
    const denied = await resolve(paths); m_plugin_page_files_assert.ok(denied.status >= 400 && denied.status < 500, JSON.stringify(paths) + ": " + await denied.text());
  }
  m_plugin_page_files_assert.equal((await resolve([item.relative_path], "")).status, 403);
  m_plugin_page_files_assert.equal((await resolve([item.relative_path], `/projects/${q.project_id}`)).status, 403);
  m_plugin_page_files_assert.equal((await resolve([item.relative_path], prefix, await open(probe.id, prefix))).status, 403);
  await f.host.shelf!.close();
  m_plugin_page_files_assert.equal((await check()).status, 403, "a revoked activation cannot search or select a local file");
  m_plugin_page_files_assert.equal((await resolve([item.relative_path])).status, 403);
});
}

m_plugin_page_files_test("S-47 a partition owner hands off its own file only while that page and installation are current", async t => {
  const probe = partitionOwnerFilesProbe("pageowner");
  const f = await m_plugin_page_files_serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const { space, run, root, platform, install } = await partitionOwnerFiles(f, probe);
  const many = Array.from({ length: 101 }, (_, i) => "documents/file-" + i + ".txt");
  await run.write(writer => {
    writer.writeFile("catalog.json", Buffer.from("{}"), "create");
    for (const file of many) writer.writeFile(file, Buffer.from(file), "create");
  });
  const prefix = `/projects/${space.project_id}/api/host/`;
  const opened = await f.request(prefix + "plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  m_plugin_page_files_assert.equal(opened.status, 200, await opened.clone().text());
  const headers = { "x-molis-plugin-page": (await opened.json()).page_id as string };
  const resolve = (file: string) => f.request(prefix + "plugin-page-files", { method: "POST", headers, body: { paths: [file] } });
  const own = await resolve("catalog.json");
  m_plugin_page_files_assert.equal(own.status, 200, await own.clone().text());
  m_plugin_page_files_assert.deepEqual((await own.json()).paths, [m_plugin_page_files_join(await realpath(root), "catalog.json")]);
  m_plugin_page_files_assert.equal((await resolve("unknown.json")).ok, false);
  const batch = (paths: string[]) => f.request(prefix + "plugin-page-files", { method: "POST", headers, body: { paths } });
  const all = await batch(many), base = await realpath(root);
  m_plugin_page_files_assert.equal(all.status, 200, await all.clone().text());
  m_plugin_page_files_assert.deepEqual((await all.json()).paths, many.map(file => m_plugin_page_files_join(base, file)));
  m_plugin_page_files_assert.equal((await batch([...many, "documents/not-found.txt"])).ok, false);
  await platform.runtime.stop(install.install_id);
  m_plugin_page_files_assert.equal((await resolve("catalog.json")).status, 403);
});

m_plugin_page_files_test("S-47 files a page registered for the desktop shell are given once and only while that page, its grant and the account are current", async t => {
  const probe = partitionOwnerFilesProbe("pagehandoff");
  const f = await m_plugin_page_files_serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const { space, run, root, platform, install } = await partitionOwnerFiles(f, probe);
  await run.write(writer => { writer.writeFile("catalog.json", Buffer.from("{}"), "create"); });
  const prefix = `/projects/${space.project_id}/api/host/`, authority = pluginPagesFor(f.home);
  const register = async () => {
    const opened = await f.request(prefix + "plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
    const page_id = (await opened.json()).page_id as string;
    const registered = await f.request(prefix + "plugin-page-files", { method: "POST", headers: { "x-molis-plugin-page": page_id }, body: { operation: "open", paths: ["catalog.json"] } });
    m_plugin_page_files_assert.deepEqual([registered.status, await registered.json()], [200, {}], "the page is told nothing about where its files are");
    return page_id;
  };
  const given: Array<readonly string[]> = [], current = () => {};
  const take = (page_id: string, account = current) => authority.takeFiles({ page_id, project_id: space.project_id, operation: "open", paths: ["catalog.json"] }, account, paths => { given.push(paths); });
  const refused = { code: "actions.forbidden" };
  const first = await register();
  const twice = await Promise.allSettled([take(first), take(first)]);
  m_plugin_page_files_assert.deepEqual(twice.map(result => result.status), ["fulfilled", "rejected"], "two requests at once are given them once");
  m_plugin_page_files_assert.deepEqual(given.splice(0), [[m_plugin_page_files_join(await realpath(root), "catalog.json")]]);
  // Each change below lands after the request was let in and before its answer.
  const closing = await register(), closed = take(closing); authority.close(closing);
  await m_plugin_page_files_assert.rejects(closed, refused);
  let checks = 0;
  await m_plugin_page_files_assert.rejects(take(await register(), () => { if (++checks === 3) throw new Error("account changed"); }), /account changed/u);
  m_plugin_page_files_assert.equal(checks, 3, "the account is checked again after the files are read, right before the answer");
  const revoked = await register();
  await platform.runtime.stop(install.install_id);
  await m_plugin_page_files_assert.rejects(take(revoked), refused);
  m_plugin_page_files_assert.deepEqual(given, []);
});
