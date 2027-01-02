// Pictures and charts on slides (batch 123-3a): kept once beside the deck, refreshed only when asked, frozen in a version and in the file.
import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { bindActionClient, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createPptCharts } from "../plugins/native/ppt/dist/charts.js";
import { datasetActions, datasetContentActions, DATASET_ACTION_PERMISSIONS, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { PPT_ARTIFACT_TYPE_ID, type PptChart, type PptRecord } from "@molis-ai/molis-work-plugin-ppt/contract";
import { buildPptx, chartMarks, pptActions, PPT_ACTION_PERMISSIONS, PPT_DATABASE, PPT_PLUGIN_ID, PptStore, slideBoxes } from "@molis-ai/molis-work-plugin-ppt";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import type { SyncBlobSource } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPptStore } from "./fixtures/plugin-sync-stores.js";
import { openTestHome } from "./fixtures/test-home.js";

const { unzipSync, strFromU8 } = createRequire(new URL("../plugins/native/ppt/package.json", import.meta.url))("fflate") as {
  unzipSync(bytes: Uint8Array): Record<string, Uint8Array>; strFromU8(bytes: Uint8Array): string;
};

/** One pixel each, so a picture is told from another by its bytes. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const GIF = "R0lGODlhAgABAIAAAP///wAAACwAAAAAAgABAAACAgQKADs=";

function openStore(t: TestContext) {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(PPT_DATABASE.schema);
  const store = new PptStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.inTransaction ? run() : db.transaction(run).immediate());
  const pictures = () => db.prepare<unknown[], { presentation_id: string; id: string }>("SELECT presentation_id, id FROM presentation_pictures ORDER BY id").all();
  return { store, pictures };
}

const CHART: PptChart = { title: "各场人数", points: [{ label: "黄昏", value: "165" }, { label: "夜场", value: "41.5" }], total: "206.5", taken_at: "2026-12-22T06:00:00.000Z",
  source: { table: { provider_id: "table-plugin", item_id: "table-1", title: "报名表" }, group: { key: "show", title: "场次" }, value: { key: "people", title: "人数" } } };
/** The same chart where it no longer knows its table. */
const DETACHED: PptChart = { ...CHART, source: { group: CHART.source.group, value: CHART.source.value } };

test("a write of a deck, its creation and its deletion are taken back with their pictures, and refused after a later edit", t => {
  const { store, pictures } = openStore(t), { id } = store.create({ title: "放映介绍" });
  const deck = store.update(id, { slides: [{ title: "一" }, { title: "二" }] }), [one, two] = deck.slides.map(slide => slide.id) as [string, string];
  store.addPicture(id, one, PNG, "月色");
  const seen = () => ({ deck: store.fixed(id), slides: store.get(id).slides.map(slide => [slide.id, slide.image?.id]) });
  const undone = (write: () => { version: number }) => {
    const before = seen(), { version } = write();
    assert.notDeepEqual(seen(), before);
    store.restore(id, version);
    assert.deepEqual(seen(), before);
  };
  undone(() => store.addPicture(id, one, GIF, "新图"));
  undone(() => store.setCharts(id, new Map([[two, { chart: CHART }]])));
  undone(() => store.update(id, { color_text: "#000000", slides: [{ id: two, title: "只剩这页" }] }));
  assert.equal(pictures().length, 1);

  const first = store.update(id, { title: "改一次" });
  store.update(id, { title: "又改" });
  assert.throws(() => store.restore(id, first.version), { code: "ppt.conflict" });
  assert.equal(store.get(id).title, "又改", "the later edit stays");

  const before = seen(), deleted = store.delete(id);
  assert.deepEqual([store.list(), pictures()], [[], []]);
  store.restore(id, deleted);
  assert.deepEqual(seen(), before);
  assert.throws(() => store.restore(id, deleted), { code: "ppt.conflict" });

  const blank = store.create({});
  assert.equal(store.restore(blank.id, blank.version), undefined);
  const received = store.receive("delivery", "收到", [{ title: "一" }]);
  assert.throws(() => store.restore(id), { code: "ppt.conflict" }, "without a version only a creation is taken back");
  assert.equal(store.restore(received.id), undefined);
  assert.throws(() => store.get(blank.id), { code: "ppt.not_found" });
});

