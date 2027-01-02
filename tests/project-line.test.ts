import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { projectLineNow, projectLineRunning, renderProjectLine } from "@molis-ai/molis-work-app-workbench";
import type { ProjectLineView } from "@molis-ai/molis-work-app-workbench/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { createProjectLines } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectLine, ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PROJECT_ARRIVAL_RELATIVE_PATH, readProjectArrival } from "../apps/local-host/dist/project-arrival.js";
import { hostBackgroundTasks } from "../apps/local-host/dist/home-overview.js";
import { projectLinesFor } from "../apps/local-host/dist/project-lines.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// The line of matters at the right of the project list (docs/design/whole-product, 项目入口): what is kept of a project while it is open,
// and what the list says of it afterwards without opening it.

installHostUiText();
const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const place = (id: string) => ({ surface: "plugin-a", id, title: `标题 ${id}` });
const waiting = (title: string, since: string): ProjectLineRow => ({ title, subjects: [], way: { code: "waiting", reason: { code: "asked", who: "编辑", since } }, open: null });
const line = (extra: Partial<ProjectLine> = {}): ProjectLine => ({ read_at: hours(1), waiting: 0, yours: 0, past: null, now: null, rows: [], ...extra });
const view = (extra: Partial<ProjectLineView> = {}): ProjectLineView => ({ project_id: "p1", personal: false, line: null, live: false, description: null, ...extra });
const drawn = (extra: Partial<ProjectLineView>, read = false) => runWithLocale("zh", () => renderProjectLine(view(extra), read));
const stops = (html: string) => [...html.matchAll(/data-stop="(\w+)"/g)].map(match => match[1]);

test("the one before the person stands second whether or not anything was done, says why, and opens where it is", () => {
  const now = { title: "确认 <b>入场</b> 指引", subjects: [], reason: { code: "asked" as const, who: "编辑", since: hours(3) }, open: place("guide"), matter: "河岸放映会", source: { icon: "document", title: "Pages" } };
  const html = drawn({ line: line({ now, waiting: 2, rows: [waiting("给报名页加场次", hours(2))] }) });
  assert.deepEqual(stops(html), ["none", "now", "next"], "the first place is kept, so the eye finds the second where it was");
  assert.deepEqual(stops(drawn({ line: line({ now, past: { title: "排好两个场次", at: hours(20) } }) })), ["done", "now"]);
  assert.match(html, /确认 &lt;b&gt;入场&lt;\/b&gt; 指引/);
  assert.match(html, /属于「河岸放映会」 · 编辑 [^<]+<\/span>/, "the matter it is of, then who waits");
  assert.match(html, /href="\/projects\/p1\/\?openPlugin=plugin-a&amp;openItem=guide&amp;openTitle=/);
  assert.match(html, /给报名页加场次<\/span><small>2 小时前<\/small>|给报名页加场次<\/span><small>昨天<\/small>/);
  assert.doesNotMatch(html, /<button/, "it is looked at here and answered in the project");
});

test("a conversation or a message there is opened as what it is: neither is a plugin's page", () => {
  const at = (surface: string, id: string | null) => /class="credits-now" href="([^"]+)"/.exec(drawn({ line: line({ now: { title: "定标题", subjects: [], reason: { code: "asked", who: "助理", since: hours(1) }, open: { surface, id, title: "定标题" } } }) }))?.[1];
  assert.deepEqual([at("assistant", "work/1"), at("assistant", null), at("discussion", "m1")], ["/projects/p1/#assistant-work=work%2F1", "/projects/p1/", "/projects/p1/#notification-open=%5B%22discussion%22%2C%22m1%22%5D"]);
});

test("what ran when the line was kept runs only in a project that is open", () => {
  const rows: ProjectLineRow[] = [{ title: "跑用例", subjects: [], way: { code: "running", who: "开发者" }, open: null }];
  assert.deepEqual(stops(drawn({ line: line({ rows }), live: true })), ["none", "clear", "running"]);
  assert.deepEqual(stops(drawn({ line: line({ rows }) })), ["none", "clear", "ahead"]);
  assert.deepEqual([projectLineRunning({ line: line({ rows }), live: true }), projectLineRunning({ line: line({ rows }), live: false })], [true, false]);
});

