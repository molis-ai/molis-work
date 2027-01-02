import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { InvalidateTarget, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SyncEvent } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionAvailability, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { buildPptx, createPptActionHandlers, createPptContentHandlers, pptActions as actions, pptContentActions, pptManifest, PPT_ACTION_PERMISSIONS, PPT_DATABASE, pptxFilename, PptStore, slidesFromMarkdown, PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ensureStorageSpace, openAssetBlobStore, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { type AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { PPT_SUBJECT_KIND, slideContent, type PptRecord } from "@molis-ai/molis-work-plugin-ppt/contract";
import { openPptStore, openPartitionLibraryDatabase, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { openPptStore as openPptSyncStore } from "./fixtures/plugin-sync-stores.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { pagesActions, PAGES_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-pages";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openTestHome } from "./fixtures/test-home.js";
import { recordingTextModel, truncatedReply, wireText } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText, pluginPagesFor, type MolisWorkProjectRuntime } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";

/** The page's shared failure view, as the tests need it: it writes the failure's own words, as `show` does without an ID. */
const FAILURE_VIEW = { show(target: { textContent: string | null }, error: unknown, fallback?: string) { target.textContent = (error as Error)?.message || fallback || ""; } };
type PptActionOutput<K extends keyof typeof actions> = (typeof actions)[K] extends { readonly __types__?: { output: infer O } } ? O : never;

async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: {
    completeText: completeText && (async (data, options) => options?.structured?.name === "knowledge_card" ? organizedCard : completeText(data, options)),
  } });
  const { reference: ref } = await createProject("PPT actions", ["ppt", "pages"].map(builtinPluginUuid));
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  const invoke = <K extends keyof typeof actions>(key: K, args: object = {}): Promise<PptActionOutput<K>> => bound.invoke(actions[key] as never, args as never);
  return { home, host, ref, caller, client, bound, invoke };
}
async function isolatedPpt(t: test.TestContext) {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "ppt-actions-isolated-"));
  const projectId = "ppt-isolated";
  const store = openPptStore(home, projectId);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PptStore>(run => run(store));
  const modelUnavailable: ActionAvailability = { available: false, code: "actions.model_required", reason: "请先配置文字模型", text_key: "common.error.model-required" };
  const handlers = new Map([
    ...createPptActionHandlers({ ...stores, modelAvailability: () => modelUnavailable }),
    ...createPptContentHandlers(stores),
  ].map(handler => [handler.capability_id, handler]));
  const caller: ActionCallContext = { actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS };
  const provider = { provider_id: PPT_PLUGIN_ID, plugin_id: PPT_PLUGIN_ID, title: pptManifest.name, kind: "plugin" as const, project_id: projectId };
  const text = pluginPackageText(pptManifest)!;
  const harness = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id: PPT_PLUGIN_ID,
      actions: pptManifest.actions!.map(definition => ({
        ...definition,
        provider,
        availability: definition.capability_id === actions.outlineAi.capability_id ? modelUnavailable : { available: true as const },
      })),
      invoke: (ref, input, who) => {
        const handler = handlers.get(ref.capability_id);
        if (!handler) throw new Error(`Missing PPT handler: ${ref.capability_id}`);
        return runWithLocale("zh", () => runWithRegisteredText(text, () => handler.handle({ ...who, beforeEffect: async () => {} }, input)));
      },
    }],
  });
  const invoke = <K extends keyof typeof actions>(key: K, args: object = {}): Promise<PptActionOutput<K>> => harness.boundActions.invoke(actions[key] as never, args as never);
  return { home, ref: { project_id: projectId }, caller, client: harness.actions, bound: harness.boundActions, invoke };
}
const slides = [{ id: "opening", title: "开场", bullets: ["一季度结果", "下一步"], notes: "讲者备注\n保留第二行", order: 1 },
  { id: "next", title: "后续计划", bullets: ["试用"], notes: "", order: 2 }];

test("PowerPoint marks slide and speaker-note text with the selected UI language", async t => {
  const f = await isolatedPpt(t);
  const created = await f.bound.invoke(actions.create, { title: "発表" });
  const { presentation } = await f.bound.invoke(actions.update, { id: created.presentation.id, slides });
  const { unzipSync } = createRequire(new URL("../plugins/native/ppt/package.json", import.meta.url))("fflate");
  installHostUiText();
  // These slides have no picture; one that has carries its bytes in the file's input.
  const deck = { ...presentation, slides: presentation.slides.map(({ image: _image, ...slide }) => slide) };
  const files = unzipSync(runWithLocale("ja", () => buildPptx(deck)));
  for (const path of ["ppt/slides/slide1.xml", "ppt/notesSlides/notesSlide1.xml"]) {
    const xml = new TextDecoder().decode(files[path]);
    const languages = [...xml.matchAll(/\b(?:lang|altLang)="([^"]+)"/gu)].map(match => new Intl.Locale(match[1]!).language);
    assert.ok(languages.length > 0, path);
    assert.deepEqual([...new Set(languages)], ["ja"], path);
  }
});

test("PPT actions share records, typed slides, colors and export", async t => {
  const f = await fixture(t);
  const { invoke } = f;
  const catalog = await f.bound.discover();
  for (const action of Object.values(actions)) assert.ok(catalog.some(item => item.capability_id === action.capability_id));
  let { presentation } = await invoke("create", { title: "季度演示" }); const id = presentation.id;
  assert.equal((await invoke("list")).items[0].id,id);
  assert.equal(presentation.slides.length,1);
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "b" }, actions.list, {}), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["ppt:read"] }, actions.create, {}), { code: "actions.forbidden" });
  // A project named in the input is dropped before the handler: the presentation is made in the caller's own project, which b cannot read.
  const claimed = (await f.bound.invoke(actions.create, { project_id: "b" } as never)).presentation;
  assert.equal((await invoke("get", { id: claimed.id })).presentation.id, claimed.id);
  await f.bound.invoke(actions.delete, { id: claimed.id, discard_version: claimed.version });
  await assert.rejects(f.bound.invoke(actions.get, { id: claimed.id }), { code: "ppt.not_found" });
  const createdVersion = presentation.version;
  presentation = (await invoke("update", { id, slides, color_primary: "#B34D32", color_background: "#FCFCFB", color_text: "#292A2E" })).presentation;
  await assert.rejects(f.bound.invoke(actions.delete, { id, discard_version: createdVersion }), { code: "ppt.conflict" });
  assert.equal((await f.bound.invoke(actions.get, { id })).presentation.version, presentation.version);
  assert.deepEqual(presentation.slides.map(slideContent),slides); assert.equal(presentation.color_primary,"#b34d32");
  const originalVersion=presentation.version;
  for (const [patch,code] of [[{color_primary:"red"},"actions.input_invalid"],[{slides:[]},"actions.input_invalid"],[{slides:[{id:"same"},{id:"same"}]},"ppt.invalid"],[{slides:[{bullets:[3]}]},"actions.input_invalid"]] as const) {
    await assert.rejects(f.bound.invoke(actions.update,{id,...patch} as never),{code});
    assert.equal((await invoke("get",{id})).presentation.version,originalVersion);
  }
  // The export holds the slides without the store's stamps.
  const exported=await f.bound.invoke(actions.export,{id});
  assert.equal(exported.filename,'季度演示.json');assert.equal(exported.mime_type,'application/json');assert.deepEqual(JSON.parse(exported.content),{...presentation,slides});
  const published=await invoke("artifactPin",{subject_id:id});
  const stored = JSON.parse(new TextDecoder().decode(openAssetBlobStore(f.home).bytesSync(published.artifact.version_uuid)));
  assert.deepEqual(stored, { title: "季度演示", description: "", color_primary: "#b34d32", color_background: "#fcfcfb", color_text: "#292a2e",
    slides: slides.map(({ title, bullets, notes }) => ({ title, bullets, notes })) });
  assert.deepEqual((await invoke("get", { id })).presentation, presentation);
  assert.equal((await invoke("get", { id })).fixed_ordinal, 1);
  assert.equal((await invoke("list")).items.find((item: PptRecord) => item.id === id)?.fixed_ordinal, 1);
  const store=openPptStore(f.home, 'b');let foreign:string;
  try{foreign=store.create({}).id;}finally{store.close();}
  for (const action of [actions.get, actions.export, actions.delete] as const)
    await assert.rejects(f.bound.invoke(action as never, { id: foreign }), { code: "ppt.not_found", text_key: "ppt.error.not-found" });
  await f.host.closeProject(f.ref); assert.deepEqual((await invoke('get',{id})).presentation,presentation);
  await invoke('delete',{id}); assert.deepEqual((await invoke('list')).items,[]);
  const another=await fixture(t);assert.deepEqual((await another.bound.invoke(actions.list,{})).items,[]);
});

test("a slide list saved with the version it read keeps what another writer added or changed meanwhile (decision 70)", async t => {
  const f = await fixture(t);
  const { invoke } = f;
  const id = (await invoke("create", { title: "合并" })).presentation.id;
  const page = (title: string, slideId: string) => ({ id: slideId, title, bullets: [], notes: "" });
  const read: PptRecord = (await invoke("update", { id, slides: [page("甲", "a"), page("乙", "b"), page("丙", "c")] })).presentation;
  assert.deepEqual(read.slides.map(s => [s.id, s.added_at_version, s.changed_at_version]), [["a", 2, 2], ["b", 2, 2], ["c", 2, 2]]);
  // Another writer, after the read: changes 甲 and 丙, adds 丁 after 乙, and changes the title.
  const other: PptRecord = (await invoke("update", { id, title: "别处的标题", read_version: read.version, edited: ["a", "c", "d"],
    slides: [page("甲（别处）", "a"), page("乙", "b"), page("丁", "d"), page("丙（别处）", "c")] })).presentation;
  assert.equal(other.slides.find(s => s.id === "b")!.changed_at_version, 2, "an unchanged slide keeps its stamp");
  // The page that read first changes 乙 and 丙 and sends its whole list, without 丁: no refusal, nothing of the other writer's lost.
  const saved: PptRecord = (await invoke("update", { id, read_version: read.version, edited: ["b", "c"],
    slides: [page("甲", "a"), page("乙（本人）", "b"), page("丙（本人）", "c")] })).presentation;
  assert.equal(saved.title, "别处的标题");
  assert.deepEqual(saved.slides.map(s => [s.title, s.copy_of ?? null, s.order]),
    [["甲（别处）", null, 1], ["乙（本人）", null, 2], ["丁", null, 3], ["丙（本人）", null, 4], ["丙（别处）", "c", 5]]);
  // The kept copy is a separate slide, without its local identity or the id of the slide it once referred to.
  const pinned = await invoke("artifactPin", { subject_id: id });
  const artifact = await f.host.withProject(f.ref, (runtime: MolisWorkProjectRuntime) => runtime.artifacts.query.getArtifactVersion(f.ref.project_id, pinned.artifact)!);
  assert.deepEqual([artifact.content_kind, artifact.content_ref, artifact.payload], ["reference", pinned.artifact.version_uuid, null]);
  const snapshot = JSON.parse(new TextDecoder().decode(openAssetBlobStore(f.home).bytesSync(pinned.artifact.version_uuid)));
  assert.deepEqual(snapshot.slides, saved.slides.map(({ title, bullets, notes }) => ({ title, bullets, notes })));
  assert.equal((await invoke("artifactCompare", { artifact })).state, "same");
  // A save without the read version is taken as written.
  assert.deepEqual((await invoke("update", { id, slides: [page("只留这一页", "a")] })).presentation.slides.map((s: { title: string }) => s.title), ["只留这一页"]);
  assert.equal((await invoke("artifactCompare", { artifact })).state, "changed");
});