test("a picture is kept with its deck once, stays through edits that do not name it, and goes when no slide shows it", t => {
  const { store, pictures } = openStore(t);
  const deck = store.create({ title: "放映介绍" }), slide = deck.slides[0]!.id;
  assert.throws(() => store.addPicture(deck.id, slide, Buffer.from("<svg/>").toString("base64"), ""), { code: "ppt.invalid", text_key: "ppt.image.unsupported" });
  assert.throws(() => store.addPicture(deck.id, "gone", PNG, ""), { code: "ppt.not_found", text_key: "ppt.error.slide-gone" });
  for (const [source, byte] of [[PNG, 4], [PNG, 12], [GIF, 3]] as const) {
    const bad = Buffer.from(source, "base64");
    bad[byte] = bad[byte]! ^ 128;
    assert.throws(() => store.addPicture(deck.id, slide, bad.toString("base64"), ""), { code: "ppt.invalid" });
  }
  const truncated = Buffer.from("ffd8ffc000110800040004", "hex");
  assert.throws(() => store.addPicture(deck.id, slide, truncated.toString("base64"), ""), { code: "ppt.invalid" });
  assert.deepEqual(pictures(), [], "a refused picture leaves nothing behind");
  const added = store.addPicture(deck.id, slide, GIF, " 月色 "), image = added.slides[0]!.image!;
  assert.deepEqual({ ...image, id: "" }, { id: "", alt: "月色", width: 2, height: 1 });
  assert.deepEqual({ ...store.picture(deck.id, image.id) }, { media_type: "image/gif", data: GIF }, "the type is what the bytes are");
  const words = store.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: ["东门"], notes: "" }] });
  assert.deepEqual(words.slides[0]!.image, image, "a save of the words says nothing about the picture");
  const renamed = store.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: ["东门"], notes: "", image: { id: image.id, alt: "河岸" } }] });
  assert.equal(renamed.slides[0]!.image!.alt, "河岸");
  assert.equal(store.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: ["东门"], notes: "", image: { id: image.id, alt: "river " } }] }).slides[0]!.image!.alt, "river ", "what is being typed is not trimmed");
  const replaced = store.addPicture(deck.id, slide, PNG, "新图");
  assert.deepEqual(store.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: ["东门"], notes: "", image: { id: image.id, alt: "旧图的说明" } }] }).slides[0]!.image, replaced.slides[0]!.image, "words for a picture that was replaced do not take the new one off");
  assert.deepEqual(pictures().map(row => row.id), [replaced.slides[0]!.image!.id], "the replaced picture's bytes are gone");
  store.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: [], notes: "", image: null }] });
  assert.deepEqual([store.get(deck.id).slides[0]!.image, pictures()], [undefined, []]);
  store.addPicture(deck.id, slide, PNG, "");
  store.delete(deck.id);
  assert.deepEqual(pictures(), [], "a deleted deck takes its pictures along");
});

test("a removed slide put back has its picture and its chart again, for as long as the removal can be undone", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T06:00:00.000Z") });
  const { store, pictures } = openStore(t);
  const deck = store.create({ title: "放映介绍" }), words = (title: string) => ({ title, bullets: [], notes: "" });
  const [first, second] = store.update(deck.id, { slides: [words("One"), words("Two")] }).slides;
  assert.ok(first && second);
  store.addPicture(deck.id, second.id, PNG, "月色");
  const whole = store.setCharts(deck.id, new Map([[second.id, { chart: CHART }]]));
  const seen = (record: PptRecord) => record.slides.map(({ id, title, image, chart }) => ({ id, title, image, chart }));
  const slides = [{ id: first.id, ...words("One") }, { id: second.id, ...words("Two"), image: whole.slides[1]!.image, chart: whole.slides[1]!.chart }];
  for (const round of [1, 2]) {
    store.update(deck.id, { slides: slides.slice(0, 1) });
    assert.deepEqual(pictures(), [], "no slide of the deck shows it");
    const back = store.update(deck.id, { slides });
    assert.deepEqual(seen(back), seen(whole), "round " + round);
    assert.equal(store.picture(deck.id, back.slides[1]!.image!.id).data, PNG);
  }
  // Only what the store itself took off comes back: figures named by a save for a slide it never had are not taken.
  const made = store.update(deck.id, { slides: [...slides, { id: "stranger", ...words("Three"), image: { id: "other", alt: "" }, chart: CHART }] }).slides[2]!;
  assert.deepEqual([made.image, made.chart], [undefined, undefined]);
  store.update(deck.id, { slides: slides.slice(0, 1) });
  t.mock.timers.tick(10 * 60_000 + 1);
  assert.equal(store.update(deck.id, { slides }).slides[1]!.image, undefined, "past that time it is gone for good");
});

