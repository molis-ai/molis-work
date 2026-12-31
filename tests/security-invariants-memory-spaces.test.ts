import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCaller } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryConsumer, MemoryForgetting, MemoryPageResponse, MemorySpaces, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { bindableSpaces, defaultPrefs, switchesOf, type BroughtCategories, type MemoryCaller, type MemoryCardsPort, type MemoryReaderIdentity } from "@molis-ai/molis-work-service-memory";
import { memoryRuntimePolicy } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { memoryServiceHome, originalMemorySources, scriptedMemoryExtraction, STORE } from "./fixtures/memory-service-home.js";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { openTestHome } from "./fixtures/test-home.js";
import { recallEveryCard } from "./fixtures/recall-every-card.js";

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
      const listed = texts((await service.list(caller, { card_id: "unfiled" })).items), recalled = texts((await recallEveryCard(request => service.recall(caller, request))).items);
      const { spaces: bound, directory } = (await service.forRun(caller, {}))!;
      const stored = store ? await f.raw({ ...caller, spaces: bound, purpose: "task" }).list().then(rows => texts(rows), () => []) : listed;
      assert.deepEqual([recalled, stored], [listed, listed], "every way in gives the same memories");
      assert.equal(directory?.unfiled ?? false, listed.length > 0, "and a round is told that there is something only where there is");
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
  const bound = (await f.service.forRun(reader("project-a"), {}))!.spaces;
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
  savePrefs(f.service, person("project-a"), "project", { enabled: false });
  assert.deepEqual([await f.reads(reader("project-a")), await f.reads(reader("project-b"))], [["到处：先写结论"], ["到处：先写结论"]]);
  savePrefs(f.service, person(), "personal", { enabled: false });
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

test("a plugin's AI gets preferences and conventions, and a project's facts and experiences only in that project", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("偏好：短句", ["*"], "preference"); await f.keep("个人背景：住在杭州", ["*"], "fact"); await f.keep("经验：先跑一遍再改", ["*"], "experience");
  await f.keep("甲的背景：客户是学校", ["project-a"], "fact"); await f.keep("甲的经验：导出要分页", ["project-a"], "experience"); await f.keep("个人空间的约定：用中文", [PERSONAL]);
  f.linked.add("project-a");
  assert.deepEqual(await f.reads(reader("project-a", "agent", TABLES), false), ["个人空间的约定：用中文", "偏好：短句", "甲的背景：客户是学校", "甲的经验：导出要分页"].sort(), "not what the person learned elsewhere");
  assert.deepEqual(await f.reads(reader(PERSONAL, "agent", TABLES)), ["个人空间的约定：用中文", "偏好：短句"].sort(), "from the personal space a project's background and experiences are not its own");
  assert.equal((await f.reads(reader("project-a"))).length, 6, "the Assistant gets them all");
});

