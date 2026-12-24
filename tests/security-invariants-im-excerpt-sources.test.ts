import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ImExcerptOrigin, ImMessage, ImMessagePage, ImRoom, ImThreadState } from "@molis-ai/molis-work-contracts/services/im";
import { WORKSPACE_FILE_SUBJECT_KIND, workspaceFileSubjectId } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

async function json<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

test("IM-05 where quoted words came from is proved when they are sent and told only to who may read it now", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), goals = builtinPluginUuid("goals"), project = await f.project("Quoted words", [goals]), prefix = "/projects/" + project.project_id;
  const folder = await realpath(await mkdtemp(join(tmpdir(), "quoted-words-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "secret-plan.md"), "三号下午拆台");
  const { workspace_id } = await setProjectDefaultFolder(f.web, project.project_id, folder);
  const openSession = async (name: string) => {
    const cookie = (await f.request("/im/api/session", { authorized: false })).headers.get("set-cookie")!.split(";")[0]!;
    const { member } = await json<{ member: { id: string } }>(await f.request("/im/api/session", { method: "POST", authorized: false, headers: { cookie }, body: { client_id: randomUUID(), display_name: name } }));
    return { cookie, id: member.id };
  };
  const owner = await openSession("Owner"), guest = await openSession("Guest");
  const post = (path: string, body: unknown, cookie = owner.cookie, authorized = true) => f.request(path, { method: "POST", body, headers: { cookie }, authorized });
  await json(await post(prefix + "/api/im/connect", {}));
  const { room } = await json<{ room: ImRoom }>(await post("/im/api" + prefix + "/room", {}, owner.cookie, false));
  const base = "/im/api/rooms/" + room.id, messages = base + "/messages", surfaces = base + "/surfaces";
  const db = openTestSqlite(join(f.home, "server", "server.sqlite"));
  t.after(() => db.close());
  db.prepare("INSERT INTO mw_access VALUES (?,?,'editor')").run(project.project_id, guest.id);
  const count = () => (db.prepare("SELECT count(*) AS n FROM im_messages").get() as { n: number }).n;

  // One object of a plugin, one of the person's own Shelf, one of the project's folder: each has its own reader and no other proof.
  const { goal } = await json<{ goal: { goal_id: string } }>(await post(prefix + `/api/plugins/${goals}/goals`, { title: "secret-goal", outcome: "拆台", idempotency_key: randomUUID() }), 201);
  const { item } = await json<{ item: { item_id: string } }>(await post("/api/platform/shelf/items", { text: "嘉宾名单：第一位", title: "secret-shelf" }));
  const from = { goal: { kind: "goal", id: goal.goal_id }, shelf: { kind: "shelf_item", id: item.item_id }, file: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["secret-plan.md"]) } };
  const named = (text: string, what: readonly string[]) => what.filter(secret => text.includes(secret)), secrets = ["secret-", ...Object.values(from).map(subject => subject.id)];
  const ask = async (body: unknown) => (await json<{ sources: ImExcerptOrigin[] }>(await post(surfaces, body))).sources;
  const read = (subject: { kind: string; id: string }, title: string) => ({ state: "read", subject, title });

  const before = { sources: [from.shelf, from.goal, from.file, { kind: "git_line", id: "1" }, { kind: "shelf_item", id: "missing" }, from.shelf] };
  assert.deepEqual(await ask(before), [read(from.shelf, "secret-shelf.md"), read(from.goal, "secret-goal"), read(from.file, "secret-plan.md"), { state: "none" }, { state: "gone" }, read(from.shelf, "secret-shelf.md")]);
  for (const [cookie, authorized] of [[owner.cookie, false], [guest.cookie, true]] as const) await json(await post(surfaces, before, cookie, authorized), 403);

  const words = Object.values(from).map((subject, index) => ({ text: "原话 " + index, source: { kind: "object", subject } }));
  const request = { client_id: randomUUID(), body: "", excerpts: [...words, { text: "助理说可以。", source: { kind: "assistant" } }, { text: "一行差异", source: { kind: "none" } }] };
  // Neither the control credential alone nor membership alone is enough to bring them in, whatever they came from.
  for (const excerpts of [request.excerpts, request.excerpts.slice(3)]) for (const [cookie, authorized] of [[owner.cookie, false], [guest.cookie, true]] as const)
    await json(await post(messages, { ...request, excerpts }, cookie, authorized), 403);
  const unread = await post(messages, { ...request, excerpts: [words[0], { text: "没有的", source: { kind: "object", subject: { kind: "shelf_item", id: "missing" } } }] });
  const said = await json<{ text_key: string }>(unread, unread.status);
  assert.ok(!unread.ok);
  assert.equal(said.text_key, "workbench.im.error.excerpt-source");
  assert.equal(count(), 0);
  const { message } = await json<{ message: ImMessage }>(await post(messages, request));
  assert.equal((await json<{ message: ImMessage }>(await post(messages, request))).message.id, message.id);
  const quote = (await json<{ message: ImMessage }>(await post(messages, { client_id: randomUUID(), body: "同意", quote_id: message.id }))).message;
  const { thread } = await json<ImThreadState>(await post(base + "/threads", { client_id: randomUUID(), title: "名单", excerpts: [words[1]] }));
  const [reply] = (await json<ImMessagePage>(await f.request(`${base}/threads/${thread.id}/messages`, { headers: { cookie: guest.cookie }, authorized: false }))).messages;
  const share = (await json<{ message: ImMessage }>(await post(`${base}/threads/${thread.id}/share`, { client_id: randomUUID(), message_id: reply!.id }))).message;
  const everyone = await json<ImMessagePage>(await f.request(messages, { headers: { cookie: guest.cookie }, authorized: false }));
  assert.deepEqual(everyone.messages[0]!.excerpts, [{ text: "原话 0" }, { text: "原话 1" }, { text: "原话 2" }, { text: "助理说可以。", source: "assistant" }, { text: "一行差异" }]);
  assert.deepEqual(named(JSON.stringify([message, quote, thread, reply, share, everyone]), secrets), []);

  const at = (id: string, part: string, ...places: number[]) => places.map(excerpt => ({ message_id: id, part, excerpt }));
  const asked = { excerpts: [...at(message.id, "message", 0, 1, 2, 3, 4), ...at(quote.id, "quote", 1), ...at(share.id, "share", 0)] };
  const told = [read(from.goal, "secret-goal"), read(from.shelf, "secret-shelf.md"), read(from.file, "secret-plan.md"), { state: "none" }, { state: "none" }, read(from.shelf, "secret-shelf.md"), read(from.shelf, "secret-shelf.md")];
  assert.deepEqual(await ask(asked), told);
  for (const [cookie, authorized] of [[owner.cookie, false], [guest.cookie, true]] as const) await json(await post(surfaces, asked, cookie, authorized), 403);
  for (const bad of [{ excerpts: [] }, { sources: from.shelf }, { ...asked, views: [{ message_id: message.id, part: "message" }] }, { excerpts: at(message.id, "message", -1) }, { excerpts: at(message.id, "elsewhere", 0) },
    { sources: [{ ...from.shelf, title: "forged" }] }, { excerpts: [{ message_id: message.id, part: "message" }] }]) await json(await post(surfaces, bad), 400);
  // A place with no words in it, or a message of nowhere, is no answer about anything else.
  for (const gone of [at(message.id, "message", 9), at(randomUUID(), "message", 0)]) assert.ok(!(await post(surfaces, { excerpts: gone })).ok);

  // What it names is opened by the same entry as anywhere else in the workbench.
  for (const subject of Object.values(from)) assert.ok((await json<{ target?: { title: string } }>(await post(prefix + "/api/mainline/open", { subject }))).target?.title);

  // One that was not read this time is said as that, and a message that waits for it did not go out: it can be sent again as it is.
  const sources = f.host.surfaceSources, before_slow = count();
  Object.defineProperty(f.host, "surfaceSources", { configurable: true, value: async (...given: Parameters<typeof sources>) => { const answer = await sources(...given); return answer && { ...answer, sources: answer.sources.map((source, index) => index ? source : { state: "unread" }) }; } });
  assert.deepEqual(await ask({ sources: [from.goal, from.file] }), [{ state: "unread" }, read(from.file, "secret-plan.md")]);
  const late = await post(messages, { client_id: randomUUID(), body: "等一下", excerpts: [words[0]] });
  assert.partialDeepStrictEqual(await json(late, late.status), { text_key: "workbench.im.error.brought-unread", recovery: "retry" });
  // Nor did one that broke for a reason nobody foresaw, which is not told.
  Object.defineProperty(f.host, "surfaceSources", { configurable: true, value: async () => { throw new Error("secret-path /home/x"); } });
  const broken = await post(messages, { client_id: randomUUID(), body: "坏了", excerpts: [words[0]] }), told_broken = await broken.clone().text();
  assert.partialDeepStrictEqual(await json(broken, broken.status), { text_key: "workbench.im.error.brought-unread", recovery: "retry" });
  assert.deepEqual([broken.status >= 500, named(told_broken, secrets)], [true, []]);
  Object.defineProperty(f.host, "surfaceSources", { configurable: true, value: sources });
  assert.equal(count(), before_slow);

  // A reader the person has switched off is not nowhere: the source is named as one that cannot be read, and nothing goes out with it.
  const service = f.host.permissions!.service, reading = (on: boolean) => setServiceSwitch(service, goals, project.project_id, "goals:read", on);
  await reading(false);
  const off = await post(surfaces, { sources: [from.goal, from.file] });
  assert.deepEqual((await json<{ sources: ImExcerptOrigin[] }>(off)).sources, [{ state: "gone" }, read(from.file, "secret-plan.md")]);
  assert.ok(!(await post(messages, { client_id: randomUUID(), body: "", excerpts: [words[0]] })).ok);
  await reading(true);
  // Switched off after it was read and before the answer, or the write.
  for (const attempt of [() => post(surfaces, { sources: [from.goal] }), () => post(messages, { client_id: randomUUID(), body: "", excerpts: [words[0]] })]) {
    const switched: Promise<void>[] = [];
    Object.defineProperty(f.host, "surfaceSources", { configurable: true, value: async (...given: Parameters<typeof sources>) => { const answer = await sources(...given); switched.push(reading(false)); await switched[0]; return answer; } });
    const refused = await attempt();
    assert.ok(switched.length && !refused.ok);
    assert.deepEqual(named(await refused.text(), secrets), []);
    Object.defineProperty(f.host, "surfaceSources", { configurable: true, value: sources });
    await reading(true);
  }
  assert.equal(count(), before_slow);

  // The person's own copy is gone: its title with it, in every message that quoted it, and the words stay.
  await json(await post(`/api/platform/shelf/items/${item.item_id}/delete`, {}));
  const after = await post(surfaces, asked), text = await after.clone().text();
  assert.deepEqual((await json<{ sources: ImExcerptOrigin[] }>(after)).sources, told.map(answer => "subject" in answer && answer.subject === from.shelf ? { state: "gone" } : answer));
  assert.deepEqual(named(text, ["secret-shelf", item.item_id]), []);
  const kept = count();
  assert.ok(!(await post(messages, { client_id: randomUUID(), body: "再发一次", excerpts: [words[1]] })).ok);
  assert.equal(count(), kept);

  // The authority the reading was made with ends while it is on its way: nothing is told, and nothing is written.
  const log = f.host.callLog!, record = log.record;
  let withdrawn = false;
  log.record = function (caller, action, outcome) {
    if (!withdrawn && action.capability_id === "materials.subject.read" && outcome.ok) {
      withdrawn = true;
      db.prepare("DELETE FROM mw_access WHERE project_id=? AND member_id=?").run(project.project_id, owner.id);
    }
    return record.call(this, caller, action, outcome);
  };
  t.after(() => { log.record = record; });
  for (const attempt of [() => post(surfaces, { excerpts: at(message.id, "message", 2) }), () => post(messages, { client_id: randomUUID(), body: "", excerpts: [words[2]] })]) {
    withdrawn = false;
    const refused = await attempt();
    assert.ok(withdrawn && !refused.ok);
    assert.deepEqual(named(await refused.text(), secrets), []);
    db.prepare("INSERT INTO mw_access VALUES (?,?,'owner')").run(project.project_id, owner.id);
  }
  assert.equal(count(), kept);
});