test("a save never writes figures: it can rename a chart or take it off", t => {
  const { store } = openStore(t);
  const deck = store.create({ title: "" }), slide = deck.slides[0]!.id;
  assert.equal(store.update(deck.id, { slides: [{ id: slide, title: "人数", chart: { ...CHART, title: "编的" } }] }).slides[0]!.chart, undefined, "a chart that was not read from a table is not taken from a save");
  store.setCharts(deck.id, new Map([[slide, { chart: CHART }]]));
  const forged = { ...CHART, title: "周六各场人数", points: [{ label: "黄昏", value: "9999" }] };
  const kept = store.update(deck.id, { slides: [{ id: slide, title: "人数", chart: forged }] }).slides[0]!.chart!;
  assert.deepEqual(kept, { ...CHART, title: "周六各场人数" });
  // Read from the table while someone else put another chart there: that one stays.
  assert.deepEqual(store.setCharts(deck.id, new Map([[slide, { chart: { ...CHART, total: "1" }, expected: CHART }]])).slides[0]!.chart, kept);
  assert.equal(store.update(deck.id, { slides: [{ id: slide, title: "人数", chart: { title: "" } }] }).slides[0]!.chart!.title, "", "a title can be emptied");
  assert.equal(store.update(deck.id, { slides: [{ id: slide, title: "人数", chart: null }] }).slides[0]!.chart, undefined);
});

test("a copy and a move carry pictures and charts; a copy's picture is its own", t => {
  const { store, pictures } = openStore(t), other = openStore(t);
  const deck = store.create({ title: "放映介绍" }), slide = deck.slides[0]!.id;
  store.addPicture(deck.id, slide, PNG, "月色");
  const full = store.setCharts(deck.id, new Map([[slide, { chart: CHART }]])), { record } = store.exportRecord(deck.id);
  const wrongSize = JSON.parse(String(record.slides_json));
  wrongSize[0].image.width += 1;
  assert.throws(() => other.store.putRecord({ ...record, slides_json: JSON.stringify(wrongSize) }, "copy-0"), { code: "ppt.invalid" });
  const copy = other.store.putRecord(record, "copy-1");
  assert.notEqual(copy.slides[0]!.image!.id, full.slides[0]!.image!.id);
  assert.deepEqual([copy.slides[0]!.chart, other.store.fixed(copy.id).slides], [DETACHED, store.fixed(deck.id).slides], "a copy, like a fixed version, does not say which table the figures are from");
  const moved = other.store.putRecord(record, "move-1", deck.id);
  assert.deepEqual(moved.slides, full.slides);
  assert.deepEqual(other.store.putRecord(record, "move-1", deck.id), moved, "the same move sent again finds itself");
  assert.equal(other.store.removeCarried(deck.id, String(moved.version)), true);
  assert.deepEqual(other.pictures().map(row => row.presentation_id), [copy.id]);
  assert.equal(pictures().length, 1);
  assert.throws(() => other.store.putRecord({ ...record, pictures_json: "[]" }, "copy-2"), { code: "ppt.invalid" }, "a slide without its picture's bytes is refused whole");
});

