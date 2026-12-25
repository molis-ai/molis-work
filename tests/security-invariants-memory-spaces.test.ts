import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryConsumer, MemorySpaces } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller, MemoryReaderIdentity } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, STORE } from "./fixtures/memory-service-home.js";

// MR-15, MR-20, MR-21, MR-27, MR-30: where a memory is used is one tag on it, and it is the only thing that decides who may read it. Every read
// here goes through the real SDK store, so a memory of another space is refused there, not left out by the page that shows it.
const PERSONAL = PERSONAL_SPACE_PROJECT_ID;
const person = (project_id: string | null = null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true });
const reader = (project_id: string, consumer: MemoryConsumer = "assistant", plugin_id?: string): MemoryCaller =>
  ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer, current_scene: consumer === "assistant" ? "assistant" : "common", ...(plugin_id ? { plugin_id } : {}) });
const TABLES = "36c0caec-8f06-4e7a-b6a8-e3842d06334e";

async function home(t: Parameters<typeof memoryServiceHome>[0]) {
  const linked = new Set<string>(), closed: Array<(space: string, who: MemoryReaderIdentity) => boolean> = [];
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b", PERSONAL], access: {
    crosses: project => linked.has(project), projects: () => ["project-a", "project-b"], mayUse: (space, who) => !closed.some(rule => rule(space, who)) } });
  const service = await f.open();
  const keep = async (text: string, spaces: MemorySpaces, kind: "preference" | "convention" | "fact" | "experience" = "convention") => (await service.write(person(), { text, spaces, kind })).memory!;
  const texts = (items: readonly { text: string }[]) => items.map(item => item.text).sort();
  return { ...f, service, linked, closed, keep,
    /** The ways an AI is handed memories: listing, recall, and the store's own read for a round. */
    async reads(caller: MemoryCaller, store = true) {
      const listed = texts((await service.list(caller, { card_id: "unfiled" })).items), recalled = texts((await service.recall(caller)).items);
      const bound = (await service.forRun(caller, { query: "记忆" }))!.spaces;
      const stored = store ? await f.raw({ ...caller, spaces: bound, purpose: "task" }).list().then(rows => texts(rows), () => []) : listed;
      assert.deepEqual([recalled, stored], [listed, listed], "every way in gives the same memories");
      return listed;
    } };
}

test("a memory is read only in the spaces it names, by every way in", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("到处：先写结论", ["*"]);
  await f.keep("个人：晚上不要提醒", [PERSONAL]);
  await f.keep("甲：接口叫 atlas", ["project-a"]);
  await f.keep("乙：接口叫 borealis", ["project-b"]);
  await f.keep("甲乙：日期写成年月日", ["project-a", "project-b"]);
  assert.deepEqual(await f.reads(reader("project-a")), ["到处：先写结论", "甲：接口叫 atlas", "甲乙：日期写成年月日"].sort());
  assert.deepEqual(await f.reads(reader("project-b")), ["到处：先写结论", "乙：接口叫 borealis", "甲乙：日期写成年月日"].sort());
  assert.deepEqual(await f.reads(reader(PERSONAL)), ["个人：晚上不要提醒", "到处：先写结论"].sort(), "the personal space reads no project it is not linked with");

  // MR-20: linked with the personal space, a project reads what is kept there, and the personal space reads that project; no other one.
  f.linked.add("project-a");
  assert.deepEqual(await f.reads(reader("project-a")), ["个人：晚上不要提醒", "到处：先写结论", "甲：接口叫 atlas", "甲乙：日期写成年月日"].sort());
  assert.deepEqual(await f.reads(reader(PERSONAL)), ["个人：晚上不要提醒", "到处：先写结论", "甲：接口叫 atlas", "甲乙：日期写成年月日"].sort());
  assert.deepEqual(await f.reads(reader("project-b")), ["到处：先写结论", "乙：接口叫 borealis", "甲乙：日期写成年月日"].sort());
});

test("taking a project off a memory stops it there at once; adding one keeps a single memory", { timeout: 60_000 }, async t => {
  const f = await home(t), one = await f.keep("周报先写风险", ["project-a"]);
  const both = await f.service.change(person(), { action: "spaces", memory_id: one.memory_id, expected_version: one.version, spaces: ["project-b", "project-a"] });
  assert.deepEqual([both.memory!.memory_id, both.memory!.spaces], [one.memory_id, ["project-a", "project-b"]]);
  assert.equal((await f.service.list(person())).items.length, 1, "nothing is copied");
  assert.deepEqual(await f.reads(reader("project-b")), ["周报先写风险"]);
  // Bound for project-a before the change: what it holds is asked again at the read, not remembered.
  const bound = (await f.service.forRun(reader("project-a"), { query: "周报" }))!.spaces;
  const moved = await f.service.change(person(), { action: "spaces", memory_id: one.memory_id, expected_version: both.memory!.version, spaces: ["project-b"] });
  assert.deepEqual(await f.raw({ ...reader("project-a"), spaces: bound, purpose: "task" }).list(), []);
  assert.deepEqual([await f.reads(reader("project-a")), await f.reads(reader("project-b"))], [[], ["周报先写风险"]]);
  // It can be taken back, and stays where it was used before.
  await f.service.undo(person(), moved.change.change_id);
  assert.deepEqual((await f.service.list(person())).items[0]!.spaces, ["project-a", "project-b"]);
  await assert.rejects(f.service.change(person(), { action: "spaces", memory_id: one.memory_id, spaces: ["*", "project-a"] }), { code: "memory.invalid" });
  await assert.rejects(f.service.change(person(), { action: "spaces", memory_id: one.memory_id, spaces: [] }), { code: "memory.invalid" });
});

