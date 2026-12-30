import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Relation, RelationsCheckResult, RelationsFindResult } from "@molis-ai/molis-work-contracts/services/relations";
import { relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import { mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { joinedProjects } from "../apps/local-host/dist/joined-projects.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { knowledgeManageActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/** 「检查事项关联」 over its own door, by the real Host: the person presses, and what is read goes to a model. */
const OPENS = "The east gate opens at 18:30 on Saturday.", ENTERS = "Enter by the east gate at 18:00 on Saturday.";
const FOUND = { relations: [{ kind: "affected", words: "Opening hours differ", a: { thing: "1.1", quote: OPENS, mark: "18:30" }, b: { thing: "2.1", quote: ENTERS, mark: "18:00" } }] };

async function checked(t: import("node:test").TestContext, answer: () => Promise<object>) {
  const asked: string[] = [];
  const f = await codingProductHost(t, async request => { asked.push(JSON.stringify(request)); return cogniaModelResponse(JSON.stringify(await answer())); }, { memoryExtractAside: true, plugins: [builtinPluginUuid("coding"), builtinPluginUuid("pages")] });
  const project = f.project.project_id;
  const post = async (path: string, sent: object) => (await f.call<any>(project, "/api/mainline/" + path, sent)).body;
  return { ...f, asked, post,
    /** A matter with that in it. */
    matter: async (name: string, subject: { kind: string; id: string }): Promise<string> => { const { item } = await post("items/create", { name }); await post("holds/bind", { subject, target: { kind: "work_item", id: item.item_id } }); return item.item_id; },
    file: async (path: string, text: string) => { await writeFile(join(f.directory, path), text); return { kind: "workspace_file", id: `${f.workspaceId}:${path}` }; },
    check: async (signal?: AbortSignal) => JSON.parse((await (await fetch(f.origin + `/projects/${project}/api/mainline/relations/check`, { ...(signal ? { signal } : {}), method: "POST", body: "{}",
      headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID() } })).text()).trim().split("\n").at(-1)!) as { type: string; result?: { checked: number; compared: boolean; found: number; unread: object[] } },
    kept: () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => (writer.prepare("SELECT count(*) AS n FROM mainline_suggestions").get() as { n: number }).n) ?? 0,
  };
}

test("S-workspace-credential-read a credential file in a work item is not read for the model that checks how work items are related, though the person asked", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => FOUND), secret = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
  await f.matter("Guide", await f.file("a.md", OPENS)); await f.matter("Signup", await f.file("b.md", ENTERS));
  const secrets = await f.matter("Secrets", await f.file(".env", "INTERNAL_NOTE=the launch codename is BLUEFIN\n"));
  await f.matter(`Rotate ${secret} in /Users/someone/private/plan.md`, await f.file("c.md", `Rotate ${secret} soon.`));
  assert.deepEqual((await f.check()).result, { checked: 4, compared: true, found: 1, unread: [{ item_id: secrets, title: "Secrets" }] });
  assert.equal(f.asked.length, 1);
  assert.ok(f.asked[0]!.includes(OPENS) && f.asked[0]!.includes(ENTERS));
  for (const word of ["BLUEFIN", secret, "/Users/someone"]) assert.ok(!f.asked[0]!.includes(word), `sent to the model: ${word}`);
});

test("122-3 what is read to check how work items are related is recorded as read by AI", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => ({ relations: [] })), client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const me = () => f.host.localPersonContext(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const subjects: { kind: string; id: string }[] = [];
  for (const [title, text] of [["Guide", OPENS], ["Signup", ENTERS]] as const) {
    const { document } = await client.invoke(await me(), pagesActions.create, { title, body: body(text) }) as { document: { id: string } };
    subjects.push({ kind: "pages_document", id: document.id }); await f.matter(title, subjects.at(-1)!);
  }
  const waited = Date.now() + 20_000;
  while ((await client.invoke(await me(), knowledgeManageActions.cards, { subjects }) as { cards: unknown[] }).cards.length < 2) { assert.ok(Date.now() < waited, "the documents have no knowledge card"); await new Promise(done => setTimeout(done, 50)); }
  const receipts = async () => (await client.invoke(await me(), knowledgeManageActions.receipts, { subject: subjects[0]! }) as { total: number }).total, before = await receipts();
  assert.equal((await f.check()).result?.compared, true);
  assert.ok(f.asked[0]!.includes("18:30"));
  assert.equal(await receipts(), before + 1);
});