test("a day is worked out when it is read, not when it was kept", () => {
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(0, 0, 0, 0);
  const row = (at: Date): ProjectLineRow => ({ title: "送去印厂", subjects: [], way: { code: "dated", at: at.toISOString() }, open: null });
  assert.match(drawn({ line: line({ read_at: hours(24 * 9), rows: [row(tomorrow)] }) }), /<small>明天<\/small>/);
});

test("what was due the day it was kept is overdue the day after, without the project being opened", () => {
  const due = (at: string) => drawn({ line: projectLineNow(line({ now: { title: "交表", subjects: [], reason: { code: "due", at }, open: null } })) });
  assert.match(due(new Date().toISOString()), /今天截止。/);
  assert.match(due(hours(30)), /已逾期/);
  assert.doesNotMatch(due(hours(30)), /今天截止/);
});

test("a line read in part says so, and nothing read is not nothing there", () => {
  const some = drawn({ line: line({ partial: true, past: { title: "付清尾款", at: hours(30) } }) });
  assert.match(some, /部分内容未能读取/);
  assert.doesNotMatch(some, /事项已全部完成/);
  assert.match(drawn({ line: line({ partial: true }) }), /未能读取项目近况[\s\S]*data-act="retry-line"/);
});

test("nothing to show is said in one line, and never as nothing left when something is", () => {
  assert.match(drawn({ line: line({ past: { title: "付清尾款", at: hours(30) } }) }), /事项已全部完成/);
  const resting = drawn({ line: line({ rows: [{ title: "还没开始的一件", subjects: [], way: { code: "resting" }, open: null }] }) });
  assert.doesNotMatch(resting, /事项已全部完成/);
  assert.match(resting, /当前没有需要你处理的事项[\s\S]*还没开始的一件/);
  assert.match(drawn({ line: line() }), /还没有事项。/);
  assert.match(drawn({ line: line({ about: "长期说明" }) }), /<span>长期说明<\/span>/);
  assert.match(drawn({ line: line({ about: "长期说明" }), description: "创建时认可的一句" }), /<span>创建时认可的一句<\/span>/);
  assert.ok(drawn({}).includes(pageText("zh")("workbench.project-line.not-kept")));
  assert.match(drawn({ personal: true }), /存放不属于任何项目的资料/);
  assert.match(drawn({ live: true }), /aria-busy="true"/, "open and not read yet");
  assert.match(drawn({ live: true }, true), /未能读取项目近况[\s\S]*data-act="retry-line"/, "open, and reading it came to nothing");
});

type Lines = { lines: Array<{ project_id: string; html: string; waiting: number; running: boolean }> };

test("the list shows what was kept while a project was open, and neither reading nor keeping opens a project or holds it open", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t), todo = builtinPluginUuid("todo");
  const used = await home.project("用过的项目", [todo]), never = await home.project("没开过的项目");
  const add = (title: string, due_date: string) => home.host.actionClient(used.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: used.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "todo:write"] },
    { capability_id: "todo.items.create" }, { title, due_date, request_id: title });
  await add("上周该交的表", "2020-01-02");
  await home.host.closeProject(never.reference);
  const lineOf = async (id: string) => (await home.web.get<Lines>("/api/projects/lines")).lines.find(one => one.project_id === id)!;
  const open = () => home.host.projects().map(project => project.project_id);

  assert.match((await lineOf(used.project_id)).html, /data-stop="now"[\s\S]*上周该交的表/);
  assert.ok((await lineOf(never.project_id)).html.includes(pageText("zh")("workbench.project-line.not-kept")));
  assert.ok(!open().includes(never.project_id), "reading the list opened nothing");

  // Looking at the list again and again does not keep it awake.
  const usedAt = home.host.projectRest(used.reference.storage_key).usedAt;
  await lineOf(used.project_id);
  assert.equal(home.host.projectRest(used.reference.storage_key).usedAt, usedAt);

  // What the person's page was in is kept by itself, in time for its sleep. Work nobody's page asked for starts no plugin to be told of it.
  const lines = projectLinesFor(home.host, home.home), signal = new AbortController().signal;
  await add("更早该交的表", "2019-01-02");
  await lines.keep(signal);
  const title = () => readProjectArrival(home.home).projects[used.project_id]?.line?.now?.title;
  assert.equal(title(), "上周该交的表");
  assert.equal((await home.request(`/projects/${encodeURIComponent(used.project_id)}/`)).status, 200);
  await lines.keep(signal);
  assert.equal(title(), "更早该交的表");
  const file = join(home.home, PROJECT_ARRIVAL_RELATIVE_PATH), written = readFileSync(file, "utf8");
  await lines.keep(signal);
  assert.equal(readFileSync(file, "utf8"), written, "the person was not in it since, so not read again");

  assert.equal(await home.host.sleepIfIdle(used.reference, 0), true);
  assert.match((await lineOf(used.project_id)).html, /更早该交的表/);
  assert.match(await (await home.request("/")).text(), /更早该交的表/, "it is in the page itself");
  assert.ok(!open().includes(used.project_id), "and the project sleeps on");
});

