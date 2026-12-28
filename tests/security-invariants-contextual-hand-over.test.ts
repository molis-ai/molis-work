import assert from "node:assert/strict";
import test from "node:test";
import { FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_TYPE, FRAGMENT_OFFERS_INPUT_TYPE, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { handOver, handOverPlaces } from "../apps/local-host/dist/contextual/hand-over.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

// 119-3: something let go on the desktop's edge wheel goes to an entry whose `accepts` takes a file. The Host lists those entries, reads
// the file from its owner, lets the entry's own `prepare` compute the input, makes the Item and keeps its undo. No plugin is named in it.

interface Place { action: { capability_id: string; provider_id: string }; intake_id: string; title: string; hint: string; text_hint?: string }
interface Made { subject?: { kind: string; id: string }; undo_token?: string; notice?: string }
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const b64 = (text: string) => Buffer.from(text).toString("base64");

/** One space of a real Home, over the same routes the desktop shell calls. */
function spaceOf(home: TestHome, project: TestProject) {
  const prefix = `/projects/${encodeURIComponent(project.project_id)}`, client = home.host.actionClient(project.reference);
  const person: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "pages:read"] };
  let sequence = 0;
  const give = (place: Place, what: Record<string, unknown>, locale?: string) => {
    const web = locale ? new LocalHostHttpClient({
      origin: home.origin, controlToken: home.controlToken,
      fetch: (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("accept-language", locale);
        return fetch(url, { ...init, headers });
      },
    }) : home.web;
    return web.post<Made>(`${prefix}/api/contextual/hand-over`, { action: place.action, intake_id: place.intake_id, request_id: `drop-${++sequence}`, ...what });
  };
  return {
    places: async () => (await home.web.get<{ places: Place[] }>(`${prefix}/api/contextual/places`)).places,
    shelve: async (body: Record<string, unknown>) => (await home.web.post<{ item: { item_id: string } }>("/api/platform/shelf/items", body)).item.item_id,
    file: (place: Place, id: string, locale?: string) => give(place, { subject: { kind: "shelf_item", id } }, locale),
    say: (place: Place, text: string) => give(place, { text }),
    read: <T>(capability_id: string, input: unknown) => client.invoke(person, { capability_id }, input) as Promise<T>,
    undo: (undo_token: string) => home.web.post(`${prefix}/api/contextual/undo`, { undo_token }),
  };
}

