import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { AssistantStore, hostWorkTitler, renameWork, titleWork, type DraftedWorkTitle } from "@molis-ai/molis-work-app-local-host/testing";
import { personalPartition } from "./fixtures/assistant-partition.js";

/**
 * The automatic title of an Assistant work (`assistant.work-title`, CODE-QUALITY §8 R3, decisions 70 and 91): the model answers a
 * structured `{ title }`, the title is read only from that field, and an answer that does not fit is kept as the title and marked.
 */
/** A fresh Home: the instruction is the registered default. */
const home = mkdtempSync(join(tmpdir(), "molis-work-title-"));
after(() => rmSync(home, { recursive: true, force: true }));

type Reply = { value: string; structured?: unknown; kept?: "structure_invalid" | "truncated" | "cancelled" };

function titler(reply: Reply) {
  const asked: Array<{ structured?: { name?: string; schema?: { required?: readonly string[] } } }> = [];
  const generate = async (_prompt: string, request?: (typeof asked)[number]) => {
    asked.push(request ?? {});
    return { ...reply, run_ref: { kind: "run", id: "fixture", revision: 1 } as never, state: "completed" as const,
      configuredModel: "fixture", reportedModels: [], usage: [], validateResult() {} };
  };
  return { asked, title: (request = "写一个加法函数") => hostWorkTitler(home, () => generate as never)(request, { signal: new AbortController().signal }) };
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