test("C-09 stopped while the model answers, the check keeps nothing", { timeout: 180_000 }, async t => {
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(done => { release = done; }), arrived = new Promise<void>(done => { reached = done; }), answers: object[] = [FOUND, { relations: [] }];
  const f = await checked(t, async () => { reached(); await held; return answers.shift()!; });
  await f.matter("Guide", await f.file("a.md", OPENS)); await f.matter("Signup", await f.file("b.md", ENTERS));
  const stop = new AbortController(), pressed = f.check(stop.signal).catch(() => "stopped");
  await arrived; stop.abort();
  assert.equal(await pressed, "stopped");
  // Answered after the connection that was closed before it: the Host knows of the stop by then.
  await f.post("items/read", {});
  release();
  // The next one finds nothing and ends after the stopped one's answer has come: what is kept by then could only be that one's.
  assert.deepEqual((await f.check()).result, { checked: 2, compared: true, found: 0, unread: [] });
  assert.equal(f.kept(), 0);
});

const PERSONAL = "personal", BUSY = "The projector is in use on Saturday from 14:00 to 18:00.", NEEDS = "The meeting on Saturday at 15:00 needs the projector.", ELSE = "The projector goes to repair on Saturday.";
const OVERLAP = { relations: [{ kind: "contention", words: "Projector needed at the same time", a: { thing: "1.1", quote: NEEDS, mark: "15:00" }, b: { thing: "2.1", quote: BUSY, mark: "14:00 to 18:00" } }] };
/** One matter in the personal space and one in each of two projects, each with a document in it. */
async function spaces(t: import("node:test").TestContext, answer: () => Promise<object>) {
  const f = await checked(t, answer), pages = builtinPluginUuid("pages");
  await addProjectPlugin(f.web, PERSONAL, pages);
  const at = async <T>(project: string, path: string, sent: object = {}) => { const { status, body } = await f.call<T>(project, "/api/mainline/" + path, sent); assert.equal(status, 200, JSON.stringify(body)); return body; };
  const ref = (project: { project_id: string; database_path: string }) => molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const matter = async (project: string, name: string, text: string) => {
    const reference = f.host.projects().find(one => one.project_id === project)!, client = f.host.actionClient(reference), me = await f.host.localPersonContext(reference);
    const { document } = await client.invoke(me, pagesActions.create, { title: name, body: body(text) }) as { document: { id: string; revision: number } };
    const { item } = await at<{ item: { item_id: string } }>(project, "items/create", { name });
    await at(project, "holds/bind", { subject: { kind: "pages_document", id: document.id }, target: { kind: "work_item", id: item.item_id } });
    return { item_id: item.item_id, document };
  };
  const use = (sent: object) => f.web.post("/api/settings/personal/cross-space", sent);
  const press = async (): Promise<{ result?: RelationsCheckResult; code?: string }> => JSON.parse((await (await fetch(f.origin + `/projects/${PERSONAL}/api/mainline/relations/check`, { method: "POST", body: "{}",
    headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID() } })).text()).trim().split("\n").at(-1)!), check = async () => (await press()).result!;
  const rows = () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => writer.prepare("SELECT project_id, said FROM mainline_suggestions").all() as { project_id: string; said: string }[]) ?? [];
  for (const project of [PERSONAL, f.project.project_id, f.other.project_id]) await at(project, "items/read");
  return { ...f, at, ref, matter, use, press, check, rows, /** What the page asks for, all of it. */
    find: async (project = PERSONAL) => { const { across, ...own } = await at<RelationsFindResult>(project, "relations/find", { across: true }); return { ...own, relations: [...own.relations, ...across!.relations], missing: [...own.missing, ...across!.missing] }; } };
}

