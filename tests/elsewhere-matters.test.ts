import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_READ_PERMISSION, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { elsewhereActions, type ElsewhereReadResult, projectLineAt, type ProjectLine, type ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import { reasonOrder, wayOrder } from "@molis-ai/molis-work-contracts/services/work-line";
import { KNOWLEDGE_MANAGE_PERMISSION, knowledgeManageActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { LinePlace } from "../apps/local-host/dist/conversation-names.js";
import { readElsewhere } from "../apps/local-host/dist/elsewhere.js";
import { keepProjectLine } from "../apps/local-host/dist/project-arrival.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { untilPasses } from "./fixtures/until-passes.js";

// The matters of other projects in the personal space (122-3 ⑤, specs/work-mainline/contract-design.md §12): which ones is the person's cross-space
// switch, what is said is the line kept of each, and nothing opens a project for it.

const SWITCH = "/api/settings/personal/cross-space", READ = "/projects/personal/api/mainline/elsewhere/read";

async function spaces(t: TestContext) {
  const home = await serveHomeRuntime(t), todo = builtinPluginUuid("todo"), personal = await home.personal([todo]);
  const open = await home.project("河岸开放日", [todo]), asleep = await home.project("船库改建", [todo]);
  const as = (reference: typeof open.reference, change: Partial<ActionCallContext> = {}) => bindActionClient(home.host.actionClient(reference), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [MAINLINE_READ_PERMISSION, "mainline:arrange", "todo:read", "todo:write", KNOWLEDGE_MANAGE_PERMISSION], ...change }));
  const add = (reference: typeof open.reference, title: string, due_date: string) => as(reference).invoke({ capability_id: "todo.items.create" } as never, { title, due_date, request_id: title } as never) as Promise<{ item: { id: string } }>;
  const read = (body: object = {}) => home.web.post<ElsewhereReadResult>(READ, body), use = (body: object) => home.web.post(SWITCH, body);
  /** As their own Assistant in the personal space. */
  const assistant = (change: Partial<ActionCallContext> = {}) => as(personal.reference, { audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1", permissions: [MAINLINE_READ_PERMISSION], ...change });
  return { home, personal, open, asleep, as, add, read, use, assistant };
}

test("JPRV-09 a project keeps the event destination for the person, even asleep, without changing the Assistant's result", { timeout: 90_000 }, async t => {
  const { home, read, use, assistant } = await spaces(t);
  const surface = builtinPluginUuid("jelly"), id = "same-record", title = "排练 & 彩排";
  const project = await home.project("剧场", [surface]);
  const put = (capability_id: string, input: object) => home.host.actionClient(project.reference).invoke({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["jelly:read", "jelly:write"],
  }, { capability_id }, input);
  const start_date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  await put("jelly.item.create", { item: { id, title, start_date, time_zone: "UTC" } });
  await put("jelly.note.save", { id, body: "另一篇笔记" });
  await use({ enabled: true, project_id: project.project_id, project_enabled: true });
  const target = (result: ElsewhereReadResult) => {
    const line = result.projects.find(row => row.project_id === project.project_id)?.line;
    return line?.rows.find(row => row.title === title)?.open;
  };
  const event = { surface, id, title };
  const current = target(await read({ fresh: true }));
  assert.deepEqual(current, { ...event, view: "calendar" });
  await home.host.closeProject(project.reference);
  assert.deepEqual(target(await read()), current);
  assert.deepEqual(target(await assistant().invoke(elsewhereActions.read, {})), event);
  const { lines } = await home.web.get<{ lines: { project_id: string; html: string }[] }>("/api/projects/lines");
  const html = lines.find(line => line.project_id === project.project_id)!.html;
  const links = Array.from(html.matchAll(/href="([^"]+)"/g), match => new URL(match[1]!.replaceAll("&amp;", "&"), "http://localhost"));
  const link = links.find(url => url.searchParams.get("openItem") === id);
  assert.ok(link);
  assert.equal(link.pathname, "/projects/" + project.project_id + "/");
  assert.deepEqual(Object.fromEntries(link.searchParams), { openPlugin: surface, openItem: id, openTitle: title, openView: "calendar" });
  assert.ok(!home.host.projects().some(row => row.project_id === project.project_id));
});

test("only what the person joined is there, as its line was kept; joining and taking out hold at once, and no project is opened for it", { timeout: 90_000 }, async t => {
  const { home, open, asleep, add, read, use, assistant } = await spaces(t);
  await add(open.reference, "更新入场指引", "2020-01-02"); await add(asleep.reference, "确认屋顶报价", "2020-02-03");
  await read({ all: true, fresh: true });
  await home.host.closeProject(asleep.reference);

  const before = await read();
  assert.deepEqual([before.everything, before.projects, before.others], [false, [], 2], "nothing is joined at first, and the person is told that there is more to choose");
  assert.deepEqual((await assistant().invoke(elsewhereActions.read, { fresh: true })), { everything: false, projects: [] }, "the Assistant is not told that there is");
  const all = await read({ all: true });
  assert.deepEqual(all.projects.map(({ title, joined, live }) => [title, joined, live]).sort(), [["河岸开放日", false, true], ["船库改建", false, false]].sort());

  await use({ enabled: true, project_id: asleep.project_id, project_enabled: true });
  const { projects: [boat, ...rest], others } = await read({ fresh: true });
  assert.deepEqual([rest.length, others], [0, 1]);
  assert.deepEqual([boat!.title, boat!.live, boat!.line!.now!.title, boat!.line!.now!.reason.code, boat!.line!.yours], ["船库改建", false, "确认屋顶报价", "overdue", 1]);
  assert.ok(!home.host.projects().some(project => project.project_id === asleep.project_id), "it sleeps on");
  const told = await assistant().invoke(elsewhereActions.read, { fresh: true });
  assert.deepEqual(told.projects.map(({ title, line }) => [title, line!.now!.title]), [["船库改建", "确认屋顶报价"]]);

  await use({ project_id: asleep.project_id, project_enabled: false });
  assert.deepEqual((await read()).projects, []);
  assert.deepEqual((await assistant().invoke(elsewhereActions.read, {})).projects, []);
  await use({ all_projects: true });
  assert.deepEqual([(await read()).everything, (await read()).projects.length, (await read()).others], [true, 2, 0]);
  await use({ enabled: false });
  assert.deepEqual([(await read()).everything, (await read()).projects], [false, []], "the switch itself off, none is");
});

test("what the person keeps from the AI in a joined project is not told to their Assistant, nor that there is something", { timeout: 90_000 }, async t => {
  const { open, as, add, read, use, assistant } = await spaces(t);
  const { item } = await add(open.reference, "谈赞助底价", "2020-01-02"); await add(open.reference, "更新入场指引", "2020-02-03");
  await use({ enabled: true, project_id: open.project_id, project_enabled: true });
  assert.equal((await read({ fresh: true })).projects[0]!.line!.now!.title, "谈赞助底价");
  await untilPasses(async () => assert.ok((await as(open.reference).invoke(knowledgeManageActions.cards, {})).cards.some(card => card.subject.id === item.id)), { timeout: 20_000 });
  await as(open.reference).invoke(knowledgeManageActions.exclude, { subject: { kind: "todo_item", id: item.id }, excluded: true });
  const [project] = (await assistant().invoke(elsewhereActions.read, { fresh: true })).projects;
  assert.deepEqual([project!.line!.now, project!.line!.yours, project!.line!.waiting, project!.line!.rows.map(row => row.title)], [null, undefined, undefined, ["更新入场指引"]], "with no number that would pass for all there is");
  assert.doesNotMatch(JSON.stringify(project), /谈赞助底价/);
  assert.equal((await read()).projects[0]!.line!.now!.title, "谈赞助底价", "the person sees it");
});

test("the project the person joins joins alone: with the switch off, what was ticked before does not come back with it", { timeout: 90_000 }, async t => {
  const { open, asleep, read, use } = await spaces(t), joined = async () => { const { everything, projects } = await read(); return [everything, projects.map(one => one.project_id)]; };
  await use({ project_ids: [asleep.project_id] }); await use({ all_projects: true });
  assert.deepEqual(await joined(), [false, []], "the switch is off");
  await use({ join: open.project_id });
  assert.deepEqual(await joined(), [false, [open.project_id]]);
  await use({ join: asleep.project_id });
  assert.deepEqual([(await joined())[0], new Set((await joined())[1] as string[])], [false, new Set([open.project_id, asleep.project_id])], "with it on, the others stay");
  for (const [body, code] of [[{ join: "personal" }, "input_invalid"], [{ join: "all" }, "input_invalid"], [{ join: "" }, "input_invalid"], [{ join: "nobody" }, "missing"], [{ join: open.project_id, all_projects: true }, "input_invalid"]] as const) await assert.rejects(use(body), { code: `actions.${code}` }, JSON.stringify(body));
});

test("where it is refused it is not offered either, and nobody asks for the model what the person has not joined", { timeout: 90_000 }, async t => {
  const { open, personal, as, assistant, use } = await spaces(t), offered = async (client: ReturnType<typeof as>) => (await client.discover()).find(view => view.capability_id === elsewhereActions.read.capability_id)?.availability.available;
  await use({ join: open.project_id });
  assert.deepEqual([await offered(as(personal.reference)), await offered(assistant()), await offered(as(open.reference))], [true, true, false]);
  await assert.rejects(as(personal.reference, { for_model: true } as never).invoke(elsewhereActions.read, { all: true }), { code: "actions.forbidden" });
});

test("a line kept days ago is told as it stands today: what fell due is before the person, a time that is over is gone, what was put off is back", () => {
  const row = (title: string, way: ProjectLineRow["way"], then?: ProjectLineRow["then"]): ProjectLineRow => ({ title, subjects: [], way, open: null, ...(then ? { then } : {}) }), day = (at: string) => new Date(at).toISOString().slice(0, 10);
  const asked = { code: "asked", who: "编辑", since: "2026-12-24T03:00:00.000Z" } as const, kept: ProjectLine = { read_at: "2026-12-23T02:00:00.000Z", waiting: 1, yours: 1, past: null, now: { title: "定海报", subjects: [], reason: { code: "due", at: "2026-12-23" }, open: null, said: "x" }, rows: [
    row("跑用例", { code: "running", who: "开发者" }), row("回电话", { code: "put_off", at: "2026-12-26T01:00:00.000Z" }, asked), row("交表", { code: "dated", at: "2026-12-27" }, { code: "due", at: "2026-12-27" }), row("寄合同", { code: "dated", at: "2026-12-28" }, { code: "due", at: "2026-12-28" }),
    row("开会", { code: "dated", at: "2026-12-27T09:00:00.000Z" }), row("放假", { code: "dated", at: "2026-12-28" }), row("开工", { code: "dated", at: "2026-12-26" }, { code: "after", first: "x" }), row("复查", { code: "dated", at: "2026-12-30" }, { code: "due", at: "2026-12-30" }), row("看一眼", { code: "put_off", at: null }, asked), row("写稿", { code: "dated", at: "2026-12-27" }, { code: "due", at: "2026-12-27", planned: true })] };
  const now = projectLineAt(kept, new Date("2026-12-28T12:00:00.000Z"), day);
  assert.deepEqual([now.now?.title, now.now?.reason.code, now.yours, now.waiting], ["回电话", "asked", 5, 2]);
  assert.deepEqual(now.rows.map(({ title, way }) => [title, way.code === "waiting" ? way.reason.code : way.code]), [["定海报", "overdue"], ["交表", "overdue"], ["写稿", "due"], ["寄合同", "due"], ["跑用例", "running"], ["放假", "dated"], ["开工", "after"], ["复查", "dated"], ["看一眼", "put_off"]]);
  assert.deepEqual(projectLineAt(now, new Date("2026-12-28T12:00:00.000Z"), day), now, "told twice it is the same");
  assert.deepEqual(projectLineAt(kept, new Date("2026-12-23T03:00:00.000Z"), day), kept, "and the day it was kept it is as it was kept");
});

test("nothing of a project is changed from outside it, whatever the switch says", { timeout: 90_000 }, async t => {
  const { open, personal, as, use } = await spaces(t);
  const { item } = await as(open.reference).invoke(mainlineItemActions.create, { name: "排练" });
  await use({ enabled: true, project_id: open.project_id, project_enabled: true });
  await assert.rejects(as(personal.reference).invoke(mainlineItemActions.rename, { item_id: item.item_id, name: "改掉" }), { code: "mainline.item_missing" });
  await as(personal.reference).invoke(mainlineItemActions.complete, { item_id: item.item_id, completed: true }).catch(() => undefined);
  const { mainline } = await as(open.reference).invoke(mainlineItemActions.read, {});
  assert.deepEqual([mainline.items.map(one => one.name), mainline.completed], [["排练"], []]);
});

test("the one rule puts things of different projects in order: why each waits, then since when; what comes by itself by its day", () => {
  const asked = { code: "asked", who: "助理", since: "2026-12-28T10:00:00Z" } as const, overdue = { code: "overdue", at: "2026-12-20" } as const, due = { code: "due", at: "2026-12-28" } as const;
  assert.deepEqual([due, overdue, { ...asked, since: "2026-12-28T12:00:00Z" }, asked, { code: "chosen" } as const].sort(reasonOrder).map(reason => "since" in reason ? reason.since : reason.code), ["chosen", asked.since, "2026-12-28T12:00:00Z", "overdue", "due"]);
  assert.deepEqual([{ code: "running", who: "助理" } as const, { code: "dated", at: "2027-01-06" } as const, { code: "dated", at: "2027-01-01" } as const].sort(wayOrder).map(way => "at" in way ? way.at : way.code), ["2027-01-01", "2027-01-06", "running"]);
});

test("122-4 a conversation on the line kept of a project is told to the Assistant by the name it may be told, whatever it stands there as; a gap in what could be looked at is said", async t => {
  const home = mkdtempSync(join(tmpdir(), "elsewhere-names-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const talk = (id: string, way: ProjectLineRow["way"], more: Partial<ProjectLineRow> = {}): ProjectLineRow => ({ title: `${id} 原名`, subjects: [{ kind: "assistant_work", id }], way, open: { surface: "assistant", id, title: `${id} 原名` }, ...more });
  const waiting = { code: "waiting", reason: { code: "asked", who: "助理", since: "2026-12-30T01:00:00.000Z" } } as const, running = { code: "running", who: "助理" } as const, resting = { code: "resting" } as const;
  const line = (id: string): ProjectLine => ({ read_at: "2026-12-30T02:00:00.000Z", waiting: 2, yours: 2, past: null, now: { title: "secret 原名", subjects: [{ kind: "assistant_work", id: "secret" }], reason: waiting.reason, open: { surface: "assistant", id: "secret", title: "secret 原名" } },
    rows: [talk("ask", waiting), talk("inside", running, { title: "开放日", item_id: "item-1" }), talk("secret-run", running), talk(id, resting), { title: "报名页", subjects: [{ kind: "work_item", id: "item-2" }], way: resting, open: null, item_id: "item-2" }] });
  keepProjectLine(home, "p1", line("rest")); keepProjectLine(home, "p2", line("secret-rest"));
  keepProjectLine(home, "p3", { ...line("rest"), now: null, rows: [
    talk("ask", waiting, { matter: "开放日", item_id: "item-1", open: { surface: "assistant", id: "ask-part", title: "ask 分出去的" } }),
    { title: "买投影仪", subjects: [{ kind: "todo_item", id: "t1" }], way: waiting, open: { surface: "assistant", id: "secret", title: "secret 原名" } },
    { title: "借音箱", subjects: [{ kind: "todo_item", id: "t2" }], way: waiting, open: { surface: "assistant", id: "inside", title: "inside 原名" } },
    talk("ask", running, { subjects: [{ kind: "coding_session", id: "rest" }], title: "rest 原名", open: { surface: "coding", id: "rest", title: "rest 原名" } }),
    talk("secret", running, { subjects: [{ kind: "coding_session", id: "secret" }], open: { surface: "coding", id: "secret", title: "secret 原名" } })] });
  const asked: LinePlace[] = [], names = new Map(["ask", "ask-part", "inside", "rest"].map(id => [id, `${id} 可说的名`])); let project = "p1", late = "";
  const read = async (unread: boolean, conversationNames = true) => (await readElsewhere({ home, lines: () => ({ live: () => new Set<string>(), readOpen: async () => new Set<string>() }), partitions: async () => ["p1", "p2", "p3"].map(project_id => ({ project_id, display_name: project_id })),
    permissions: () => ({ listGrants: async (_caller: unknown, { effect }: { effect: string }) => ({ items: effect === "allow" ? [{ capability: "space:cross" }, { capability: `space:use:${project}` }, ...(unread ? [{ capability: "space:use:p2" }] : [])] : [] }), check: () => ({ verdict: "allow" }) }) as never,
    ...(conversationNames ? { conversationNames: async (_caller: ActionCallContext, these: readonly LinePlace[]) => { asked.push(...these); return { unread: () => unread,
      name: (place: LinePlace) => (place.kind === undefined ? ["assistant", "coding"] : ["assistant_work", "coding_session"]).includes((place.kind ?? place.surface)!) ? place.id !== late && names.get(place.id) || null : undefined }; } } : {}) },
  { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "personal", audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1", permissions: [MAINLINE_READ_PERMISSION] } as never, {})).projects.map(one => one.line!);
  const [one] = await read(false);
  assert.deepEqual([one!.now, one!.rows.map(row => [row.title, row.open?.title]), one!.partial], [null, [["ask 可说的名", "ask 可说的名"], ["开放日", "inside 可说的名"], ["rest 可说的名", "rest 可说的名"], ["报名页", undefined]], undefined]);
  assert.deepEqual(asked.map(place => [place.project_id, place.id, place.resting]), ["secret", "ask", "inside", "secret-run", "rest", "item-2"].map(id => ["p1", id, id === "rest" || id === "item-2"]), "asked once, and never for a project that is not joined");
  assert.deepEqual(asked.filter(place => place.id === "inside").map(place => [place.title, place.surface]), [["inside 原名", "assistant"]], "in a matter it is asked about by its own name, not the matter's");
  const gaps = await read(true);
  assert.deepEqual(gaps.map(({ partial, rows }) => [partial, rows.length]), [[true, 4], [true, 3]]);
  assert.doesNotMatch(JSON.stringify([one, gaps]), /secret/u);
  assert.deepEqual((await read(false, false))[0]!.rows.map(row => row.title), ["报名页"], "with nobody to say what may be told, none is");
  late = "ask";
  assert.deepEqual((await read(false))[0]!.rows.map(row => row.title), ["开放日", "rest 可说的名", "报名页"], "made incognito since it was looked up, it is not told");
  // Something else that a conversation asks about opens where it asks: it stays, and the way there goes with the name of that conversation.
  project = "p3"; late = "";
  const [other] = await read(false);
  assert.deepEqual([other!.now, ...other!.rows].map(step => [step!.title, step!.open?.id, step!.open?.title]), [["ask 可说的名", "ask-part", "ask-part 可说的名"], ["买投影仪", undefined, undefined], ["借音箱", "inside", "inside 可说的名"], ["rest 可说的名", "rest", "rest 可说的名"]], "with a plugin's AI as with the Assistant");
  assert.doesNotMatch(JSON.stringify(other), /secret|原名/u);
});
