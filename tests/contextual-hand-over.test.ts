import assert from "node:assert/strict";
import test from "node:test";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { handOver, handOverPlaces } from "../apps/local-host/dist/contextual/hand-over.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

// 119-3: something let go on the desktop's edge wheel goes to an entry whose `accepts` takes a file. The Host lists those entries, reads
// the file from its owner, lets the entry's own `prepare` compute the input, makes the Item and keeps its undo. No plugin is named in it.

interface Place { action: { capability_id: string; provider_id: string }; intake_id: string; title: string; hint: string }
interface Made { made: { subject?: { kind: string; id: string }; undo_token?: string; error?: string }[] }
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const b64 = (text: string) => Buffer.from(text).toString("base64");

/** One space of a real Home, over the same routes the desktop shell calls. */
function spaceOf(home: TestHome, project: TestProject) {
  const prefix = `/projects/${encodeURIComponent(project.project_id)}`, client = home.host.actionClient(project.reference);
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "pages:read"] };
  let sequence = 0;
  return {
    places: async () => (await home.web.get<{ places: Place[] }>(`${prefix}/api/contextual/places`)).places,
    shelve: async (body: Record<string, unknown>) => (await home.web.post<{ item: { item_id: string } }>("/api/platform/shelf/items", body)).item.item_id,
    give: (place: Place, what: { text: string } | { items: string[] }, request_id = `drop-${++sequence}`) => home.web.post<Made>(`${prefix}/api/contextual/hand-over`, {
      action: place.action, intake_id: place.intake_id, request_id, ...("text" in what ? what : { subjects: what.items.map(id => ({ kind: "shelf_item", id })) }) }),
    read: <T>(capability_id: string, input: unknown) => client.invoke(person, { capability_id }, input) as Promise<T>,
    undo: (undo_token: string) => home.web.post(`${prefix}/api/contextual/undo`, { undo_token }),
  };
}

test("119-3 a file dropped on 待办 or 文档 is made there at once, and taken back whole", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: async (): Promise<never> => assert.fail("no model is asked"), functions: { env: {} } } });
  const space = spaceOf(home, await home.createProject("映会", [builtinPluginUuid("todo"), builtinPluginUuid("pages")])), { read } = space;
  const places = await space.places();
  assert.deepEqual(places.map(({ title, hint }) => [title, hint]).sort(), [["待办", "建一条待办，标题用文件名"], ["文档", "存成一篇文档，放进这个项目"]]);
  const todo = places.find(place => place.title === "待办")!, pages = places.find(place => place.title === "文档")!;
  const todos = async () => (await read<{ items: { id: string; title: string; notes: string; sources: { subject: unknown }[] }[] }>("todo.items.list", { view: "all" })).items;
  const documents = async () => (await read<{ items: { id: string; title: string }[] }>("pages.list", {})).items;
  const document = async (id: string) => (await read<{ document: { title: string; body: { content: { type: string; attrs?: Record<string, unknown>; content?: { text?: string }[] }[] } } }>("pages.get", { id })).document;

  const plan = await space.shelve({ filename: "场地平面图.png", bytes_base64: PNG, mime: "image/png" });
  const { made: [task] } = await space.give(todo, { items: [plan] });
  assert.equal(task!.error, undefined);
  const [kept] = await todos();
  assert.deepEqual([kept!.title, kept!.notes, kept!.sources[0]!.subject], ["场地平面图.png", "", { kind: "shelf_item", id: plan }], "named after the file, which it finds again on the Shelf");
  await space.undo(task!.undo_token!);
  assert.deepEqual(await todos(), []);

  const { made: [picture] } = await space.give(pages, { items: [plan] });
  const held = await document(picture!.subject!.id);
  assert.deepEqual([held.title, held.body.content[0]!.type, held.body.content[0]!.attrs!.src], ["场地平面图.png", "image", `data:image/png;base64,${PNG}`]);
  await space.undo(picture!.undo_token!);
  assert.deepEqual(await documents(), []);

  const notes = await space.shelve({ filename: "场地说明.md", bytes_base64: b64("# 露台\n\n周六 18:00 起供电。"), mime: "text/markdown" });
  const { made: [written] } = await space.give(pages, { items: [notes] });
  const page = await document(written!.subject!.id);
  assert.equal(page.title, "露台", "read the way 导入 reads it");
  assert.match(JSON.stringify(page.body), /周六 18:00 起供电。/u);

  // Several files: each its own; one that cannot be read says why and stops none.
  const heavy = await space.shelve({ filename: "海报.png", bytes_base64: Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(1_300_000, 7)]).toString("base64"), mime: "image/png" });
  const mixed = await space.give(pages, { items: [heavy, notes] });
  assert.match(mixed.made[0]!.error!, /^海报\.png 放不进文档/u);
  assert.ok(mixed.made[1]!.subject);

  // Words from another app go as they are, with no Shelf in between and nothing claimed as their source.
  const { made: [said] } = await space.give(todo, { text: "请自备延长线\n插座离水边三米以上" });
  assert.ok(said!.undo_token);
  const [errand] = await todos();
  assert.deepEqual([errand!.title, errand!.notes, errand!.sources.some(source => source.subject)], ["请自备延长线", "请自备延长线\n插座离水边三米以上", false]);
});

