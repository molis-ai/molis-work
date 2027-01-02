import { releasePage } from "./fixtures/release-pages.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { assembleMcpCatalog, changeMcpClientCredential, homeStores } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { COGNIA_ACTION_PERMISSIONS, cogniaActions } from "@molis-ai/molis-work-plugin-cognia";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { deferred, partitionInstallation, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";
import { COGNIA_PLUGIN_ID } from "@molis-ai/molis-work-plugin-cognia";
import { serveTestHost } from "./fixtures/test-home.js";

test("HTTP preview/commit roundtrip, concurrent retry, malformed JSON, downloads and missing model", async t => {
  // Cognia works in a partition (batch 108): the personal space's library, under its project path.
  const f = await serveHomeRuntime(t), space = await f.personal([builtinPluginUuid("cognia")]), path = `/projects/${space.project_id}/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library`;
  const url = f.origin + path;
  const post = (suffix: string, body: unknown) => f.request(path + suffix, { method: "POST", body });
  assert.equal((await f.request(path + "/import/preview", { method: "POST", authorized: false, body: { path: "/etc", kind: "markdown" } })).status, 403);
  assert.equal((await f.request(path + "/import/preview", { method: "POST", headers: { origin: "https://example.com" }, body: {} })).status, 403);
  const state = await (await fetch(url)).json(); assert.deepEqual(state.items, []); assert.equal(state.ai_available, false);
  const project = await f.project("Old route refusal");
  const grantResponse = await f.request(`/projects/${project.project_id}/api/host/directory-grants`, { method: "POST", body: { path: f.home } });
  assert.equal(grantResponse.status, 400, "SYS-15 an absolute path supplied by a page is not authorization");
  assert.equal((await f.request(`/projects/${project.project_id}/api/cognia`)).status, 404, "RAC-40: the removed Host adapter is unavailable");
  assert.equal((await f.request("/api/cognia")).status, 400, "Home retains its shared unknown-API response");
  const body='---\ntags: [test]\n---\n# Original\n<script>globalThis.executed=true</script>';
  const preview=await(await post('/import/preview',{kind:'obsidian',name:'folder',files:[{path:'note.md',data:Buffer.from(body).toString('base64')},{path:'active.svg',data:Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}]})).json();
  assert.equal(preview.preview.entries.length,2);assert.equal((await(await fetch(url)).json()).items.length,0);
  const [a,b]=await Promise.all([post('/import/commit',{preview_id:preview.preview.id}),post('/import/commit',{preview_id:preview.preview.id})]);const [first,second]=[await a.json(),await b.json()];assert.deepEqual(first.receipt,second.receipt);
  const materials=(await(await fetch(url)).json()).items;assert.equal(materials.length,2);assert.ok(materials.every((m:Record<string,unknown>)=>!('body'in m)));
  const material=materials.find((m:{path:string})=>m.path==='note.md'),attachment=materials.find((m:{path:string})=>m.path==='active.svg');
  assert.equal((await(await fetch(url+'/materials/'+material.id)).json()).material.body,body);
  const download=await fetch(url+'/materials/'+attachment.id+'/download');assert.equal(download.headers.get('content-type'),'application/octet-stream');assert.match(download.headers.get('content-disposition')!,/^attachment;/);assert.equal(download.headers.get('content-security-policy'),'sandbox');assert.equal(await download.text(),'<svg onload="alert(1)"></svg>');
  assert.equal((await fetch(url+'/import/preview?path=/etc')).status,404);
  assert.equal((await f.request(path + '/domains', { method: 'POST', raw: '{invalid' })).status,400);
  assert.equal((await post('/domains',null)).status,400);assert.equal((await post('/import/preview',{kind:'markdown',name:'x',files:[{path:'../x.md',data:'eA=='}]})).status,400);
  const noModel = await post("/ai", { mode: "synthesize", material_ids: [material.id] });
  assert.equal(noModel.status, 503);
  const missing = await noModel.json();
  assert.equal(missing.code, "actions.model_required");
  assert.equal(missing.recovery, "open_model_settings");
  assert.equal(typeof missing.call_id, "string");
  for (const locale of ["zh", "en", "ja"]) {
    const words = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    // The platform's shared sentence, which Cognia passes on whole and the exit says in the page's language.
    const expected = words("common.error.model-required");
    if (locale === "zh") assert.equal(missing.error, expected);
    const headers = { "accept-language": locale };
    const workspace = await (await f.request(path, { headers })).json();
    assert.equal(workspace.ai_unavailable_reason, expected);
    const response = await f.request(path + "/ai", { method: "POST", headers, body: { mode: "query", question: "What is in the note?" } });
    assert.equal(response.status, 503);
    const refusal = await response.json();
    assert.equal(refusal.code, "actions.model_required");
    assert.equal(refusal.error, expected);
  }
  assert.equal((await(await fetch(url+'?q=Original')).json()).items.length,1);
});