test("S-mainline-own-line the check reads the open projects joined to the personal space, when the person presses for it and to read only, and what it finds is told to them alone", { timeout: 240_000 }, async t => {
  const f = await spaces(t, async () => OVERLAP), day = f.project.project_id;
  const mine = await f.matter(PERSONAL, "Acceptance meeting", NEEDS), theirs = await f.matter(day, "Screening area", BUSY); await f.matter(f.other.project_id, "Repairs", ELSE);
  const before = JSON.stringify(await f.at(day, "items/read"));

  assert.deepEqual(await f.check(), { checked: 1, compared: false, found: 0, unread: [] }, "none is joined");
  await f.use({ join: day });
  await f.at(PERSONAL, "elsewhere/read", { fresh: true }); await f.find();
  assert.equal(f.asked.length, 0, "nothing is read for a model before the person presses");
  assert.deepEqual(await f.check(), { checked: 2, compared: true, found: 1, unread: [], projects: [{ project_id: day, title: f.project.display_name }] });
  assert.equal(f.asked.length, 1);
  for (const [word, sent] of [[BUSY, true], [NEEDS, true], [f.project.display_name, true], [ELSE, false], [f.other.display_name, false]] as const) assert.equal(f.asked[0]!.includes(word), sent, word);

  const told = async (): Promise<Relation | undefined> => (await f.find()).relations[0], one = (await told())!;
  assert.deepEqual([one.a, one.b], [{ item_id: mine.item_id, title: "Acceptance meeting" }, { item_id: theirs.item_id, title: "Screening area", project: { project_id: day, title: f.project.display_name } }]);
  assert.deepEqual(one.read!.parts.map(({ quote, mark }) => [quote, mark]), [[NEEDS, "15:00"], [BUSY, "14:00 to 18:00"]]);
  // It is the personal space's: nothing of it is in the project, and neither sentence is kept anywhere (MLN-12).
  assert.equal(JSON.stringify(await f.at(day, "items/read")), before);
  assert.deepEqual((await f.find(day)).relations, []);
  assert.deepEqual(f.rows().map(({ project_id }) => project_id), [PERSONAL]);
  assert.ok(!f.rows()[0]!.said.includes("14:00") && !f.rows()[0]!.said.includes("15:00"));
  const home = f.host.projects().find(({ project_id }) => project_id === PERSONAL)!, me = await f.host.localPersonContext(home), client = f.host.actionClient(home);
  const assistant = { ...me, audience: "agent" as const, principal: { kind: "assistant" as const }, audit_actor_id: "assistant:work-1" };
  const tells = async (caller: ActionCallContext) => { const { relations, across } = await client.invoke(caller, relationActions.find, { across: true }) as RelationsFindResult; return [...relations, ...across!.relations]; };
  assert.deepEqual((await f.at<RelationsFindResult>(PERSONAL, "relations/find")).relations, [], "nor is anything of it said where that was not asked for");
  assert.deepEqual(await tells(assistant), [], "their Assistant is not told");
  assert.deepEqual(await tells({ ...me, for_model: true }), [], "nor whoever answers a model");

  // All that can be said of it here is that it was seen: who goes first is a matter of one project.
  for (const first of [mine.item_id, theirs.item_id]) await assert.rejects(client.invoke(me, relationActions.decide, { relation_id: one.relation_id, choice: "first", first }), { code: "actions.input_invalid" });
  await client.invoke(me, relationActions.decide, { relation_id: one.relation_id, choice: "dismiss" });
  assert.equal(await told(), undefined);
  assert.equal((await f.check()).found, 0, "read again, it stays answered");
  await client.invoke(me, relationActions.undo, { relation_id: one.relation_id });
  assert.equal((await told())?.relation_id, one.relation_id);

  // Whoever reads there can only read, and nobody but the person gets that far.
  const reaches = joinedProjects({ permissions: () => f.host.permissions?.service, partitions: () => f.host.partitions(), host: () => f.host }), running = (caller: object) => ({ ...me, beforeEffect: async () => {}, ...caller }) as never;
  await reaches(running({}), {}, async ({ open }) => {
    assert.deepEqual(open.map(({ project, caller }) => [project.project_id, caller.person_only]), [[day, undefined]]);
    await assert.rejects(open[0]!.client.invoke(open[0]!.caller, mainlineItemActions.create, { name: "from outside" }), { code: "actions.forbidden" });
  });
  // What is read there to answer the person alone leaves nothing in the work records there either (S-observation-records ⑮).
  await reaches(running({ person_only: true }), {}, async ({ open }) => { assert.equal(open[0]!.caller.person_only, true); });
  for (const [who, caller] of [["their Assistant", assistant], ["for a model", { for_model: true }], ["from a project", { project_id: day }], ["through a plugin", { host_plugin: { plugin_uuid: "p" } }]] as const) await reaches(running(caller), {}, async ({ open, asleep }) => { assert.deepEqual([open, asleep], [[], []], who); });
  assert.equal(JSON.stringify(await f.at(day, "items/read")), before);

  // Taken out, it is not told, and back in it is. One that went to sleep is not woken to look, nor for a check.
  await f.use({ project_id: day, project_enabled: false });
  assert.deepEqual([(await f.find()).relations, (await f.find()).missing.map(({ code }) => code)], [[], []]);
  await f.use({ join: day });
  assert.equal((await told())?.relation_id, one.relation_id);
  await f.host.closeProject(f.ref(f.project));
  const asleep = [{ project_id: day, title: f.project.display_name }], awake = () => f.host.projects().some(({ project_id, state }) => project_id === day && state === "ready");
  assert.deepEqual([(await f.find()).relations, (await f.find()).missing], [[], [{ code: "asleep", projects: asleep }]]);
  assert.deepEqual(await f.check(), { checked: 1, compared: false, found: 0, unread: [], asleep });
  assert.equal(awake(), false);
});