test("a slide two writers changed keeps one picture for both of its copies, and the deck can still be moved", t => {
  const { store, pictures } = openStore(t), other = openStore(t);
  const deck = store.create({ title: "放映介绍" }), slide = deck.slides[0]!.id, read = store.addPicture(deck.id, slide, PNG, "月色");
  store.update(deck.id, { read_version: read.version, edited: [slide], slides: [{ id: slide, title: "助理写的", bullets: [], notes: "" }] });
  const both = store.update(deck.id, { read_version: read.version, edited: [slide], slides: [{ id: slide, title: "本人写的", bullets: [], notes: "" }] });
  assert.deepEqual(both.slides.map(({ title, image }) => [title, image?.id]), [["本人写的", read.slides[0]!.image!.id], ["助理写的", read.slides[0]!.image!.id]]);
  assert.equal(pictures().length, 1);
  assert.deepEqual(other.store.putRecord(store.exportRecord(deck.id).record, "move-1", deck.id).slides, both.slides);
  assert.equal(other.store.putRecord(store.exportRecord(deck.id).record, "copy-1").slides.length, 2);
});

test("another device gets the pictures and charts; a picture's bytes travel once, whatever the words around it", async t => {
  const root = mkdtempSync(join(tmpdir(), "ppt-visuals-sync-")), space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  const homes = ["a", "b"].map(name => { const home = join(root, name); ensureStorageSpace(home, space); return openPptStore(home, "personal"); }) as [ReturnType<typeof openPptStore>, ReturnType<typeof openPptStore>];
  t.after(() => { for (const store of homes) store.close(); rmSync(root, { recursive: true, force: true }); });
  const context = { spaceId: space.spaceId, authorize() {}, canUploadProject: () => true, project: () => ({ title: "个人空间" }), hasArtifact: () => true };
  const [from, to] = homes, [sender, receiver] = [from.replica(context), to.replica(context)], sent = new Map<string, SyncBlobSource>();
  let revision = 0;
  const send = async () => {
    const mutation = sender.next()!, { value, blobs } = await from.binding!.content!.encode(mutation.key, mutation.value);
    const fresh = blobs.filter(blob => !sent.has(blob.digest));
    for (const blob of blobs) sent.set(blob.digest, blob);
    sender.acknowledge(mutation.key, mutation.operationId, ++revision);
    assert.ok(!JSON.stringify(value).includes(PNG));
    const decoded = await to.binding!.content!.decode(mutation.key, value, async ({ digest }) => sent.get(digest)!.bytes as Uint8Array);
    receiver.receive({ ...mutation, value: decoded, revision });
    assert.deepEqual(receiver.conflicts(), []);
    return fresh.filter(blob => Buffer.from(blob.bytes as Uint8Array).toString("base64") === PNG).length;
  };
  const deck = from.create({ title: "放映介绍" }), slide = deck.slides[0]!.id;
  from.addPicture(deck.id, slide, PNG, "月色");
  from.setCharts(deck.id, new Map([[slide, { chart: CHART }]]));
  const mutation = sender.next()!;
  const malformed = { ...mutation.value as object, children: { presentation_pictures: [null] } };
  await assert.rejects(async () => from.binding!.content!.encode(mutation.key, malformed), { code: "ppt.invalid" });
  assert.equal(await send(), 1);
  assert.deepEqual(to.fixed(deck.id), from.fixed(deck.id));
  from.update(deck.id, { slides: [{ id: slide, title: "封面", bullets: [], notes: "" }] });
  assert.equal(await send(), 0, "the words changed, the picture did not");
  assert.deepEqual([to.get(deck.id).slides[0]!.title, to.fixed(deck.id)], ["封面", from.fixed(deck.id)]);
});