test("a round's spaces are fixed when it starts: one closed since ends its reads, one opened since is not added", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("到处：先写结论", ["*"]); await f.keep("甲：接口叫 atlas", ["project-a"]); await f.keep("个人：晚上不要提醒", [PERSONAL]);
  const round = (spaces: readonly string[]) => ({ ...reader("project-a"), session_id: "round-1", spaces: [...spaces], purpose: "task" as const });
  const bound = (await f.service.forRun(reader("project-a"), {}))!.spaces;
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

test("a project-scoped person caller cannot read, page, export, import, clear, or undo forgetting for another project", { timeout: 60_000 }, async t => {
  const f = await home(t);
  await f.keep("甲私有约定", ["project-a"]);
  const bOnly = await f.keep("乙私有约定", ["project-b"]);
  const bForgotten = await f.keep("乙待忘约定", ["project-b"]);
  await f.keep("甲乙共享约定", ["project-a", "project-b"]);
  await f.keep("到处约定", ["*"]);
  await f.keep("个人约定", [PERSONAL]);
  const bCandidate = await f.service.propose({ ...reader("project-b"), operation_id: "b-cand" }, { text: "乙待审批建议", kind: "convention", basis: "inferred", why: "提过", from: "work" });
  const bPairOther = await f.keep("乙另一条约定", ["project-b"]);
  f.ledger().savePair(LOCAL_PERSON_ACTOR_ID, {
    pair_id: "pair-b", spaces: ["project-b"], kind: "conflict", why: "冲突",
    a: { memory_id: bOnly.memory_id, text: bOnly.text, source: "manual" }, b: { memory_id: bPairOther.memory_id, text: bPairOther.text, source: "manual" },
    created_at: new Date().toISOString(), state: "pending",
  });
  const forgotten = await f.service.forget({ ...person("project-b"), operation_id: "forget-b" }, [bForgotten.memory_id]);

  const pageA = person("project-a");
  const listB = await f.service.list(pageA, { spaces: ["project-b"] });
  assert.deepEqual([listB.items, listB.counts.total, listB.counts.pending], [[], 0, 0]);
  const listAB = await f.service.list(pageA, { spaces: ["project-a", "project-b"] });
  assert.deepEqual(listAB.items.map(one => one.text).sort(), ["甲乙共享约定", "甲私有约定"]);
  assert.ok(!(await f.service.page(pageA, {})).items.some(one => one.text.startsWith("乙")), "project page omits project-b memories even without spaces filter");
  assert.deepEqual((await f.service.page(pageA, { spaces: ["project-b"] })).items, []);
  assert.deepEqual(await f.service.changes(pageA, { spaces: ["project-b"] }), []);
  assert.deepEqual(await f.service.candidates(pageA, { spaces: ["project-b"] }), []);
  assert.deepEqual(await f.service.pairs(pageA, { spaces: ["project-b"] }), []);
  assert.ok(!(await f.service.exportPackage(pageA)).entries.some(one => one.text.startsWith("乙")));
  assert.deepEqual((await f.service.exportPackage(pageA, ["project-b"])).entries, []);

  const pack = await f.service.exportPackage(person(), ["project-a"]);
  await assert.rejects(f.service.clear({ ...pageA, operation_id: "clr-b" }, ["project-b"]), { code: "memory.scope" });
  await assert.rejects(f.service.clear({ ...pageA, operation_id: "clr-ab" }, ["project-a", "project-b"]), { code: "memory.scope" });
  await assert.rejects(f.service.importPackage({ ...pageA, operation_id: "imp-b" }, ["project-b"], pack), { code: "memory.scope" });
  assert.throws(() => f.service.takeBack(pageA, forgotten.forget_id), { code: "memory.not_found" });

  // Project B's memories, candidates, and forget-soon undo remain untouched.
  assert.deepEqual(f.service.takeBack(person("project-b"), forgotten.forget_id).memory_ids, [bForgotten.memory_id]);
  assert.deepEqual((await f.service.candidates(person("project-b"), { spaces: ["project-b"] })).map(one => one.candidate_id), [bCandidate.candidate_id]);
  assert.ok((await f.service.list(person("project-b"), { spaces: ["project-b"] })).items.some(one => one.memory_id === bOnly.memory_id));
});

test("project HTTP memory routes enforce project boundaries on page, export, import, clear, and forget undo", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), [a, b] = [await f.createProject("项目甲"), await f.createProject("项目乙")];
  const write = (text: string, spaces: MemorySpaces) => f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "convention", spaces }).then(one => one.memory!);
  await write("只在甲", [a.project_id]);
  const bOnly = await write("只在乙", [b.project_id]);
  const bForgetTarget = await write("乙的待忘条", [b.project_id]);
  await write("甲乙共用", [a.project_id, b.project_id]);
  await write("到处都有", ["*"]);
  const postRaw = async (path: string, body: unknown) => {
    const response = await fetch(`${f.origin}${path}`, { method: "POST", headers: {
      origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID(),
    }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  const pageEmpty = await f.web.get<MemoryPageResponse>(`/projects/${a.project_id}/api/memory/page`);
  assert.ok(!pageEmpty.items.some(one => one.text === "只在乙"));
  const pageB = await f.web.get<MemoryPageResponse>(`/projects/${a.project_id}/api/memory/page?input=${encodeURIComponent(JSON.stringify({ spaces: [b.project_id] }))}`);
  assert.deepEqual(pageB.items, []);
  const exported = await f.web.post<{ package: { entries: { text: string }[] } }>(`/projects/${a.project_id}/api/memory/export`, { spaces: [b.project_id] });
  assert.deepEqual(exported.package.entries, []);

  const validPack = (await f.web.post<{ package: unknown }>("/api/memory/export", { spaces: [a.project_id] })).package;
  assert.equal((await postRaw(`/projects/${a.project_id}/api/memory/items`, { text: "跨项目写入", kind: "convention", spaces: [b.project_id] })).status, 403);
  assert.equal((await postRaw(`/projects/${a.project_id}/api/memory/items`, { text: "夹带乙写入", kind: "convention", spaces: [a.project_id, b.project_id] })).status, 403);
  assert.equal((await postRaw(`/projects/${a.project_id}/api/memory/import`, { spaces: [b.project_id], package: validPack, operation_id: randomUUID() })).status, 403);
  assert.equal((await postRaw(`/projects/${a.project_id}/api/memory/clear`, { spaces: [b.project_id], operation_id: randomUUID() })).status, 403);

  const forgotten = await f.web.post<MemoryForgetting>(`/projects/${b.project_id}/api/memory/forget`, { memory_ids: [bForgetTarget.memory_id], operation_id: randomUUID() });
  assert.equal((await postRaw(`/projects/${a.project_id}/api/memory/forget/${encodeURIComponent(forgotten.forget_id)}/undo`, {})).status, 404);
  assert.equal((await postRaw(`/projects/${b.project_id}/api/memory/forget/${encodeURIComponent(forgotten.forget_id)}/undo`, {})).status, 200);

  // Empty-body clear from project A must NOT harvest project B from shared [A, B] memories.
  await f.web.post(`/projects/${a.project_id}/api/memory/clear`, { operation_id: randomUUID() });
  const remaining = (await memoryHostFor(f.host)!.service.list(person())).items;
  assert.deepEqual(remaining.map(one => [one.text, one.spaces]).sort(), [
    ["乙的待忘条", [b.project_id]],
    ["只在乙", [b.project_id]],
    ["甲乙共用", [b.project_id]],
  ].sort());
  assert.ok(remaining.some(one => one.memory_id === bOnly.memory_id));
});

test("P1-14 & P2-6 project-scoped person cannot write or re-scope into another project, nor read another project's forget receipt by operation_id", { timeout: 60_000 }, async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a", "project-b", "project-c", PERSONAL] });
  const service = await f.open();
  const pageA = person("project-a"), pageB = person("project-b");
  const aOnly = (await service.write(pageA, { text: "甲私有约定", spaces: ["project-a"] })).memory!;
  const bOnly = (await service.write(pageB, { text: "乙私有约定", spaces: ["project-b"] })).memory!;
  const shared = (await service.write(person(), { text: "甲乙共享约定", spaces: ["project-a", "project-b"] })).memory!;

  // P1-14 (newMemorySpaces): project-scoped writes allow own project, everywhere, and personal, never another project.
  assert.equal((await service.write(pageA, { text: "到处可用", spaces: ["*"] })).outcome, "written");
  assert.equal((await service.write(pageA, { text: "个人可用", spaces: [PERSONAL] })).outcome, "written");
  await assert.rejects(service.write(pageA, { text: "写进乙", spaces: ["project-b"] }), { code: "memory.scope" });
  await assert.rejects(service.write(pageA, { text: "夹带乙", spaces: ["project-a", "project-b"] }), { code: "memory.scope" });

  // P1-14 (mutations spaces): project-scoped caller cannot add another project, while keeping pre-existing foreign spaces or removing itself still works.
  await assert.rejects(service.change(pageA, { action: "spaces", memory_id: aOnly.memory_id, spaces: ["project-b"] }), { code: "memory.scope" });
  await assert.rejects(service.change(pageA, { action: "spaces", memory_id: aOnly.memory_id, spaces: ["project-a", "project-b"] }), { code: "memory.scope" });
  await assert.rejects(service.change(pageA, { action: "spaces", memory_id: shared.memory_id, spaces: ["project-a", "project-b", "project-c"] }), { code: "memory.scope" });
  const toPersonal = await service.change(pageA, { action: "spaces", memory_id: aOnly.memory_id, spaces: [PERSONAL] });
  assert.deepEqual(toPersonal.memory!.spaces, [PERSONAL]);
  const removedSelf = await service.change(pageA, { action: "spaces", memory_id: shared.memory_id, spaces: ["project-b"] });
  assert.deepEqual(removedSelf.memory!.spaces, ["project-b"]);

  // P2-6 (forget-soon reachedFrom): retrying another project's operation_id must fail closed instead of returning its forget receipt.
  const bReceipt = await service.forget({ ...pageB, operation_id: "shared-forget-op" }, [bOnly.memory_id]);
  await assert.rejects(service.forget({ ...pageA, operation_id: "shared-forget-op" }, [aOnly.memory_id]), { code: "memory.not_found" });
  const bRetry = await service.forget({ ...pageB, operation_id: "shared-forget-op" }, [bOnly.memory_id]);
  assert.deepEqual(bRetry, bReceipt);
});

