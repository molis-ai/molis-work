import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ImMessage, ImRoom } from "@molis-ai/molis-work-contracts/services/im";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay, SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { RISK_WRITE, riskActions } from "@molis-ai/molis-work-plugin-risk";
import type { renderPresentationForm } from "@molis-ai/molis-work-plugin-sdk/ui";
import { surfaceTextState } from "../apps/workbench/src/browser/language-entry.js";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pagePack } from "./fixtures/page-text.js";
import { buildSync } from "esbuild";

// The words a plugin declares for its objects (its state names, field names, and the sentences among its values) come with every answer
// that draws one, and only those the answer draws (surface-composition §14.6). Risk names its own states and answers its severity as one
// of its own sentences. Each answer here is drawn with the workbench's words and what the answer itself lets the page read, nothing else.
const RISK = builtinPluginUuid("risk"), INBOX = builtinPluginUuid("inbox"), TODO = builtinPluginUuid("todo");
const STATE = "Mitigating", SEVERITY = "Severe";
const MISSING = /cannot be shown right now|暂时显示不了/u;
/** The page's own renderer in a realm of its own: the Host's words, installed in this one, are never what a page has. */
const page = buildSync({ stdin: { contents: `import { installTextForTest, renderPresentationForm } from "@molis-ai/molis-work-plugin-sdk/ui";
  installTextForTest(text); globalThis.drawn = renderPresentationForm(...form);`, resolveDir: fileURLToPath(new URL("..", import.meta.url)) },
bundle: true, format: "iife", platform: "browser", write: false, logLevel: "silent" }).outputFiles[0]!.text;
function drawInPage(packs: readonly UiProjectedLocalePack[], ...form: Parameters<typeof renderPresentationForm>): string {
  const realm: { text: unknown; form: unknown; drawn?: string } = { text: { locale: "en", packs }, form };
  runInNewContext(page, realm);
  return realm.drawn!;
}
type Worded = { surface_text?: readonly SurfaceHomeText[] };
type Peek = Worded & { kind: "peek"; row: SurfaceHomeRowDisplay };

async function json<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value as T;
}

async function fixture(t: TestContext, ...plugins: string[]) {
  const f = await serveHomeRuntime(t), project = await f.project("Owner words", [RISK, ...plugins]), prefix = "/projects/" + project.project_id;
  const shell = await fetch(f.origin + prefix + "/");
  const cookie = shell.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await shell.text())?.[1];
  assert.ok(cookie && proof);
  const session = { cookie, "x-molis-work-page-session": proof };
  const owner = person([...RISK_WRITE], project.project_id), client = f.host.actionClient(project.reference);
  const { risk } = await client.invoke(owner, riskActions.create, { title: "Launch slips", statement: "An interface is late", impact: "high", likelihood: "high" });
  await client.invoke(owner, riskActions.setStatus, { risk_id: risk.risk_id, status: "mitigating" });
  const post = <T>(path: string, body: unknown, headers: Record<string, string> = session) =>
    f.request(path, { method: "POST", body, authorized: false, headers }).then(response => json<T>(response));
  const locales = (text: readonly SurfaceHomeText[]) => f.request(prefix + "/api/ui/locales?" + new URLSearchParams([["locale", "en"], ...text.map(item => ["surface_text", item.ref])]),
    { authorized: false, headers: session });
  /** What the answer lets the page read, taken as the page takes it. */
  const words = async (answer: Worded) => {
    const text = answer.surface_text?.filter(item => item.owner === RISK) ?? [];
    assert.ok(text.length, "the answer carries a grant for the words it draws");
    return (await json<{ texts: { packs: UiProjectedLocalePack[] }[] }>(await locales(text))).texts.flatMap(item => item.packs);
  };
  const draw = (packs: readonly UiProjectedLocalePack[], row: SurfaceHomeRowDisplay, form: FormKind) => drawInPage([pagePack("workbench", "en"), ...packs],
    row.declaration, form, { locale: "en", ownerDisplay: { name: "Risk" }, read: row.read });
  const rowOf = (display: SurfaceHomeDisplay) => {
    const row = display.display.rows.find(item => item.subject.id === risk.risk_id);
    assert.ok(row, JSON.stringify(display.groups));
    return row;
  };
  /** A list and its quick look, for a place that answers both. */
  const both = async (list: SurfaceHomeDisplay, look: (click: unknown) => Promise<Peek>) => {
    const row = rowOf(list), form = list.groups.flatMap(group => group.items).find(item => item.subject.id === risk.risk_id)!.form;
    const drawn = draw(await words(list), row, form);
    assert.match(drawn, new RegExp(STATE, "u"));
    assert.doesNotMatch(drawn, MISSING);
    const peek = await look({ owner_plugin_id: RISK, target: { kind: "peek", subject: row.subject, installation: row.installation } });
    const packs = await words(peek), looked = draw(packs, peek.row, "peek");
    assert.match(looked, new RegExp(STATE, "u"));
    assert.match(looked, new RegExp(SEVERITY, "u"));
    assert.doesNotMatch(looked, MISSING);
    assert.deepEqual(packs.flatMap(pack => Object.keys(pack.messages)).sort(), ["risk.presentation.severity-high", "risk.status.mitigating"],
      "the state it is in and the sentence it shows, not the plugin's other states");
    return peek;
  };
  return { ...f, project, prefix, session, risk, post, locales, both, words, draw, rowOf };
}

