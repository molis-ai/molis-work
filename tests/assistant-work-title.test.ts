import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { AssistantStore, hostWorkTitler, renameWork, titleWork, type DraftedWorkTitle } from "@molis-ai/molis-work-app-local-host/testing";
import { HostAssistantService as AssistantService } from "../apps/local-host/dist/assistant/assistant-host-service.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";

/**
 * The automatic title of an Assistant work (`assistant.work-title`, CODE-QUALITY §8 R3, decisions 70 and 91): the model answers a
 * structured `{ title }`, the title is read only from that field, and an answer that does not fit is kept as the title and marked.
 */
/** A fresh Home: the instruction is the registered default. */
const home = mkdtempSync(join(tmpdir(), "molis-work-title-"));
after(() => rmSync(home, { recursive: true, force: true }));

type Reply = { value: string; structured?: unknown; kept?: "structure_invalid" | "truncated" | "cancelled" };

function titler(reply: Reply) {
  const asked: Array<{ prompt?: string; structured?: { name?: string; schema?: { required?: readonly string[]; properties?: Record<string, { enum?: readonly string[] }> } } }> = [];
  const generate = async (prompt: string, request?: (typeof asked)[number]) => {
    asked.push({ ...request, prompt });
    return { ...reply, run_ref: { kind: "run", id: "fixture", revision: 1 } as never, state: "completed" as const,
      configuredModel: "fixture", reportedModels: [], usage: [], validateResult() {} };
  };
  return { asked, title: (request = "写一个加法函数", matters?: readonly { item_id: string; name: string }[]) => hostWorkTitler(home, () => generate as never)(request, { signal: new AbortController().signal, ...(matters ? { matters } : {}) }) };
}

test("A3: the title comes from the structured title field, whole, with no line or length rule of the Host's", async () => {
  const long = `加法函数 ${"细节".repeat(200)}\n第二行`;
  const { asked, title } = titler({ value: JSON.stringify({ title: `  ${long}  ` }), structured: { title: `  ${long}  ` } });
  assert.deepEqual(await title(), { title: long });
  assert.equal(asked[0]!.structured?.name, "work_title");
  assert.deepEqual(asked[0]!.structured?.schema?.required, ["title"]);
});

test("A3: an answer that is not the asked-for structure is kept as the title and marked, not discarded", async () => {
  const prose = "Here is a title for it:\n加法函数";
  assert.deepEqual(await titler({ value: `  ${prose}\n`, kept: "structure_invalid" }).title(), { title: prose, kept: "structure_invalid" });
  const example = 'An example only:\n```json\n{"title":"quoted"}\n```';
  assert.deepEqual(await titler({ value: example, kept: "structure_invalid" }).title(), { title: example, kept: "structure_invalid" });
  assert.deepEqual(await titler({ value: "加法函", kept: "truncated" }).title(), { title: "加法函", kept: "truncated" });
  assert.equal(await titler({ value: JSON.stringify({ title: "  " }), structured: { title: "  " } }).title(), null, "an empty title names nothing");
  assert.equal(await hostWorkTitler(home, () => undefined)("写一个加法函数", { signal: new AbortController().signal }), null, "no text model");
});