test("Cognia refuses an invalid source selection in every locale without starting an answer or logging the reply", async t => {
  const logs: HostLogEntry[] = [], calls: string[] = [];
  t.after(captureHostLog(logs));
  const reply = '  選材失敗。\n{"labels":["M1"]}\n<em>保留原文  不删</em> 🟢\n';
  const question = "Which notes apply?  PRIVATE_QUESTION";
  const f = await serveHomeRuntime(t, { completeText: async (_prompt, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    calls.push(options?.structured?.name ?? "");
    return reply;
  } });
  const { project_id } = await f.project("Source check", [COGNIA_PLUGIN_ID]);
  const path = `/projects/${project_id}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  await f.web.post(path + "/materials", { title: "Source", body: "Evidence" });
  for (const locale of ["en", "zh", "ja"]) {
    const response = await f.request(path + "/ai", { method: "POST", headers: { "accept-language": locale }, body: { mode: "query", question } });
    assert.equal(response.status, 502);
    const refusal = await response.json();
    assert.equal(refusal.code, "cognia.model_invalid");
    const words = pageTextForPacks(locale, [shippedPagePack("cognia", locale)]);
    assert.equal(refusal.error, words("cognia.ai.invalid-selection"));
    assert.deepEqual(refusal.details, { json_invalid: true, text: reply });
    assert.deepEqual((await f.web.get<{ drafts: unknown[] }>(path)).drafts, []);
  }
  assert.deepEqual(calls, ["cognia_pick", "cognia_pick", "cognia_pick"]);
  const uses = homePrompts(f.home).uses(COGNIA_PLUGIN_ID + "/cognia.pick");
  assert.doesNotMatch(JSON.stringify([logs, uses]), /PRIVATE_QUESTION|保留原文/u);
});

test("Cognia is a partition plugin: no personal mark, project-scoped read-only actions that read that partition's library", async t => {
  const entry = PAGE_REGISTRATIONS.find(e => e.manifest.plugin_uuid === COGNIA_PLUGIN_ID);
  assert.equal(Object.hasOwn(entry ?? {}, "personal"), false); assert.equal(entry?.manifest.plugin_uuid, COGNIA_PLUGIN_ID); assert.ok(entry?.manifest.databases?.partition);
  assert.ok(releasePage(COGNIA_PLUGIN_ID).client);
  assert.ok(!homeStores().stores.some(store => store.path === 'cognia'), 'no Home library: each partition keeps its own');
  for (const action of [cogniaActions.search, cogniaActions.read]) { assert.equal(action.operation, 'query'); assert.equal(action.action.scope, 'project'); }
  assert.ok(!assembleMcpCatalog({ audience: 'runtime' }).entries.some(row => row.action?.provider.plugin_id === COGNIA_PLUGIN_ID), 'no Cognia tool without a grant');
  const home = await mkdtemp(join(tmpdir(), 'cognia-mcp-')), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const reference = molisWorkHostProjectReference({ databasePath: join(home, 'project.sqlite'), projectId: 'a' });
  const actions = bindActionClient(host.actionClient(reference), () => ({ actor_id: "mcp-test", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-test" }, permissions: COGNIA_ACTION_PERMISSIONS }));
  const workspace = await actions.invoke(cogniaActions.workspace, {});
  assert.equal(workspace.ai_available, false);
  assert.equal(workspace.ai_unavailable_reason, "actions.model_required");
  const catalog = await actions.discover();
  for (const action of [cogniaActions.synthesize, cogniaActions.query]) {
    const access = catalog.find(view => view.capability_id === action.capability_id)?.availability;
    assert.ok(access && !access.available);
    assert.equal(access.code, "actions.model_required");
    assert.equal(access.reason, access.code);
  }
  const { material } = await actions.invoke(cogniaActions.createMaterial, { title: 'Reference', body: 'Exact body' });
  const found = await actions.invoke(cogniaActions.search, { query: 'Exact' }); assert.equal(found.items[0]!.id, material.id);
  assert.equal((await actions.invoke(cogniaActions.read, { id: material.id, revision: 1 })).material.body, 'Exact body');
  await assert.rejects(actions.invoke(cogniaActions.read, { id: '/etc/passwd' }),
    { code: "cognia.not_found", text_key: "cognia.error.material-not-found" });
});

test("Cognia action tools run in the project the MCP connection is bound to and disappear when the grant is revoked", async t => {
  const { MolisWorkServer } = await import("../apps/desktop/launchers/mcp/server.js");
  const home = await mkdtemp(join(tmpdir(), "cognia-mcp-actions-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  // W2-10: one served Host owns this Home; MCP uses that Host's production action gateway and persisted grants.
  const served = await serveTestHost(t, { home, host }), project = await served.createProject("Knowledge", [builtinPluginUuid("cognia")]);
  const owner = bindActionClient(host.actionClient(project.reference), () => ({ actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: COGNIA_ACTION_PERMISSIONS }));
  changeMcpClientCredential(home, "runtime:codex", "connect");
  const server = new MolisWorkServer("runtime", { databasePath: project.database_path, projectId: project.project_id, webBaseUrl: served.origin }, { homeDirectory: home, runtimeContext: { runtime_id: "codex", stable_work_context_id: "cognia-mcp-test", host_declares_stable: true }, webBaseUrl: served.origin }, host, served.origin);
  const name = molisWorkActionToolName(cogniaActions.search), readName = molisWorkActionToolName(cogniaActions.read);
  const list = async () => (await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) as any).result.tools.map((tool: { name: string }) => tool.name);
  const call = async (tool: string, args: object) => (await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } }) as any).result;
  try {
    assert.ok(!(await list()).includes(name));
    const { material } = await owner.invoke(cogniaActions.createMaterial, { title: "Shared", body: "Actual Home evidence" });
    await served.grant("runtime:codex", project.project_id, [cogniaActions.search, cogniaActions.read]);
    assert.ok((await list()).includes(name));
    const searched = await call(name, { query: "Actual Home" }); assert.equal(searched.isError, false, JSON.stringify(searched));
    assert.equal(JSON.parse(searched.content[0].text).items[0].id, material.id);
    const read = await call(readName, { id: material.id, revision: 1 }); assert.equal(read.isError, false, JSON.stringify(read));
    assert.equal(JSON.parse(read.content[0].text).material.body, "Actual Home evidence");
    await served.revoke("runtime:codex", project.project_id, [cogniaActions.search]);
    assert.ok(!(await list()).includes(name));
    const denied = await call(name, { query: "Actual Home" }); assert.equal(denied.isError, true); assert.doesNotMatch(denied.content[0].text, /Actual Home evidence/);
  } finally { await server.close(); await served.close(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

const cogniaLibraryRoot = "/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library";

// Since batch 108 each partition keeps its own Cognia library (specs/unified-partition-plugins §4.2): what one project imports, another does not reach.
test("RAC-37 RAC-40 RAC-41: a 32 MB batch previews, cancels and commits through one partition's library; another project does not reach it", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), one = await f.project("Knowledge one", [builtinPluginUuid("cognia")]), two = await f.project("Knowledge two", [builtinPluginUuid("cognia")]);
  const first = `/projects/${one.project_id}${cogniaLibraryRoot}`, second = `/projects/${two.project_id}${cogniaLibraryRoot}`;
  const post = (path: string, body: object) => f.request(path, { method: "POST", body });
  const binary = Buffer.alloc(8_000_000, 71);
  const input = { kind: "markdown", name: "32 MB", files: [0, 1, 2, 3].map(index => ({ path: `attachment-${index}.pdf`, data: binary.toString("base64") })) };
  const previewResponse = await post(first + "/import/preview", input);
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const cancelled = (await previewResponse.json()).preview;
  assert.equal(cancelled.entries.length, 4); assert.ok(cancelled.entries.every((entry: { status: string }) => entry.status === "new"));
  assert.equal((await post(second + "/import/cancel", { preview_id: cancelled.id })).status, 200, "cancelling what another project's library does not have changes nothing");
  assert.equal((await post(first + "/import/cancel", { preview_id: cancelled.id })).status, 200);
  assert.equal((await post(first + "/import/commit", { preview_id: cancelled.id })).status, 404);
  assert.deepEqual((await (await f.request(first)).json()).items, []);
  const preview = (await (await post(first + "/import/preview", input)).json()).preview;
  assert.equal((await post(second + "/import/commit", { preview_id: preview.id })).status, 404);
  const response = await post(first + "/import/commit", { preview_id: preview.id });
  assert.equal(response.status, 200, await response.clone().text()); const receipt = await response.json(); assert.equal(receipt.receipt.added, 4);
  // Said again it changes nothing, so there is nothing of it to take back.
  assert.deepEqual(await (await post(first + "/import/commit", { preview_id: preview.id })).json(), { receipt: receipt.receipt });
  const view = await (await f.request(first)).json();
  assert.equal(view.items.length, 4); assert.deepEqual((await (await f.request(second)).json()).items, []);
  const downloaded = await f.request(first + `/materials/${view.items[0].id}/download`);
  assert.equal(downloaded.status, 200); assert.equal(downloaded.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), binary);
  const reopened = openCogniaStore(f.home, one.project_id), other = openCogniaStore(f.home, two.project_id);
  try { assert.equal(reopened.materials().length, 4); assert.deepEqual(reopened.commit(preview.id), receipt.receipt); assert.equal(other.materials().length, 0); }
  finally { reopened.close(); other.close(); }
});

const lateDraftRefusal = { stop: { code: "extension_host.plugin_stopped" }, revoke: { code: "extension_host.plugin_stopped" }, restart: { code: "extension_host.plugin_stopped" },
  "caller-revoke": { message: "caller revoked" }, cancel: { name: "AbortError" }, "delete-domain": { code: "cognia.not_found" } } as const;
for (const mode of ["stop", "revoke", "restart", "caller-revoke", "cancel", "delete-domain"] as const) {
  test(`RAC-42: Cognia ${mode} refuses the late draft; recovery and reopened library retain fixed evidence`, { timeout: 60_000 }, async t => {
    const entered = deferred(), release = deferred(); let calls = 0, allowed = true;
    const f = await serveHomeRuntime(t, { completeText: async (_prompt, options) => {
      // Decision 70 (4bdb1e631a, D-30): Cognia imposes no hardcoded 180s wall-clock cap; signal ends the wait ("until-cancelled").
      assert.equal(options?.timeoutMs, "until-cancelled");
      if (++calls === 1) { entered.resolve(); await release.promise; }
      return JSON.stringify({ title: "Knowledge", body: "Fixed evidence [S1]", cited: ["S1"] });
    } });
    const space = await f.personal([builtinPluginUuid("cognia")]);
    assert.equal((await f.request(`/projects/${space.project_id}${cogniaLibraryRoot}`)).status, 200, "the personal space's Cognia is running");
    const caller = person(COGNIA_ACTION_PERMISSIONS, space.project_id), client = f.host.actionClient(space.reference), bound = bindActionClient(client, () => caller);
    const { domain } = await bound.invoke(cogniaActions.createDomain, { name: "Sources" });
    const { material } = await bound.invoke(cogniaActions.createMaterial, { title: "Source", body: "Fixed evidence", domain_id: domain.id });
    const abort = new AbortController();
    const pending = client.invoke({ ...caller, signal: abort.signal, assert_authority_current: () => { if (!allowed) throw new Error("caller revoked"); } }, cogniaActions.synthesize, { material_ids: [material.id] });
    const refused = assert.rejects(pending, lateDraftRefusal[mode]);
    try {
      await entered.promise;
      const { platform, install: installation } = await partitionInstallation(f.host, space, COGNIA_PLUGIN_ID);
      if (mode === "stop") await platform.runtime.stop(installation.install_id);
      else if (mode === "revoke") platform.supervisor.revoke(COGNIA_PLUGIN_ID);
      else if (mode === "restart") assert.equal((await platform.supervisor.restart(COGNIA_PLUGIN_ID)).status, "running");
      else if (mode === "caller-revoke") allowed = false;
      else if (mode === "cancel") abort.abort();
      else await bound.invoke(cogniaActions.deleteDomain, { id: domain.id });
      release.resolve(); await refused;
      const reopened = openCogniaStore(f.home, space.project_id);
      try { assert.deepEqual(reopened.drafts(), []); assert.equal(reopened.read(material.id, 1).body, "Fixed evidence"); }
      finally { reopened.close(); }
      if (mode === "stop") assert.equal((await platform.supervisor.restart(COGNIA_PLUGIN_ID)).status, "running");
      if (mode === "revoke") assert.equal((await platform.supervisor.enable(COGNIA_PLUGIN_ID)).status, "running");
      allowed = true;
      const { draft } = await bound.invoke(cogniaActions.synthesize, { material_ids: [material.id] });
      assert.equal(draft.references[0]!.body, "Fixed evidence");
      assert.equal((await bound.invoke(cogniaActions.workspace, {})).items.length, 1, "generation leaves a draft until explicit adoption");
      const { undo_id, ...saved } = await bound.invoke(cogniaActions.saveDraft, { id: draft.id }) as { undo_id?: string };
      assert.ok(undo_id);
      assert.deepEqual(await bound.invoke(cogniaActions.saveDraft, { id: draft.id }), saved);
      assert.equal((await bound.invoke(cogniaActions.workspace, {})).items.length, 2);
    } finally { release.resolve(); await refused; }
  });
}

test("RAC-42: closing a Cognia HTTP generation cancels its model request and keeps the draft library unchanged", { timeout: 60_000 }, async t => {
  const entered = deferred(), release = deferred(), cancelled = deferred(); let calls = 0;
  const f = await serveHomeRuntime(t, { completeText: async (_prompt, options) => {
    if (++calls === 1) {
      assert.ok(options?.signal); options.signal.addEventListener("abort", cancelled.resolve, { once: true });
      entered.resolve(); await release.promise;
    }
    return JSON.stringify({ title: "Recovered", body: "The source remains [S1]", cited: ["S1"] });
  } });
  const space = await f.personal([builtinPluginUuid("cognia")]), path = `/projects/${space.project_id}${cogniaLibraryRoot}`;
  assert.equal((await f.request(path)).status, 200, "the personal space's Cognia is running");
  const caller = person(COGNIA_ACTION_PERMISSIONS, space.project_id), bound = bindActionClient(f.host.actionClient(space.reference), () => caller);
  const { material } = await bound.invoke(cogniaActions.createMaterial, { title: "Source", body: "Original source" });
  const abort = new AbortController();
  const pending = f.request(path + "/ai", { method: "POST", body: { mode: "synthesize", material_ids: [material.id] }, signal: abort.signal });
  const refused = assert.rejects(pending, { name: "AbortError" });
  try {
    await entered.promise; abort.abort(); await refused; await cancelled.promise;
    release.resolve();
    const recovered = await bound.invoke(cogniaActions.synthesize, { material_ids: [material.id] });
    const reopened = openCogniaStore(f.home, space.project_id);
    try { assert.deepEqual(reopened.drafts().map(row => row.id), [recovered.draft.id]); assert.equal(reopened.materials().length, 1); }
    finally { reopened.close(); }
  } finally { release.resolve(); abort.abort(); await refused; }
});