test("everything drawn on a slide stays inside its place, whatever the names, the count and the signs", () => {
  const words = { locale: "zh-CN", blank: "（空）", rows: "行数", rest: (count: number) => `其他 ${count} 项` };
  const point = (label: string, value: string | null) => ({ label, value });
  const cases = [[point("Long title".repeat(1_000), "1e999"), point("small", "1e-999"), point("low", "-1e999")], [point("黄昏", "165"), point("夜场", "41")], [point("a", "-3"), point("b", "2")], [point("只有一项", "0")], [point("空", null)], [],
    Array.from({ length: 12 }, (_, index) => point(`一个很长很长很长很长很长的街道名字 ${index}`, String(index * 1_000_000 - 3)))];
  for (const image of [undefined, { width: 4000, height: 20 }, { width: 20, height: 4000 }]) for (const hasWords of [true, false]) for (const points of cases) {
    const boxes = slideBoxes({ image, chart: { ...CHART, points } }, hasWords), chart = boxes.chart!;
    for (const box of [chart, boxes.image, boxes.words].filter(box => box !== null)) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 960 && box.y + box.height <= 540);
    if (image) assert.ok(Math.abs(boxes.image!.width / boxes.image!.height - image.width / image.height) < .01 * (image.width / image.height), "a picture is never stretched");
    for (const mark of chartMarks({ ...CHART, points }, chart, words)) {
      assert.ok(mark.x >= -.01 && mark.y >= -.01 && mark.x + mark.width <= chart.width + .01 && mark.y + mark.height <= chart.height + .01, JSON.stringify([points.length, mark, chart]));
    }
  }
});

test("the largest value stands out; the bar for all the others never does", () => {
  const words = { locale: "zh-CN", blank: "", rows: "", rest: () => "其他" };
  const strong = (points: PptChart["points"]) => chartMarks({ ...CHART, points }, { width: 800, height: 300 }, words).flatMap(mark => mark.kind === "bar" ? [mark.tone === "strong"] : []);
  assert.deepEqual(strong([{ label: "a", value: null }, { label: "b", value: "-1" }]), [false, true]);
  assert.deepEqual(strong([{ label: "a", value: "9007199254740992" }, { label: "b", value: "9007199254740993" }]), [false, true]);
  assert.deepEqual(strong([{ label: "a", value: "9" }, { label: "b", value: "12" }, { label: "", value: "500", rest: 40 }]), [false, true, false]);
});

/** Slides, tables and documents in one project, each as the person uses it. */
async function project(t: TestContext) {
  const { host, createProject } = await openTestHome(t);
  const { reference } = await createProject("放映", [PPT_PLUGIN_ID, DATASET_PLUGIN_ID, PAGES_PLUGIN_ID]);
  const person = await host.localPersonContext(reference);
  const as = (more: Partial<ActionCallContext> = {}) => bindActionClient(host.actionClient(reference), () => ({ ...person, project_id: reference.project_id,
    permissions: [...new Set([...person.permissions, ...PPT_ACTION_PERMISSIONS, ...DATASET_ACTION_PERMISSIONS, ...PAGES_ACTION_PERMISSIONS])], ...more }));
  const client = as(), { presentation: deck } = await client.invoke(pptActions.create, { title: "放映介绍" }), slide_id = deck.slides[0]!.id;
  const table = async (csv: string, title = "报名表") => {
    const { dataset: { id } } = await client.invoke(datasetActions.create, { title });
    const { dataset } = await client.invoke(datasetActions.import, { id, csv }), { items: [source] } = await client.invoke(pptActions.chartTables, {});
    const key = (name: string) => dataset.columns.find(column => column.name === name)!.id;
    return { id, key, dataset, choice: { provider_id: source!.page_source.provider_id!, item_id: id } };
  };
  return { client, as, deck, slide_id, table };
}
const states = async (client: Awaited<ReturnType<typeof project>>["client"], id: string) => (await client.invoke(pptActions.checkCharts, { id })).charts.map(({ state }) => state);