test("PPT reads a stored presentation without rewriting slides or colors",async t=>{
  const f=await isolatedPpt(t);
  await f.bound.invoke(actions.list,{});
  const db=openPartitionLibraryDatabase(f.home,f.ref.project_id, PPT_PLUGIN_ID);
  try{
    db.prepare(`INSERT INTO presentations (id,title,description,color_primary,color_background,color_text,slides_json,created_at,updated_at,version)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run('old','旧演示','旧说明','#123456','#FFFFFF','#000000',JSON.stringify(slides),'2025-01-01','2025-01-02',8);
    const record=(await f.bound.invoke(actions.get,{id:'old'})).presentation;
    assert.deepEqual(record.slides,slides);assert.equal(record.color_background,'#FFFFFF');assert.equal(record.version,8);
    assert.equal(record.created_at,'2025-01-01');
    assert.deepEqual(JSON.parse((await f.bound.invoke(actions.export,{id:'old'})).content),record);
    const changed=(await f.bound.invoke(actions.update,{id:'old',description:'新说明'})).presentation;
    assert.deepEqual(changed.slides,slides);assert.equal(changed.color_background, '#FFFFFF');
  }finally{db.close();}
});

test("PPT rolls back a failed fixed version and the next pin uses the edited draft", async t => {
  const { bound, home, host, ref } = await fixture(t);
  const { presentation } = await bound.invoke(actions.create, { title: "Initial draft" });
  const id = presentation.id, sentinel = (await bound.invoke(actions.create, { title: "Constraint fixture" })).presentation;
  await bound.invoke(actions.artifactPin, { subject_id: sentinel.id });
  const db = openPartitionLibraryDatabase(home, ref.project_id, PPT_PLUGIN_ID);
  try {
    db.exec("CREATE UNIQUE INDEX fail_publication ON molis_fixed_versions ((1))");
    await assert.rejects(bound.invoke(actions.artifactPin, { subject_id: id }), /UNIQUE constraint failed/u);
    assert.deepEqual((await bound.invoke(actions.get, { id })).presentation, presentation);
    assert.equal(await host.withProject(ref, ({ artifacts }) => artifacts.query.latestArtifactVersion(ref.project_id, ownerLineId(PPT_PLUGIN_ID, PPT_SUBJECT_KIND, id))), null);
    db.exec("DROP INDEX fail_publication");
  } finally { db.close(); }
  await bound.invoke(actions.update, { id, title: "Later edit", slides });
  await host.closeProject(ref);
  const pinned = await bound.invoke(actions.artifactPin, { subject_id: id });
  assert.equal(pinned.recovered, false);
  assert.equal(pinned.ordinal, 1);
  assert.deepEqual((await bound.invoke(actions.get, { id })).presentation.slides.map(slideContent), slides);
  const first = await host.withProject(ref, ({ artifacts }) => artifacts.query.getArtifactVersion(ref.project_id, pinned.artifact));
  assert.equal(first?.title, "Later edit");
  const replay = await bound.invoke(actions.artifactPin, { subject_id: id });
  assert.deepEqual([replay.artifact, replay.ordinal, replay.recovered], [pinned.artifact, 1, true]);
});

test("the project catalog offers the presentation method with the plugin's localized usage guidance", async t => {
  const { client, caller } = await fixture(t);
  for (const locale of ["zh", "en", "ja"] as const) {
    const { skills } = await client.invoke({ ...caller, locale, permissions: SKILLS_PERMISSIONS }, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
    const entry = skills.find(skill => skill.pack.plugin_id === PPT_PLUGIN_ID && skill.ref.skill_id === "ppt-compose");
    assert.ok(entry);
    const words = pageText(locale, "ppt");
    assert.equal(entry.name, words("ppt.skill.ppt-compose.name"));
    assert.equal(entry.when_to_use, words("ppt.skill.ppt-compose.when-to-use"));
    assert.equal(entry.when_not_to_use, words("ppt.skill.ppt-compose.when-not-to-use"));
  }
});

test("PPT outline: pasted Markdown becomes slides locally; the model path needs a text model", async t => {
  const f = await isolatedPpt(t);
  const { presentation: created } = await f.bound.invoke(actions.create, {});
  const outlined = await f.bound.invoke(actions.outline, { id: created.id, text: "# 季度回顾\n## 结果\n- 收入 +12%\n- 成本持平\n> 先讲结果\n## 计划\n- 试用两周" });
  assert.equal(outlined.slide_count, 2);
  // An untitled deck takes the outline's title; its one blank page is filled rather than kept.
  assert.equal(outlined.presentation.title, "季度回顾");
  assert.deepEqual(outlined.presentation.slides.map(slide => slide.title), ["结果", "计划"]);
  assert.deepEqual(outlined.presentation.slides[0]!.bullets, ["收入 +12%", "成本持平"]);
  assert.equal(outlined.presentation.slides[0]!.notes, "先讲结果");
  const draft = await f.bound.invoke(actions.preview, { id: created.id, text: "## 外部风险\n- 营运\n> 最后说明" });
  assert.deepEqual((await f.bound.invoke(actions.get, { id: created.id })).presentation, outlined.presentation);
  const appended = await f.bound.invoke(actions.outline, { id: created.id, text: "## 风险\n- 供应" });
  assert.deepEqual(appended.presentation.slides.map(slide => slide.title), ["结果", "计划", "风险"]);
  const reviewed = await f.bound.invoke(actions.outline, {
    id: created.id, replace: true, read_version: outlined.presentation.version,
    draft: { title: draft.title, slides: draft.slides.map(slide => ({ ...slide, bullets: [...slide.bullets] })) },
  });
  assert.deepEqual(reviewed.presentation.slides.map(slide => slide.title), ["结果", "计划", "风险", "外部风险"]);
  assert.equal(reviewed.presentation.slides.at(-1)!.notes, "最后说明");
  const replaced = await f.bound.invoke(actions.outline, { id: created.id, text: "## 只剩这页\n- 一条", replace: true });
  assert.deepEqual(replaced.presentation.slides.map(slide => slide.title), ["只剩这页"]);
  // B2 PP1: a deck has no page cap; a 45-page outline lands whole and still appends past 40 (decision 70).
  const long = Array.from({ length: 45 }, (_, i) => `## 第 ${i + 1} 页\n- 要点`).join("\n");
  const big = await f.bound.invoke(actions.outline, { id: created.id, text: long, replace: true });
  assert.equal(big.slide_count, 45);
  assert.equal(big.presentation.slides.length, 45);
  const more = await f.bound.invoke(actions.outline, { id: created.id, text: "## 第 46 页\n- 收尾" });
  assert.equal(more.presentation.slides.length, 46);
  assert.equal(more.presentation.slides.at(-1)!.title, "第 46 页");
  await assert.rejects(f.bound.invoke(actions.outline, { id: created.id, text: "   " }), { code: "ppt.invalid", text_key: "ppt.outline.empty-text" });
  // A replace asked on an older reading does not wipe pages it never saw: it is added after them, both sides kept.
  const late = await f.bound.invoke(actions.outline, { id: created.id, text: "## 晚了", replace: true, read_version: replaced.presentation.version });
  assert.deepEqual([late.presentation.slides.length, late.presentation.slides.at(-1)!.title], [47, "晚了"], "a stale replace falls back to adding");
  const current = await f.bound.invoke(actions.outline, { id: created.id, text: "## 新的一页", replace: true, read_version: late.presentation.version });
  assert.deepEqual(current.presentation.slides.map(slide => slide.title), ["新的一页"], "a replace on the reading that is current replaces");
  await assert.rejects(f.bound.invoke(actions.outlineAi, { id: created.id, text: "整理一下" }), { code: "actions.model_required", recovery: "open_model_settings" });
  assert.equal((await f.bound.invoke(actions.list, {})).ai_available, false);
});

async function outlineModel(t: test.TestContext, answer: () => Response | Promise<string>) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const model = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const { reference } = await env.createProject("Outline", [PPT_PLUGIN_ID]);
  const client = bindActionClient(env.host.actionClient(reference), () => ({ actor_id: "owner", project_id: reference.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS }));
  const { presentation } = await client.invoke(actions.create, { title: "Original" });
  const { id } = presentation;
  const before = await client.invoke(actions.update, { id, slides });
  return { env, client, id, before: before.presentation, requests: model.requests, projectId: reference.project_id };
}

test("PPT returns a cut outline verbatim with the output-limit notice and leaves the deck untouched after one request", async t => {
  const raw = '  {"title":"Quarterly  review","slides":[{"title":"進捗 🟢\n  ';
  const { client, id, before, requests } = await outlineModel(t, () => truncatedReply(raw));
  const source = "  Keep  both points\n以及换行  ";
  await assert.rejects(runWithLocale("ja", () => client.invoke(actions.outlineAi, { id, text: source, replace: true })), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "ppt.invalid");
    assert.deepEqual(error.details, { text: raw, json_invalid: true, truncated: true });
    // A refusal names the shared error words for a cut answer, never PPT's "invalid outline"; the dialog shows the platform's one sentence.
    assert.equal(error.text_key, "common.error.model-output-truncated");
    return true;
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(extractFencedMaterials(wireText(requests[0]!))?.data, { source: "text", text: source });
  assert.deepEqual((await client.invoke(actions.get, { id })).presentation, before);
});

test("PPT sends the cut reply and both flags to the outline dialog via the project's HTTP route", async t => {
  const raw = '  {"title":"Quarterly  review","slides":[\n  ';
  const { env, client, id, projectId, requests, before } = await outlineModel(t, () => truncatedReply(raw));
  // The test client normally keeps only an error's code and message. Read the body the dialog receives too.
  let details: unknown;
  const web = new LocalHostHttpClient({ origin: env.origin, controlToken: env.controlToken, fetch: async (url, init) => {
    const response = await fetch(url, init);
    details = (await response.clone().json() as { details?: unknown }).details;
    return response;
  } });
  const path = `/projects/${encodeURIComponent(projectId)}/api/plugins/${PPT_PLUGIN_ID}/ppt/${encodeURIComponent(id)}/outline-ai`;
  await assert.rejects(web.post(path, { text: "Quarterly review", read_version: before.version, replace: true }), { code: "ppt.invalid" });
  assert.deepEqual(details, { text: raw, json_invalid: true, truncated: true });
  assert.equal(requests.length, 1);
  assert.deepEqual((await client.invoke(actions.get, { id })).presentation, before);
});

for (const change of ["revoke", "disable"] as const) {
  test(`PPT discards an outline arriving after a permission change (${change})`, { timeout: 60_000 }, async t => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const { env, client, id, before, requests, projectId } = await outlineModel(t, async () => {
      entered.resolve();
      await release.promise;
      return JSON.stringify({ title: "Replacement", slides: [{ title: "New slide", bullets: ["Key point"], notes: "" }] });
    });
    const refused = assert.rejects(client.invoke(actions.outlineAi, { id, text: "New plan", replace: true }),
      { code: change === "revoke" ? "plugin.grant_denied" : "extension_host.plugin_stopped" });
    try {
      await Promise.race([entered.promise, refused.then(() => assert.fail("the outline request must reach the model"))]);
      if (change === "revoke") await setServiceSwitch(env.host.permissions!.service, PPT_PLUGIN_ID, projectId, "model:invoke", false);
      else await env.web.delete(`/api/settings/projects/${encodeURIComponent(projectId)}/plugins`, {
        plugin_id: PPT_PLUGIN_ID, expected_revision: await projectPluginRevision(env.web, projectId),
      });
    } finally { release.resolve(); }
    await refused;
    if (change === "disable") await addProjectPlugin(env.web, projectId, PPT_PLUGIN_ID);
    assert.equal(requests.length, 1);
    assert.deepEqual((await client.invoke(actions.get, { id })).presentation, before);
  });
}

test("B10: the host checks the slide outline and PPT surfaces the whole reply when it does not fit", async t => {
  const outline = { title: "季度回顾", slides: [
    { title: "# 成果", bullets: ["- 保留前缀", "## 这也是要点"], notes: "开场\n> 讲者提示" },
    { title: "下一步", bullets: ["试用"], notes: "" },
  ] };
  const source = "  ## 我的提纲\n\n- 保留  原文  ";
  let reply = JSON.stringify(outline);
  const f = await fixture(t, async (prompt, options) => {
    assert.equal(options?.structured?.name, "ppt_outline");
    const fenced = extractFencedMaterials(prompt);
    assert.ok(fenced);
    assert.equal(prompt, fenced.block);
    assert.deepEqual(fenced.data, { source: "text", text: source });
    return reply;
  });
  const { presentation: draft } = await f.bound.invoke(actions.create, {});
  const generate = () => f.bound.invoke(actions.outlineAi, { id: draft.id, text: source, replace: true });
  const { presentation, slide_count } = await generate();
  assert.equal(slide_count, outline.slides.length);
  assert.equal(presentation.title, outline.title);
  assert.deepEqual(presentation.slides.map(({ title, bullets, notes }) => ({ title, bullets, notes })), outline.slides);

  for (const [reason, raw] of [
    ["wrong slide field type", JSON.stringify({ ...outline, slides: [{ title: "页", bullets: "非列表", notes: "" }] })],
    ["empty outline", JSON.stringify({ ...outline, slides: [] })],
    ["prose around a valid outline", `  这是大纲。\n${JSON.stringify(outline)}\n请查收。  \n`],
  ] as const) await t.test(reason, async () => {
    reply = raw;
    await assert.rejects(generate(), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "ppt.invalid");
      assert.equal(error.kind, "invalid");
      assert.equal(error.text_key, "ppt.actions.invalid-outline");
      assert.deepEqual(error.details, { json_invalid: true, text: raw });
      assert.ok(!error.message.includes(raw));
      return true;
    });
    assert.deepEqual((await f.bound.invoke(actions.get, { id: draft.id })).presentation, presentation);
  });
});