test("S-observation-records 15: what the person's check read and answered is not in the work records, here or in the project it read, where their Assistant may look", { timeout: 240_000 }, async t => {
  const f = await spaces(t, async () => OVERLAP), day = f.project.project_id;
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS); await f.matter(day, "Screening area", BUSY); await f.use({ join: day });
  const records = async (project_id: string) => {
    const reference = f.host.projects().find(one => one.project_id === project_id)!, client = typedActionClient(f.host.actionClient(reference)), assistant = { ...await f.host.localPersonContext(reference), audience: "agent" as const, principal: { kind: "assistant" as const }, audit_actor_id: "assistant:work-1" };
    const { records } = await client.invoke(assistant, observationActions.recordsQuery, { use: "assistant", limit: 200 });
    return Promise.all(records.map(async record => ({ record, items: (await client.invoke(assistant, observationActions.evidenceGet, { use: "assistant", record_id: record.record_id })).items })));
  };
  const seen = new Set((await Promise.all([PERSONAL, day].map(records))).flat().map(({ record }) => record.record_id));
  assert.equal((await f.check()).found, 1);
  const left = (await Promise.all([PERSONAL, day].map(records))).flat().filter(({ record }) => !seen.has(record.record_id) && !String(record.detail.action).startsWith("observation."));
  const said = ({ items }: typeof left[number]) => items.map(item => item.status === "missing" ? item.reason : item.status), called = (action: string) => left.filter(({ record }) => record.detail.action === action);
  assert.deepEqual(called("relations.check").map(said), [["by_rule", "by_rule"]], "that it was asked for is there, and no more");
  // The search index reads the same documents by itself: those say what they were for.
  assert.equal(called("pages.subject.read").filter(one => said(one).every(status => status === "by_rule")).length, 2, "nor what was read for it, one in each");
  for (const { record, items } of left) for (const word of ["Acceptance meeting", "Screening area", "Projector", f.project.display_name]) assert.ok(!JSON.stringify([record, items]).includes(word), `${record.fact} ${String(record.detail.action)}: ${word}`);
});

test("S-mainline-own-line C-09 a project taken out of the personal space while the model answers leaves nothing of the check", { timeout: 180_000 }, async t => {
  let out = async () => {};
  const f = await spaces(t, async () => { await out(); return OVERLAP; }), day = f.project.project_id;
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS); await f.matter(day, "Screening area", BUSY);
  await f.use({ join: day });
  out = async () => { await f.use({ project_id: day, project_enabled: false }); };
  assert.equal((await f.press()).code, "mainline.relation_changed");
  assert.equal(f.asked.length, 1);
  await f.use({ join: day });
  assert.deepEqual([(await f.find()).relations, f.rows()], [[], []]);
  // The same once they refuse their Assistant the work items there meanwhile, or here, or only what it read one of them with.
  for (const [project_id, id] of [[day, "mainline.read"], [PERSONAL, "mainline.read"], [day, "pages.subject.read"]] as const) {
    const grant = (effect: "deny" | "allow") => f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id }, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant", capability: capability.action(id), origin: "explicit_grant", effect, source: "ui_toggle" });
    out = async () => { await grant("deny"); };
    assert.equal((await f.press()).code, "actions.forbidden", `${project_id} ${id}`);
    assert.deepEqual(f.rows(), []);
    await grant("allow");
  }
  assert.equal(f.asked.length, 4);
});