test("a chart takes totals and bars together, including when groups span pages", async () => {
  const caller: ActionCallContext = { actor_id: "me", project_id: "p", principal: { kind: "human", entry: "workbench" }, audience: "workflow", permissions: DATASET_ACTION_PERMISSIONS };
  const reads: (string | undefined)[] = [];
  const unchanged = { rows: 2, sum: "0.3", hours: "0.2", name: "晚场" };
  let later = unchanged, paged = false;
  const { actions, boundActions } = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [{
    id: DATASET_PLUGIN_ID, actions: [datasetContentActions.list, datasetContentActions.summary!].map(action => ({
      ...action, provider: { provider_id: DATASET_PLUGIN_ID, kind: "plugin", title: "Tables" }, availability: { available: true } })),
    invoke: (_ref, input) => {
      const { by, cursor } = input as { by?: string; cursor?: string };
      reads.push(by);
      const sums = (sum: string) => [{ key: "hours", sum }];
      const item = { value: cursor ? later.name : "午场", row_count: paged ? 1 : 2, sums: sums(!paged ? "0.3" : cursor ? later.hours : "0.1") };
      return { title: "报名", columns: [{ key: "slot", title: "场次", numeric: false }, { key: "hours", title: "时长", numeric: true }],
        row_count: !by ? 1 : cursor ? later.rows : 2, sums: sums(cursor ? later.sum : "0.3"),
        groups: by ? { items: cursor && !later.hours ? [] : [item], next_cursor: paged && !cursor ? "next" : null } : null };
    },
  }] });
  const charts = createPptCharts({ ...boundActions, check: async () => {}, invoke: <Output>(ref: ActionReference, input: unknown) => actions.invoke(caller, ref, input) as Promise<Output> });
  const choice = { provider_id: DATASET_PLUGIN_ID, item_id: "signups", group_by: "slot" };
  const first = (await charts.read(choice)).chart!;
  assert.deepEqual([first.total, first.points, reads], ["2", [{ label: "午场", value: "2" }], ["slot"]]);
  paged = true;
  const { chart } = await charts.read(choice);
  assert.deepEqual([chart!.total, chart!.points], ["2", [{ label: "午场", value: "1" }, { label: "晚场", value: "1" }]]);
  const hours = { ...choice, value: "hours" };
  assert.deepEqual((await charts.read(hours)).chart!.points, [{ label: "午场", value: "0.1" }, { label: "晚场", value: "0.2" }]);
  // A missing group or a new row must invalidate counts as well.
  for (const change of [{ hours: "" }, { rows: 3 }]) {
    later = { ...unchanged, ...change };
    await assert.rejects(charts.read(choice), { code: "actions.output_invalid" });
  }
  for (const change of [{ rows: 3 }, { sum: "0.4" }, { hours: "0.4" }, { name: "午场" }]) {
    later = { ...unchanged, ...change };
    await assert.rejects(charts.read(hours), { code: "actions.output_invalid" });
  }
});