test("the home and its quick look say a plugin's own state and sentences", { timeout: 180_000 }, async t => {
  const f = await fixture(t), home = f.prefix + "/api/host/surface-home";
  await f.both(await f.post<SurfaceHomeDisplay>(home, {}), click => f.post<Peek>(home + "/click", click));
});

test("a grant for one read ends with it, or unread after a minute", { timeout: 180_000 }, async t => {
  const f = await fixture(t), home = f.prefix + "/api/host/surface-home";
  const peek = await f.both(await f.post<SurfaceHomeDisplay>(home, {}), click => f.post<Peek>(home + "/click", click));
  assert.equal((await f.locales(peek.surface_text!)).status, 403, "the words of a quick look are read once");
  const unread = await f.post<Peek>(home + "/click", { owner_plugin_id: RISK, target: { kind: "peek", subject: peek.row.subject, installation: peek.row.installation } });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  assert.equal((await f.locales(unread.surface_text!)).status, 403, "an answer whose words were never read keeps no grant");
});

test("the page keeps the words of an answer beside the home's own, and never mixes two halves of a plugin that disagree", async () => {
  const packs: Record<string, { owner: string; locale: string; messages: Record<string, string> }[]> = {
    state: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "Mitigating" } }],
    home: [{ owner: RISK, locale: "en", messages: { "risk.presentation.empty": "No open risks" } }],
    other: [{ owner: TODO, locale: "en", messages: { "todo.status.doing": "Active" } }],
    newer: [{ owner: RISK, locale: "en", messages: { "risk.status.mitigating": "In hand" } }],
  };
  const request = (async (address: string) => ({ texts: new URL(address, "http://page").searchParams.getAll("surface_text").map(ref => ({ ref, owner: packs[ref]![0]!.owner, packs: packs[ref] })) })) as never;
  let selected = 0;
  const state = surfaceTextState(() => request, () => "en", () => { selected++; }), text = globalThis.molisWorkSurfaceText!;
  const shown = () => Object.assign({}, ...state.packs().map(pack => pack.messages)) as Record<string, string>;
  const grant = (ref: string, partition_id: string | null) => [{ ref, owner: packs[ref]![0]!.owner, positions: [], partition_id }], signal = new AbortController().signal;
  await text.keep("/words", grant("state", "project"), signal);
  await text.install("/words", grant("home", "project"), signal);
  text.release(["home"]);
  assert.deepEqual(shown(), { "risk.status.mitigating": "Mitigating" }, "the home gives back only its own words");
  await text.keep("/words", [...grant("newer", null), ...grant("other", null)], signal);
  assert.equal(shown()["risk.status.mitigating"], "Mitigating");
  assert.equal(shown()["todo.status.doing"], "Active", "a half that disagrees costs no other plugin of the same answer its words");
  await text.keep("/words", grant("newer", "project"), signal);
  assert.equal(shown()["risk.status.mitigating"], "In hand", "the same source read again runs a newer release");
  assert.equal(selected, 5);
});