test("PPT discards a cancelled call, then keeps both a concurrent edit and the entire model outline", { timeout: 60_000 }, async t => {
  const start = () => ({ entered: Promise.withResolvers<void>(), release: Promise.withResolvers<string>() });
  let turn = start();
  const f = await fixture(t, async () => { turn.entered.resolve(); return turn.release.promise; });
  const { presentation: blank } = await f.bound.invoke(actions.create, {});
  const input = { id: blank.id, text: "A long review", replace: true, read_version: blank.version };
  const generated = Array.from({ length: 13 }, (_, i) => ({ title: String(i + 1), bullets: ["🟢".repeat(41)], notes: "Keep all of this." }));
  const reply = JSON.stringify({ title: "Generated", slides: generated });
  const abort = new AbortController();
  const cancelled = assert.rejects(f.client.invoke({ ...f.caller, signal: abort.signal }, actions.outlineAi, input), { name: "AbortError" });
  await turn.entered.promise;
  abort.abort();
  turn.release.resolve(reply);
  await cancelled;
  const read = () => f.bound.invoke(actions.get, { id: blank.id });
  assert.deepEqual((await read()).presentation, blank);

  turn = start();
  const pending = f.bound.invoke(actions.outlineAi, input);
  await turn.entered.promise;
  const edited = await f.bound.invoke(actions.update, { id: blank.id, title: "My deck", slides })
    .finally(() => turn.release.resolve(reply));
  const result = await pending;
  assert.equal(result.slide_count, generated.length);
  assert.equal(result.presentation.title, edited.presentation.title);
  assert.deepEqual(result.presentation.slides.slice(0, slides.length), edited.presentation.slides);
  assert.deepEqual(result.presentation.slides.slice(slides.length).map(({ title, bullets, notes }) => ({ title, bullets, notes })), generated);
  assert.deepEqual((await read()).presentation, result.presentation);
});

test("PPT outline: only a deck the store left unnamed takes the outline's title, whatever its title says", async t => {
  const f = await isolatedPpt(t);
  const { presentation: unnamed } = await f.bound.invoke(actions.create, {});
  assert.equal(unnamed.title, "");
  // The page saves the whole draft, the title it read included: that keeps the deck unnamed.
  const saved = await f.bound.invoke(actions.update, { id: unnamed.id, title: unnamed.title, description: "说明" });
  assert.equal(saved.presentation.title, "");
  assert.equal((await f.bound.invoke(actions.outline, { id: unnamed.id, text: "# 新标题\n## 一页" })).presentation.title, "新标题");
  // A title the person typed, even one that reads like the default, is theirs.
  const { presentation: lookalike } = await f.bound.invoke(actions.create, { title: "無題のプレゼンテーション" });
  assert.equal((await f.bound.invoke(actions.outline, { id: lookalike.id, text: "# 新标题\n## 一页" })).presentation.title, lookalike.title);
  const { presentation: replaced } = await f.bound.invoke(actions.outline, {
    id: lookalike.id, text: "# 別の題名\n## 一頁目\n# 二頁目\n### 三頁目", replace: true,
  });
  assert.equal(replaced.title, lookalike.title);
  assert.deepEqual(replaced.slides.map(slide => slide.title), ["一頁目", "二頁目", "三頁目"]);
  // Clearing the title makes a deck unnamed again.
  const cleared = await f.bound.invoke(actions.update, { id: lookalike.id, title: "  " });
  assert.equal(cleared.presentation.title, "");
});

test("PPT outline from a Pages document reads it through Pages' own actions with the caller's authority", async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return ""; });
  const both = bindActionClient(f.client, () => ({ ...f.caller, permissions: [...new Set([...PPT_ACTION_PERMISSIONS, ...PAGES_ACTION_PERMISSIONS])] }));
  const { document: page } = await both.invoke(pagesActions.create, { title: "周会纪要" });
  await both.invoke(pagesActions.update, { id: page.id, markdown: "## 进展\n\n- 上线灰度\n" });
  const listed = await both.invoke(actions.outlinePages, {});
  assert.deepEqual(listed.items.map(doc => doc.title), ["周会纪要"]);
  const source = listed.items[0]!.page_source;
  const { presentation } = await both.invoke(actions.create, {});
  const outlined = await both.invoke(actions.outline, { id: presentation.id, page_id: page.id });
  // An untitled deck takes the document's title; its sections become slides.
  assert.equal(outlined.presentation.title, "周会纪要");
  assert.deepEqual(outlined.presentation.slides.map(slide => slide.title), ["进展"]);
  assert.deepEqual(outlined.presentation.slides[0]!.bullets, ["上线灰度"]);
  await assert.rejects(both.invoke(actions.outline, { id: presentation.id }), { code: "actions.input_invalid" });
  await assert.rejects(both.invoke(actions.outline, { id: presentation.id, text: "## a", page_id: page.id }), { code: "actions.input_invalid" });
  await assert.rejects(both.invoke(actions.outline, { id: presentation.id, text: "## a", page_source: source }), { code: "actions.input_invalid" });
  // Without Pages permission the caller sees no Pages documents and cannot read the document through PPT either.
  const pptOnly = bindActionClient(f.client, () => ({ ...f.caller, permissions: PPT_ACTION_PERMISSIONS.filter(permission => permission !== "pages:read") }));
  const unreadable = await runWithLocale("ja", () => pptOnly.invoke(actions.outlinePages, {}));
  assert.deepEqual(unreadable.items, []);
  assert.equal(unreadable.unavailable_reason, pageText("ja", "ppt")("ppt.actions.pages-unavailable"));
  await assert.rejects(pptOnly.invoke(actions.outline, { id: presentation.id, page_id: page.id }), { code: "actions.forbidden" });
  await assert.rejects(pptOnly.invoke(actions.outlineAi, { id: presentation.id, page_id: page.id }), { code: "actions.forbidden" });
  await assert.rejects(pptOnly.invoke(actions.outlineAi, { id: presentation.id, page_id: page.id, page_source: source }), { code: "actions.forbidden" });
  assert.equal(calls, 0, "neither local formatting nor a denied document read can invoke the text model");
  const { document: other } = await both.invoke(pagesActions.create, { title: "另一份纪要" });
  const first = await both.invoke(actions.outlinePages, { page_size: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.next_cursor);
  const anchor = first.items[0]!.id;
  await both.invoke(pagesActions.delete, { id: anchor });
  const continued = await both.invoke(actions.outlinePages, { cursor: first.next_cursor });
  assert.deepEqual(continued.items.map(item => item.id), [anchor === page.id ? other.id : page.id]);
  assert.equal(continued.next_cursor, null);
});
test("RAC-1617 / C14: PPT keeps full deck titles and descriptions past the former 80/2000 caps (decision 70)", async t => {
  // C14: create/update have no artificial length caps; one 🟢 is one Unicode character (two UTF-16 units) and stays whole.
  const f = await isolatedPpt(t), wide = (count: number) => "🟢".repeat(count);
  const longTitle = wide(120), longDesc = wide(2500);
  const { presentation } = await f.bound.invoke(actions.create, { title: longTitle });
  assert.equal(presentation.title, longTitle, "create keeps a deck title longer than 80 characters");
  const described = (await f.bound.invoke(actions.update, { id: presentation.id, description: longDesc })).presentation;
  assert.equal(described.description, longDesc, "update keeps a description longer than 2000 characters");
  const renamed = (await f.bound.invoke(actions.update, { id: presentation.id, title: wide(81) })).presentation;
  assert.equal(renamed.title, wide(81), "update keeps an 81-character title without rejecting");
});

test("RAC-1618 / C14: a slide keeps full title, bullet count, bullet text and notes without truncation (decision 70)", async t => {
  const f = await isolatedPpt(t), wide = (count: number) => "🟢".repeat(count);
  const { presentation } = await f.bound.invoke(actions.create, {});
  const manyBullets = Array.from({ length: 15 }, (_, index) => `点${index + 1}` + wide(220));
  const [slide] = (await f.bound.invoke(actions.update, {
    id: presentation.id,
    slides: [{ title: "页" + wide(100), bullets: manyBullets, notes: "注" + wide(2500) }],
  })).presentation.slides;
  assert.equal(slide!.title, "页" + wide(100), "a slide title is not clipped at 80 characters");
  assert.deepEqual(slide!.bullets, manyBullets, "a slide keeps >12 bullets and bullets longer than 200 characters");
  assert.equal(slide!.notes, "注" + wide(2500), "slide notes are not clipped at 2000 characters");
});

test("RAC-1619 / C14: an outline preserves full deck title, slide title, bullets and notes (decision 70)", async t => {
  const f = await isolatedPpt(t), wide = (count: number) => "🟢".repeat(count);
  const { presentation } = await f.bound.invoke(actions.create, {});
  const bullets = Array.from({ length: 15 }, (_, index) => `点${index + 1}` + wide(220));
  const text = ["# 题" + wide(100), "## 页" + wide(100), ...bullets.map(item => `- ${item}`), "> 注" + wide(2500)].join("\n");
  const outlined = (await f.bound.invoke(actions.outline, { id: presentation.id, text })).presentation;
  assert.equal(outlined.title, "题" + wide(100), "the untitled deck takes the outline's full title");
  const [slide] = outlined.slides;
  assert.equal(slide!.title, "页" + wide(100), "an outline keeps the full slide title");
  assert.deepEqual(slide!.bullets, bullets, "an outline keeps >12 bullets and full bullet text");
  assert.equal(slide!.notes, "注" + wide(2500), "an outline keeps the full speaker notes");
});

test("decision 91: an outline far past 20,000 characters lands whole, and each line's text keeps its Markdown characters", async t => {
  const f = await isolatedPpt(t);
  const { presentation } = await f.bound.invoke(actions.create, {});
  const long = "长🟢".repeat(15_000);
  const text = ["# **Q4** 回顾", "## snake_case_name 与 a*b", "- 见 [链接](https://example.invalid) 和 `code`", "- ~~删除线~~ " + long, "> 备注 _重点_"].join("\n");
  assert.ok([...text].length > 20_000);
  const outlined = (await f.bound.invoke(actions.outline, { id: presentation.id, text })).presentation;
  assert.equal(outlined.title, "**Q4** 回顾");
  assert.deepEqual([outlined.slides[0]!.title, outlined.slides[0]!.bullets, outlined.slides[0]!.notes],
    ["snake_case_name 与 a*b", ["见 [链接](https://example.invalid) 和 `code`", "~~删除线~~ " + long], "备注 _重点_"]);
});

test("RAC-1883: the .pptx file name keeps 80 whole characters of the deck title, never half of one", async t => {
  // pptxFilename in src/pptx.ts clips only the exported filename at 80 whole Unicode characters for POSIX filename safety.
  const f = await isolatedPpt(t), wide = (count: number) => "🟢".repeat(count);
  for (const c of [
    { name: "79 letters and an emoji", title: "a".repeat(79) + wide(1), filename: "a".repeat(79) + wide(1) + ".pptx" },
    { name: "80 emoji", title: wide(80), filename: wide(80) + ".pptx" },
    { name: "95 emoji deck keeps full title and clips only .pptx filename", title: wide(95), filename: wide(80) + ".pptx" },
  ]) await t.test(c.name, async () => {
    const { presentation } = await f.bound.invoke(actions.create, { title: c.title });
    assert.equal(presentation.title, c.title);
    assert.equal((await f.bound.invoke(actions.pptx, { id: presentation.id })).filename, c.filename);
  });
});