test("a chart adds up its table in code, keeps its figures while the table changes, and takes new ones only when refreshed", async t => {
  const { client, deck, slide_id, table } = await project(t);
  const { id, key, dataset, choice } = await table("姓名,场次,人数\n小组,黄昏,40\n周宁,夜场,2\n林夏,夜场,0.1\n陈默,夜场,0.2");
  const columns = (await client.invoke(pptActions.readChart, choice));
  assert.deepEqual([columns.title, columns.columns.map(({ title, numeric }) => [title, numeric]), columns.chart], ["报名表", [["姓名", false], ["场次", false], ["人数", true]], null]);
  const counted = await client.invoke(pptActions.readChart, { ...choice, group_by: key("场次") });
  assert.deepEqual(counted.chart!.points, [{ label: "黄昏", value: "1" }, { label: "夜场", value: "3" }], "without a column to add up, rows are counted");
  const { presentation } = await client.invoke(pptActions.setChart, { id: deck.id, slide_id, ...choice, group_by: key("场次"), value: key("人数") }), chart = presentation.slides[0]!.chart!;
  assert.deepEqual([chart.title, chart.points, chart.total], ["人数 · 按场次", [{ label: "黄昏", value: "40" }, { label: "夜场", value: "2.3" }], "42.3"]);
  assert.deepEqual(await states(client, deck.id), ["current"]);

  const { artifact } = await client.invoke(pptActions.artifactPin, { subject_id: deck.id });
  await client.invoke(datasetActions.edit, { id, read_version: dataset.version, rows: [{ id: dataset.rows[0]!.id, cells: { [key("人数")]: "75" } }], edited_cells: [{ row_id: dataset.rows[0]!.id, column_id: key("人数") }] });
  assert.deepEqual(await states(client, deck.id), ["changed"]);
  assert.deepEqual((await client.invoke(pptActions.get, { id: deck.id })).presentation.slides[0]!.chart, chart, "asking changes nothing");
  await client.invoke(pptActions.update, { id: deck.id, slides: [{ id: slide_id, title: "各场人数", chart: { title: "周六各场人数" } }] });
  const { presentation: refreshed, revision } = await client.invoke(pptActions.refreshCharts, { id: deck.id, slide_id });
  assert.equal(revision, refreshed.version, "new figures are a new version of the deck");
  assert.deepEqual([refreshed.slides[0]!.title, refreshed.slides[0]!.chart!.title, refreshed.slides[0]!.chart!.points[0]!.value, refreshed.slides[0]!.chart!.total], ["各场人数", "周六各场人数", "75", "77.3"], "only the figures are new");
  const again = await client.invoke(pptActions.refreshCharts, { id: deck.id });
  assert.deepEqual([again.presentation.version, again.revision], [refreshed.version, undefined], "the same figures read again change nothing");
  const frozen = await client.invoke(pptActions.artifactContinue, { request_id: "continue-1", artifact: { version_uuid: artifact.version_uuid, content_kind: "reference", content_ref: artifact.version_uuid,
    artifact_type_id: PPT_ARTIFACT_TYPE_ID, availability: "available" } } as never) as { open: { id: string } };
  const continued = (await client.invoke(pptActions.get, { id: frozen.open.id })).presentation;
  assert.equal(continued.slides[0]!.chart!.total, "42.3", "the fixed version keeps the figures it was fixed with");
  assert.deepEqual([continued.slides[0]!.chart!.source.table, await states(client, continued.id)], [undefined, ["detached"]]);
  assert.equal((await client.invoke(pptActions.refreshCharts, { id: continued.id })).presentation.version, continued.version, "there is nothing to read it from again");
  await assert.rejects(client.invoke(pptActions.refreshCharts, { id: continued.id, slide_id: continued.slides[0]!.id }), { code: "ppt.chart_source_missing", text_key: "ppt.chart.detached-refresh" });
  await assert.rejects(client.invoke(pptActions.artifactPin, { subject_id: deck.id, read_version: presentation.version }), { code: "ppt.seen_changed", text_key: "ppt.error.seen-changed" }, "a version of figures the person did not see is not fixed");

  // The column, then the table, go: the figures stay, and the reason is one a person can act on.
  await client.invoke(datasetActions.edit, { id, read_version: dataset.version + 1, columns: dataset.columns.filter(column => column.id !== key("场次")) });
  assert.deepEqual(await states(client, deck.id), ["missing"]);
  await assert.rejects(client.invoke(pptActions.refreshCharts, { id: deck.id }), { code: "ppt.chart_source_missing", text_key: "ppt.chart.column-missing" });
  await client.invoke(datasetActions.delete, { id });
  await assert.rejects(client.invoke(pptActions.refreshCharts, { id: deck.id }), { code: "ppt.chart_source_missing", text_key: "ppt.chart.table-missing" });
  assert.equal((await client.invoke(pptActions.get, { id: deck.id })).presentation.slides[0]!.chart!.total, "77.3");
});

test("a table the caller may not read is neither offered nor drawn, and a chart of it says it cannot be asked", async t => {
  const { client, as, deck, slide_id, table } = await project(t), { key, choice } = await table("场次,人数\n黄昏,40");
  await client.invoke(pptActions.setChart, { id: deck.id, slide_id, ...choice, group_by: key("场次"), value: key("人数") });
  const without = as({ audience: "agent", permissions: PPT_ACTION_PERMISSIONS.filter(permission => !permission.startsWith("dataset:")) });
  const listed = await without.invoke(pptActions.chartTables, {});
  assert.deepEqual([listed.items, Boolean(listed.unavailable_reason)], [[], true]);
  assert.deepEqual(await states(without, deck.id), ["stopped"]);
  await assert.rejects(without.invoke(pptActions.readChart, choice), { code: "ppt.chart_source_stopped", text_key: "ppt.chart.table-stopped" });
});