test("an object in a conversation says its plugin's own words", { timeout: 180_000 }, async t => {
  const f = await fixture(t), db = new DatabaseSync(homeSqlitePath(f.home, "home"));
  t.after(() => db.close());
  const store = new AssistantStore(db), { project_id } = f.project;
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Launch", scope: project_id, project_ref: f.project.reference, origin: null });
  store.relations.link({ work_id: work.work_id, project_id }, "result", { kind: "risk", id: f.risk.risk_id, revision: null }, "test");
  const surfaces = f.prefix + "/api/assistant/works/" + work.work_id + "/surfaces";
  await f.both(await f.post<SurfaceHomeDisplay>(surfaces, {}), click => f.post<Peek>(surfaces, { click }));
});

test("an object in a discussion says its plugin's own words", { timeout: 180_000 }, async t => {
  const f = await fixture(t);
  const cookie = (await f.request("/im/api/session", { authorized: false })).headers.get("set-cookie")!.split(";")[0]!;
  const im = { ...f.session, cookie: f.session.cookie + "; " + cookie };
  await f.post("/im/api/session", { client_id: randomUUID(), display_name: "Owner" }, im);
  await f.post(f.prefix + "/api/im/connect", {}, im);
  const { room } = await f.post<{ room: ImRoom }>("/im/api" + f.prefix + "/room", {}, im), base = "/im/api/rooms/" + room.id;
  const { message } = await f.post<{ message: ImMessage }>(base + "/messages", { client_id: randomUUID(), body: "", subjects: [{ kind: "risk", id: f.risk.risk_id }] }, im);
  const view = { views: [{ message_id: message.id, part: "message" }] };
  await f.both(await f.post<SurfaceHomeDisplay>(base + "/surfaces", view, im), click => f.post<Peek>(base + "/surfaces", { ...view, click }, im));
});

test("a work item's page says the words of the plugins it holds objects of", { timeout: 180_000 }, async t => {
  const f = await fixture(t), items = f.prefix + "/api/mainline/items";
  const { item } = await f.post<{ item: { item_id: string } }>(items + "/create", { name: "Launch" });
  await f.post(f.prefix + "/api/mainline/holds/bind", { subject: { kind: "risk", id: f.risk.risk_id }, target: { kind: "work_item", id: item.item_id } });
  for (const [language, state] of [["en", STATE], ["zh", "处置中"]] as const) {
    const { entries } = await f.post<{ entries: { subject: { id: string }; presentation?: { markup: string } }[] }>(items + "/contents/view", { item_id: item.item_id },
      { ...f.session, "accept-language": language });
    const markup = entries.find(entry => entry.subject.id === f.risk.risk_id)?.presentation?.markup ?? "";
    assert.match(markup, new RegExp(state, "u"));
    assert.doesNotMatch(markup, MISSING);
  }
});

test("an object another plugin's page shows in a platform slot says its plugin's own words", { timeout: 180_000 }, async t => {
  const f = await fixture(t, INBOX);
  const { page_id } = await f.post<{ page_id: string }>(f.prefix + "/api/host/plugin-pages",
    { plugin_id: INBOX, mount: { contribution_id: "io.molis.work.native.inbox.ui.v1", surface: "workbench", target_slot_id: "workbench.main" } });
  const post = <T>(body: unknown) => f.post<T>(f.prefix + "/api/contextual/surface-slot", body, { ...f.session, "x-molis-context-page": page_id });
  const { slot } = await post<{ slot: string }>({ intent: "reserve", mount_id: 1, slot_id: "inbox.origin", subjects: [{ kind: "risk", id: f.risk.risk_id }] });
  const view = await post<{ render: string; display: SurfaceHomeDisplay; controls: { key: string; kind: string }[] }>({ intent: "read", slot });
  const drawn = f.draw(await f.words(view.display), f.rowOf(view.display), "card");
  assert.match(drawn, new RegExp(STATE, "u"));
  assert.match(drawn, new RegExp(SEVERITY, "u"));
  assert.doesNotMatch(drawn, MISSING);
  const control = view.controls.find(item => item.kind === "peek");
  assert.ok(control, JSON.stringify(view.controls));
  const look = await post<Worded & { result: { row: SurfaceHomeRowDisplay } }>({ intent: "activate", slot, render: view.render, control: control.key });
  const looked = f.draw(await f.words(look), look.result.row, "peek");
  assert.match(looked, new RegExp(SEVERITY, "u"));
  assert.doesNotMatch(looked, MISSING);
});
