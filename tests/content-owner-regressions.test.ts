import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime, person } from "./fixtures/home-runtime.js";
import assert from "node:assert/strict";
import { typedActionClient } from "./fixtures/typed-actions.js";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryForHome } from "@molis-ai/molis-work-app-local-host/testing";
import { createDatasetActionHandlers, createDatasetContentHandlers, datasetActions, datasetContentActions, datasetManifest, DATASET_ACTION_PERMISSIONS, type DatasetStore } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore, openPagesStore } from "./fixtures/plugin-home-stores.js";
import { createFormActionHandlers, formActions, formManifest, FORM_ACTION_PERMISSIONS, formResultsCsv } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { createPagesActionHandlers, createPagesContentHandlers, pagesActions, pagesContentActions, pagesManifest, PAGES_ACTION_PERMISSIONS, type PagesActionPorts } from "@molis-ai/molis-work-plugin-pages";
import { createPptActionHandlers, pptActions, pptManifest, PPT_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore } from "./fixtures/plugin-home-stores.js";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { createCogniaActionHandlers, cogniaActions, cogniaManifest, COGNIA_ACTION_PERMISSIONS, COGNIA_PLUGIN_ID } from "@molis-ai/molis-work-plugin-cognia";
import { openCogniaStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";

const paragraph = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

type Completion = (prompt: Parameters<NonNullable<PagesActionPorts["complete"]>>[0], options: Parameters<NonNullable<PagesActionPorts["complete"]>>[1]) => Promise<string>;
async function owners(t: TestContext, completion?: Completion) {
  const home = await mkdtemp(join(tmpdir(), "content-owner-"));
  const project = "content-project", service = new ActionService();
  const pages = openPagesStore(home, project), forms = openFormStore(home, project), datasets = openDatasetStore(home, project), ppt = openPptStore(home, project);
  t.after(async () => { pages.close(); forms.close(); datasets.close(); ppt.close(); await rm(home, { recursive: true, force: true }); });
  const modelAvailability = () => completion ? { available: true as const } : { available: false as const, code: "actions.connection_required", reason: "No test model" };
  const provider = (manifest: Pick<typeof pagesManifest, "plugin_uuid" | "name">) => ({ provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" as const, project_id: project });
  service.registerProvider({ provider: provider(pagesManifest), definitions: pagesManifest.actions!, handlers: [
    ...createPagesActionHandlers({ ...ownPartitionStores(run => run(pages)), modelAvailability, ...(completion ? { complete: async (prompt, options) => ({ text: await completion(prompt, options), validateResult: () => {} }) } : {}), prepareImport: async () => { throw new Error("Import is not used by this fixture"); } }),
    ...createPagesContentHandlers(ownPartitionStores(run => run(pages))),
  ] });
  service.registerProvider({ provider: provider(formManifest), definitions: Object.values(formActions),
    handlers: createFormActionHandlers({ ...ownPartitionStores(run => run(forms)), modelAvailability }) });
  const datasetStores = ownPartitionStores<DatasetStore>(run => run(datasets));
  service.registerProvider({ provider: provider(datasetManifest), definitions: datasetManifest.actions!, handlers: [
    ...createDatasetActionHandlers({ ...datasetStores, modelAvailability }), ...createDatasetContentHandlers(datasetStores),
  ] });
  const caller: ActionCallContext = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project,
    permissions: [...new Set([...PAGES_ACTION_PERMISSIONS, ...FORM_ACTION_PERMISSIONS, ...DATASET_ACTION_PERMISSIONS, ...PPT_ACTION_PERMISSIONS])] };
  return { home, project, service, caller, bound: bindActionClient(service, () => caller), pages, forms, datasets, ppt, provider };
}

test("W2-18-DATASET-SCHEMA-01 B-D2: a headerless CSV is refused without touching the table; a CSV header of any length imports whole, and quoted cells keep their line breaks and quotes", async t => {
  const f = await owners(t);
  const { dataset } = await f.bound.invoke(datasetActions.create, { title: "Existing" });
  // A CSV with no header is still refused, and the refusal leaves the nonempty table and its public reads untouched.
  const before = (await f.bound.invoke(datasetActions.import, { id: dataset.id, csv: 'Name,Note\r\nAlice,"first\nsecond, ""quoted"""' })).dataset;
  const { columns, rows, ...summary } = before;
  for (const csv of ["", "\ufeff"]) {
    await assert.rejects(f.bound.invoke(datasetActions.import, { id: dataset.id, csv }), { code: "dataset.invalid" });
    assert.deepEqual((await f.bound.invoke(datasetActions.get, { id: dataset.id })).dataset, before);
    assert.deepEqual((await f.bound.invoke(datasetActions.list, {})).items, [{ ...summary, column_count: columns.length, row_count: rows.length, fixed_ordinal: 0 }]);
  }
  for (const header of ["A".repeat(81), "🟢".repeat(81)]) {
    const imported = (await f.bound.invoke(datasetActions.import, { id: dataset.id, csv: header + '\r\n"left\nright, ""quote"""' })).dataset;
    assert.equal(imported.columns[0]!.name, header, "the header is the column name, not cut");
    assert.equal(imported.rows[0]!.cells[imported.columns[0]!.id], 'left\nright, "quote"');
  }
});

test("W2-18-DATASET-SCHEMA-02 B-D2: Forms with a long question title or many questions convert whole, the answers and CSV stay, and a refused delivery leaves no table or receipt", async t => {
  const f = await owners(t);
  for (const questions of [[{ id: "long", title: "L".repeat(81) }], Array.from({ length: 41 }, (_, index) => ({ id: `q${index}`, title: `Question ${index + 1}` }))]) {
    const form = f.forms.receive("form-" + questions.length, "Original form", questions);
    f.forms.submit(form.id, Object.fromEntries(questions.map(question => [question.id, "kept answer"])), { source: "preview", requestId: "answers-" + questions.length });
    const answers = f.forms.listSubmissions(form.id), csv = formResultsCsv(form, answers);
    const file = join(f.home, `answers-${questions.length}.csv`); await writeFile(file, csv);
    const received = await f.bound.invoke(datasetContentActions.receive, { title: "Responses", body: csv, source: "Form", request_id: `workflow:instance-${questions.length}:0` });
    const table = f.datasets.get(received.subject.id);
    for (const question of questions) assert.ok(table.columns.some(column => column.name === question.title), `column ${question.title.slice(0, 12)} kept whole`);
    assert.ok(Object.values(table.rows[0]!.cells).includes("kept answer"));
    assert.deepEqual(f.forms.listSubmissions(form.id), answers);
    assert.equal(await readFile(file, "utf8"), csv);
  }
  // A delivery that is not a CSV with a header is refused atomically: no table, no receipt, and the same request id stays usable (W4-6-02).
  const before = f.datasets.list();
  const input = { title: "Responses", body: "\ufeff", source: "Form", request_id: "workflow:instance-refused:0" };
  await assert.rejects(f.bound.invoke(datasetContentActions.receive, input), { code: "dataset.invalid" });
  assert.deepEqual(f.datasets.list(), before);
  const received = await f.bound.invoke(datasetContentActions.receive, { ...input, body: "Name,Answer\nAlice,usable" });
  const table = f.datasets.get(received.subject.id);
  assert.deepEqual(table.columns.map(column => column.name), ["Name", "Answer"]);
  assert.deepEqual(Object.values(table.rows[0]!.cells), ["Alice", "usable"]);
});

test("AC-T2-01 AC-T2-02 AC-T2-03 AC-T2-04: sending another batch of form responses appends unique rows to its original table", async t => {
  const f = await owners(t);
  const form = f.forms.receive("form-batches", "回访问卷", [{ id: "name", title: "姓名" }]);
  const submit = (name: string, requestId?: string) =>
    f.forms.submit(form.id, { name }, { source: "preview", requestId });
  const csv = () => formResultsCsv(form, f.forms.listSubmissions(form.id));
  const receive = (requestId: string, body = csv()) => f.bound.invoke(datasetContentActions.receive, {
    title: "答卷", body, url: "molis-source://form/" + form.id, request_id: requestId,
  });
  const get = async (id: string) => (await f.bound.invoke(datasetActions.get, { id })).dataset;
  submit("甲", "answer-1");
  submit("乙", "answer-2");
  const { subject: { id } } = await receive("first-batch");
  assert.deepEqual(f.datasets.list().map(table => table.id), [id]);
  const first = await get(id);
  const requestId = first.columns[0]!;
  assert.equal(requestId.name, "request_id");
  assert.deepEqual(first.rows.map(row => row.cells[requestId.id]).sort(), ["answer-1", "answer-2"]);
  assert.equal((await receive("first-batch")).subject.id, id);

  const withColumn = (await f.bound.invoke(datasetActions.generate, { id, prompt: "人工审核备注" })).dataset;
  const manual = withColumn.columns.at(-1)!;
  const annotated = (await f.bound.invoke(datasetActions.update, {
    id,
    rows: withColumn.rows.map((row, index) => index === 0 ? { ...row, cells: { ...row.cells, [manual.id]: "已电话回访" } } : row),
  })).dataset;
  submit("丙", "answer-3");
  const fallback = submit("丁");
  const body = csv();
  const incoming = body.trimEnd() + "\r\nanswer-3,duplicate-time,试填,重复答卷";
  assert.equal((await receive("second-batch", incoming)).subject.id, id);
  const appended = await get(id);
  assert.deepEqual(appended.columns, annotated.columns);
  assert.deepEqual(appended.rows.slice(0, 2), annotated.rows);
  assert.deepEqual(appended.rows.map(row => row.cells[requestId.id]).sort(), ["answer-1", "answer-2", "answer-3", fallback.id].sort());
  assert.deepEqual(appended.rows.slice(2).map(row => row.cells[manual.id]), ["", ""]);
  assert.deepEqual(f.datasets.list().map(table => table.id), [id]);

  assert.equal((await receive("no-new-answers")).subject.id, id);
  assert.equal((await get(id)).version, appended.version);
  await f.bound.invoke(datasetActions.delete, { id });
  const rebuilt = (await receive("after-delete")).subject.id;
  assert.notEqual(rebuilt, id);
  assert.deepEqual(f.datasets.list().map(table => table.id), [rebuilt]);
  assert.equal((await receive("after-rebuild")).subject.id, rebuilt);
});

test("W2-18-FORM-ANSWER-01: the owner checks required answers for every declared id and keeps a long answer whole (B2 F2)", async t => {
  const f = await owners(t);
  const { form } = await f.bound.invoke(formActions.create, { title: "Answer boundary" });
  const configured = (await f.bound.invoke(formActions.update, { id: form.id, questions: [{ id: "constructor", title: "Required text", required: true }] })).form;
  await assert.rejects(f.bound.invoke(formActions.submit, { id: configured.id, answers: {}, source: "preview", request_id: "missing" }), { code: "form.invalid" });
  assert.equal(f.forms.listSubmissions(form.id).length, 0);
  await f.bound.invoke(formActions.submit, { id: configured.id, answers: { constructor: "x".repeat(4001) }, source: "preview", request_id: "valid" });
  await f.bound.invoke(formActions.submit, { id: configured.id, answers: { constructor: "x".repeat(4001) }, source: "preview", request_id: "valid" });
  assert.equal(f.forms.listSubmissions(form.id).length, 1);
  assert.equal(f.forms.listSubmissions(form.id)[0]!.answers.constructor, "x".repeat(4001));
});

test("W2-18-PAGES-EXPORT-01: the public content consumer receives every cell paragraph and card/mention fact", async t => {
  const f = await owners(t);
  const rich = { type: "doc" as const, content: [
    { type: "table", content: [{ type: "table_row", content: [{ type: "table_cell", content: [paragraph("First cell paragraph").content[0], paragraph("Second cell paragraph").content[0]] }] }] },
    { type: "task_card", attrs: { title: "Call Alice", description: 'Keep "quoted" detail', status: "doing", due: "2026-11-03" } },
    { type: "event_card", attrs: { title: "Launch meeting", at: "2026-11-05" } },
    { type: "page_ref", attrs: { title: "Source page", page_id: "source" } },
    { type: "paragraph", content: [{ type: "page_mention", attrs: { title: "Another page", page_id: "another" } }] },
  ] };
  const { document } = await f.bound.invoke(pagesActions.create, { title: "Rich source", body: rich });
  const result = await f.bound.invoke(pagesContentActions.read, { item_id: document.id });
  for (const fact of ["First cell paragraph", "Second cell paragraph", "Call Alice", 'Keep "quoted" detail', "进行中", "2026-11-03", "Launch meeting", "2026-11-05", "Source page", "Another page"]) assert.ok(result.body.includes(fact), fact);
  assert.match(result.body, /First cell paragraph<br>Second cell paragraph/);
});

test("W2-18-PAGES-SOURCES-01: selected Pages documents are handed over whole, generate once and link real Pages", async t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("pages") }));
  let prompt = "", calls = 0;
  const f = await owners(t, async (input, control) => { await control.beforeDispatch?.(); prompt = JSON.stringify(input); calls++; return "# Combined\nOnly adopted evidence."; });
  const a = f.pages.create({ title: "A".repeat(300), body: paragraph("Prefix A " + "a".repeat(1700) + " END_A") });
  const b = f.pages.create({ title: "B".repeat(300), body: paragraph("Prefix B " + "b".repeat(1700) + " END_B") });
  const snapshots = [a, b];
  const prepared = await f.bound.invoke(pagesActions.fragmentOffers, { request_id: "confirmed-sources", fragment: {
    object: { kind: "pages_document", id: a.id, version: a.version, title: a.title }, granularity: "objects",
    targets: snapshots.map((record, index) => ({ kind: "object" as const, role: "object" as const, ref: { kind: "pages_document", id: record.id, version: record.version, title: record.title },
      text: record.title + "\n" + (index ? "Prefix B " + "b".repeat(1700) + " END_B" : "Prefix A " + "a".repeat(1700) + " END_A") })),
  } });
  const offer = prepared.offers.find(item => item.offer_id === "synthesize")!;
  assert.ok(offer);
  await f.service.invoke(f.caller, offer.action, offer.input);
  await f.service.invoke(f.caller, offer.action, offer.input);
  assert.equal(calls, 1);
  assert.match(prompt, /END_A/); assert.match(prompt, /END_B/); assert.doesNotMatch(prompt, /"truncated"/);
  const generated = f.pages.list().find(record => record.id !== a.id && record.id !== b.id)!;
  const text = (await f.bound.invoke(pagesContentActions.read, { item_id: generated.id })).body;
  assert.doesNotMatch(text, /已截断的节选/);
  assert.ok(text.includes("a".repeat(1700) + " END_A") && text.includes("b".repeat(1700) + " END_B"), "the document keeps both sources whole");
  for (const source of snapshots) assert.ok(text.includes(`openPlugin=${builtinPluginUuid("pages")}&openItem=${source.id}`));
  assert.doesNotMatch(text, new RegExp(String.raw`openPlugin=${builtinPluginUuid("inbox")}&openItem=pages`));
  assert.deepEqual(f.pages.get(a.id), a); assert.deepEqual(f.pages.get(b.id), b);
});