test("RAC-1884: pptxFilename cuts at 80 whole characters, and still replaces forbidden characters and falls back to a name", async t => {
  const wide = (count: number) => "🟢".repeat(count);
  for (const c of [
    { name: "90 characters, the 80th an emoji", title: "a".repeat(79) + wide(1) + "尾".repeat(10), filename: "a".repeat(79) + wide(1) + ".pptx" },
    { name: "81 emoji", title: wide(81), filename: wide(80) + ".pptx" },
    { name: "a title that fits", title: "季度演示", filename: "季度演示.pptx" },
    { name: "forbidden characters", title: "Q4 <评审> / 决定: 1?", filename: "Q4 _评审_ _ 决定_ 1_.pptx" },
    { name: "only control characters", title: "\u0001\u0002", filename: "演示稿.pptx" },
  ]) await t.test(c.name, () => assert.equal(pptxFilename(c.title), c.filename));
});

test("F-plugins-rest-w2-09 / C14: slidesFromMarkdown keeps all bullets on headed slides and only splits heading-free paragraphs every 6 bullets", () => {
  const eight = slidesFromMarkdown("## 议题一\n" + Array.from({ length: 8 }, (_, i) => `- 要点 ${i + 1}`).join("\n"), "默认");
  assert.equal(eight.slides.length, 1);
  assert.equal(eight.slides[0]!.title, "议题一");
  assert.equal(eight.slides[0]!.bullets?.length, 8);

  const fifteen = slidesFromMarkdown("## 议题二\n" + Array.from({ length: 15 }, (_, i) => `- 要点 ${i + 1}`).join("\n"), "默认");
  assert.equal(fifteen.slides.length, 1);
  assert.equal(fifteen.slides[0]!.bullets?.length, 15);

  const unheaded = slidesFromMarkdown(Array.from({ length: 8 }, (_, i) => `纯段落 ${i + 1}`).join("\n"), "默认");
  assert.deepEqual(unheaded.slides.map(slide => slide.bullets?.length), [6, 2]);
});

test("113-6 PPT notifies the committed deck once and stays quiet on replays and rollback", async t => {
  const f = await fixture(t);
  const { bound } = f;
  await bound.invoke(actions.list, {});
  const db = openPartitionLibraryDatabase(f.home, f.ref.project_id, PPT_PLUGIN_ID);
  t.after(() => db.close());
  const events = pluginPagesFor(f.home).events, publish = events.invalidate.bind(events);
  const notices: unknown[] = [];
  let refuse = false;
  t.mock.method(events, "invalidate", (...args: Parameters<typeof publish>) => {
    if (refuse) throw new Error("the caller's access has ended");
    const [owner, input] = args;
    const target = input as InvalidateTarget | undefined;
    if (owner.plugin_uuid === PPT_PLUGIN_ID && target?.topics?.length !== 0) {
      const id = target?.subjects?.[0]?.id;
      const record = id ? db.prepare<[string], { title: string }>("SELECT title FROM presentations WHERE id = ?").get(id) : undefined;
      notices.push([target, record?.title ?? null]);
    }
    publish(...args);
  });
  const subject = (id: string) => ({ kind: "presentation", id });
  const change = (id: string, title: string | null) => [{ topics: ["self", "search"], subjects: [subject(id)] }, title];
  const deck = (await bound.invoke(actions.create, { title: "First" })).presentation;
  const edited = (await bound.invoke(actions.update, { id: deck.id, title: "Second" })).presentation;
  assert.deepEqual(notices.splice(0), [change(deck.id, "First"), change(deck.id, "Second")]);
  assert.equal((await bound.invoke(actions.update, { id: deck.id, title: "Second" })).presentation.version, edited.version);
  await assert.rejects(f.client.invoke({ ...f.caller, signal: AbortSignal.abort() }, actions.update, { id: deck.id, title: "Cancelled" }), { name: "AbortError" });
  assert.equal((await bound.invoke(actions.get, { id: deck.id })).presentation.title, "Second");
  const handoff = { title: "Handoff", body: "## Handoff\n- One", request_id: "workflow-deck" };
  const received = await bound.invoke(pptContentActions.receive, handoff);
  await bound.invoke(pptContentActions.receive, handoff);
  assert.deepEqual(notices.splice(0), [change(received.subject.id, "Handoff")]);

  const carried = await bound.invoke(actions.placementExport, { subject: subject(deck.id) });
  const input = { kind: "presentation", record: carried.record, request_id: "copied-deck" };
  const copy = await bound.invoke(actions.placementPut, input);
  await bound.invoke(actions.placementPut, input);
  assert.deepEqual(notices.splice(0), [change(copy.subject.id, "Second")]);

  // The row is inserted before its receipt. A failing receipt must roll both back and publish nothing.
  db.exec("CREATE UNIQUE INDEX one_copy_receipt ON idempotency_records ((1)) WHERE operation LIKE '%:copy'");
  await assert.rejects(bound.invoke(actions.placementPut, { ...input, request_id: "failing-copy" }), /UNIQUE constraint failed/u);
  assert.deepEqual((await bound.invoke(actions.list, {})).items.map(deck => deck.id).sort(), [deck.id, copy.subject.id, received.subject.id].sort());
  assert.deepEqual(notices, []);
  const remove = { subject: copy.subject, revision: copy.revision };
  await bound.invoke(actions.placementRemove, remove);
  assert.equal((await bound.invoke(actions.placementRemove, remove)).removed, false);
  assert.deepEqual(notices, [change(copy.subject.id, null)]);

  // Access ends after the commit: the Host refuses the notice, and the committed write is still the call's result.
  refuse = true;
  assert.equal((await bound.invoke(actions.update, { id: deck.id, title: "Third" })).presentation.title, "Third");
  refuse = false;
  assert.equal((await bound.invoke(actions.get, { id: deck.id })).presentation.title, "Third");
});

test("113-6 PPT pages include tied timestamps beyond the first page after its last deck is deleted", async t => {
  const f = await isolatedPpt(t);
  const store = openPptStore(f.home, f.ref.project_id);
  const db = openPartitionLibraryDatabase(f.home, f.ref.project_id, PPT_PLUGIN_ID);
  t.after(() => { db.close(); store.close(); });
  const expected = Array.from({ length: 57 }, (_, i) => store.create({ title: String(i) }).id).sort().reverse();
  db.prepare("UPDATE presentations SET updated_at = ?").run("2026-11-12T01:00:00.000Z");
  const first = await f.bound.invoke(actions.list, {});
  assert.ok(first.next_cursor && first.items.length < expected.length);
  assert.deepEqual(first.items.map(row => row.id), expected.slice(0, first.items.length));
  store.delete(first.items.at(-1)!.id);
  const rest = await f.bound.invoke(actions.list, { cursor: first.next_cursor, page_size: 57 });
  assert.deepEqual(rest.items.map(row => row.id), expected.slice(first.items.length));
  assert.equal(rest.next_cursor, null);
  await assert.rejects(f.bound.invoke(actions.list, { cursor: "broken" }), { code: "ppt.invalid", text_key: "common.error.invalid" });
});

