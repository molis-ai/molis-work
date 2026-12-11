import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { lingguangActions as actions, LINGGUANG_ACTION_PERMISSIONS, createLingguangActionHandlers, LINGGUANG_PLUGIN_ID } from "@molis-ai/molis-work-plugin-lingguang";
import { jellyContentActions, JELLY_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-jelly";

import { serveLingguang } from "./fixtures/lingguang-runtime.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
const fixture = serveLingguang;
const lines = async (response: Response) => (await response.text()).trim().split("\n").map(line => JSON.parse(line) as Record<string, any>);

test("reading a file streams its progress and text; nothing is kept until the person keeps it, and refusals stay readable", async t => {
  const f = await fixture(t);
  const response = await f.request("/material", { file_name: "检查.txt", data_base64: Buffer.from("验证素材来源与笔记之间的联系。").toString("base64") });
  assert.match(response.headers.get("content-type")!, /ndjson/);
  const events = await lines(response);
  assert.equal(events[0]!.type, "progress");
  assert.deepEqual(events.at(-1), { type: "result", result: { text: "验证素材来源与笔记之间的联系。", file_name: "检查.txt" } });
  assert.deepEqual((await f.bound.invoke(actions.list, {})).items, [], "reading keeps no spark");
  // Nothing of the upload is kept: no raw copy under 灵光 (or Jelly) that no one reads and nothing cleans up. 灵光 keeps only its library
  // in the project's partition (U2), and nothing in the Home.
  assert.equal(existsSync(join(f.home, "lingguang")), false);
  assert.deepEqual(readdirSync(dirname(partitionLibraryFile(f.home, f.project.project_id, LINGGUANG_PLUGIN_ID))).filter(name => !/\.db(-journal|-wal|-shm)?$/u.test(name)), []);
  assert.equal(existsSync(join(f.home, "jelly", "imports")), false);
  const refused = (await lines(await f.request("/material", { file_name: "bad.exe", data_base64: "AA==" }))).at(-1)!;
  // The error event is written by the SDK from the failure's kind. The file reader's refusals have kinds since W3-02-F: 415 misdescribes who failed and has none, so a
  // file type nobody reads is a request the person can change (400), and its code stays.
  assert.equal(refused.type, "error"); assert.equal(refused.status, 400); assert.equal(refused.code, "material.unsupported");
  // RAC-33: the declared material route always streams; it is not mistaken for a spark id.
  const plain = await f.request("/material", { file_name: "短.md", data_base64: Buffer.from("# 标题\n正文").toString("base64") });
  assert.equal(plain.status, 200); assert.match((await lines(plain)).at(-1)!.result.text, /正文/);
});

test("B2 L1: a long reading is kept whole, and only what the reader missed is said (decision 70)", async () => {
  const handlers = createLingguangActionHandlers({ read: () => { throw new Error("not used"); }, write: async () => { throw new Error("not used"); }, modelAvailability: () => ({ available: false, code: "x", reason: "x" }),
    readFile: async () => ({ text: "长".repeat(250_000), title: "长文", coverage: { status: "partial", issues: ["第 3 页没有读出"] } }) });
  const read = handlers.find(binding => binding.capability_id === actions.readFile.capability_id)!;
  const result = await read.handle({ actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: LINGGUANG_ACTION_PERMISSIONS } as never, { file_name: "长.pdf", data_base64: "AA==" }) as { text: string; partial: boolean; issues: string[] };
  assert.equal(result.text.length, 250_000);
  assert.equal(result.partial, true);
  assert.deepEqual(result.issues, ["第 3 页没有读出"]);
});

test("Jelly receives a handed-over spark as one note, once; it reads back as a Jelly note", async t => {
  // Jelly is a partition plugin (batch 108): the project that hands the spark over has it too.
  const f = await fixture(t, {}, ["lingguang", "jelly"].map(builtinPluginUuid));
  // A station is used inside a project, the way placement hands a spark over from where it is.
  const jelly = bindActionClient(f.client, () => ({ actor_id: "owner", project_id: f.project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: JELLY_ACTION_PERMISSIONS }));
  const input = { title: "发布会预热", body: "倒计时海报提前一周放出", source: "灵光 · 发布会预热", request_id: "placement:req-1" };
  const first = await jelly.invoke(jellyContentActions.receive, input);
  const again = await jelly.invoke(jellyContentActions.receive, input);
  assert.equal(first.subject.kind, jellyContentActions.receive.action.subject_kinds[0]); assert.equal(again.subject.id, first.subject.id, "a retried handoff finds the note it made");
  const read = await jelly.invoke(jellyContentActions.read, { item_id: first.subject.id });
  assert.equal(read.title, "发布会预热"); assert.match(read.body, /倒计时海报提前一周放出/); assert.match(read.body, /来自：灵光 · 发布会预热/);
  assert.deepEqual(jellyContentActions.receive.action.subject_kinds, ["jelly_note"], "the station's content is Jelly notes");
  assert.deepEqual((await jelly.invoke(jellyContentActions.list, {})).items.map(item => item.item_id), [first.subject.id]);
});

test("RAC-1685 / B2 L1 a reading and its title are kept whole however long and are not said to be cut", async () => {
  // One 🟢 is one character but two UTF-16 units; these texts are about 400000 units, so seen() says what a text is where a failing assert.equal would print all of it.
  const wide = (count: number) => "🟢".repeat(count);
  const long = 200_000;
  const seen = (text: string, expected: string) => { const characters = [...text]; return { characters: characters.length, first: characters[0], last: characters.at(-1), same: text === expected }; };
  const read = async (text: string, title: string) => {
    const handlers = createLingguangActionHandlers({ read: () => { throw new Error("not used"); }, write: async () => { throw new Error("not used"); }, modelAvailability: () => ({ available: false, code: "x", reason: "x" }),
      readFile: async () => ({ text, title, coverage: "sufficient" }) });
    const handler = handlers.find(binding => binding.capability_id === actions.readFile.capability_id)!;
    return await handler.handle({ actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: LINGGUANG_ACTION_PERMISSIONS } as never, { file_name: "长.txt", data_base64: "AA==" }) as { text: string; title?: string; partial?: boolean; issues?: string[] };
  };
  const whole = await read(wide(long), wide(200));
  assert.deepEqual(seen(whole.text, wide(long)), { characters: long, first: "🟢", last: "🟢", same: true }, "a long reading is kept whole");
  assert.deepEqual(Object.keys(whole), ["text", "title"], "and it is not said to be cut: no partial, no issues");
  assert.equal(whole.title, wide(200), "the title is kept whole");
  const longer = await read("读" + wide(long), "题" + wide(2_000));
  assert.deepEqual(seen(longer.text, "读" + wide(long)), { characters: long + 1, first: "读", last: "🟢", same: true }, "one character more is still kept whole");
  assert.equal(longer.title, "题" + wide(2_000), "a title far past the old 200 is kept whole");
  assert.deepEqual(Object.keys(longer), ["text", "title"], "and is not said to be cut");
});