test("W2-18-COGNIA-EFFECT-01: only the originating grant is revoked during real IO; no staged preview is written", async t => {
  const home = await mkdtemp(join(tmpdir(), "cognia-origin-"));
  // Cognia's library in the personal space (batch 108: one per partition).
  const store = openCogniaStore(home), db = openPartitionLibraryDatabase(home, "personal", COGNIA_PLUGIN_ID), service = new ActionService();
  t.after(async () => { db.close(); store.close(); await rm(home, { recursive: true, force: true }); });
  const entered = deferred(), release = deferred(), grants = new Set(Object.values(cogniaActions).map(action => action.capability_id));
  const check = (reference?: { capability_id: string }) => { if (reference && !grants.has(reference.capability_id)) throw new ActionError("actions.forbidden", "Origin grant revoked", { text_key: "" }); };
  const caller: ActionCallContext = { actor_id: "knowledge-owner", project_id: "personal", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: COGNIA_ACTION_PERMISSIONS,
    validate_authority: check, assert_authority_current: check };
  const vault = join(home, "vault"); await mkdir(vault);
  await writeFile(join(vault, "vault.md"), "# Fixed evidence\nActual bytes read before the barrier.");
  const runtime = await serveHomeRuntime(t), space = await runtime.personal([builtinPluginUuid("cognia")]);
  assert.equal((await runtime.request(`/projects/${space.project_id}/api/plugins/${cogniaManifest.plugin_uuid}/library`)).status, 200, "the personal space's Cognia is running");
  const reader = person(["cognia:read", "cognia:write", "directory:read"], space.project_id);
  const grant = await directoryForHome(runtime.home).select({plugin_id: cogniaManifest.plugin_uuid, project_id: space.project_id, actor_id: reader.actor_id}, async () => ({status: "picked", path: vault}));
  assert.ok(grant);
  let scans = 0;
  service.registerProvider({ provider: { provider_id: cogniaManifest.plugin_uuid, title: "Cognia", kind: "plugin", project_id: "personal" }, definitions: cogniaManifest.actions!, handlers: createCogniaActionHandlers({
    ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions, model: () => ({}), ai: () => ({}), actions: bindActionClient(service, () => caller),
    scan: async (grantId, path, signal) => { scans++; const scanned = await typedActionClient(runtime.host.actionClient(space.reference)).invoke({...reader, signal}, cogniaActions.scan, {grant_id: grantId, path}); entered.resolve(); await release.promise; return scanned; },
  }) });
  const counts = () => ["cognia_previews", "cognia_materials", "cognia_sources"].map(table => Number((db.prepare(`SELECT count(*) AS total FROM ${table}`).get() as { total: number }).total));
  const before = counts(), bound = bindActionClient(service, () => caller);
  const input = { grant_id: grant.grant_id, path: ".", kind: "markdown" as const };
  const external = bindActionClient(service, () => ({ ...caller, actor_id: "external-client", audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: "external-client" } }));
  await assert.rejects(external.invoke(cogniaActions.previewDirectory, input), { code: "actions.forbidden" });
  await assert.rejects(external.invoke(cogniaActions.scan, { grant_id: grant.grant_id, path: "." }), { code: "actions.forbidden" });
  assert.equal(scans, 0, "MCP cannot enter directory IO even with a person's valid directory grant");
  assert.deepEqual(counts(), before);
  const pending = bound.invoke(cogniaActions.previewDirectory, input);
  await entered.promise; grants.delete(cogniaActions.previewDirectory.capability_id); release.resolve();
  await assert.rejects(pending, { code: "actions.forbidden" }); assert.deepEqual(counts(), before);
  assert.equal(scans, 1); assert.ok(grants.has(cogniaActions.scan.capability_id), "only the originating preview grant was revoked");
  grants.add(cogniaActions.previewDirectory.capability_id);
  const preview = await bound.invoke(cogniaActions.previewDirectory, input);
  await bound.invoke(cogniaActions.commit, { preview_id: preview.preview.id });
  assert.equal(scans, 2);
  assert.equal(store.materials().length, 1); assert.match(store.materials()[0]!.body, /Actual bytes read before the barrier/);
});