test("122-3 two matters of one other project are for a check there: the personal space keeps nothing of them, and asks no model for them alone", { timeout: 180_000 }, async t => {
  const within = { relations: [{ ...OVERLAP.relations[0]!, a: { thing: "2.1", quote: BUSY, mark: "14:00 to 18:00" }, b: { thing: "3.1", quote: ELSE, mark: "Saturday" } }] };
  const f = await spaces(t, async () => within), day = f.project.project_id;
  await f.matter(day, "Screening area", BUSY); await f.matter(day, "Repairs", ELSE);
  await f.use({ join: day });
  const { compared, checked: read } = await f.check();
  assert.deepEqual([compared, read, f.asked.length], [false, 2, 0]);
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS);
  const { compared: now, found } = await f.check();
  assert.deepEqual([now, found, f.asked.length, f.rows()], [true, 0, 1, []]);
});

test("122-3 what the person refused their Assistant one by one is not read for the check either, nor are the work items where it may not read those", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => FOUND), project_id = f.project.project_id, reference = molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project_id }), client = f.host.actionClient(reference), me = () => f.host.localPersonContext(reference);
  const refuse = (id: string) => f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id }, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant", capability: capability.action(id), origin: "explicit_grant", effect: "deny", source: "ui_toggle" });
  for (const [title, text] of [["Guide", OPENS], ["Signup", ENTERS]] as const) {
    const { document } = await client.invoke(await me(), pagesActions.create, { title, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } }) as { document: { id: string } };
    await f.matter(title, { kind: "pages_document", id: document.id });
  }
  await refuse("pages.subject.read");
  const { result } = await f.check();
  assert.deepEqual([result?.compared, result?.unread.length, f.asked.length], [false, 2, 0], "told as not read, and no model is asked");
  await refuse("mainline.read");
  assert.equal((await f.check()).type, "error");
  assert.equal(f.asked.length, 0);
});

test("S-mainline-own-line each joined project is read by its own rules: a credential file, what is kept from AI there and what the Assistant is refused there are not sent", { timeout: 240_000 }, async t => {
  const f = await spaces(t, async () => ({ relations: [] })), day = f.project.project_id, me = () => f.host.localPersonContext(f.ref(f.project)), client = () => f.host.actionClient(f.ref(f.project));
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS); await f.matter(PERSONAL, "Poster", "The poster is green.");
  const area = await f.matter(day, "Screening area", BUSY), floor = await f.matter(day, "Sponsors", "The floor price is 90k.");
  await writeFile(join(f.directory, ".env"), "INTERNAL_NOTE=the launch codename is BLUEFIN\n");
  const { item } = await f.at<{ item: { item_id: string } }>(day, "items/create", { name: "Secrets" }); await f.at(day, "holds/bind", { subject: { kind: "workspace_file", id: `${f.workspaceId}:.env` }, target: { kind: "work_item", id: item.item_id } });
  await f.use({ join: day });
  const subjects = [area, floor].map(({ document }) => ({ kind: "pages_document", id: document.id })), waited = Date.now() + 20_000;
  while ((await client().invoke(await me(), knowledgeManageActions.cards, { subjects }) as { cards: unknown[] }).cards.length < 2) { assert.ok(Date.now() < waited, "the documents have no knowledge card"); await new Promise(done => setTimeout(done, 50)); }
  await client().invoke(await me(), knowledgeManageActions.exclude, { subject: subjects[1]!, excluded: true });
  const project = { project_id: day, title: f.project.display_name }, receipts = async () => (await client().invoke(await me(), knowledgeManageActions.receipts, { subject: subjects[0]! }) as { total: number }).total, before = await receipts();
  const { projects, unread } = await f.check();
  assert.deepEqual([projects, unread], [[project], [{ item_id: item.item_id, title: "Secrets", project }]]);
  for (const [word, sent] of [[BUSY, true], ["90k", false], ["BLUEFIN", false]] as const) assert.equal(f.asked.at(-1)!.includes(word), sent, word);
  assert.equal(await receipts(), before + 1, "read by the AI there, and kept as such; the person's own look is not");
  await f.find(); assert.equal(await receipts(), before + 1);

  const refuse = (id: string, effect: "deny" | "allow" = "deny") => f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: day }, { scope: { kind: "partition", partitionId: day }, subjectKey: "assistant", capability: capability.action(id), origin: "explicit_grant", effect, source: "ui_toggle" });
  await refuse("pages.subject.read");
  assert.deepEqual((await f.check()).unread.length, 2);
  assert.ok(!f.asked.at(-1)!.includes(BUSY));
  for (const whole of ["mainline.read", "mainline.elsewhere.read"]) {
    await refuse(whole);
    const { withheld, projects: none, checked: own } = await f.check();
    assert.deepEqual([withheld, none, own], [[project], undefined, 2], whole);
    assert.ok(!f.asked.at(-1)!.includes("Screening area"), whole);
    await refuse(whole, "allow");
  }
});