test("nothing is stored without its spaces, and only the person chooses them", { timeout: 60_000 }, async t => {
  const f = await home(t);
  const row = { ...STORE, text: "没有写明在哪里能用", origin: "别处写入", operation_id: "no-space", meta: { kind: "convention", source: "manual" as const, approved_by: { by: "person" as const },
    classification: { scenes: ["common"], lifecycle: "long-term" } } };
  // The SDK gives a memory that names no space to every reader, so the adapter refuses to write one.
  await assert.rejects(f.memory().withCaller({ ...person(), current_scene: "common", purpose: "management" }).write(row), { code: "agent.capability_unavailable" });
  await assert.rejects(f.memory().withCaller({ ...person(), current_scene: "common", purpose: "management" }).write({ ...row, meta: { ...row.meta, applies_when: { spaces: [] } } }), { code: "agent.capability_unavailable" });
  assert.deepEqual((await f.service.list(person())).items, []);
  const helper = reader("project-a");
  for (const spaces of [["*"], ["project-b"], [PERSONAL], ["project-a", "project-b"]])
    await assert.rejects(f.service.write(helper, { text: "记住这句", said: "记住这句", spaces }, { originals: ["记住这句"] }), { code: "memory.forbidden", text_key: "workbench.memory.error.person-only" });
  const kept = await f.service.write(helper, { text: "记住这句", said: "记住这句" }, { originals: ["记住这句"] });
  assert.deepEqual([kept.outcome, kept.memory!.spaces], ["written", ["project-a"]], "what an AI keeps is used where it was said");
  await assert.rejects(f.service.change(helper, { action: "spaces", memory_id: kept.memory!.memory_id, spaces: ["*"] }), { code: "memory.forbidden" });
  // An id from another space, wherever it came from, is not found: naming it neither shows nor changes it.
  const other = await f.keep("乙：接口叫 borealis", ["project-b"]);
  await assert.rejects(f.service.write(helper, { text: "接口改名", said: "接口改名", replaces: other.memory_id }, { originals: ["接口改名"] }), { code: "memory.not_found" });
  // Replacing one that is used elsewhere too would change it there: that waits for the person.
  const wide = await f.keep("回答用要点", ["*"]);
  const held = await f.service.write(helper, { text: "回答用整段话", said: "回答用整段话", replaces: wide.memory_id }, { originals: ["回答用整段话"] });
  assert.deepEqual([held.outcome, held.memory], ["candidate", null]);
  assert.equal((await f.service.list(person())).items.find(item => item.memory_id === wide.memory_id)!.text, "回答用要点");
});

test("an unknown memory that names no space is shown to no one, and a closed space is read by no one", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("到处：先写结论", ["*"]); await f.keep("甲：接口叫 atlas", ["project-a"]);
  f.service.savePrefs(person("project-a"), "project", { enabled: false });
  assert.deepEqual([await f.reads(reader("project-a")), await f.reads(reader("project-b"))], [["到处：先写结论"], ["到处：先写结论"]]);
  f.service.savePrefs(person(), "personal", { enabled: false });
  assert.deepEqual([await f.reads(reader("project-a")), await f.reads(reader(PERSONAL))], [[], []]);
  assert.equal((await f.service.list(person())).items.length, 2, "the person still sees what is kept");
});

// MR-21: 谁能用 is asked for the reader and the space together.
test("a reader switched off reads nothing there, and an outside tool is never given the person's own", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("到处：先写结论", ["*"]); await f.keep("个人：晚上不要提醒", [PERSONAL]); await f.keep("甲：接口叫 atlas", ["project-a"]);
  f.linked.add("project-a");
  f.closed.push((space, who) => who.consumer === "mcp" && space === PERSONAL);
  assert.deepEqual(await f.reads(reader("project-a", "mcp")), ["甲：接口叫 atlas"], "linked or not, neither everywhere nor the personal space");
  assert.deepEqual(await f.reads(reader(PERSONAL, "mcp")), ["甲：接口叫 atlas"], "and from the personal space only the project linked with it");
  f.closed.push((space, who) => who.consumer === "assistant" && space === "project-a");
  assert.deepEqual(await f.reads(reader("project-a")), ["个人：晚上不要提醒", "到处：先写结论"].sort());
  f.closed.push((_space, who) => who.plugin_id === TABLES);
  assert.deepEqual(await f.reads(reader("project-a", "agent", TABLES)), []);
});

