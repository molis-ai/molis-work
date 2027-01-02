import { settingsFrameInitial } from "./fixtures/plugin-settings-frame.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { renderCodingSettings } from "../plugins/native/coding/dist/browser/settings/document.js";
import { loadCodingClient } from "./coding-page.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { randomUUID } from "node:crypto";
import { SKILL_EXCERPT_CHARS } from "@molis-ai/molis-work-contracts/services/skills";
import { mkdtemp, rm, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { addProjectFolder, directoriesWebOf } from "./fixtures/project-directories-http.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

test("Coding formal routes preserve drafts and isolate projects across server restart", async t => {
  // BL305-BUSY-03: keep the existing archived 409, unknown-object 404 and unauthorized 403 HTTP paths.
  const root = await mkdtemp(path.join(tmpdir(), "coding-product-http-"));
  const token = "coding-product-control-token-0123456789abcdef";
  let server: ReturnType<typeof createMolisWorkWebServer>;
  let origin = "";
  async function start() {
    server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    origin = `http://127.0.0.1:${address.port}`;
  }
  async function request(url: string, method = "GET", body?: unknown, authorized = true, extraHeaders: Record<string, string> = {}) {
    const response = await fetch(origin + url, { method, headers: { origin, "content-type": "application/json",
      "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? {"x-molis-work-control-token":token} : {}), ...extraHeaders },
      ...(body === undefined ? {} : {body:JSON.stringify(body)}) });
    return {status:response.status, body:await response.json()};
  }
  const close = () => new Promise<void>(resolve => server.close(() => resolve()));
  try {
    loadCodingClient();
    await start();
    const projects = [];
    for (const name of ["A","B"]) {
      const created = await request('/api/settings/projects','POST',{display_name:name,user_confirmed:true});
      assert.equal(created.status,201);
      projects.push(created.body.project.project_id);
    }
    // Shelf is personal and always available; it is not a per-project opt-in. What it saves into a project is project knowledge.
    const shelfItem = await request('/api/platform/shelf/items', 'POST', { filename: 'port.md', bytes_base64: Buffer.from('固定端口材料').toString('base64') });
    assert.equal(shelfItem.status, 200);
    // RAC-1044 (PG-077 D1): platform imports work without project membership; the same write still requires the person's token.
    assert.equal((await request(`/api/settings/projects/${projects[1]}/plugins`, 'DELETE', { plugin_id: 'artifacts', expected_revision: await projectPluginRevisionAt(origin, projects[1]) })).status, 400);
    const elsewhere = `/projects/${projects[1]}/api/platform/shelf/items/${shelfItem.body.item.item_id}/project-material`;
    const elsewherePreview = await request(elsewhere);
    assert.equal(elsewherePreview.status, 200);
    const elsewhereInput = { expected_fingerprint: elsewherePreview.body.fingerprint };
    const refused = await request(elsewhere, 'POST', elsewhereInput, false);
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    const elsewhereMaterial = await request(elsewhere, 'POST', elsewhereInput);
    assert.equal(elsewhereMaterial.status, 200, JSON.stringify(elsewhereMaterial.body));
    assert.equal(elsewhereMaterial.body.version, 1);
    assert.ok(isUuid(elsewhereMaterial.body.reference.version_uuid));
    assert.equal((await request(`/api/settings/projects/${projects[0]}/plugins`, 'POST', { plugin_id: 'artifacts', expected_revision: await projectPluginRevisionAt(origin, projects[0]) })).status, 400);
    const projectMaterial = `/projects/${projects[0]}/api/platform/shelf/items/${shelfItem.body.item.item_id}/project-material`;
    const materialPreview = await request(projectMaterial);
    assert.equal(materialPreview.status, 200);
    const fixedMaterial = await request(projectMaterial, 'POST', { expected_fingerprint: materialPreview.body.fingerprint });
    assert.equal(fixedMaterial.status, 200, JSON.stringify(fixedMaterial.body));
    assert.equal(fixedMaterial.body.version, 1);
    assert.ok(isUuid(fixedMaterial.body.reference.version_uuid));
    assert.notEqual(fixedMaterial.body.reference.version_uuid, elsewhereMaterial.body.reference.version_uuid);
    assert.deepEqual((await request(projectMaterial, 'POST', { expected_fingerprint: materialPreview.body.fingerprint })).body.reference, fixedMaterial.body.reference, "the same text saved again keeps its version");
    assert.equal((await request(`/projects/${projects[0]}/api/platform/shelf/material-output`)).status, 404, "there is no material output to choose any more");
    const plugin = (project: string) => `/projects/${project}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8`;
    // W3-02-C: not enabled in this project is 403 actions.plugin_disabled (it was 404 plugin_not_enabled).
    const notEnabled = await request(plugin(projects[0])+'/state'); assert.equal(notEnabled.status,403); assert.equal(notEnabled.body.code,'actions.plugin_disabled');
    for(const project of projects) assert.equal((await request(`/api/settings/projects/${project}/plugins`,'POST',{plugin_id:builtinPluginUuid('coding'), expected_revision: await projectPluginRevisionAt(origin, project) })).status,200);
    const a=plugin(projects[0]),b=plugin(projects[1]);
    assert.equal((await request(a+'/sessions','POST',{title:'denied'},false)).status,403);
    const created=await request(a+'/sessions','POST',{title:'待检查的任务'});
    assert.equal(created.status,200);
    const session=created.body.session.session_id;
    assert.equal(created.body.session.state,'idle');
    // A refusal about an archived session answers by its kind (BL-305): the code says 409, the route does not choose a status.
    const archived=await request(a+'/sessions','POST',{title:'归档后拒绝编辑'});
    const archivedId=archived.body.session.session_id;
    assert.equal((await request(a+'/sessions/'+archivedId,'PATCH',{archive:true})).status,200);
    const archivedEdit=await request(a+'/sessions/'+archivedId,'PATCH',{draft:'x'});
    assert.equal(archivedEdit.status,409);assert.equal(archivedEdit.body.code,'coding.archived_edit');
    // What Shelf saved is a piece of the project's knowledge, found like any other (specs/project-knowledge §9).
    const found = await request(`/projects/${projects[0]}/api/knowledge/search?q=${encodeURIComponent('固定端口材料')}`);
    assert.ok(found.body.cards?.some((card: { subject: { kind: string; id: string } }) => card.subject.kind === 'artifact' && card.subject.id === artifactSubjectId(fixedMaterial.body.reference)), JSON.stringify(found.body));
    const draft='保留需求、证据与未解决问题\n不要假装已经执行。';
    const configuration={intent:'execute',provider_id:'saved-provider',model_id:'saved-model',workspace_id:'saved-workspace'};
    const question_drafts={ '["run-1","question-1",1]': { answers: [{question:1,indexes:[2],other:'保留原输入'}] } };
    // Coding's own Skills are offered as exact references to this installation (specs/archive/capability-pack §2.2, 9-4).
    const ownSkill=(await request(a+'/state')).body.skills.find((item:{ref:{skill_id:string}})=>item.ref.skill_id==='coding-review-change').ref;
    assert.equal((await request(a+'/sessions/'+session,'PATCH',{draft,question_drafts,expected_input_revision:0,configuration,mcp_sources:[{server:'docs-service',configuration_version:3}],skills:[ownSkill]})).status,200);
    // D6 / S-117: local draft saves without expected_input_revision or with a stale revision succeed LWW and return previous_inputs for undo.
    const overwritten = await request(a+'/sessions/'+session,'PATCH',{expected_input_revision:0,draft:'later tab input'});
    assert.equal(overwritten.status,200); assert.equal(overwritten.body.input_revision,2);
    assert.deepEqual(overwritten.body.previous_inputs,{draft,question_drafts,revision:1});
    const restored = await request(a+'/sessions/'+session,'PATCH',{draft:overwritten.body.previous_inputs.draft,question_drafts:overwritten.body.previous_inputs.question_drafts});
    assert.equal(restored.status,200); assert.equal(restored.body.input_revision,3);
    const unchanged=await request(a+'/sessions/'+session);
    assert.equal(unchanged.body.draft,draft);assert.equal(unchanged.body.session.title,'待检查的任务');assert.deepEqual(unchanged.body.configuration,configuration);
    const noOp=await request(a+'/sessions/'+session,'PATCH',{draft,question_drafts,expected_input_revision:3});
    assert.equal(noOp.status,200);assert.equal(noOp.body.input_revision,3,'unchanged saves do not create synchronization edits');
    assert.equal((await request(b+'/sessions/'+session)).status,404);
    assert.equal((await request(b+'/sessions/'+session+'/recovery')).status,404);
    assert.equal((await request(b+'/sessions/'+session+'/runs/other/recover','POST',{expected_version:1})).status,404);
    assert.equal((await request(a+'/sessions/'+session+'/runs/other/recover','POST',{expected_version:1},false)).status,403);
    for (const suffix of ['/changeset', '/changeset/output']) {
      assert.equal((await request(a+'/sessions/'+session+'/runs/other'+suffix,'POST',{},false)).status,403);
      assert.equal((await request(b+'/sessions/'+session+'/runs/other'+suffix,'POST',{})).status,404);
    }
    assert.equal((await request(a+'/sessions/'+session+'/recovery')).status,400);

    assert.equal((await request(b+'/sessions/'+session,'PATCH',{draft:'wrong project'})).status,404);
    assert.equal((await request(b+'/sessions/'+session,'PATCH',{question_drafts:{wrong:'project'}})).status,404);
    assert.equal((await request(a+'/sessions/'+session,'PATCH',{question_drafts:[],expected_input_revision:1})).status,400);
    assert.equal((await request(a+'/sessions/'+session+'/runs','POST',{task:'read',intent:'discuss',workspace_id:'invented'})).status,400);
    assert.equal((await request(a+'/sessions/'+session)).body.session.runtime_session_id,null);
    // A new project has no folder of the person's yet: only its default location, the default working directory (SSC-17).
    const state=await request(a+'/state');assert.equal(state.status,200);assert.deepEqual(state.body.workspaces.map((item:{default:boolean})=>item.default),[true]);
    const settingsResponse = await fetch(origin + `/settings/${builtinPluginUuid("coding")}?project=` + projects[0]);
    assert.equal(settingsResponse.status, 200);
    const settingsPage = await settingsResponse.text();
    assert.match(settingsPage, /data-plugin-slot="workbench\.settings"/, 'plugin settings render inside an opaque srcdoc settings slot');
    const initial = settingsFrameInitial(settingsPage);
    assert.doesNotMatch(settingsPage, /<form[^>]*data-mcp-config/);
    const settingsHtml = runWithLocale("zh", () => runWithRegisteredText(pluginPackageText(codingManifest)!, () => renderCodingSettings(initial)));
    assert.match(settingsHtml, /data-coding-settings/);
    for (const runtime of state.body.runtimes) assert.ok(settingsHtml.includes(runtime.display_name));
    assert.ok(settingsHtml.includes('/projects/' + projects[0] + '/'));
    const modelSettingsHtml = await (await fetch(origin + '/settings/models?project=' + projects[0])).text();
    assert.ok(modelSettingsHtml.includes(`/settings/${builtinPluginUuid("coding")}`));
    const workspace = path.join(root,'input-folder');await mkdir(workspace,{recursive:true});
    // An input folder, added in the project's settings as the person does, is one Coding offers.
    const bound=await addProjectFolder(directoriesWebOf(request),projects[0],workspace);
    const workspaceId=bound.workspace_id;
    assert.ok((await request(a+'/state')).body.workspaces.some((item:{workspace_id:string})=>item.workspace_id===workspaceId),'Coding offers the added input');
    const mcpInput={expected_version:0,label:'HTTP fixture',transport:'http',endpoint:'http://127.0.0.1:1/mcp',enabled:true,connect_timeout_ms:1000, idle_timeout_ms:1000,auth:{kind:'none'}};
    assert.equal((await request(a+'/mcp','POST',mcpInput,false)).status,403);
    assert.equal((await request(a+'/mcp','POST',{...mcpInput,transport:'stdio',workspace_id:'other-project',executable:process.execPath,argv:[]})).status,400);
    const mcp=await request(a+'/mcp','POST',mcpInput);assert.equal(mcp.status,200,JSON.stringify(mcp.body));
    const mcpId=(await request(a+'/state')).body.mcp[0].id;
    assert.equal((await request(b+'/mcp/'+mcpId+'/control','POST',{action:'connect'})).status,400);
    assert.deepEqual((await request(b+'/state')).body.mcp,[]);
    await close();await start();
    const restoredMcp=(await request(a+"/state")).body.mcp[0];assert.equal(restoredMcp.id,mcpId);assert.equal(restoredMcp.health,"disconnected");assert.equal(restoredMcp.endpoint,mcpInput.endpoint);
    const reopened=await request(a+'/sessions/'+session);
    assert.equal(reopened.status,200);assert.equal(reopened.body.draft,draft);assert.deepEqual(reopened.body.runs,[]);
    assert.deepEqual(reopened.body.question_drafts,question_drafts);
    assert.equal(reopened.body.input_revision,3);
    assert.deepEqual(reopened.body.configuration,configuration);
    assert.deepEqual(reopened.body.mcp_sources,[{server:"docs-service",configuration_version:3}]);
    assert.equal((await request(a+'/sessions/'+session,'PATCH',{configuration:{...configuration,intent:'invented'}})).status,400);
    const second=await request(a+'/sessions','POST',{title:'独立配置'});
    assert.equal((await request(a+'/sessions/'+second.body.session.session_id)).body.configuration,null);
    // A way of working there is none of any more reads as nothing chosen: the session opens, and the person picks again.
    await codingSessions(root,projects[0]!).saveConfiguration(noEffect,second.body.session.session_id,JSON.stringify({...configuration,intent:'collaborate'}));
    assert.equal((await request(a+'/sessions/'+second.body.session.session_id)).body.configuration,null);
    assert.deepEqual(reopened.body.skills,[ownSkill]);
    // The old shape is no reference, and the old routes are gone with the Runtime library (SKC-11).
    assert.equal((await request(a+'/sessions/'+session,'PATCH',{skills:[{skill_id:'bad',version:0}]})).status,400);
    const skills=(await request(a+'/state')).body.skills;
    const owned = skills.filter((item: {ref: {install_id: string}}) => item.ref.install_id === ownSkill.install_id);
    assert.deepEqual(owned.map((item:{ref:{skill_id:string}})=>item.ref.skill_id),
      ['coding-review-change','coding-diagnose-fix','coding-implement-change','coding-check-page','coding-git-delivery','background-commands','commit-messages'],
      "Coding's Skills are in use once it is installed");
    for (const { ref, excerpt } of owned) {
      const method = await readFile(new URL(`../plugins/native/coding/methods/${ref.skill_id}.md`, import.meta.url), "utf8");
      assert.equal(excerpt, [...method.trim()].slice(0, SKILL_EXCERPT_CHARS).join(""), ref.skill_id);
    }
    assert.equal((await request(a+'/methods/coding-review-change/1')).status,404);
    assert.equal((await request(a+'/methods/coding-review-change/2')).status,404);
    assert.equal("version" in ownSkill, false);
    assert.equal((await request(a+'/sessions/'+session,'PATCH',{title:'继续检查'})).status,200);
    assert.equal((await request(a+'/state')).body.sessions.find((item:any)=>item.session_id===session).title,'继续检查');

    // specs/visual-ui-experience VUX-40 (user decision 2026-10-20): what a plugin's route sends back follows the page's language.
    // The Host resolves the language from the request (the page's language cookie, else Accept-Language) and puts it on the
    // call. The Host reads the keys Coding names in that language. A language named in the body is
    // not the page's and changes nothing.
    await t.test("VUX-40: a Coding route answers in the language of the page that called it", async () => {
      // 113 asset ⑦: making a project is the person's own act in the app; it needs a name and no extra confirmation.
      assert.equal((await request("/api/settings/projects", "POST", { display_name: "  " })).status, 400);
      const localeSession = await request(a + "/sessions", "POST", { title: "Locale" });
      assert.equal(localeSession.status, 200, JSON.stringify(localeSession.body));
      const localeSessionId = (localeSession.body.session as { session_id: string }).session_id;
      const budget = (language: Record<string, string>, extra: Record<string, unknown> = {}) =>
        request(`${a}/sessions/${localeSessionId}`, "PATCH", { budget: { tokens: 0 }, ...extra }, true, language);

      assert.equal((await budget({}, { budget: { tokens: 5 } })).status, 200);
      const english = await budget({ cookie: "molis_work_locale=en" });
      assert.equal(english.status, 400, JSON.stringify(english.body));
      const refusal = (body: Record<string, unknown>, locale: "en" | "zh" | "ja", key: string, args?: Record<string, string>) => {
        assert.deepEqual([body.code, body.text_key, body.text_args], ["coding.invalid", key, args]);
        assert.equal(body.error, pageText(locale, "coding")(key, args));
      };
      refusal(english.body, "en", "coding.server.budget-range");
      refusal((await budget({ "accept-language": "en-US,en;q=0.9" })).body, "en", "coding.server.budget-range");
      refusal((await budget({ cookie: "molis_work_locale=zh", "accept-language": "en" })).body, "zh", "coding.server.budget-range");
      refusal((await budget({ cookie: "molis_work_locale=zh" }, { locale: "en" })).body, "zh", "coding.server.budget-range");
      assert.equal(english.body.code, (await budget({})).body.code, "the code is the same in every language");

      // A field's name is worded in the same language as the sentence that names it, and so is every route's check.
      const en = { cookie: "molis_work_locale=en" };
      const rename = (language: Record<string, string>, title = " ") => request(`${a}/sessions/${localeSessionId}`, "PATCH", { title }, true, language);
      for (const locale of ["en", "zh", "ja"] as const) {
        const result = await rename({ cookie: `molis_work_locale=${locale}` });
        refusal(result.body, locale, "coding.server.field-empty", { label: pageText(locale, "coding")("coding.field.session-title") });
      }
      const title = "会话🟢".repeat(100) + "末尾";
      const renamed = await rename(en, title);
      assert.equal(renamed.status, 200);
      assert.equal((renamed.body.session as { title: string }).title, title);
    });
  } finally {
    if(server!?.listening) await close();
    await rm(root,{recursive:true,force:true});
  }
});