test("however often the list asks, projects are read one at a time and once each", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t);
  for (const name of ["甲", "乙", "丙"]) await home.host.withProject((await home.project(name)).reference, () => undefined);
  const invoke = home.host.actionClient.bind(home.host), read: string[] = [];
  let running = 0, peak = 0;
  t.mock.method(home.host, "actionClient", (reference: Parameters<typeof invoke>[0], step?: boolean) => {
    const client = invoke(reference, step), call = client.invoke as (...all: unknown[]) => Promise<unknown>;
    return { ...client, invoke: (async (who: never, action: { capability_id: string }, ...rest: never[]) => {
      if (action.capability_id !== "mainline.line.read") return call(who, action, ...rest);
      read.push(reference.project_id); peak = Math.max(peak, ++running);
      try { return await call(who, action, ...rest); } finally { running--; }
    }) as typeof client.invoke };
  });
  const lines = createProjectLines(home.host, home.home), open = [...lines.live()];
  await Promise.all([lines.readOpen(), lines.readOpen()]);
  assert.ok(open.length >= 3);
  assert.deepEqual([peak, [...read].sort()], [1, open.sort()]);
});

// The more projects were open, the longer each look at the list and at what waits took: every look asked all of them again.
test("an open project is asked again for the list and for its tasks only once it was used, written in, or asked in another language", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t), ids: string[] = [], references = new Map<string, Awaited<ReturnType<typeof home.project>>["reference"]>();
  for (const name of ["甲", "乙", "丙"]) {
    const project = await home.project(name);
    ids.push(project.project_id); references.set(project.project_id, project.reference);
    assert.equal((await home.request(`/projects/${encodeURIComponent(project.project_id)}/`)).status, 200);
  }
  const [a, b, c] = ids as [string, string, string];
  let tasksAsked = false;
  const actionClient = home.host.actionClient.bind(home.host), asked: Record<"lines" | "tasks", string[]> = { lines: [], tasks: [] };
  t.mock.method(home.host, "actionClient", (reference: Parameters<typeof actionClient>[0], step?: boolean) => {
    const client = actionClient(reference, step), call = client.invoke as (...all: unknown[]) => Promise<unknown>;
    return { ...client, invoke: ((who: { audience: string }, action: { capability_id: string }, ...rest: never[]) => {
      if (action.capability_id === "mainline.line.read") asked.lines.push(reference.project_id);
      if (action.capability_id === "assistant.background.tasks" && tasksAsked) asked.tasks.push(reference.project_id);
      return call(who, action, ...rest);
    }) as typeof client.invoke };
  });
  const lines = projectLinesFor(home.host, home.home);
  const look = async (locale: "zh" | "en" = "zh") => {
    asked.lines = []; asked.tasks = [];
    await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve))); // a write is told once its turn of the event loop is over
    await runWithLocale(locale, async () => {
      await lines.readOpen();
      tasksAsked = true;
      try { await hostBackgroundTasks(home.host); } finally { tasksAsked = false; }
    });
    const own = (seen: string[]) => [...new Set(seen)].filter(id => ids.includes(id)).sort();
    return { lines: own(asked.lines), tasks: own(asked.tasks) };
  };
  const only = (...some: string[]) => ({ lines: [...some].sort(), tasks: [...some].sort() });
  const usedAt = () => ids.map(id => home.host.projectRest(references.get(id)!.storage_key).usedAt);

  const before = usedAt();
  await look();
  assert.deepEqual(await look(), only(), "nothing happened in any of them since");
  assert.deepEqual(usedAt(), before, "and looking keeps none of them awake");

  await new Promise(resolve => setTimeout(resolve, 2)); // `usedAt` is in milliseconds
  await home.host.withProject(references.get(b)!, () => undefined);
  assert.deepEqual(await look(), only(b), "the one that was used");
  attentionChanged(c);
  assert.deepEqual(await look(), only(c), "the one something was written in, as by a sync, which uses no project");
  const store = home.host.assistantStore!(), work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "一段对话", scope: a, project_ref: references.get(a)! } as never);
  assert.ok(work);
  assert.deepEqual(await look(), only(a), "the one whose conversation changed, which the Home keeps");
  assert.deepEqual(await look("en"), only(a, b, c), "what they say is in the language it was read in");
  assert.deepEqual(await look("en"), only());
});