test("119-3 a file dropped on 待办 or 文档 is made there at once, and undo takes back what was made", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: async (): Promise<never> => assert.fail("no model is asked"), functions: {} } });
  const space = spaceOf(home, await home.createProject("映会", [builtinPluginUuid("todo"), builtinPluginUuid("pages")])), { read } = space;
  const places = await space.places();
  const zh = pageText("zh", "todo", "pages");
  assert.deepEqual(places.map(({ title, hint, text_hint }) => [title, hint, text_hint]).sort(), [
    [zh("todo.directory.name"), zh("todo.intake.file.hint"), zh("todo.intake.todo.verb")],
    [zh("pages.directory.name"), zh("pages.intake.file.hint"), zh("pages.intake.document.verb")],
  ].sort());
  const todo = places.find(place => place.title === zh("todo.directory.name"))!, pages = places.find(place => place.title === zh("pages.directory.name"))!;
  const todos = async () => (await read<{ items: { id: string; title: string; notes: string; sources: { subject: unknown }[] }[] }>("todo.items.list", { view: "all" })).items;
  const documents = async () => (await read<{ items: { id: string; title: string }[] }>("pages.list", {})).items;
  const document = async (id: string) => (await read<{ document: { title: string; body: { content: { type: string; attrs?: Record<string, unknown>; content?: { text?: string; marks?: { type: string; attrs?: { href?: string } }[] }[] }[] } } }>("pages.get", { id })).document;

  const plan = await space.shelve({ filename: "场地平面图.png", bytes_base64: PNG, mime: "image/png" });
  const task = await space.file(todo, plan);
  const [kept] = await todos();
  assert.deepEqual([kept!.title, kept!.notes, kept!.sources[0]!.subject], ["场地平面图.png", "", { kind: "shelf_item", id: plan }], "named after the file, which it finds again on the Shelf");
  await space.undo(task.undo_token!);
  assert.deepEqual(await todos(), []);

  const picture = await space.file(pages, plan), held = await document(picture.subject!.id);
  assert.deepEqual([held.title, held.body.content[0]!.type], ["场地平面图.png", "image"]);
  const { media_type, base64 } = await read<{ media_type: string; base64: string }>("pages.pictures.get", { src: held.body.content[0]!.attrs!.src });
  assert.deepEqual([media_type, base64], ["image/png", PNG], "the document holds the very picture");
  await space.undo(picture.undo_token!);
  assert.deepEqual(await documents(), []);

  const markdown = await space.shelve({ filename: "场地说明.md", bytes_base64: b64("# 露台\n\n周六 18:00 起供电。\n\n![平面图](https://example.com/plan.png)"), mime: "text/markdown" });
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "pages");
    const written = await space.file(pages, markdown, locale);
    const page = await document(written.subject!.id);
    assert.equal(page.title, "露台", "read the way 导入 reads it");
    const text = page.body.content.flatMap(block => block.content ?? []);
    assert.ok(text.some(node => node.text === "周六 18:00 起供电。"));
    assert.ok(!page.body.content.some(block => block.type === "image"));
    const link = text.find(node => node.marks?.some(mark => mark.type === "link" && mark.attrs?.href === "https://example.com/plan.png"));
    assert.equal(link?.text, `[${words("pages.import.image-label", { label: "平面图" })}]`);
    assert.equal(written.notice, words("pages.import.warning.media-placeholder"), "the importer reports how it handled the external image");
  }

  // Text that is not Markdown keeps its lines as they are.
  const script = await space.file(pages, await space.shelve({ filename: "build.sh", bytes_base64: b64("# not a heading\necho done"), mime: "text/x-shellscript" }));
  assert.ok((await document(script.subject!.id)).body.content.every(block => block.type !== "heading"));
  assert.equal(script.notice, undefined);

  // A large picture goes in too. One of a kind no document can show says why, and nothing is made of it.
  const poster = await space.shelve({ filename: "海报.png", bytes_base64: Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(3_000_000, 7)]).toString("base64"), mime: "image/png" });
  await space.undo((await space.file(pages, poster)).undo_token!);
  const before = (await documents()).length;
  await assert.rejects(space.file(pages, await space.shelve({ filename: "海报.tiff", bytes_base64: PNG, mime: "image/tiff" })),
    { message: zh("pages.error.picture-refused", { name: "海报.tiff" }) });
  assert.equal((await documents()).length, before);

  // 待办 needs only the name: a file the Shelf holds no copy of and a folder go there too, and still not into a document.
  const film = await space.shelve({ filename: "现场录像.mov", reference_only: true, size_bytes: 4_000_000_000, mime: "video/quicktime" });
  const props = await space.shelve({ filename: "布展素材", reference_only: true, size_bytes: 0, mime: "inode/directory" });
  for (const [id, name] of [[film, "现场录像.mov"], [props, "布展素材"]] as const) {
    const made = await space.file(todo, id);
    assert.deepEqual((await todos()).map(item => [item.title, item.sources[0]!.subject]), [[name, { kind: "shelf_item", id }]]);
    await space.undo(made.undo_token!);
    await assert.rejects(space.file(pages, id), /仅保存了本机原件的位置|是文件夹/u);
  }
  assert.equal((await documents()).length, before);

  // Words from another app go as they are, with no Shelf in between and nothing claimed as their source.
  assert.ok((await space.say(todo, "请自备延长线\n插座离水边三米以上")).undo_token);
  const [errand] = await todos();
  assert.deepEqual([errand!.title, errand!.notes, errand!.sources.some(source => source.subject)], ["请自备延长线", "请自备延长线\n插座离水边三米以上", false]);
});