test("C-03 119-3 a file the Shelf keeps from plugins is not handed to one, by its path or by its name", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: null, functions: { env: {} } } });
  const space = spaceOf(home, await home.createProject("映会", [builtinPluginUuid("todo")])), [todo] = await space.places();
  const key = await space.shelve({ filename: "application_default_credentials.json", bytes_base64: b64("{\"private\":1}"), sensitive: true });
  const env = await space.shelve({ filename: ".env", bytes_base64: b64("TOKEN=1") });
  const { made } = await space.give(todo!, { items: [key, env] });
  assert.deepEqual(made, [{ error: "敏感材料不能自动提取文字，也不能交给 AI 处理。" }, { error: "敏感材料不能自动提取文字，也不能交给 AI 处理。" }]);
});

test("119-3 only an entry that takes files, is on and can be taken back is a place; anything else is refused before a file is read", async () => {
  const file = { kind: "file", hint: "收下", prepare: { capability_id: "x.offers" } };
  const view = (id: string, over: Record<string, unknown> = {}, action: Record<string, unknown> = {}): ActionView => ({
    capability_id: id, operation: "command", availability: { available: true }, provider: { kind: "plugin", provider_id: "third-party", title: "第三方" }, ...over,
    action: { effect: "local_write", undo: { capability_id: "x.undo", input: {} }, intake: { intake_id: id, item_kind: "x", title: id, verb: "收下", describe: "x", examples: [], accepts: [file] }, ...action },
  }) as unknown as ActionView;
  const undo = { ...view("x.undo"), action: { effect: "local_write" } } as unknown as ActionView;
  const views = [view("takes"), view("words", {}, { intake: { ...view("x").action.intake, accepts: [{ kind: "text" }] } }), view("off", { availability: { available: false, code: "x", kind: "conflict", reason: "off" } }),
    view("for-good", {}, { undo: undefined }), undo];
  assert.deepEqual(handOverPlaces(views, () => undefined).map(place => [place.intake_id, place.hint]), [["takes", "收下"]]);
  assert.equal(handOverPlaces(views, () => "收件")[0]!.title, "收件", "said in the reader's language");
  assert.deepEqual(handOverPlaces(views.filter(item => item !== undo), () => undefined), [], "its undo is not offered here now");
  const context = { actions: { discover: () => views, invoke: async () => assert.fail("nothing is read or made") }, signal: new AbortController().signal };
  const give = (id: string, body: Record<string, unknown>) => handOver("space", { action: { capability_id: id, provider_id: "third-party" }, intake_id: id, request_id: "r", ...body }, views, context, async () => assert.fail("nothing is made"));
  for (const id of ["words", "for-good", "gone"]) await assert.rejects(give(id, { text: "x" }), { code: "contextual.stale" }, id);
  await assert.rejects(give("off", { text: "x" }), { code: "contextual.unavailable" });
  for (const body of [{}, { text: "x", subjects: [] }, { subjects: [] }, { subjects: ["a"] }, { text: "" }]) await assert.rejects(give("takes", body), { code: "contextual.input_invalid" }, JSON.stringify(body));
});