test("F-plugins-rest-w2-13: a delayed PPT autosave after placement move does not resurrect the moved presentation", async t => {
  const f = await fixture(t);
  const deckA = (await f.bound.invoke(actions.create, { title: "演示 A" })).presentation;
  const deckB = (await f.bound.invoke(actions.create, { title: "演示 B" })).presentation;

  // The shipped module builds its workbench in this test document.
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const toCamel = (name: string) => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
  const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
  const decode = (raw: string) => raw.replaceAll("&quot;", "\"").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  class FakeEl extends EventTarget {
    readonly tagName: string;
    readonly attrs = new Map<string, string>();
    readonly childNodes: FakeEl[] = [];
    parentNode: FakeEl | null = null;
    value = "";
    disabled = false;
    open = false;
    scrollTop = 0;
    offsetWidth = 0;
    type = "";
    title = "";
    private _text = "";
    readonly style = { setProperty: (name: string, value: string) => Object.assign(this.style, { [name]: value }) };
    replaceWith(node: FakeEl) {
      const parent = this.parentNode;
      if (!parent) return;
      parent.childNodes.splice(parent.childNodes.indexOf(this), 1, node);
      node.parentNode = parent;
    }
    readonly dataset: Record<string, string | undefined>;
    readonly classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): boolean; contains(c: string): boolean };
    constructor(tag: string) {
      super();
      this.tagName = tag.toUpperCase();
      this.dataset = new Proxy({} as Record<string, string | undefined>, {
        get: (_, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
        set: (_, prop, val) => { if (typeof prop === "string") { if (val === undefined) this.attrs.delete("data-" + toKebab(prop)); else this.attrs.set("data-" + toKebab(prop), String(val)); } return true; },
        deleteProperty: (_, prop) => { if (typeof prop === "string") this.attrs.delete("data-" + toKebab(prop)); return true; },
        has: (_, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop)),
      });
      const classes = () => new Set((this.attrs.get("class") ?? "").split(/\s+/u).filter(Boolean));
      const writeClasses = (set: Set<string>) => { if (set.size) this.attrs.set("class", [...set].join(" ")); else this.attrs.delete("class"); };
      this.classList = {
        add: (...names) => { const s = classes(); for (const n of names) if (n) s.add(n); writeClasses(s); },
        remove: (...names) => { const s = classes(); for (const n of names) s.delete(n); writeClasses(s); },
        toggle: (name, force) => { const s = classes(); const next = force ?? !s.has(name); if (next) s.add(name); else s.delete(name); writeClasses(s); return next; },
        contains: name => classes().has(name),
      };
    }
    get hidden() { return this.attrs.has("hidden"); }
    set hidden(v: boolean) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
    get className() { return this.attrs.get("class") ?? ""; }
    set className(v: string) { if (v) this.attrs.set("class", v); else this.attrs.delete("class"); }
    get textContent(): string { return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text; }
    set textContent(v: string) { this.childNodes.length = 0; this._text = String(v ?? ""); }
    get innerHTML() { return this._text; }
    set innerHTML(markup: string) { this.childNodes.length = 0; this._text = ""; for (const node of parseHtml(markup)) this.appendChild(node); }
    get children() { return Object.assign([...this.childNodes], { item: (i: number) => this.childNodes[i] ?? null }); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); if (name === "value") this.value = String(value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    toggleAttribute(name: string, force?: boolean) { const next = force ?? !this.attrs.has(name); if (next) this.attrs.set(name, ""); else this.attrs.delete(name); return next; }
    appendChild(child: FakeEl) { if (child.parentNode) child.remove(); child.parentNode = this; this.childNodes.push(child); return child; }
    append(...nodes: Array<FakeEl | string>) { for (const n of nodes) { if (typeof n === "string") this._text += n; else this.appendChild(n); } }
    replaceChildren(...nodes: Array<FakeEl | string>) { for (const c of this.childNodes) c.parentNode = null; this.childNodes.length = 0; this._text = ""; this.append(...nodes); }
    remove() { if (!this.parentNode) return; const idx = this.parentNode.childNodes.indexOf(this); if (idx >= 0) this.parentNode.childNodes.splice(idx, 1); this.parentNode = null; }
    focus() {}
    scrollIntoView() {}
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).filter(Boolean).some(part => {
        const tokens = part.split(/\s+/u);
        if (!matchSimple(this, tokens.at(-1)!)) return false;
        let cur = this.parentNode;
        for (let i = tokens.length - 2; i >= 0; i--) {
          while (cur && !matchSimple(cur, tokens[i]!)) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    }
    closest(selector: string): FakeEl | null { let cur: FakeEl | null = this; while (cur) { if (cur.matches(selector)) return cur; cur = cur.parentNode; } return null; }
    querySelectorAll(selector: string): FakeEl[] {
      const found: FakeEl[] = [];
      const walk = (node: FakeEl) => { for (const child of node.childNodes) { if (child.matches(selector)) found.push(child); walk(child); } };
      walk(this);
      return found;
    }
    querySelector(selector: string): FakeEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    override dispatchEvent(event: Event): boolean {
      let cur: FakeEl | null = this;
      Object.defineProperty(event, "target", { value: this, configurable: true });
      while (cur) { EventTarget.prototype.dispatchEvent.call(cur, event); if (!event.bubbles) break; cur = cur.parentNode; }
      return !event.defaultPrevented;
    }
  }
  function matchSimple(el: FakeEl, sel: string): boolean {
    let rest = sel;
    const tag = /^[a-zA-Z0-9-]+/u.exec(rest);
    if (tag) { if (el.tagName !== tag[0].toUpperCase()) return false; rest = rest.slice(tag[0].length); }
    while (rest.length) {
      if (rest.startsWith(".")) {
        const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
        if (!el.classList.contains(m[1]!)) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith("[")) {
        const m = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/u.exec(rest)!;
        const val = el.attrs.get(m[1]!);
        const expected = m[2] ?? m[3] ?? m[4];
        if (val === undefined) return false;
        if (expected !== undefined && val !== expected) return false;
        rest = rest.slice(m[0].length);
      } else break;
    }
    return true;
  }
  function parseHtml(markup: string): FakeEl[] {
    const roots: FakeEl[] = [], stack: FakeEl[] = [];
    const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/gu;
    for (const match of markup.matchAll(tokenRe)) {
      if (match[4] !== undefined) {
        const top = stack.at(-1);
        if (top && !top.childNodes.length && match[4]) top.textContent = decode(match[4]);
        continue;
      }
      const closing = match[1] === "/", tag = match[2]!.toLowerCase(), attrStr = match[3] ?? "";
      if (closing) { while (stack.length && stack.at(-1)!.tagName !== tag.toUpperCase()) stack.pop(); stack.pop(); continue; }
      const el = new FakeEl(tag);
      for (const a of attrStr.matchAll(/([a-zA-Z0-9:_-]+)(?:="([^"]*)"|='([^']*)')?/gu)) {
        const val = a[2] !== undefined ? decode(a[2]) : a[3] !== undefined ? decode(a[3]) : "";
        el.setAttribute(a[1]!, val);
        if (a[1] === "disabled") el.disabled = true;
      }
      const parent = stack.at(-1);
      if (parent) parent.appendChild(el); else roots.push(el);
      if (!VOID.has(tag) && !attrStr.trimEnd().endsWith("/")) stack.push(el);
    }
    return roots;
  }
  void toCamel;

  const docRoot = new FakeEl("div");
  const root = new FakeEl("section");
  docRoot.appendChild(root);
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "zh" },
    querySelector: (s: string) => docRoot.querySelector(s),
    querySelectorAll: (s: string) => docRoot.querySelectorAll(s),
    createElement: (tag: string) => new FakeEl(tag),
  });
  const win = new EventTarget();
  const stop = new AbortController();
  const cleanups: Array<() => void> = [];
  t.after(() => { stop.abort(); for (const c of cleanups) c(); });
  let deliverRefresh: ((event: RefreshEvent) => Promise<void> | void) | undefined;
  let heldSave = false;
  const saveEntered = Promise.withResolvers<void>();
  const releaseSave = Promise.withResolvers<void>();
  t.after(() => releaseSave.resolve());
  const timers = new Map<number, () => void>();
  let nextTimer = 1;

  const molisWorkRequest = async (url: string, init?: { method?: string; body?: unknown }) => {
    const parsed = new URL(url, "http://plugin.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : (init?.body ?? {});
    const parts = parsed.pathname.replace(/^\/ppt\/?/u, "").split("/").filter(Boolean);
    if (method === "GET" && parts.length === 0) {
      return f.bound.invoke(actions.list, {
        ...(parsed.searchParams.get("page_size") ? { page_size: Number(parsed.searchParams.get("page_size")) } : {}),
        ...(parsed.searchParams.get("cursor") ? { cursor: parsed.searchParams.get("cursor")! } : {}),
      });
    }
    if (method === "GET" && parts.length === 1) {
      return f.bound.invoke(actions.get, { id: decodeURIComponent(parts[0]!) });
    }
    if (method === "POST" && parts.length === 2 && parts[1] === "pin") {
      return f.bound.invoke(actions.artifactPin, { subject_id: decodeURIComponent(parts[0]!) });
    }
    if (method === "POST" && parts.length === 1) {
      const id = decodeURIComponent(parts[0]!);
      const { project_id: _projectId, ...patch } = body as Record<string, unknown>;
      const response = await f.bound.invoke(actions.update, { id, ...patch });
      if (id === deckA.id && !heldSave) {
        heldSave = true;
        saveEntered.resolve();
        await releaseSave.promise;
      }
      return response;
    }
    throw new Error(`Unhandled PPT request ${method} ${parsed.pathname}`);
  };

  const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
    document: doc,
    window: win,
    HTMLElement: FakeEl,
    Element: FakeEl,
    CustomEvent,
    Event,
    AbortController,
    AbortSignal,
    URL,
    CSS: { escape: (v: string) => v.replace(/["\\]/gu, "\\$&") },
    setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), crypto: globalThis.crypto,
    console,
  });
  vm.runInContext(pageTextScript("zh", "ppt"), ctx);
  const host = {
    root,
    pluginId: PPT_PLUGIN_ID,
    projectId: () => f.ref.project_id,
    pluginRoute: (path: string) => path,
    scope: { signal: stop.signal, own: (fn: () => void) => { cleanups.push(fn); } },
    onRefresh: (fn: (event: RefreshEvent) => Promise<void> | void) => { deliverRefresh = fn; return () => { deliverRefresh = undefined; }; },
    actionAvailability: async () => ({ available: false, reason: "no model" }),
    download: async () => true,
    confirmBox: async () => true,
  };
  (vm.runInContext(pageClientScript("ppt"), ctx) as (h: typeof host) => void)(host);
  const waitUntil = async (predicate: () => boolean, label: string) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    const note = docRoot.querySelector("[data-ppt-note]")?.textContent ?? "";
    assert.ok(predicate(), `${label} (note=${JSON.stringify(note)})`);
  };

  await waitUntil(() => docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`) !== null, "deck A is listed");
  const rowA = docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`)!;
  rowA.dispatchEvent(new Event("click", { bubbles: true }));
  const titleInput = docRoot.querySelector("[data-ppt-title]")!;
  await waitUntil(() => titleInput.value === "演示 A", "deck A opened in editor");

  // Type a title edit and flush the autosave debounce timer so POST /ppt/<deckA> commits and its reply waits in flight.
  titleInput.value = "移走前标题";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
  await saveEntered.promise;

  // Placement move removes deck A from this partition while the earlier autosave reply is still in flight.
  const subject = { kind: "presentation", id: deckA.id };
  const carried = await f.bound.invoke(actions.placementExport, { subject });
  await f.bound.invoke(actions.placementRemove, { subject, revision: carried.revision });
  // Direct late write to the moved deck is refused by the server and never resurrects it.
  await assert.rejects(f.bound.invoke(actions.update, { id: deckA.id, title: "迟到保存" }), { code: "ppt.not_found" });

  // Refresh observes deck A removed; then the delayed autosave response finally resolves.
  const refreshing = deliverRefresh!({ trigger: "invalidated", target: { topics: ["self"], subjects: [subject] }, signal: new AbortController().signal });
  await waitUntil(() => docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`) === null, "deck A removed from list");
  releaseSave.resolve();
  await refreshing;
  await waitUntil(() => docRoot.querySelector("[data-ppt-stage-workspace]")!.hidden === true, "editor closes after moved deck's delayed save settles");

  assert.equal(docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`), null, "delayed autosave reply never resurrects moved deck A");
  assert.deepEqual((await f.bound.invoke(actions.list, {})).items.map(row => row.id), [deckB.id]);

  // Selecting deck B afterwards loads cleanly.
  const rowB = docRoot.querySelector(`[data-ppt-id="${deckB.id}"]`);
  assert.ok(rowB, "deck B remains listed");
  rowB.dispatchEvent(new Event("click", { bubbles: true }));
  await waitUntil(() => titleInput.value === "演示 B", "deck B opened cleanly");
  // Pinning from the editor must now fix B, even while A's old row is gone.
  const pinned: string[] = [];
  win.addEventListener("molis:placement-result", event => { pinned.push((event as CustomEvent).detail.artifact.version_uuid); });
  const idle = () => docRoot.querySelector("[data-ppt=workbench]")!.getAttribute("aria-busy") === "false";
  for (const attempt of [1, 2]) {
    await waitUntil(idle, "editor ready");
    docRoot.querySelector("[data-ppt-artifact-bar]")!.dispatchEvent(new Event("click", { bubbles: true }));
    await waitUntil(() => pinned.length === attempt && idle(), "fixed version reached the editor");
  }
  assert.ok(docRoot.querySelector(`[data-ppt-id="${deckB.id}"] [data-mw-state="saved"]`)?.textContent);
  assert.deepEqual(await f.bound.invoke(actions.get, { id: deckB.id }), { presentation: deckB, fixed_ordinal: 1 });
  assert.equal(pinned[1], pinned[0]);
  assert.equal(openAssetBlobStore(f.home).record(pinned[0]!)?.partition_id, f.ref.project_id);
});

test("P1-34 plugins-05: denying only model:invoke on PPT in UPS still lets PPT start and serve list/create/update while refusing model-backed outline_ai", async t => {
  const { host, createProject } = await openTestHome(t, {
    host: { completeText: async () => { throw new Error("A denied model call must never dispatch"); } },
  });
  const { reference: ref } = await createProject("PPT partial grant", ["ppt", "pages"].map(builtinPluginUuid));
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS };
  // Ensure the project is closed before recording the explicit UPS deny so PPT starts fresh with only `model:invoke` denied.
  await host.closeProject(ref);
  await host.permissions!.service.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: ref.project_id },
    { scope: { kind: "partition", partitionId: ref.project_id }, subjectKey: `plugin:${PPT_PLUGIN_ID}`, capability: capability.service("model:invoke"), enabled: false },
  );
  const client = host.actionClient(ref);
  const { presentation } = await client.invoke(caller, actions.create, { title: "无模型演示" }) as { presentation: PptRecord };
  assert.equal(presentation.title, "无模型演示");
  const listed = await client.invoke(caller, actions.list, {}) as { items: PptRecord[] };
  assert.deepEqual(listed.items.map(item => item.id), [presentation.id]);
  const updated = await client.invoke(caller, actions.update, { id: presentation.id, title: "仍可编辑" }) as { presentation: PptRecord };
  assert.equal(updated.presentation.title, "仍可编辑");
  // Lazy per-use check must still refuse model-backed outline_ai while model:invoke is denied.
  await assert.rejects(
    () => client.invoke(caller, actions.outlineAi, { id: presentation.id, text: "整理成三页" }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.plugin_permission",
  );
});

