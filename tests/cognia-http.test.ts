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
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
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

test("Cognia import preview uses the chosen project's domain and source through the page route", async t => {
  const f = await serveHomeRuntime(t);
  for (const name of ["Project A", "Project B"]) {
    const { project_id } = await f.project(name, [COGNIA_PLUGIN_ID]);
    const path = "/projects/" + project_id + "/api/plugins/" + COGNIA_PLUGIN_ID + "/library";
    const { domain } = await f.web.post<{ domain: { id: string } }>(path + "/domains", { name });
    const input = { name: "Same folder", kind: "llm-wiki", domain_id: domain.id,
      files: [{ path: "index.md", data: Buffer.from(name).toString("base64") }] };
    const { preview } = await f.web.post<{ preview: { id: string; destination: object; entries: { role: string }[] } }>(path + "/import/preview", input);
    assert.deepEqual(preview.destination, { existing_source: false, domain_name: name });
    assert.equal(preview.entries[0]?.role, "index");
    await f.web.post(path + "/import/commit", { preview_id: preview.id });
    const { items } = await f.web.get<{ items: { domain_id: string }[] }>(path);
    assert.deepEqual(items.map(item => item.domain_id), [domain.id]);
  }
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