test("C-03 119-3 a file the Shelf keeps from plugins is not handed to one, by its path or by its name", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t, { host: { completeText: null, functions: {} } });
  const space = spaceOf(home, await home.createProject("映会", [builtinPluginUuid("todo")])), [todo] = await space.places();
  // 待办 takes the name alone, and a sensitive file is kept from it all the same, copied or not.
  for (const file of [{ filename: "application_default_credentials.json", bytes_base64: b64("{\"private\":1}"), sensitive: true }, { filename: ".env", bytes_base64: b64("TOKEN=1") },
    { filename: "密钥备份", reference_only: true, size_bytes: 0, mime: "inode/directory", sensitive: true }]) {
    await assert.rejects(space.file(todo!, await space.shelve(file)), new RegExp(`「${file.filename.replaceAll(".", "\\.")}」可能包含密钥或敏感凭据，不会传递给插件。`, "u"));
  }
});

const file = { kind: "file", hint: "收下", prepare: { capability_id: "x.offers" } };
const view = (id: string, over: Record<string, unknown> = {}, action: Record<string, unknown> = {}): ActionView => ({
  capability_id: id, operation: "command", availability: { available: true }, provider: { kind: "plugin", provider_id: "third-party", title: "第三方" }, ...over,
  action: { effect: "local_write", undo: { capability_id: "x.undo", input: {} }, intake: { intake_id: id, item_kind: "x", title: id, verb: "收下", describe: "x", examples: [], accepts: [file] }, ...action },
}) as unknown as ActionView;
const intakeOf = (id: string, over: Record<string, unknown>) => ({ intake: { ...view(id).action.intake, ...over } });
const undo = { ...view("x.undo"), action: { effect: "local_write" } } as unknown as ActionView;
const offers = { ...view("x.offers", { operation: "query" }), action: { effect: "read", input_type: FRAGMENT_OFFERS_INPUT_TYPE } } as unknown as ActionView;
const source = { ...view("x.content", { operation: "query" }), action: { effect: "read", input_type: FILE_CONTENT_INPUT_TYPE, output_type: FILE_CONTENT_OUTPUT_TYPE, file_source: { role: "content", kinds: [{ kind: "x_file" }] } } } as unknown as ActionView;
const giving = (views: readonly ActionView[], invoke: (reference: { capability_id: string }, input: unknown) => Promise<unknown>) => (id: string, body: Record<string, unknown>) =>
  handOver("space", { action: { capability_id: id, provider_id: "third-party" }, intake_id: id, request_id: "r", ...body }, views,
    { actions: { discover: () => views, invoke }, signal: new AbortController().signal }, async (_view, input) => ({ input }));

test("119-3 only an entry that takes files, is on and can be taken back is a place; anything else is refused before a file is read", async () => {
  const text = { kind: "text" }, prepare = { capability_id: "x.offers" };
  const views = [view("takes"), view("both", {}, intakeOf("both", { accepts: [text, file], prepare })), view("unprepared", {}, intakeOf("unprepared", { accepts: [text, file] })),
    view("words", {}, intakeOf("words", { accepts: [text] })), view("off", { availability: { available: false, code: "x", kind: "conflict", reason: "off" } }), view("for-good", {}, { undo: undefined }), undo, offers];
  const shown = (from: readonly ActionView[]) => handOverPlaces(from, () => undefined).map(place => [place.intake_id, place.hint, place.text_hint]);
  assert.deepEqual(shown(views), [["takes", "收下", undefined], ["both", "收下", "收下"], ["unprepared", "收下", undefined]], "words are offered only where a passage has a query to prepare it");
  assert.equal(handOverPlaces(views, () => "收件")[0]!.title, "收件", "said in the reader's language");
  assert.deepEqual(shown(views.filter(item => item !== undo)), [], "its undo is not offered here now");
  assert.deepEqual(shown(views.filter(item => item !== offers)), [], "nor is the query that reads the file");
  const give = giving(views, async () => assert.fail("nothing is read or made"));
  for (const id of ["words", "for-good", "gone"]) await assert.rejects(give(id, { text: "x" }), { code: "contextual.stale" }, id);
  await assert.rejects(give("off", { text: "x" }), { code: "contextual.unavailable" });
  await assert.rejects(give("takes", { text: "x" }), { code: "contextual.not_offered" }, "words for a place that takes files only");
  for (const body of [{}, { text: "x", subject: { kind: "x_file", id: "1" } }, { subject: "a" }, { subject: { kind: "x_file" } }, { text: "" }]) await assert.rejects(give("takes", body), { code: "contextual.input_invalid" }, JSON.stringify(body));
});