function createPptDom() {
  // The isolated module creates the stage and its controls.
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
  const decode = (raw: string) => raw.replaceAll("&quot;", "\"").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  class FakeEl extends EventTarget {
    readonly tagName: string;
    readonly attrs = new Map<string, string>();
    readonly childNodes: FakeEl[] = [];
    parentNode: FakeEl | null = null;
    value = ""; disabled = false; open = false; scrollTop = 0; offsetWidth = 0; type = ""; title = ""; checked = false; required = false;
    private _text = "";
    readonly style = { setProperty: (name: string, value: string) => Object.assign(this.style, { [name]: value }) };
    replaceWith(node: FakeEl) {
      const parent = this.parentNode;
      if (!parent) return;
      parent.childNodes.splice(parent.childNodes.indexOf(this), 1, node);
      node.parentNode = parent;
    }
    readonly dataset: Record<string, string | undefined>;
    readonly classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): boolean; contains(c: string): boolean };
    constructor(tag: string) {
      super();
      this.tagName = tag.toUpperCase();
      this.dataset = new Proxy({} as Record<string, string | undefined>, {
        get: (_, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
        set: (_, prop, val) => { if (typeof prop === "string") { if (val === undefined) this.attrs.delete("data-" + toKebab(prop)); else this.attrs.set("data-" + toKebab(prop), String(val)); } return true; },
        deleteProperty: (_, prop) => { if (typeof prop === "string") this.attrs.delete("data-" + toKebab(prop)); return true; },
        has: (_, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop)),
      });
      const classes = () => new Set((this.attrs.get("class") ?? "").split(/\s+/u).filter(Boolean));
      const writeClasses = (set: Set<string>) => { if (set.size) this.attrs.set("class", [...set].join(" ")); else this.attrs.delete("class"); };
      this.classList = {
        add: (...names) => { const s = classes(); for (const n of names) if (n) s.add(n); writeClasses(s); },
        remove: (...names) => { const s = classes(); for (const n of names) s.delete(n); writeClasses(s); },
        toggle: (name, force) => { const s = classes(); const next = force ?? !s.has(name); if (next) s.add(name); else s.delete(name); writeClasses(s); return next; },
        contains: name => classes().has(name),
      };
    }
    get hidden() { return this.attrs.has("hidden"); }
    set hidden(v: boolean) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
    get children() { return this.childNodes; }
    get lastElementChild(): FakeEl | null { return this.childNodes.at(-1) ?? null; }
    get parentElement() { return this.parentNode; }
    get textContent(): string { return this._text + this.childNodes.map(c => c.textContent).join(""); }
    set textContent(v: string) { this.childNodes.length = 0; this._text = String(v ?? ""); }
    get innerHTML() { return this._text; }
    set innerHTML(v: string) {
      this.childNodes.length = 0;
      this._text = "";
      parseInto(v, this);
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, val: string) { this.attrs.set(name, String(val)); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    toggleAttribute(name: string, force?: boolean) { const next = force ?? !this.attrs.has(name); if (next) this.attrs.set(name, ""); else this.attrs.delete(name); return next; }
    append(...nodes: (FakeEl | string)[]) {
      for (const node of nodes) {
        if (typeof node === "string") { this._text += node; continue; }
        if (node.tagName === "#FRAGMENT") { this.append(...node.childNodes); node.childNodes.length = 0; continue; }
        node.parentNode = this; this.childNodes.push(node);
      }
    }
    replaceChildren(...nodes: (FakeEl | string)[]) { this.childNodes.length = 0; this._text = ""; this.append(...nodes); }
    focus() {} scrollIntoView() {} showModal() { this.open = true; } close() { this.open = false; }
    matches(selector: string): boolean {
      const matchSimple = (el: FakeEl, sel: string): boolean => {
        let rest = sel;
        const tagMatch = /^([a-zA-Z0-9-]+)/u.exec(rest);
        if (tagMatch) { if (el.tagName !== tagMatch[1]!.toUpperCase()) return false; rest = rest.slice(tagMatch[0].length); }
        while (rest.length) {
          if (rest.startsWith(".")) {
            const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest);
            if (!m || !el.classList.contains(m[1]!)) return false;
            rest = rest.slice(m[0].length);
          } else if (rest.startsWith("[")) {
            const m = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/u.exec(rest);
            if (!m) return false;
            const val = el.attrs.get(m[1]!);
            const expected = m[2] ?? m[3] ?? m[4];
            if (val === undefined) return false;
            if (expected !== undefined && val !== expected) return false;
            rest = rest.slice(m[0].length);
          } else return false;
        }
        return true;
      };
      return selector.split(",").map(s => s.trim()).filter(Boolean).some(part => {
        const tokens = part.split(/\s+/u);
        if (!matchSimple(this, tokens.at(-1)!)) return false;
        let cur = this.parentNode;
        for (let i = tokens.length - 2; i >= 0; i--) {
          while (cur && !matchSimple(cur, tokens[i]!)) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    }
    closest(selector: string): FakeEl | null { for (let cur: FakeEl | null = this; cur; cur = cur.parentNode) if (cur.matches(selector)) return cur; return null; }
    querySelectorAll(selector: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => { for (const c of n.childNodes) { if (c.matches(selector)) out.push(c); walk(c); } };
      walk(this); return out;
    }
    querySelector(selector: string): FakeEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    override dispatchEvent(event: Event): boolean {
      const chain: FakeEl[] = [];
      for (let cur: FakeEl | null = this; cur; cur = cur.parentNode) { chain.push(cur); if (!event.bubbles) break; }
      for (const cur of chain) {
        Object.defineProperty(event, "target", { value: this, configurable: true });
        Object.defineProperty(event, "currentTarget", { value: cur, configurable: true });
        super.dispatchEvent.call(cur, event);
      }
      return !event.defaultPrevented;
    }
  }
  const docRoot = new FakeEl("div");
  const parseInto = (html: string, root: FakeEl) => {
    const stack: FakeEl[] = [root];
    const token = /<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/)?>|([^<]+)/gu;
    for (const m of html.matchAll(token)) {
      if (m[1]) {
        const closingTag = m[1]!.toUpperCase();
        while (stack.length > 1 && stack.at(-1)!.tagName !== closingTag) stack.pop();
        if (stack.length > 1) stack.pop();
        continue;
      }
      if (m[5]) { const text = decode(m[5]); if (text.trim()) stack.at(-1)!.append(text); continue; }
      const tag = m[2]!.toLowerCase(), rawAttrs = m[3] ?? "", selfClose = Boolean(m[4]) || VOID.has(tag);
      const el = new FakeEl(tag);
      for (const a of rawAttrs.matchAll(/([a-zA-Z0-9:-]+)(?:="([^"]*)")?/gu)) {
        const k = a[1]!, v = a[2] === undefined ? "" : decode(a[2]);
        el.attrs.set(k, v);
        if (k === "value") el.value = v;
        if (k === "type") el.type = v;
      }
      stack.at(-1)!.append(el);
      if (!selfClose) stack.push(el);
    }
  };
  const root = new FakeEl("section");
  docRoot.append(root);
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "zh" },
    querySelector: (sel: string) => docRoot.querySelector(sel),
    createElement: (tag: string) => new FakeEl(tag),
    createDocumentFragment: () => new FakeEl("#fragment"),
  });
  return { FakeEl, doc, docRoot, root };
}

test("Wave 2C PPT: outline is concurrent; the dialog keeps invalid and cut replies, persists empty slide title, and recovers from saveError", async t => {
  installHostUiText();
  assert.equal(actions.outline.action.scheduling, "concurrent", "P2: ppt.outline declares concurrent scheduling");
  const deckA: PptRecord = {
    id: "ppt-w2c", project_id: "p", title: "测试演示", description: "",
    color_primary: "#4f46e5", color_background: "#ffffff", color_text: "#111827",
    slides: [{ id: "s1", title: "首页", bullets: ["第一条"], notes: "", order: 1 }],
    version: 1, created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z",
  };
  let stored: PptRecord = structuredClone(deckA);
  let failSave = false;
  let truncated = false;
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const confirmCalls: string[] = [];

  const { FakeEl, doc, docRoot, root } = createPptDom();
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const flushTimers = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const stop = new AbortController();
  t.after(() => stop.abort());
  const win = new EventTarget();
  const molisWorkRequest = async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    const method = init?.method ?? "GET";
    const pathname = new URL(url, "http://local").pathname;
    calls.push({ method, url: pathname, body: init?.body });
    if (pathname.endsWith("/delete")) return { deleted: true };
    if (pathname.endsWith("/preview-ai")) {
      // As the action answers: the output limit's shared words before the format error's (`ppt/src/actions.ts`).
      throw Object.assign(new Error(pageText("zh", "ppt")(truncated ? "common.error.model-output-truncated" : "ppt.actions.invalid-outline")), { code: "ppt.invalid",
        body: { details: { json_invalid: true, truncated, text: "PAID_RAW_OUTLINE_REPLY" } } });
    }
    if (pathname === `/ppt/${deckA.id}`) {
      if (method === "POST") {
        if (failSave) throw Object.assign(new Error("Payload too large"), { status: 413, code: "http.too_large" });
        const body = init?.body ?? {};
        stored = {
          ...stored,
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(Array.isArray(body.slides) ? {
            slides: (body.slides as Array<Partial<PptRecord["slides"][number]> & { id: string }>).map((sl, i) => {
              const prev = stored.slides.find(existing => existing.id === sl.id);
              return { title: "", bullets: [], notes: "", ...prev, ...sl, order: i + 1 };
            }),
          } : {}),
          version: stored.version + 1,
        };
        return { presentation: stored };
      }
      return { presentation: stored };
    }
    return { items: [stored], next_cursor: null, ai_available: true };
  };
  const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
    document: doc, window: win, Element: FakeEl, HTMLElement: FakeEl, HTMLButtonElement: FakeEl, HTMLInputElement: FakeEl,
    HTMLTextAreaElement: FakeEl, HTMLDialogElement: FakeEl, HTMLSelectElement: FakeEl, CustomEvent, Event,
    AbortController, AbortSignal, URL, crypto, Error,
    CSS: { escape: (v: string) => v.replace(/["\\]/gu, "\\$&") },
    setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), console,
  });
  vm.runInContext(pageTextScript("zh", "ppt"), ctx);
  const host = {
    root,
    pluginId: PPT_PLUGIN_ID, projectId: () => "p", pluginRoute: (path: string) => path,
    scope: { signal: stop.signal, own: (fn: () => void) => stop.signal.addEventListener("abort", fn) },
    onRefresh: () => () => {},
    actionAvailability: async () => ({ available: true }),
    download: async () => true,
    confirmBox: async (dialog: { querySelector(selector: string): { textContent: string | null } | null }, _ok: unknown, run?: () => Promise<unknown>) => {
      confirmCalls.push(dialog.querySelector("[data-confirm-text]")?.textContent ?? "");
      if (run) await run();
      return true;
    },
  };
  (vm.runInContext(pageClientScript("ppt"), ctx) as (h: typeof host) => void)(host);
  await settle();

  // Open deckA.
  docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`)!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();

  // 1. P1-23: Adding a slide persists title: "" instead of localized "未命名幻灯片".
  docRoot.querySelector("[data-ppt-add-slide]")!.dispatchEvent(new Event("click", { bubbles: true }));
  flushTimers();
  await settle();
  assert.equal(stored.slides.length, 2);
  assert.equal(stored.slides[1]!.title, "", "newly added slide persists empty title rather than localized placeholder");

  // 2. P1-20: keep the model's reply in the open dialog. The output limit takes precedence over a format error.
  docRoot.querySelector("[data-ppt-outline-open]")!.dispatchEvent(new Event("click", { bubbles: true }));
  docRoot.querySelector('[data-ppt-outline-mode="ai"]')!.dispatchEvent(new Event("click", { bubbles: true }));
  const outlineTextarea = docRoot.querySelector("[data-ppt-outline-text]")!;
  outlineTextarea.value = "生成一份季度复盘大纲";
  const outlineDialog = docRoot.querySelector("[data-ppt-outline-dialog]")!;
  const outlineError = docRoot.querySelector("[data-ppt-outline-error]")!;
  for (truncated of [false, true]) {
    docRoot.querySelector("[data-ppt-outline-form]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(outlineDialog.open, true);
    assert.equal(outlineTextarea.value, "生成一份季度复盘大纲");
    const notice = pageText("zh", "ppt")(truncated ? "common.error.model-output-truncated" : "ppt.actions.invalid-outline");
    assert.equal(outlineError.textContent, notice + "PAID_RAW_OUTLINE_REPLY");
    assert.equal(stored.slides.length, 2);
  }
  docRoot.querySelector("[data-ppt-outline-close]")!.dispatchEvent(new Event("click", { bubbles: true }));

  // 3. P1-21: saveError clears on fresh edit; Back asks confirmation instead of trapping; Delete bypasses failed save.
  const titleInput = docRoot.querySelector("[data-ppt-title]")!;
  failSave = true;
  titleInput.value = "超长标题失败";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  flushTimers();
  await settle();
  assert.equal(docRoot.querySelector("[data-ppt-kept]")!.hasAttribute("data-draft-kept"), false);

  failSave = false;
  titleInput.value = "修复后保存";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  flushTimers();
  await settle();
  assert.equal(stored.title, "修复后保存", "fresh edit clears saveError and saves cleanly");
  assert.equal(docRoot.querySelector("[data-ppt-kept]")!.hasAttribute("data-draft-kept"), true);

  // Trigger saveError again -> Back confirms discard and closes editor (not trapped!).
  failSave = true;
  titleInput.value = "离开前失败";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  flushTimers();
  await settle();
  docRoot.querySelector("[data-ppt-back]")!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  assert.equal(docRoot.querySelector("[data-ppt-stage-workspace]")!.hidden, true, "Back exits editor after confirm despite saveError");
  assert.ok(confirmCalls.length >= 1, "Back asked leave-confirm");

  // Reopen, trigger saveError -> Delete posts /delete directly without calling save first.
  docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`)!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  titleInput.value = "删除前失败";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  flushTimers();
  await settle();
  calls.length = 0;
  docRoot.querySelector("[data-ppt-delete]")!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  assert.ok(calls.some(c => c.url.endsWith("/delete")), "Delete succeeds despite saveError");
  assert.equal(calls.some(c => c.method === "POST" && c.url === `/ppt/${deckA.id}`), false, "Delete does not call save before deleting");
});