test("P1-4 crash recovery recordMissed records character_id so assertStands enforces character isolation after interrupted spaces change", { timeout: 60_000 }, async t => {
  let now = Date.parse("2026-12-26T08:00:00Z");
  const f = await memoryServiceHome(t, { projects: ["project-a", PERSONAL], now: () => new Date(now) });
  let service = await f.open();
  const mina = { id: "mina", title: "米娜" }, leo = { id: "leo", title: "里奥" };
  const baseAi: MemoryCaller = { ...reader("project-a"), session_id: "round-char", spaces: ["*", "project-a"] };
  const aiMina: MemoryCaller = { ...baseAi, character: mina }, aiLeo: MemoryCaller = { ...baseAi, character: leo };

  // Start with a general (character_id: null) memory readable by every character in project-a.
  const kept = (await service.write(person(), { text: "上线前先核对发布清单", spaces: ["project-a"], kind: "convention" })).memory!;
  for (const who of [aiMina, aiLeo, baseAi]) service.assertStands(who, [kept.memory_id]);

  // Narrow it to Mina, but interrupt after Prologue commits version 2 and before ledger.saveChange persists.
  const cutNarrow = t.mock.method(f.ledger(), "saveChange", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(
    service.change({ ...person(), operation_id: "narrow-to-mina" }, { action: "spaces", memory_id: kept.memory_id, spaces: ["project-a"], character: mina }),
    /stopped before the line/,
  );
  cutNarrow.mock.restore();

  // Reopen on the next start so recordMissedRevisions backfills the missed version 2 change record.
  now += 1_000;
  await f.close();
  service = await f.open();
  assert.deepEqual(await service.resumeUnfinished(person()), { finished: 0, waiting: 0, failures: [] });

  const narrowed = f.ledger().changesOf(kept.memory_id)[0];
  assert.equal(narrowed?.kind, "spaces");
  assert.equal(narrowed?.character_id, mina.id);
  service.assertStands(aiMina, [kept.memory_id]);
  assert.throws(() => service.assertStands(aiLeo, [kept.memory_id]), { code: "memory.forbidden" });
  assert.throws(() => service.assertStands(baseAi, [kept.memory_id]), { code: "memory.forbidden" });

  // Reverse crash-recovery: widen back to character: null, interrupted before saveChange, then backfilled.
  const cutWiden = t.mock.method(f.ledger(), "saveChange", () => { throw new Error("stopped before the line was written"); });
  await assert.rejects(
    service.change({ ...person(), operation_id: "widen-to-all" }, { action: "spaces", memory_id: kept.memory_id, spaces: ["project-a"], character: null }),
    /stopped before the line/,
  );
  cutWiden.mock.restore();

  now += 1_000;
  await f.close();
  service = await f.open();
  assert.deepEqual(await service.resumeUnfinished(person()), { finished: 0, waiting: 0, failures: [] });

  const widened = f.ledger().changesOf(kept.memory_id)[0];
  assert.equal(widened?.kind, "spaces");
  assert.equal(widened?.character_id, null);
  for (const who of [aiMina, aiLeo, baseAi]) service.assertStands(who, [kept.memory_id]);
});

test("P1-15 plugin experience/fact on everywhere cards stays locked to current project across write, learnFromWork, candidate accept, and runtime promote", { timeout: 60_000 }, async t => {
  const CARD = `${TABLES}/work/everywhere-notes`;
  const brought: BroughtCategories[] = [{
    provider_id: TABLES, name: "表格",
    categories: [{
      category_id: "work", suggests_everywhere: false,
      shown: { name: "工作", keeps: "工作记录", open_when: "干活时" },
      model: { keeps: "Work notes", open_when: "When working" },
      cards: [{
        card_id: "everywhere-notes", suggests_everywhere: true,
        shown: { name: "通用笔记", keeps: "通用规则与经验", open_when: "打开时" },
        model: { keeps: "General notes", open_when: "Always" },
      }],
    }],
  }];
  const cards: MemoryCardsPort = { brought: () => brought, opens: () => "usual", closed: () => false };
  const originals = originalMemorySources(["project-a", "project-b"]), extraction = scriptedMemoryExtraction();
  const f = await memoryServiceHome(t, {
    projects: ["project-a", "project-b", PERSONAL], cards, sources: originals.port, generate: extraction.generate,
    access: { crosses: () => false, projects: () => ["project-a", "project-b"] },
  });
  const service = await f.open();
  await service.changeCards(person(), { action: "edit", id: CARD, everywhere: true });
  const pluginA = reader("project-a", "agent", TABLES), assistantA = reader("project-a", "assistant");

  // 1. Direct write on an everywhere:true card: plugin experience/fact stay in ["project-a"], plugin preference/convention and Assistant experience/fact widen to ["*"].
  const pluginExp = await service.write(pluginA, { text: "插件经验：导出分页", said: "插件经验：导出分页", kind: "experience", card_id: CARD }, { originals: ["插件经验：导出分页"] });
  const pluginFact = await service.write(pluginA, { text: "插件事实：表名叫 orders", said: "插件事实：表名叫 orders", kind: "fact", card_id: CARD }, { originals: ["插件事实：表名叫 orders"] });
  const pluginPref = await service.write(pluginA, { text: "插件偏好：列宽紧凑", said: "插件偏好：列宽紧凑", kind: "preference", card_id: CARD }, { originals: ["插件偏好：列宽紧凑"] });
  const asstExp = await service.write(assistantA, { text: "助理经验：先看日志", said: "助理经验：先看日志", kind: "experience", card_id: CARD }, { originals: ["助理经验：先看日志"] });
  assert.deepEqual(pluginExp.memory!.spaces, ["project-a"], "plugin experience on everywhere card must stay in project-a");
  assert.deepEqual(pluginFact.memory!.spaces, ["project-a"], "plugin fact on everywhere card must stay in project-a");
  assert.deepEqual(pluginPref.memory!.spaces, ["*"], "plugin preference on everywhere card still widens to ['*']");
  assert.deepEqual(asstExp.memory!.spaces, ["*"], "Assistant experience on everywhere card still widens to ['*']");
  // Plugin AI in project-a reads its own experience back, while project-b does not see it.
  const pluginReadA = (await service.list(pluginA, { card_id: CARD })).items.map(i => i.text);
  const readB = (await service.list(reader("project-b", "assistant"), { card_id: CARD })).items.map(i => i.text);
  assert.ok(pluginReadA.includes("插件经验：导出分页") && pluginReadA.includes("插件事实：表名叫 orders"));
  assert.ok(!readB.includes("插件经验：导出分页") && !readB.includes("插件事实：表名叫 orders"));

  // 2. learnFromWork auto-write (offer) on an everywhere:true card keeps plugin experience in ["project-a"].
  const autoQuote = "测试缓存清理以后再跑";
  extraction.set([{ kind: "experience", basis: "explicit", text: autoQuote, quote: autoQuote, card: "通用笔记" }]);
  const autoLearned = await service.learnFromWork(pluginA, { said: [autoQuote], sources: [originals.add("auto-exp", autoQuote)] });
  assert.equal(autoLearned.learned[0]?.outcome, "written");
  const autoMem = (await service.list(person())).items.find(i => i.text === autoQuote)!;
  assert.deepEqual(autoMem.spaces, ["project-a"], "plugin auto-formed experience on everywhere card stays in project-a");

  // 3. Held candidates from plugin callers (custom plugin scene, common-scene plugin, and for_plugin Assistant) on everywhere:true card stay in ["project-a"] on accept, and candidateView strips from_plugin.
  savePrefs(service, person("project-a"), "project", { auto: false });
  const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const candQuote = "联调环境要先起队列";
  extraction.set([{ kind: "experience", basis: "explicit", text: candQuote, quote: candQuote, card: "通用笔记" }]);
  const held = await service.learnFromWork({ ...reader("project-a", "agent", CODING), current_scene: "coding" }, { said: [candQuote], sources: [originals.add("cand-exp", candQuote)] });
  assert.equal(held.learned[0]?.outcome, "candidate");
  const accepted = await service.accept(person(), held.learned[0]!.candidate_id!);
  assert.deepEqual(accepted.memory!.spaces, ["project-a"], "accepting plugin-scene experience on everywhere card must not widen to ['*']");

  const commonQuote = "大表导出前先关自动汇总";
  extraction.set([{ kind: "experience", basis: "explicit", text: commonQuote, quote: commonQuote, card: "通用笔记" }]);
  const heldCommon = await service.learnFromWork(pluginA, { said: [commonQuote], sources: [originals.add("cand-common-exp", commonQuote)] });
  assert.equal(heldCommon.learned[0]?.outcome, "candidate");
  const listedCommon = (await service.candidates(person())).find(c => c.candidate_id === heldCommon.learned[0]!.candidate_id!);
  assert.ok(listedCommon && !("from_plugin" in listedCommon), "candidateView strips internal from_plugin marker");
  const acceptedCommon = await service.accept(person(), heldCommon.learned[0]!.candidate_id!);
  assert.deepEqual(acceptedCommon.memory!.spaces, ["project-a"], "accepting common-scene plugin experience on everywhere card must not widen to ['*']");

  const forPluginFact = await service.propose({ ...assistantA, for_plugin: TABLES, operation_id: "for-plugin-fact" }, { text: "表格插件只读视图叫 v_orders", kind: "fact", basis: "explicit", why: "提过", from: "work", card_id: CARD });
  assert.ok(!("from_plugin" in forPluginFact), "propose candidateView strips internal from_plugin marker");
  const acceptedForPlugin = await service.accept(person(), forPluginFact.candidate_id);
  assert.deepEqual(acceptedForPlugin.memory!.spaces, ["project-a"], "accepting for_plugin Assistant fact on everywhere card must not widen to ['*']");

  // 4. memoryRuntimePolicy enforces pluginReadsKind on operation === "promote" for non-person plugin callers.
  const prefs = { personal: defaultPrefs(), project: defaultPrefs() };
  const policy = memoryRuntimePolicy(() => ({
    skipped: () => [], alive: () => true, forgettingPhase: () => service.forgettingPhase(),
    prefsIn: space => prefs[switchesOf(space).scope],
    cards: () => ({ access: () => "usual", inFull: false }),
    lastKnown: () => ({ spaces: [] }),
    bindableSpaces: (who, automatic) => bindableSpaces(who, { prefsFor: (_a, scope) => prefs[scope], access: { mayUse: () => true, crosses: () => false, projects: () => ["project-a"] }, gives: () => true }, automatic),
    projectExists: async id => id === "project-a", deletingProject: () => undefined,
  }));
  const pluginCaller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "plugin", current_scene: "common", plugin_id: TABLES, purpose: "task", spaces: ["*", "project-a"] };
  const promoteReq = { appId: "io.molis.work", action: "approve", operation: "promote", origin: "app", context: { consumer: "plugin", currentScene: "common", purpose: "task" }, scopes: [STORE] } as never;
  const promoteWith = (kind: string, spaces: string[]) => policy.authorize(pluginCaller, promoteReq, undefined, { meta: { kind, namespace: TABLES, applies_when: { spaces } } } as never);
  assert.equal((await promoteWith("experience", ["*"])).allowed, false, "plugin promote of experience into ['*'] is denied");
  assert.equal((await promoteWith("fact", ["*"])).allowed, false, "plugin promote of fact into ['*'] is denied");
  assert.equal((await promoteWith("experience", ["project-a"])).allowed, true, "plugin promote of experience into own project is allowed");
  assert.equal((await promoteWith("preference", ["*"])).allowed, true, "plugin promote of preference into ['*'] is allowed");

  // P1-C: Assistant acting `for_plugin` (no `plugin_id`) is also constrained by `reachesPlugin` on both `save` and `promote`.
  const forPluginCaller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", for_plugin: TABLES, purpose: "task", spaces: ["*", "project-a"] };
  const asstOp = (operation: "save" | "promote", kind: string, spaces: string[]) => policy.authorize(
    forPluginCaller,
    { appId: "io.molis.work", action: operation === "promote" ? "approve" : "write", operation, origin: "app", context: { consumer: "assistant", currentScene: "assistant", purpose: "task" }, scopes: [STORE] } as never,
    undefined,
    { meta: { kind, applies_when: { spaces } } } as never,
  );
  for (const op of ["save", "promote"] as const) {
    for (const kind of ["fact", "experience"] as const) {
      assert.equal((await asstOp(op, kind, ["*"])).allowed, false, `for_plugin ${op} of ${kind} into ['*'] is denied`);
      assert.equal((await asstOp(op, kind, [PERSONAL])).allowed, false, `for_plugin ${op} of ${kind} into [personal] is denied`);
      assert.equal((await asstOp(op, kind, ["project-a"])).allowed, true, `for_plugin ${op} of ${kind} into own project is allowed`);
    }
    assert.equal((await asstOp(op, "preference", ["*"])).allowed, true, `for_plugin ${op} of preference into ['*'] is allowed`);
  }
});

test("P2-8① namesBy omits naming records for a memory while hidden in the forgetting take-back window", { timeout: 60_000 }, async t => {
  const f = await home(t);
  const pref = await f.keep("标题先写模块名", ["project-a"], "preference");
  f.service.noteName(person("project-a"), { by: "assistant", project_id: "project-a", kind: "work", id: "w-1", name: "登录页周报" }, [pref.memory_id]);
  assert.equal(f.service.namesBy(LOCAL_PERSON_ACTOR_ID, pref.memory_id).length, 1);

  const receipt = await f.service.forget({ ...person("project-a"), operation_id: "forget-name-hide" }, [pref.memory_id]);
  assert.deepEqual(f.service.namesBy(LOCAL_PERSON_ACTOR_ID, pref.memory_id), [], "forgotten memory in take-back window returns no naming records");

  f.service.takeBack(person("project-a"), receipt.forget_id);
  assert.equal(f.service.namesBy(LOCAL_PERSON_ACTOR_ID, pref.memory_id).length, 1, "taking back forgetting restores naming records");
});