test("A3: a kept title is stored with its mark beside it, and the person's rename clears the mark", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const work = store.create({ actor_id: "web-user", title: "写一个加法函数", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const written = Promise.withResolvers<void>();
  const drafted: DraftedWorkTitle = { title: "Here is a title:\n加法函数", kept: "structure_invalid" };
  const watched = { get: store.get.bind(store), update: (...args: Parameters<AssistantStore["update"]>) => { const saved = store.update(...args); written.resolve(); return saved; } };
  titleWork(watched, "web-user", work, "写一个加法函数", async () => drafted, { signal: new AbortController().signal }, error => written.reject(error));
  await written.promise;
  const titled = store.get("web-user", work.work_id);
  assert.deepEqual([titled.title, titled.title_kept], [drafted.title, "structure_invalid"]);
  const renamed = renameWork(store, "web-user", work.work_id, "  我起的名字  ");
  assert.deepEqual([renamed.title, renamed.renamed, Object.hasOwn(store.get("web-user", work.work_id), "title_kept")], ["我起的名字", true, false]);
});

test("122-4 the same answer says whether the person goes on with it: kept for what they asked themselves, whatever it is called by then, and never over what was said since", async () => {
  const answer = (structured: object) => titler({ value: JSON.stringify(structured), structured }).title();
  assert.deepEqual([await answer({ title: "找场地", goes_on: true }), await answer({ title: "译一句", goes_on: false }), await answer({ title: "找场地" })],
    [{ title: "找场地", goes_on: true }, { title: "译一句", goes_on: false }, { title: "找场地" }], "an answer without it is still a title");
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const titled = async (asked: boolean, meanwhile?: (id: string) => void, goes_on = true) => {
    const work = store.create({ actor_id: "web-user", title: "找场地", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }), over = Promise.withResolvers<void>();
    titleWork(store, "web-user", work, "找场地", async () => { meanwhile?.(work.work_id); return { title: "读书会场地", goes_on }; }, { signal: new AbortController().signal, asked }, over.reject);
    await Promise.race([over.promise, new Promise<void>(resolve => { setImmediate(resolve); })]);
    const { title, goes_on: kept } = store.get("web-user", work.work_id);
    return [title, kept];
  };
  assert.deepEqual(await titled(true), ["读书会场地", true]);
  assert.deepEqual(await titled(true, undefined, false), ["读书会场地", undefined], "no is what stands already");
  assert.deepEqual(await titled(false), ["读书会场地", undefined], "a time they set or a part of other work is nothing they go on with");
  assert.deepEqual(await titled(true, id => { renameWork(store, "web-user", id, "我起的名字"); }), ["我起的名字", true]);
  assert.deepEqual(await titled(true, id => { store.update("web-user", id, null, { goes_on: false }, false); }), ["读书会场地", false]);
  assert.deepEqual(await titled(true, id => { store.update("web-user", id, null, { archived: true }, false); }), ["找场地", undefined]);
});

test("the same answer says which of the person's open work items the request belongs to: by its number in the list it was given, and nothing else is one", async () => {
  const matters = [{ item_id: "i-1", name: "清点器材" }, { item_id: "i-2", name: "办志愿者答谢会" }], answer = (work_item: unknown) => titler({ value: "{}", structured: { title: "起草邀请函", work_item } });
  const second = answer("2");
  assert.deepEqual(await second.title("邀请函起草一版", matters), { title: "起草邀请函", matter: "i-2" });
  assert.deepEqual(second.asked[0]!.structured?.schema?.properties?.work_item?.enum, ["none", "1", "2"]);
  assert.match(second.asked[0]!.prompt!, /办志愿者答谢会/u);
  for (const none of ["none", "3", "0", 2, "办志愿者答谢会", undefined]) assert.deepEqual(await answer(none).title("邀请函起草一版", matters), { title: "起草邀请函" }, String(none));
  const alone = answer("1");
  assert.deepEqual(await alone.title("邀请函起草一版"), { title: "起草邀请函" }, "with none to choose from nothing is asked, and nothing is taken for one");
  assert.deepEqual([alone.asked[0]!.structured?.schema?.required, Object.keys(alone.asked[0]!.structured?.schema?.properties ?? {}), alone.asked[0]!.prompt!.includes("open_work_items")], [["title"], ["title", "goes_on"], false]);
});

test("a conversation the person asked for themselves is put in the item the answer names; what cannot be read or put anywhere leaves it named", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), matters = [{ item_id: "i-1", name: "答谢会" }];
  const titled = async ({ asked = true, matter = "i-1", open = async () => matters, meanwhile }: { asked?: boolean; matter?: string; open?: () => Promise<typeof matters>; meanwhile?: (id: string) => void }) => {
    const work = store.create({ actor_id: "web-user", title: "邀请函", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }), put: string[] = [], failed: unknown[] = [], given: unknown[] = [];
    const result = await titleWork(store, "web-user", work, "邀请函", async (_request, control) => { given.push(control.matters); meanwhile?.(work.work_id); return { title: "起草邀请函", matter, goes_on: false }; }, { signal: new AbortController().signal, asked }, error => failed.push(error), undefined,
      { open, put: async one => { put.push(one.item_id); throw new Error("the mainline is away"); } });
    if (failed.length) assert.deepEqual(result, { goes_on: false, placement_known: false }, "a failed placement leaves the naming decision intact");
    return { title: store.get("web-user", work.work_id).title, put, given, failed: failed.length };
  };
  assert.deepEqual(await titled({}), { title: "起草邀请函", put: ["i-1"], given: [matters], failed: 1 });
  assert.deepEqual(await titled({ asked: false }), { title: "起草邀请函", put: [], given: [undefined], failed: 0 }, "a time they set or a part of other work");
  assert.deepEqual(await titled({ matter: "i-9" }), { title: "起草邀请函", put: [], given: [matters], failed: 0 }, "one that was not in the list");
  assert.deepEqual(await titled({ open: async () => { throw new Error("unreadable"); } }), { title: "起草邀请函", put: [], given: [undefined], failed: 1 });
  assert.deepEqual((await titled({ meanwhile: id => { store.update("web-user", id, null, { archived: true }, false); } })).put, [], "put away meanwhile");
});

function renameFixture() {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, {
    personalSpace,
    host: async () => { throw new Error("no agent host in this test"); },
    authority: async () => { throw new Error("unused"); },
    projectTitle: async () => null,
  }, "web-user");
  return { store, service };
}

test("D6 renaming a work is a local save: it needs no revision, a round's own writes do not refuse it, and the last name wins", async () => {
  const { store, service } = renameFixture();
  try {
    const work = store.create({ actor_id: "web-user", title: "Original request", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.update("web-user", work.work_id, null, { draft: "typed while running" }, false);
    assert.ok(store.get("web-user", work.work_id).revision > work.revision);
    const name = "My name\tfor it ".repeat(20) + "原样";
    const first = await service.rename(work.work_id, `  ${name}  `);
    assert.equal(store.get("web-user", work.work_id).title, name);
    assert.equal(first.title, name, "only the outer blanks go; the rest is kept as typed");
    const [a, b] = await Promise.all([service.rename(work.work_id, "Name from page A"), service.rename(work.work_id, "Name from page B")]);
    assert.ok(a.title === "Name from page A" && b.title === "Name from page B");
    const stored = store.get("web-user", work.work_id);
    assert.equal(stored.title, "Name from page B");
    assert.equal(stored.renamed, true);
  } finally {
    service.continuations.close();
  }
});

test("D6 a system write that still compares revisions refuses a stale one, unlike the person's rename", () => {
  const { store, service } = renameFixture();
  try {
    const work = store.create({ actor_id: "web-user", title: "Original request", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.update("web-user", work.work_id, null, { draft: "newer" }, false);
    assert.throws(() => store.update("web-user", work.work_id, work.revision, { title: "Automatic title" }, false), { code: "assistant.conflict" });
    assert.equal(store.get("web-user", work.work_id).title, "Original request");
  } finally {
    service.continuations.close();
  }
});