test("S-mainline-own-line deleting a project takes along what the personal space kept of its work items, and what the person answered to it", { timeout: 180_000 }, async t => {
  const f = await spaces(t, async () => OVERLAP), day = f.project.project_id;
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS); await f.matter(day, "Screening area", BUSY);
  await f.use({ join: day }); assert.equal((await f.check()).found, 1);
  await f.at(PERSONAL, "relations/decide", { relation_id: (await f.find()).relations[0]!.relation_id, choice: "dismiss" });
  const left = () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => (writer.prepare("SELECT (SELECT count(*) FROM mainline_suggestions) AS said, (SELECT count(*) FROM mainline_links) AS answered").get()));
  assert.deepEqual({ ...left() }, { said: 1, answered: 1 });
  withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { MAINLINE_HOME_TABLES.forgetProject!.forget(writer, f.other.project_id); });
  assert.deepEqual({ ...left() }, { said: 1, answered: 1 }, "another project's is not touched");
  withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { MAINLINE_HOME_TABLES.forgetProject!.forget(writer, day); });
  assert.deepEqual({ ...left() }, { said: 0, answered: 0 });
});

test("S-mainline-own-line a work item that was taken out does not bring back what was said of a project that is deleted", { timeout: 180_000 }, async t => {
  const f = await spaces(t, async () => OVERLAP), day = f.project.project_id, { item_id } = await f.matter(PERSONAL, "Acceptance meeting", NEEDS); await f.matter(day, "Screening area", BUSY);
  await f.use({ join: day }); assert.equal((await f.check()).found, 1);
  await f.at(PERSONAL, "items/remove", { item_id }); assert.deepEqual(f.rows(), []);
  withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { MAINLINE_HOME_TABLES.forgetProject!.forget(writer, day); });
  await f.at(PERSONAL, "items/restore", { item_id });
  assert.deepEqual(f.rows(), []);
});

test("S-mainline-own-line unlinking a project clears its stale cross-project suggestions on the next check even when compared is false", { timeout: 180_000 }, async t => {
  const f = await spaces(t, async () => OVERLAP), day = f.project.project_id;
  await f.matter(PERSONAL, "Acceptance meeting", NEEDS);
  await f.matter(day, "Screening area", BUSY);
  await f.use({ join: day });
  assert.equal((await f.check()).found, 1);
  assert.equal(f.rows().length, 1);
  await f.use({ project_id: day, project_enabled: false });
  // Only one personal matter remains, so compared is false — stale suggestions from the unlinked project must still be cleared.
  assert.deepEqual(await f.check(), { checked: 1, compared: false, found: 0, unread: [] });
  assert.deepEqual(f.rows(), []);
  await f.use({ join: day });
  assert.deepEqual((await f.find()).relations, [], "rejoining after purge does not resurrect cleared suggestions");
});