for (const refusal of ["revoke", "cancel", "disable", "edit"] as const) test(`W2-18-PPT-01: local Pages outline ${refusal === "edit" ? "keeps an edit made" : "preserves the original deck on " + refusal} during source reading`, async t => {
  const f = await owners(t), entered = deferred(), release = deferred(), controller = new AbortController();
  let revoked = false;
  const check = (reference?: { capability_id: string }) => { if (revoked && reference?.capability_id === pptActions.outline.capability_id) throw new ActionError("mcp.permission_revoked", "Origin revoked", { text_key: "" }); };
  const context: ActionCallContext = { ...f.caller, signal: controller.signal, validate_authority: check, assert_authority_current: check };
  const stop = f.service.registerProvider({ provider: f.provider(pptManifest), definitions: Object.values(pptActions), handlers: createPptActionHandlers({
    ...ownPartitionStores(run => run(f.ppt)), readPage: async (id, caller) => {
      const page = await bindActionClient(f.service, () => caller).invoke(pagesContentActions.read, { item_id: id });
      entered.resolve(); await release.promise; return { title: page.title, body: page.body };
    },
  }) });
  const source = f.pages.create({ title: "Source", body: paragraph("## Generated slide\n- exact bullet") });
  const original = f.ppt.create({ title: "Original" });
  const pending = bindActionClient(f.service, () => context).invoke(pptActions.outline, { id: original.id, page_id: source.id });
  await entered.promise;
  const expected = refusal === "edit" ? f.ppt.update(original.id, { description: "External draft" }) : original;
  if (refusal === "revoke") revoked = true;
  if (refusal === "cancel") controller.abort();
  if (refusal === "disable") stop();
  release.resolve();
  if (refusal === "edit") {
    // The outline lands on the deck as it is now: the edit made while the source was read stays (decision 70).
    const landed = (await pending).presentation;
    assert.deepEqual([landed.description, landed.slides.at(-1)!.title], [expected.description, "Generated slide"]);
  } else {
    await assert.rejects(pending, { revoke: { code: "mcp.permission_revoked" }, cancel: { name: "AbortError" }, disable: { code: "actions.provider_changed" } }[refusal]);
    assert.deepEqual(f.ppt.get(original.id), expected);
  }
  assert.deepEqual(f.pages.get(source.id), source);
});