test("P1-72: molis-work:model-ready localizes availability via text_key and falls back to ppt.outline.no-model without leaking ai.reason", async t => {
  const mount = async (sub: test.TestContext, textScript: string) => {
    const { FakeEl, doc, docRoot, root } = createPptDom();
    const win = new EventTarget();
    const stop = new AbortController();
    sub.after(() => stop.abort());
    const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
    let availability: ActionAvailability = { available: true };
    const molisWorkRequest = async () => ({ items: [], next_cursor: null, ai_available: true, ai_unavailable_reason: null });
    const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
      document: doc, window: win, Element: FakeEl, HTMLElement: FakeEl, HTMLButtonElement: FakeEl, HTMLInputElement: FakeEl,
      HTMLTextAreaElement: FakeEl, HTMLDialogElement: FakeEl, HTMLSelectElement: FakeEl, CustomEvent, Event,
      AbortController, AbortSignal, URL, crypto, Error,
      CSS: { escape: (v: string) => v.replace(/["\\]/gu, "\\$&") },
      setTimeout: () => 0, clearTimeout: () => {},
      molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), console,
    });
    vm.runInContext(textScript, ctx);
    const host = {
      root,
      pluginId: PPT_PLUGIN_ID, projectId: () => "p", pluginRoute: (path: string) => path,
      scope: { signal: stop.signal, own: (fn: () => void) => stop.signal.addEventListener("abort", fn) },
      onRefresh: () => () => {},
      actionAvailability: async () => availability,
      download: async () => true,
      confirmBox: async () => true,
    };
    (vm.runInContext(pageClientScript("ppt"), ctx) as (h: typeof host) => void)(host);
    await settle();
    const aiBtn = docRoot.querySelector('[data-ppt-outline-mode="ai"]')!;
    const reasonEl = docRoot.querySelector("[data-ppt-outline-ai-reason]")!;
    return async (next: ActionAvailability, expected: string | null, forbidden?: string) => {
      availability = next;
      doc.dispatchEvent(new Event("molis-work:model-ready"));
      await settle();
      if (expected === null) {
        assert.equal(aiBtn.disabled, false);
        assert.equal(aiBtn.title, "");
        assert.equal(reasonEl.hidden, true);
        assert.equal(reasonEl.textContent, "");
      } else {
        assert.equal(aiBtn.disabled, true);
        assert.equal(aiBtn.title, expected);
        assert.equal(reasonEl.hidden, false);
        assert.equal(reasonEl.textContent, expected);
        if (forbidden) {
          assert.equal(reasonEl.textContent.includes(forbidden), false);
          assert.equal(aiBtn.title.includes(forbidden), false);
        }
      }
    };
  };

  for (const locale of ["zh", "ja", "en"] as const) {
    await t.test(`${locale} with workbench and ppt packs`, async sub => {
      const words = pageText(locale, "ppt");
      const check = await mount(sub, pageTextScript(locale, "ppt"));
      const purpose = words("ppt.cap.outline-ai.title");
      const modelArgs = { page: "Models", purpose };
      await check(
        { available: false, code: "actions.plugin_permission", reason: "Plugin lacks model access", text_key: "common.error.forbidden" },
        words("common.error.forbidden"), "Plugin lacks model access",
      );
      await check(
        { available: false, code: "actions.forbidden", reason: "Caller lacks permission to generate an AI outline", text_key: "ppt.actions.model-unavailable-permission" },
        words("ppt.actions.model-unavailable-permission"), "Caller lacks permission",
      );
      await check(
        { available: false, code: "actions.model_required", reason: "No usable text model", text_key: "common.error.model-required" },
        words("common.error.model-required"), "No usable text model",
      );
      await check(
        { available: false, code: "actions.model_required", reason: "No usable text model",
          text_key: "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose", text_args: modelArgs },
        words("workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose", modelArgs), "No usable text model",
      );
      await check(
        { available: false, code: "actions.model_required", reason: "No usable text model", text_key: "missing.owner.key" },
        words("ppt.outline.no-model"), "No usable text model",
      );
      await check(
        { available: false, code: "actions.model_required", reason: "No usable text model" },
        words("ppt.outline.no-model"), "No usable text model",
      );
      await check({ available: true }, null);
    });
  }

  for (const locale of ["zh", "ja"] as const) {
    await t.test(`${locale} with ppt pack only falls back cleanly`, async sub => {
      const pack = shippedPagePack("ppt", locale);
      const pptWords = pageTextForPacks(locale, [pack]);
      const check = await mount(sub, pageTextScriptForPacks(locale, [pack]));
      await check(
        { available: false, code: "actions.model_required", reason: "No usable text model",
          text_key: "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose", text_args: { page: "Models", purpose: "Outline" } },
        pptWords("ppt.outline.no-model"), "No usable text model",
      );
      await check(
        { available: false, code: "actions.plugin_permission", reason: "Plugin lacks model access", text_key: "common.error.forbidden" },
        pptWords("ppt.outline.no-model"), "Plugin lacks model access",
      );
      await check(
        { available: false, code: "actions.forbidden", reason: "Caller lacks permission to generate an AI outline", text_key: "ppt.actions.model-unavailable-permission" },
        pptWords("ppt.actions.model-unavailable-permission"), "Caller lacks permission",
      );
    });
  }
});

test("P2-10 PPT: leaveDeck surfaces save failure note when user cancels discard and ignores AbortError", async t => {
  const { FakeEl, doc, docRoot, root } = createPptDom();
  const win = new EventTarget();
  const stop = new AbortController();
  t.after(() => stop.abort());
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const deckA = {
    id: "deck-leave", project_id: "p", title: "季度汇报", description: "",
    color_primary: "#2a6f97", color_background: "#fcfcfb", color_text: "#292a2e",
    slides: [{ id: "s1", title: "封面", bullets: ["要点"], notes: "", order: 1 }],
    version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z",
  };
  let saveFailure: Error | null = null;
  let confirmCalls = 0;
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const molisWorkRequest = async (url: string, init?: { method?: string }) => {
    const pathname = new URL(url, "http://local").pathname;
    if (pathname === `/ppt/${deckA.id}` && init?.method === "POST") {
      if (saveFailure) throw saveFailure;
      return { presentation: deckA };
    }
    if (pathname === `/ppt/${deckA.id}`) return { presentation: deckA };
    return { items: [deckA], next_cursor: null, ai_available: true };
  };
  const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
    document: doc, window: win, Element: FakeEl, HTMLElement: FakeEl, HTMLButtonElement: FakeEl, HTMLInputElement: FakeEl,
    HTMLTextAreaElement: FakeEl, HTMLDialogElement: FakeEl, HTMLSelectElement: FakeEl, CustomEvent, Event, DOMException,
    AbortController, AbortSignal, URL, crypto, Error,
    CSS: { escape: (v: string) => v.replace(/["\\]/gu, "\\$&") },
    setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), console,
  });
  vm.runInContext(pageTextScript("zh", "ppt"), ctx);
  const host = {
    root,
    pluginId: PPT_PLUGIN_ID, projectId: () => "p", pluginRoute: (path: string) => path,
    scope: { signal: stop.signal, own: (fn: () => void) => stop.signal.addEventListener("abort", fn) },
    onRefresh: () => () => {},
    actionAvailability: async () => ({ available: true }),
    download: async () => true,
    confirmBox: async () => { confirmCalls += 1; return false; },
  };
  (vm.runInContext(pageClientScript("ppt"), ctx) as (h: typeof host) => void)(host);
  await settle();

  docRoot.querySelector(`[data-ppt-id="${deckA.id}"]`)!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();

  // 1. Save fails when clicking Back without prior autosave failure -> cancelling discard leaves error note visible.
  const titleInput = docRoot.querySelector("[data-ppt-title]")!;
  const note = docRoot.querySelector("[data-ppt-note]")!;
  note.hidden = true;
  note.textContent = "";
  saveFailure = Object.assign(new Error("演示文稿保存受限"), { status: 413, code: "http.too_large" });
  titleInput.value = "未保存的标题";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  docRoot.querySelector("[data-ppt-back]")!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  assert.equal(confirmCalls, 1, "asked before discarding failed save");
  assert.equal(docRoot.querySelector("[data-ppt-stage-workspace]")!.hidden, false, "cancelling discard keeps deck open");
  assert.equal(note.hidden, false, "save failure note stays visible after user stays on deck");
  assert.equal(note.textContent, "演示文稿保存受限");

  // 2. AbortError during leaveDeck does not show a save failure note or open discard confirmation.
  note.hidden = true;
  note.textContent = "";
  saveFailure = Object.assign(new Error("Aborted"), { name: "AbortError" });
  titleInput.value = "再次编辑触发中止";
  titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  docRoot.querySelector("[data-ppt-back]")!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  assert.equal(confirmCalls, 1, "AbortError does not prompt discard confirmation");
  assert.equal(note.hidden, true, "AbortError does not surface a save failure note");
  assert.equal(note.textContent, "");
});

test("PPT sends the space kept at the end of a deck or slide title once, not again with the next save", async t => {
  const { FakeEl, doc, docRoot, root } = createPptDom();
  const stop = new AbortController(), timers = new Map<number, () => void>(), posts: Array<Record<string, unknown>> = [];
  t.after(() => stop.abort());
  let nextTimer = 1, stored = {
    id: "deck-space", project_id: "p", title: "季度", description: "", color_primary: "#2a6f97", color_background: "#fcfcfb", color_text: "#292a2e",
    slides: [{ id: "s1", title: "封面", bullets: ["要点"], notes: "", order: 1 }], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z",
  };
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const molisWorkRequest = async (url: string, init?: { method?: string; body?: { title?: string; slides?: typeof stored.slides } }) => {
    if (!new URL(url, "http://local").pathname.endsWith("/deck-space")) return { items: [stored], next_cursor: null, ai_available: true };
    if (init?.method === "POST") {
      posts.push(JSON.parse(JSON.stringify(init.body)));
      stored = { ...stored, title: (init.body?.title ?? stored.title).trim(), slides: (init.body?.slides ?? stored.slides).map(slide => ({ ...stored.slides[0]!, ...slide, title: (slide.title ?? stored.slides[0]!.title).trim() })), version: stored.version + 1 };
    }
    return { presentation: stored };
  };
  const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
    document: doc, window: new EventTarget(), Element: FakeEl, HTMLElement: FakeEl, HTMLButtonElement: FakeEl, HTMLInputElement: FakeEl,
    HTMLTextAreaElement: FakeEl, HTMLDialogElement: FakeEl, HTMLSelectElement: FakeEl, CustomEvent, Event, DOMException,
    AbortController, AbortSignal, URL, crypto, Error, CSS: { escape: (v: string) => v },
    setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; }, clearTimeout: (id: number) => { timers.delete(id); },
    molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), console,
  });
  vm.runInContext(pageTextScript("zh", "ppt"), ctx);
  (vm.runInContext(pageClientScript("ppt"), ctx) as (host: unknown) => void)({
    root, pluginId: PPT_PLUGIN_ID, projectId: () => "p", pluginRoute: (path: string) => path, onRefresh: () => () => {},
    scope: { signal: stop.signal, own: (fn: () => void) => stop.signal.addEventListener("abort", fn) }, actionAvailability: async () => ({ available: true }),
  });
  await settle();
  docRoot.querySelector('[data-ppt-id="deck-space"]')!.dispatchEvent(new Event("click", { bubbles: true }));
  await settle();
  const type = async (selector: string, value: string) => {
    const field = docRoot.querySelector(selector)!;
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const due = [...timers.values()];
    timers.clear();
    for (const fn of due) fn();
    await settle();
  };
  await type("[data-ppt-title]", "季度汇报 ");
  await type("[data-ppt-slide-title]", "封面页 ");
  assert.deepEqual([posts[0]!.title, posts[1]!.edited, docRoot.querySelector("[data-ppt-title]")!.value], ["季度汇报 ", ["s1"], "季度汇报 "]);
  await type("[data-ppt-description]", "说明");
  const { title, edited, slides, description } = posts.at(-1)!;
  assert.deepEqual({ title, edited, slides, description }, { title: undefined, edited: [], slides: undefined, description: "说明" }, "a rename made elsewhere is not put back");
});