test("a plugin's AI gets preferences and conventions, a project's facts only in that project, and never an experience", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("偏好：短句", ["*"], "preference"); await f.keep("个人背景：住在杭州", ["*"], "fact"); await f.keep("经验：先跑一遍再改", ["*"], "experience");
  await f.keep("甲的背景：客户是学校", ["project-a"], "fact"); await f.keep("甲的经验：导出要分页", ["project-a"], "experience"); await f.keep("个人空间的约定：用中文", [PERSONAL]);
  f.linked.add("project-a");
  assert.deepEqual(await f.reads(reader("project-a", "agent", TABLES), false), ["个人空间的约定：用中文", "偏好：短句", "甲的背景：客户是学校"].sort());
  assert.deepEqual(await f.reads(reader(PERSONAL, "agent", TABLES)), ["个人空间的约定：用中文", "偏好：短句"].sort(), "from the personal space a project's background is not its own");
  assert.equal((await f.reads(reader("project-a"))).length, 6, "the Assistant gets them all");
});

test("a round's spaces are fixed when it starts: one closed since ends its reads, one opened since is not added", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("到处：先写结论", ["*"]); await f.keep("甲：接口叫 atlas", ["project-a"]); await f.keep("个人：晚上不要提醒", [PERSONAL]);
  const round = (spaces: readonly string[]) => ({ ...reader("project-a"), session_id: "round-1", spaces: [...spaces], purpose: "task" as const });
  const bound = (await f.service.forRun(reader("project-a"), { query: "接口" }))!.spaces;
  assert.deepEqual(bound, ["*", "project-a"]);
  f.linked.add("project-a");
  assert.equal((await f.raw(round(bound)).list()).length, 2, "the personal space, linked since, waits for the next round");
  assert.equal((await f.service.list(round(bound), { card_id: "unfiled" })).items.length, 2);
  f.closed.push((space, who) => who.consumer === "assistant" && space === "project-a");
  await assert.rejects(f.raw(round(bound)).list(), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.service.recall(round(bound)), { code: "memory.forbidden" });
  // A round that names spaces it was never allowed, or none at all, reads nothing.
  for (const spaces of [["project-b"], ["*", "project-b"], []]) await assert.rejects(f.raw(round(spaces)).list(), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.raw({ ...reader("project-a"), session_id: "round-1", purpose: "task" }).list(), { code: "MEMORY_SCOPE_DENIED" });
});

// MR-30: a memory being forgotten holds back itself, never the others beside it.
test("one memory whose forgetting is not finished leaves the rest readable", { timeout: 60_000 }, async t => {
  const f = await home(t), stuck = await f.keep("要忘掉的一条", ["project-a"]);
  await f.keep("甲：接口叫 atlas", ["project-a"]); await f.keep("到处：先写结论", ["*"]);
  f.ledger().forgetting.accept({ actor_id: LOCAL_PERSON_ACTOR_ID, operation_id: "stuck", selection_mode: "exact-identities",
    memories: [{ memory_id: stuck.memory_id, version: stuck.version }], candidates: [], source_event_ids: [] });
  assert.deepEqual(await f.reads(reader("project-a"), false), ["到处：先写结论", "甲：接口叫 atlas"].sort());
  assert.equal((await f.service.write(reader("project-a"), { text: "还能接着记", said: "还能接着记" }, { originals: ["还能接着记"] })).outcome, "written");
});

test("where it is used survives editing, switching, going back and exporting; the person chooses it again at import", { timeout: 60_000 }, async t => {
  const f = await home(t), one = await f.keep("周报先写风险", ["project-a", "project-b"]), spaces = ["project-a", "project-b"];
  let now = (await f.service.change(person(), { action: "update", memory_id: one.memory_id, text: "周报先写风险再写进展" })).memory!;
  assert.deepEqual(now.spaces, spaces);
  now = (await f.service.change(person(), { action: "disable", memory_id: one.memory_id })).memory!; assert.deepEqual(now.spaces, spaces);
  now = (await f.service.change(person(), { action: "enable", memory_id: one.memory_id })).memory!; assert.deepEqual(now.spaces, spaces);
  now = (await f.service.change(person(), { action: "spaces", memory_id: one.memory_id, spaces: ["project-a"] })).memory!;
  now = (await f.service.change(person(), { action: "restore", memory_id: one.memory_id, version: one.version })).memory!;
  assert.deepEqual([now.text, now.spaces], ["周报先写风险", ["project-a"]], "going back to earlier words does not bring back earlier places");
  const pack = await f.service.exportPackage(person());
  assert.doesNotMatch(JSON.stringify(pack), /project-a|project-b/, "a package names no project");
  assert.equal((await f.service.importPackage(person(), ["project-b"], pack)).written, 1);
  assert.deepEqual(await f.reads(reader("project-b")), ["周报先写风险"]);
});