test("W2-18-PPT-03: title-only slides survive append; a genuinely empty starter and explicit replace still work", async t => {
  const f = await owners(t);
  f.service.registerProvider({ provider: f.provider(pptManifest), definitions: Object.values(pptActions), handlers: createPptActionHandlers({ ...ownPartitionStores(run => run(f.ppt)) }) });
  const created = f.ppt.create({ title: "Deck" });
  const titled = f.ppt.update(created.id, { slides: [{ id: created.slides[0]!.id, title: "Original heading", bullets: [], notes: "" }] });
  const appended = await f.bound.invoke(pptActions.outline, { id: titled.id, text: "## Added\n- bullet", replace: false });
  assert.equal(appended.presentation.slides[0]!.id, titled.slides[0]!.id);
  assert.equal(appended.presentation.slides[0]!.title, "Original heading"); assert.equal(appended.presentation.slides.length, 2);
  const replaced = await f.bound.invoke(pptActions.outline, { id: titled.id, text: "## Replacement\n- one", replace: true });
  assert.deepEqual(replaced.presentation.slides.map(slide => slide.title), ["Replacement"]);
  const empty = f.ppt.create({ title: "Empty" });
  const filled = await f.bound.invoke(pptActions.outline, { id: empty.id, text: "## First\n- one", replace: false });
  assert.equal(filled.presentation.slides.length, 1); assert.equal(filled.presentation.slides[0]!.title, "First");
});