test("C-03 119-3 a file is handed on only when its owner says it may be, and only whole", async () => {
  const views = [view("takes"), undo, offers, source], subject = { kind: "x_file", id: "1" };
  const content = { subject, revision: "1", title: "报价.txt", media_type: "text/plain", encoding: "utf8", data: "三万", truncated: false };
  const asked: unknown[] = [];
  const give = (answer: Record<string, unknown>) => giving(views, async (reference, input) => {
    if (reference.capability_id === "x.content") return { ...content, ...answer };
    asked.push(input);
    return { offers: [{ offer_id: "takes", title: "收下", action: { capability_id: "takes" }, input: { title: "报价" }, notice: "少了一张图" }] };
  })("takes", { subject });
  for (const [answer, code] of [[{}, "contextual.forbidden"], [{ sensitive: true }, "contextual.forbidden"], [{ sensitive: false, truncated: true }, "contextual.reference_unavailable"]] as const) {
    await assert.rejects(give(answer), { code }, JSON.stringify(answer));
  }
  assert.deepEqual(asked, [], "the plugin is not asked about a file it may not have");
  assert.deepEqual(await give({ sensitive: false }), { input: { title: "报价" }, notice: "少了一张图" });
  assert.deepEqual((asked[0] as { fragment: { targets: unknown } }).fragment.targets, [{ kind: "object", text: "三万" }]);
});

test("C-03 119-3 an entry that needs only the name is told nothing else, even when the owner answers with the content", async () => {
  const views = [view("takes", {}, intakeOf("takes", { accepts: [{ ...file, name_only: true }] })), undo, offers, source], subject = { kind: "x_file", id: "1" };
  assert.equal(handOverPlaces(views, () => undefined)[0]!.name_only, true);
  const content = { subject, revision: "1", title: "报价.txt", media_type: "text/plain", encoding: "utf8", data: "三万" };
  const asked: { subject?: unknown; name_only?: boolean; fragment?: unknown }[] = [];
  const give = (answer: Record<string, unknown>) => giving(views, async (reference, input) => {
    asked.push(input as typeof asked[number]);
    return reference.capability_id === "x.content" ? { ...content, ...answer } : { offers: [{ offer_id: "takes", title: "收下", action: { capability_id: "takes" }, input: { title: "报价" } }] };
  })("takes", { subject });
  await assert.rejects(give({ truncated: false }), { code: "contextual.forbidden" }, "an owner that does not say whether it is sensitive keeps it");
  await assert.rejects(give({ truncated: false, sensitive: true }), { code: "contextual.forbidden" });
  assert.deepEqual(asked.splice(0), [{ subject, name_only: true }, { subject, name_only: true }], "the plugin is not asked");
  await give({ truncated: true, sensitive: false });
  assert.deepEqual(asked[1]!.fragment, { object: { ...subject, version: "1", title: "报价.txt" }, granularity: "object", targets: [{ kind: "object", text: "" }], file: { media_type: "text/plain" } });
});