test("many values are drawn by size and the rest stand together, exactly added up", async t => {
  const { client, table } = await project(t);
  const { key, choice } = await table("街道,人数\n" + Array.from({ length: 60 }, (_, index) => `街道${index + 1},${index + 1}.1`).join("\n"));
  const { chart } = await client.invoke(pptActions.readChart, { ...choice, group_by: key("街道"), value: key("人数") });
  assert.equal(chart!.points.length, 12);
  assert.deepEqual([chart!.points[0], chart!.points.at(-1), chart!.total], [{ label: "街道60", value: "60.1" }, { label: "", value: "1229.9", rest: 49 }, "1836"]);
});

test("a document hands out the pictures kept in it and only counts the ones on the web", async t => {
  const { client, deck, slide_id } = await project(t);
  const image = (src: string, alt: string) => ({ type: "image", attrs: { src, alt } });
  const missingRef = "picture:" + "a".repeat(64);
  const { document } = await client.invoke(pagesActions.create, { title: "观影指南", body: { type: "doc", content: [image(`data:image/png;base64,${PNG}`, "河岸月色"), image(missingRef, "尚未到达"), image("https://example.com/map.png", "地图")] } } as never) as { document: { id: string } };
  const { items: [source] } = await client.invoke(pptActions.imageSources, {});
  assert.equal(source!.id, document.id);
  const { title, pictures, linked } = await client.invoke(pptActions.imagesIn, { page_id: document.id, page_source: source!.page_source as { provider_id: string; capability_id: string } });
  assert.deepEqual([title, pictures, linked], ["观影指南", [{ alt: "河岸月色", media_type: "image/png", data: PNG }], 2]);
  const { presentation } = await client.invoke(pptActions.addImage, { id: deck.id, slide_id, data_base64: pictures[0]!.data, alt: pictures[0]!.alt });
  await client.invoke(pagesActions.delete, { id: document.id });
  assert.deepEqual(await client.invoke(pptActions.readImage, { id: deck.id, image_id: presentation.slides[0]!.image!.id }), { media_type: "image/png", data_base64: PNG }, "the slide's picture is its own");
});

test("the PowerPoint file has the picture and the chart's figures, and nothing of where they came from", t => {
  const { store } = openStore(t);
  const deck = store.create({ title: "放映介绍" }), slide = deck.slides[0]!.id;
  store.update(deck.id, { slides: [{ id: slide, title: "各场人数", bullets: ["东门入场"], notes: "把余座留给现场观众" }, { id: "plain", title: "谢谢", bullets: [], notes: "" }] });
  store.addPicture(deck.id, slide, PNG, "河岸 & 月色");
  const saved: PptRecord = store.setCharts(deck.id, new Map([[slide, { chart: { ...CHART, points: [...CHART.points, { label: "", value: "3", rest: 4 }] } }]]));
  const words = { locale: "zh-CN", blank: "（空）", rows: "行数", rest: (count: number) => `其他 ${count} 项` };
  const files = unzipSync(buildPptx({ ...store.fixed(deck.id), updated_at: saved.updated_at }, words)), read = (name: string) => strFromU8(files[name]!);
  assert.deepEqual(Buffer.from(files["ppt/media/image1.png"]!).toString("base64"), PNG);
  assert.match(read("ppt/slides/_rels/slide1.xml.rels"), /Id="rId3"[^>]*Target="\.\.\/media\/image1\.png"/u);
  assert.doesNotMatch(read("ppt/slides/_rels/slide2.xml.rels"), /media/u);
  assert.match(read("[Content_Types].xml"), /Extension="png" ContentType="image\/png"/u);
  const xml = read("ppt/slides/slide1.xml"), texts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/gu)].map(found => found[1]);
  assert.match(xml, /descr="河岸 &amp; 月色"/u);
  assert.deepEqual(texts, ["各场人数", "东门入场", "各场人数", "人数 · 206.5", "165", "黄昏", "41.5", "夜场", "3", "其他 4 项"]);
  const all = Object.entries(files).filter(([name]) => !name.startsWith("ppt/media/")).map(([, bytes]) => strFromU8(bytes)).join("\n");
  for (const inside of [saved.slides[0]!.image!.id, "table-plugin", "table-1", "报名表", slide, CHART.taken_at]) assert.ok(!all.includes(inside), `${inside} stays in Molis Work`);
});