test("form conversion keeps duplicate headings, translated metadata and numeric answers in their original columns", async t => {
  const f = await owners(t);
  const form = f.forms.receive("cold-rooms", "温度", [{ id: "first", title: "温度" }, { id: "second", title: "温度" }]);
  const send = async (request_id: string, translate: boolean) => {
    const reply = await f.bound.invoke(formActions.csv, { id: form.id, dataset: true });
    assert.equal(reply.mime_type, "application/json");
    const table = JSON.parse(reply.content);
    if (translate) { table.header[1] = "Time"; table.header[2] = "Source"; }
    const result = await f.bound.invoke(datasetContentActions.receive, {
      title: "答卷", url: "molis-source://form/" + form.id, body: JSON.stringify(table), request_id,
    });
    return f.datasets.get(result.subject.id);
  };
  f.forms.submit(form.id, { first: "-18", second: "10" }, { source: "preview", requestId: "a" });
  const first = await send("one", false);
  assert.equal(first.columns[3]!.type, "number");
  assert.equal(first.rows[0]!.cells[first.columns[3]!.id], "-18");
  assert.match((await f.bound.invoke(formActions.csv, { id: form.id })).content, /,-18,/u);
  assert.match((await f.bound.invoke(datasetActions.export, { id: first.id })).csv, /,-18,/u);
  await f.bound.invoke(formActions.update, { id: form.id, questions: [...form.questions].reverse().map(({ id, type, title, required, options }) => ({ id, type, title, required, ...(options ? { options: [...options] } : {}) })) });
  f.forms.submit(form.id, { first: "-20", second: "11" }, { source: "preview", requestId: "b" });
  const again = await send("two", true);
  assert.equal(again.id, first.id);
  assert.deepEqual(again.columns, first.columns);
  assert.equal(again.rows.length, 2);
  assert.deepEqual(first.columns.slice(3).map(column => again.rows[1]!.cells[column.id]), ["-20", "11"]);
});