test("P1-21 PPT: createDeck checks fresh version before data-stage-new, 409 discard-changed clears it, and deleteDeck closes editor even when data-stage-new clears in flight", async t => {
  const { FakeEl, doc, docRoot, root } = createPptDom();
  const stop = new AbortController();
  t.after(() => stop.abort());
  const deckOf = (id: string, title: string, version: number) => ({
    id, project_id: "p", title, description: "", color_primary: "#2a6f97", color_background: "#fcfcfb", color_text: "#292a2e",
    slides: [{ id: `s-${id}`, title: "封面", bullets: [], notes: "", order: 1 }], version,
    updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z",
  });
  let listDecks = [deckOf("d0", "现有", 1)];
  let createdDeck = deckOf("d1", "", 1);
  let freshDeck = deckOf("d1", "", 1);
  let deleteMode: "409" | "clear-in-flight" = "409";
  let confirmError: unknown = null;
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const molisWorkRequest = async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    const pathname = new URL(url, "http://local").pathname;
    if (pathname === "/ppt" && method === "POST") {
      listDecks = [freshDeck, ...listDecks.filter(row => row.id !== freshDeck.id)];
      return { presentation: createdDeck };
    }
    if (pathname === "/ppt" && method === "GET") return { items: listDecks, next_cursor: null, ai_available: true };
    if (pathname.endsWith("/delete")) {
      if (deleteMode === "409") throw Object.assign(new Error("discard changed"), { status: 409, code: "ppt.conflict" });
      root.removeAttribute("data-stage-new");
      return { deleted: true };
    }
    return { presentation: listDecks[0] };
  };
  const ctx = vm.createContext({
    ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: setImmediate,
    document: doc, window: new EventTarget(), Element: FakeEl, HTMLElement: FakeEl, HTMLButtonElement: FakeEl, HTMLInputElement: FakeEl,
    HTMLTextAreaElement: FakeEl, HTMLDialogElement: FakeEl, HTMLSelectElement: FakeEl, CustomEvent, Event, DOMException,
    AbortController, AbortSignal, URL, crypto, Error, CSS: { escape: (v: string) => v },
    setTimeout, clearTimeout,
    molisWorkRequest: Object.assign(molisWorkRequest, FAILURE_VIEW), console,
  });
  vm.runInContext(pageTextScript("zh", "ppt"), ctx);
  (vm.runInContext(pageClientScript("ppt"), ctx) as (host: unknown) => void)({
    root, pluginId: PPT_PLUGIN_ID, projectId: () => "p", pluginRoute: (path: string) => path, onRefresh: () => () => {},
    scope: { signal: stop.signal, own: (fn: () => void) => stop.signal.addEventListener("abort", fn) },
    actionAvailability: async () => ({ available: true }),
    confirmBox: async (_dialog: unknown, _ok: unknown, run?: () => Promise<unknown>) => {
      confirmError = null;
      if (run) {
        try { await run(); }
        catch (error) { confirmError = error; return false; }
      }
      return true;
    },
  });
  await settle();

  const clickNew = async () => {
    docRoot.querySelector("[data-ppt-new]")!.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
  };
  const clickDiscard = async () => {
    docRoot.querySelector("[data-ppt-delete][data-stage-discard-new]")!.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
  };

  // 1. Version advanced during loadList -> data-stage-new stays off.
  createdDeck = deckOf("d-stale", "", 1);
  freshDeck = deckOf("d-stale", "别处已改", 2);
  await clickNew();
  assert.equal(root.hasAttribute("data-stage-new"), false, "stale version after loadList does not set data-stage-new");
  assert.equal(docRoot.querySelector("[data-ppt-title]")!.value, freshDeck.title);

  // 2. Fresh create sets data-stage-new; 409 discard-changed removes data-stage-new.
  createdDeck = deckOf("d-409", "", 1);
  freshDeck = deckOf("d-409", "", 1);
  await clickNew();
  assert.equal(root.hasAttribute("data-stage-new"), true);
  deleteMode = "409";
  await clickDiscard();
  assert.ok(confirmError);
  assert.equal(root.hasAttribute("data-stage-new"), false, "409 discard-changed clears data-stage-new");

  // 3. Delete success closes editor even if data-stage-new was cleared in flight.
  createdDeck = deckOf("d-del", "", 1);
  freshDeck = deckOf("d-del", "", 1);
  await clickNew();
  assert.equal(root.hasAttribute("data-stage-new"), true);
  deleteMode = "clear-in-flight";
  await clickDiscard();
  assert.equal(docRoot.querySelector("[data-ppt-stage-workspace]")!.hidden, true, "editor closes on delete success without requiring data-stage-new");
});

test("the directory lists presentations by last edit", async t => {
  installHostUiText();
  const db = memoryPluginDatabase(PPT_DATABASE.schema);
  t.after(() => db.close());
  const store = new PptStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Workshop outline" });

  const id = pptManifest.plugin_uuid;
  const action = pptManifest.actions!.find(item => item.capability_id === "ppt.directory.list")!;
  const handlers = createPptActionHandlers(ownPartitionStores(run => run(store)));
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
      id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: pptManifest.name }, availability: { available: true } }],
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
        .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
    }],
  });
  await runWithLocale("zh", () => runWithRegisteredText(pluginPackageText(pptManifest)!, async () => {
    assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 2 }), {
      tools: { page: "directory", search: { key: "common.directory-list.search" } },
      sections: [{ rows: [{ id: first.id, title: "Workshop outline", kind: "presentation" }, { id: blank.id, title: "未命名演示稿", kind: "presentation" }] }], more: 0,
    });
  }));
});

// W5-01-PPT-STORE-01: the unique declaration is the library in each partition (U2), and the narrow SQL port reads and writes through one store.
test("W5-01-PPT-STORE-01: one PPT declaration and one SQL port under the partition's library", async t => {
  assert.equal(pptManifest.databases?.partition, PPT_DATABASE);
  const home = await mkdtemp(join(tmpdir(), "ppt-store-"));
  const store = openPptStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PptStore>(run => run(store));
  const deck = await stores.write(current => current.create({ title: "Store port" }));
  assert.equal(stores.read(current => current.get(deck.id)).title, "Store port");
  assert.deepEqual(stores.read(current => current.list()).map(item => item.id), [deck.id]);
});

// W5-01-PPT-STORE-02: the production seam rolls back the deck and the receipt together when a copy or receive fails halfway.
test("W5-01-PPT-STORE-02: a failed copy or receive leaves no half deck or receipt", async t => {
  const home = await mkdtemp(join(tmpdir(), "ppt-store-rollback-"));
  const store = openPptStore(home, "a"), target = openPptStore(home, "b");
  const db = new DatabaseSync(partitionLibraryFile(home, "a", PPT_PLUGIN_ID)), targetDb = new DatabaseSync(partitionLibraryFile(home, "b", PPT_PLUGIN_ID));
  t.after(async () => { db.close(); targetDb.close(); store.close(); target.close(); await rm(home, { recursive: true, force: true }); });
  const source = store.create({ title: "Source" });
  targetDb.exec("CREATE TRIGGER fail_copy BEFORE INSERT ON idempotency_records WHEN NEW.idempotency_key = 'copy-fail' BEGIN SELECT RAISE(ABORT, 'fixture copy failure'); END");
  assert.throws(() => target.putRecord(store.exportRecord(source.id).record, "copy-fail"), /fixture copy failure/u);
  assert.deepEqual(target.list(), []);
  assert.equal(Number((targetDb.prepare("SELECT COUNT(*) AS n FROM idempotency_records").get() as { n: number }).n), 0);
  db.exec("CREATE TRIGGER fail_receive BEFORE INSERT ON idempotency_records WHEN NEW.operation LIKE '%:receive' BEGIN SELECT RAISE(ABORT, 'fixture receive failure'); END");
  assert.throws(() => store.receive("r1", "From workflow", [{ title: "Slide", bullets: ["point"], notes: "" }]), /fixture receive failure/u);
  assert.deepEqual(store.list().map(item => item.id), [source.id]);
  const receipts = db.prepare("SELECT COUNT(*) AS n FROM idempotency_records").get() as { n: number };
  assert.equal(Number(receipts.n), 0);
});

// W5-01-PPT-STORE-03: the authority wait comes before the callback, so a refusal never enters the write.
test("W5-01-PPT-STORE-03: a refused wait does not enter the write", async t => {
  const home = await mkdtemp(join(tmpdir(), "ppt-store-refused-"));
  const store = openPptStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PptStore>(run => run(store));
  let entered = false;
  await assert.rejects(stores.write(() => { entered = true; return 0; }, { before: async () => { throw new Error("refused"); } }), /refused/u);
  assert.equal(entered, false);
  assert.deepEqual(store.list(), []);
});

// C14: PPT storage and personal-space sync keep full deck/slide titles, descriptions, notes, and >12 long bullets without cap rejection or truncation.
test("C14: PPT store and sync replication preserve content past the former 80/2000/12/200 caps", async t => {
  const root = await mkdtemp(join(tmpdir(), "ppt-c14-sync-"));
  const homeA = join(root, "a"), homeB = join(root, "b");
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  ensureStorageSpace(homeA, space);
  ensureStorageSpace(homeB, space);
  const storeA = openPptSyncStore(homeA, "personal");
  const storeB = openPptSyncStore(homeB, "personal");
  t.after(async () => { storeA.close(); storeB.close(); await rm(root, { recursive: true, force: true }); });
  const context: AggregateReplicaContext = {
    spaceId: space.spaceId, authorize() {}, canUploadProject: () => true,
    project: () => ({ title: "个人空间" }), hasArtifact: () => true,
  };
  const replicaA = storeA.replica(context), replicaB = storeB.replica(context);
  const wide = (n: number) => "🟢".repeat(n);
  const title = "标" + wide(120);
  const description = "说" + wide(2500);
  const slideTitle = "页" + wide(120);
  const bullets = Array.from({ length: 16 }, (_, index) => `要${index + 1}` + wide(240));
  const notes = "备" + wide(2500);
  const created = storeA.create({ title });
  const updated = storeA.update(created.id, { description, slides: [{ id: "s1", title: slideTitle, bullets, notes }] });
  assert.equal(updated.title, title);
  assert.equal(updated.description, description);
  assert.equal(updated.slides[0]!.title, slideTitle);
  assert.deepEqual(updated.slides[0]!.bullets, bullets);
  assert.equal(updated.slides[0]!.notes, notes);
  const mutation = replicaA.next();
  assert.ok(mutation);
  const event: SyncEvent = { ...mutation, revision: 1 };
  replicaA.acknowledge(mutation.key, mutation.operationId, event.revision);
  replicaB.receive(event);
  assert.deepEqual(replicaB.conflicts(), []);
  const synced = storeB.get(created.id);
  assert.equal(synced.title, title);
  assert.equal(synced.description, description);
  assert.equal(synced.slides[0]!.title, slideTitle);
  assert.deepEqual(synced.slides[0]!.bullets, bullets);
  assert.equal(synced.slides[0]!.notes, notes);
});

// A 演示稿 has one kind name everywhere (repository-anti-corruption §9.5 #8).
test("every PPT action names a 演示稿 by the one kind it is read, searched and placed by", () => {
  const named = new Set((pptManifest.actions ?? []).flatMap(definition => [
    ...(definition.action.subject_kinds ?? []),
    ...((definition.action as { search_source?: { kinds: Array<{ kind: string }> } }).search_source?.kinds ?? []).map(entry => entry.kind),
  ]));
  named.delete(ARTIFACT_SUBJECT_KIND);
  assert.deepEqual([...named], [PPT_SUBJECT_KIND]);
});