test("a source that stops answering is told of, and does not hold the line where it was", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t), project = await home.project("读不全的项目", [builtinPluginUuid("todo")]);
  await addProjectPlugin(home.web, project.project_id, builtinPluginUuid("schedule"));
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["todo:read", "todo:write"] };
  await home.host.actionClient(project.reference).invoke(caller, { capability_id: "todo.items.create" }, { title: "该交的表", due_date: "2020-01-02", request_id: "one" });
  const lines = createProjectLines(home.host, home.home);
  await lines.readOpen();
  const kept = readProjectArrival(home.home).projects[project.project_id]!.line!;
  assert.equal(kept.now?.title, "该交的表");
  const directory = await home.host.inspectActions(caller, project.reference), source = directory.find(row => row.capability_id.startsWith("todo.") && row.action.output_type?.includes("work-event"));
  assert.ok(source, "Todo tells its events");
  // What was approved in a conversation on the way carries the words that were approved.
  const settled = { id: "note", event_id: "note", subject: { kind: "assistant_work", id: "w" }, title: "已批准：运行命令 deploy --token SECRET", summary: "", content: "", facts: [], category: "personal", placement: "occurred", occurred_at: new Date().toISOString(),
    needs_attention: false, open: null, along_the_way: true, wing: "done", rank: 0, waiting: false, tasks: { running: 0, waiting: 0, refs: [] }, origin: { surface: "assistant", title: "助理", icon: "chat" }, source };
  const invoke = home.host.actionClient.bind(home.host);
  t.mock.method(home.host, "actionClient", (reference: Parameters<typeof invoke>[0], step?: boolean) => {
    const client = invoke(reference, step);
    return { ...client, invoke: ((who: never, action: { capability_id: string }, input: never, ...rest: never[]) =>
      action.capability_id === "mainline.line.read" ? (client.invoke as (...all: unknown[]) => Promise<object>)(who, action, input, ...rest).then(line => ({ ...line, events: [settled], issues: [{ source, title: "Todo", code: "actions.execution_failed" }] }))
        : (client.invoke as (...all: unknown[]) => Promise<unknown>)(who, action, input, ...rest)) as typeof client.invoke };
  });
  await lines.readOpen();
  const after = readProjectArrival(home.home).projects[project.project_id]!.line!;
  assert.deepEqual([after.partial, after.now, kept.partial], [true, null, undefined], "what was finished meanwhile is not shown as waiting for ever");
  assert.equal(after.past, null);
  assert.doesNotMatch(readFileSync(join(home.home, PROJECT_ARRIVAL_RELATIVE_PATH), "utf8"), /SECRET/, "a command that was approved is told in its conversation, not kept here");
});
