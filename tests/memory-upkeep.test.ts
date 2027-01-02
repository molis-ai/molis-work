import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  MemoryService, memoryObjectKey, memoryUpkeepSlots, parseMemoryTidyPairs, prepareMemoryExtraction,
  projectMemoryExtractionDrafts, purgeProjectMemories, queueMemoryUpkeep, readerOutcome, runMemoryUpkeepTask, saveNightlyMost, tidyPortion,
  type MemoryCaller, type PatternsAsked,
} from "@molis-ai/molis-work-service-memory";
import { isMemoryDisabledReason, MEMORY_PERMISSIONS, memoryActions, type MemoryExportPackage, type MemoryImportResult, type MemoryManagementItem, type MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import { openAccess, memoryServiceHome, observeMemoryBackend, scriptedMemoryExtraction, originalMemorySources } from "./fixtures/memory-service-home.js";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, SUBJECT_REFERENCE_TYPE, SUBJECT_CONTEXT_TYPE, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryExtractionRequest, AgentScheduledTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { objectTitles, runUpkeep } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { person as runtimePerson, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { operationStep } from "./fixtures/memory-operation-steps.js";
import { noteUse } from "./fixtures/memory-uses.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

async function memoryHome(t: Parameters<typeof memoryServiceHome>[0], clock: { now: Date }, cards?: Parameters<typeof memoryServiceHome>[1]["cards"]) {
  const extraction = scriptedMemoryExtraction();
  const originals = originalMemorySources(["project-a"], () => clock.now.getTime());
  const env = await memoryServiceHome(t, { projects: ["project-a"], now: () => clock.now, sources: originals.port, generate: extraction.generate, ...(cards ? { cards } : {}) });
  return { ...env, async automatic(memory: MemoryService, operation: string, place: "personal" | "project", text: string, kind: "preference" | "convention" | "experience", instead?: { memory_id: string; text: string }) {
    savePrefs(memory, person(), place, "assisted");
    const project = place === "project" ? "project-a" : null;
    const sources = [originals.add(`${operation}:input-1`, text), originals.add(`${operation}:input-2`, text), originals.add(`${operation}:trigger`, "以后按这些要求执行")];
    extraction.set([{ text, kind, basis: "explicit", quote: text, ...(instead ? { supersedes: instead.memory_id, replaces_text: instead.text } : {}) }]);
    const learned = await memory.learnFromWork({ ...assistant(operation), project_id: project, operation_id: operation }, {
      said: sources.map(source => source.text), sources,
    });
    assert.equal(learned.formation.outcome, "completed");
    assert.equal(learned.recording_error, undefined);
    const [result] = learned.learned;
    assert.equal(result!.outcome, instead ? "replaced" : "written", "upkeep starts with a real source-bound SDK promotion");
    return (await memory.list(person(project))).items.find(item => item.memory_id === result!.memory_id)!;
  } };
}

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const person = (project: string | null = "project-a"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui", person: true });
const assistant = (work = "work-1"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", work: { work_id: work, title: work } });
/** The Assistant's way of keeping something: the Host hands the gate the messages the person typed (the third argument), and `said` points at one of them. These tests state that message in `said`. */
const keep = (memory: MemoryService, caller: MemoryCaller, request: MemoryWriteRequest) => memory.write(caller, request, { originals: request.said ? [request.said] : [] });

test("SLIM-20-L1q upkeep considers all scoped memories and preserves the full model conflict reasons", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock), memory = await env.open();
  const expected = new Map<string, string>();
  for (let index = 0; index < 61; index++) {
    const text = `reference ${index}: ${String.fromCodePoint(0x4e00 + index).repeat(205)}`;
    const { memory: saved } = await memory.write(person(), { spaces: ["*"], text });
    expected.set(saved!.memory_id, text);
  }
  const recalled = await memory.recall(assistant(), { card_id: "unfiled" });
  assert.deepEqual(new Map(recalled.items.map(item => [item.memory_id, item.text])), expected);
  const ids = [...expected.keys()];
  const why = "范围不同".repeat(75);
  const found = ids.slice(1, 22).map((b, index) => ({ a: ids[0]!, b, why: `${why}${index}` }));
  await memory.upkeep(person(), { tidy: async entries => {
    assert.deepEqual(new Map(entries.map(entry => [entry.memory_id, entry.text])), expected);
    return { duplicates: [], conflicts: found };
  } });
  const persisted = (await memory.pairs(person(), { spaces: ["*"] })).filter(pair => pair.kind === "conflict");
  assert.deepEqual(persisted.map(pair => pair.why).sort(), found.map(pair => pair.why).sort());
});

test("clearing a scope previews first; anything written after the preview makes the confirmation fail and nothing goes", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  for (const text of ["一", "二", "三"]) await memory.write(person(), { spaces: ["*"], text: `偏好${text}` });
  await memory.write(person(), { text: "项目约定" });
  assert.equal((await memory.list(person(), { spaces: ["*"] })).items.length, 3);
  await memory.write(person(), { spaces: ["*"], text: "预览之后又记的一条" });
  assert.equal((await memory.list(person(), { spaces: ["*"] })).items.length, 4, "nothing was removed");
  const expectedIds = (await memory.list(person(), { spaces: ["*"] })).items.map(item => item.memory_id).sort();
  const cleared = await memory.clear(person(), ["*", "personal"]);
  assert.deepEqual({ ...cleared, items: [...cleared.items].sort((a, b) => a.memory_id.localeCompare(b.memory_id)) }, {
    removed: 4, complete: true, items: expectedIds.map(memory_id => ({ memory_id, outcome: "completed" })),
  });
  assert.equal((await memory.list(person(), { spaces: ["*"] })).items.length, 0);
  assert.equal((await memory.list(person(), { spaces: ["project-a"] })).items.length, 1, "the project's memories stay");
  assert.equal((await memory.changes(person(), { spaces: ["*"] }))[0]!.kind, "cleared");
  await assert.rejects(memory.clear(assistant(), ["*", "personal"]), { code: "memory.forbidden", text_key: "workbench.memory.error.person-only" });
});

test("export has a version and no secrets or absolute paths; importing twice adds nothing; a damaged package writes nothing", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  await memory.write(person(), { spaces: ["personal"], text: "周报用要点列表", kind: "preference", applies: { task: "写周报时" } });
  await memory.write(person(), { spaces: ["personal"], text: "代码都在 /Users/someone/code/goalboard 下面" });
  // The task a memory applies to is free text too.
  await memory.write(person(), { spaces: ["personal"], text: "提交前先跑检查", kind: "convention", applies: { task: "改 /Users/someone/code/goalboard 里的代码时" } });
  const pack = await memory.exportPackage(person(), ["personal"]);
  assert.equal(pack.format, "molis.memory");
  assert.equal(pack.version, 1);
  const text = JSON.stringify(pack);
  assert.doesNotMatch(text, /\/Users\/someone/, "no absolute path");
  assert.ok(pack.redactions.some(item => item.kind === "absolute-path" && item.count >= 1), "says what was taken out");
  assert.equal(pack.entries.find(item => item.text === "周报用要点列表")?.applies.task, "写周报时");
  assert.equal(pack.entries.find(item => item.text === "提交前先跑检查")?.applies.task, "改 [path] 里的代码时");
  assert.ok(pack.redactions.some(item => item.kind === "absolute-path" && item.count >= 2), "the path in the task is counted too");

  // When the runtime cannot screen the text, or screening fails, nothing is exported: never the text as it was.
  const unscreened = (backend: ReturnType<typeof env.raw>) => new MemoryService({ access: openAccess, backend, ledger: env.ledger(), timeZone: "Asia/Shanghai", now: () => clock.now });
  const noScreen = observeMemoryBackend(env.raw(), bound => { const { screen: _screen, ...rest } = bound; return rest; });
  const failedScreen = observeMemoryBackend(env.raw(), bound => ({ ...bound, screen: async () => { throw new Error("screen is down"); } }));
  for (const backend of [noScreen, failedScreen]) {
    await assert.rejects(unscreened(backend).exportPackage(person(), ["personal"]), (error: { code?: string; text_key?: string; message?: string }) => {
      assert.equal(error.code, "memory.unavailable");
      assert.equal(error.text_key, "workbench.memory.error.export-screening");
      assert.doesNotMatch(String(error.message), /\/Users\/someone/);
      return true;
    });
  }

  // Into another scope: the first time writes, the second skips everything.
  assert.deepEqual(await memory.importPackage(person(), ["project-a"], pack), { written: 3, skipped: 0, refused: 0 });
  assert.deepEqual(await memory.importPackage(person(), ["project-a"], pack), { written: 0, skipped: 3, refused: 0 });
  const imported = (await memory.list(person(), { spaces: ["project-a"] })).items;
  assert.ok(imported.every(item => /Imported/.test(item.origin)));
  assert.deepEqual(imported.map(item => [item.text, item.source]).sort(), pack.entries.map(item => [item.text, item.source === "auto" ? "auto" : "imported"]).sort(), "what an AI noted is still the AI's (MR-29)");
  // A damaged or unknown package: refused whole, nothing written.
  const before = (await memory.list(person(), { spaces: ["project-a"] })).items.length;
  await assert.rejects(memory.importPackage(person(), ["project-a"], { ...pack, version: 2 }), { code: "memory.invalid", text_key: "workbench.memory.error.import-version", text_args: { version: "2" } });
  await assert.rejects(memory.importPackage(person(), ["project-a"], { ...pack, version: 3 }), { code: "memory.invalid", text_key: "workbench.memory.error.import-version", text_args: { version: "3" } });
  await assert.rejects(memory.importPackage(person(), ["project-a"], { ...pack, entries: [...pack.entries.map(item => ({ ...item, text: `${item.text}（新）` })), { text: "", kind: "preference" }] }), { code: "memory.invalid", text_key: "workbench.memory.error.import-text", text_args: { position: 4 } });
  assert.equal((await memory.list(person(), { spaces: ["project-a"] })).items.length, before);
  // A package carrying a secret: that entry is refused, the rest still go in.
  const withSecret = { ...pack, entries: [{ text: "API key 是 sk-proj-abcdefghijklmnopqrstu12345", kind: "fact" as const, source: "manual" as const, basis: "explicit" as const, applies: {}, origin: "x", expires_at: null, classification: pack.entries[0]!.classification }] };
  assert.deepEqual(await memory.importPackage(person(), ["project-a"], withSecret), { written: 0, skipped: 0, refused: 1 });
  // The key can sit in any text the entry stores, its origin too: still that one entry refused, the others written.
  const keyInOrigin = { ...pack, entries: [{ ...withSecret.entries[0]!, text: "部署前先看监控", origin: `pasted ${["sk", "proj", "abcdefghijklmnopqrstu12345"].join("-")}` },
    { ...withSecret.entries[0]!, text: "发版前先冻结配置", origin: "x" }] };
  assert.deepEqual(await memory.importPackage(person(), ["project-a"], keyInOrigin), { written: 1, skipped: 0, refused: 1 });

  // MEM-11: disabled state with its closed reason and generic applies.objects round-trip on export/import; legacy goal_ids is rejected whole.
  const withObject = (await memory.write(person(), {
    spaces: ["personal"],
    text: "文档评审先看结构",
    kind: "convention",
    applies: { objects: [{ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "doc", id: "doc-42" }] },
  })).memory!;
  await memory.change(person(), { action: "disable", memory_id: withObject.memory_id, expected_version: withObject.version });
  const exportedWithState = await memory.exportPackage(person(), ["personal"]);
  const exportedDisabled = exportedWithState.entries.find(item => item.text === "文档评审先看结构")!;
  assert.deepEqual(exportedDisabled.applies.objects, [{ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "doc", id: "doc-42" }]);
  assert.equal(exportedDisabled.state?.disabled?.reason, "person");
  await assert.rejects(
    memory.importPackage(person(), ["project-a"],  {
      ...exportedWithState,
      entries: [{ ...exportedDisabled, text: "旧字段不兼容", applies: { goal_ids: ["g1"] } }],
    }),
    { code: "memory.invalid", text_key: "workbench.memory.error.import-applies", text_args: { position: 1 } },
  );
  await assert.rejects(
    memory.importPackage(person(), ["project-a"],  {
      ...exportedWithState,
      entries: [{ ...exportedDisabled, text: "已退役实体键拒绝", applies: { custom_entity_ids: ["x"] } as never }],
    }),
    { code: "memory.invalid", text_key: "workbench.memory.error.import-applies", text_args: { position: 1 } },
  );
  await assert.rejects(
    memory.importPackage(person(), ["project-a"],  {
      ...exportedWithState,
      entries: [{ ...exportedDisabled, state: { disabled: { reason: "你停用了" as never, at: "2026-09-30T08:00:00.000Z" } } }],
    }),
    { code: "memory.invalid", text_key: "workbench.memory.error.import-disable-reason", text_args: { position: 1 } },
    "#188: a stop reason outside the closed set refuses the whole package",
  );
  await assert.rejects(
    memory.importPackage(person(), ["project-a"],  {
      ...exportedWithState,
      entries: [{
        ...exportedDisabled,
        state: { paused: { reason: "basis-gone", at: "2026-09-30T08:00:00.000Z" } } as never,
      }],
    }),
    { code: "memory.invalid", text_key: "workbench.memory.error.import-state", text_args: { position: 1 } },
    "#188: there is no paused state any more",
  );
  await assert.rejects(
    memory.importPackage(person(), ["project-a"],  {
      ...exportedWithState,
      entries: [{ ...exportedDisabled, state: { disabled: { reason: "person", at: "2026-09-30T08:00:00.000Z", extra: true } as never } }],
    }),
    { code: "memory.invalid", text_key: "workbench.memory.error.import-state", text_args: { position: 1 } },
  );
  assert.deepEqual(
    await memory.importPackage({ ...person(), operation_id: "import-disabled-op" }, ["project-a"], { ...exportedWithState, entries: [exportedDisabled] }),
    { written: 1, skipped: 0, refused: 0 },
  );
  const importedDisabled = (await memory.list(person(), { spaces: ["project-a"] })).items.find(item => item.text === "文档评审先看结构")!;
  assert.deepEqual([importedDisabled.state, importedDisabled.state_reason], ["disabled", "person"]);
  assert.deepEqual(importedDisabled.applies.objects, [{ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "doc", id: "doc-42" }]);
  const disableOpMarker = operationStep(env.ledger(), LOCAL_PERSON_ACTOR_ID, `import-disabled-op:import:0:disabled:${importedDisabled.memory_id}`);
  assert.partialDeepStrictEqual(disableOpMarker?.body, { phase: "committed", kind: "disabled" });
  assert.throws(
    () => memory.assertStands({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", spaces: ["project-a"] }, [importedDisabled.memory_id]),
    { code: "memory.forbidden" },
    "assertStands refuses an imported disabled memory",
  );
});

test("upkeep switches off expired memories and leaves those nobody looked at for long, merges automatic duplicates, hands the person's own to them, and every step is undoable", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  // The real SDK timestamps entries with Date too; keep both clocks on the same deterministic timeline.
  t.mock.timers.enable({ apis: ["Date"], now: clock.now.getTime() });
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const expiring = (await memory.write(person(), { spaces: ["*"], text: "九月底前周报发给王总", expires_at: "2026-10-01T00:00:00.000Z" })).memory!;
  const auto1 = await env.automatic(memory, "work-1", "project", "周报把风险放在最前面", "convention");
  const offer = (text: string) => memory.offer(assistant("work-2"), { text, kind: "convention", basis: "repeated", why: "两次", from: "extraction" });
  assert.equal((await offer(auto1.text)).outcome, "duplicate", "the gate already refuses an exact repeat");
  assert.equal((await offer("周报把风险放在最前面。")).outcome, "candidate", "a punctuation change is not an exact repeat");
  const auto3 = await env.automatic(memory, "work-3", "project", "周报要把风险放到最前面", "convention");
  const said1 = (await keep(memory, assistant(), { text: "回答用要点列表", said: "回答用要点列表" })).memory!;
  const said2 = (await memory.write(person(), { text: "回答要用要点列表" })).memory!;
  const oldAuto = await env.automatic(memory, "work-4", "personal", "邮件落款写全名", "preference");

  // Advance the shared Service/Node clock 91 days beyond the stored creation times: not being looked at switches nothing off.
  const written = (await memory.list(person())).items;
  assert.ok(written.some(item => item.memory_id === oldAuto.memory_id) && written.some(item => item.memory_id === auto1.memory_id));
  clock.now = new Date(Math.max(...written.map(item => { assert.ok(item.created_at, "new writes have a known creation time"); return Date.parse(item.created_at); })) + 91 * 86_400_000);
  t.mock.timers.setTime(clock.now.getTime());
  // Only the pairs the model identifies reach the duplicate handler.
  const maintenance = { ...person(null), operation_id: "581868a5-78c4-4c1a-883f-67734cba5c23" };
  const report = await memory.upkeep(maintenance, { tidy: async entries => ({ duplicates: ([[auto1.memory_id, auto3.memory_id], [said1.memory_id, said2.memory_id]] as Array<[string, string]>)
    .filter(([a, b]) => entries.some(item => item.memory_id === a) && entries.some(item => item.memory_id === b)), conflicts: [] }) });
  assert.equal(report.expired, 1);
  assert.equal(report.merged, 1);
  const personal = (await memory.list(person())).items;
  assert.equal(personal.find(item => item.memory_id === expiring.memory_id)!.state, "disabled");
  // The reason is one of the closed keys the settings page translates (an unknown one would show no reason at all).
  assert.equal(personal.find(item => item.memory_id === expiring.memory_id)!.state_reason, "expired");
  assert.equal(personal.find(item => item.memory_id === oldAuto.memory_id)!.state, "active");
  for (const item of (await memory.list(person())).items.filter(item => item.state === "disabled")) assert.ok(isMemoryDisabledReason(item.state_reason), JSON.stringify(item.state_reason));
  assert.ok(!personal.some(item => item.memory_id === auto3.memory_id), "the newer automatic duplicate was merged into the older one");
  assert.ok(personal.some(item => item.memory_id === auto1.memory_id));
  const survivor = personal.find(item => item.memory_id === auto1.memory_id)!;
  assert.equal(survivor.state, "active");
  // A promotion settles the candidate record itself into the memory (one table), so the survivor starts above version 1.
  assert.equal(survivor.version, auto1.version + 1, "one merge update");
  assert.deepEqual(survivor.evidence, [...auto1.evidence, ...auto3.evidence], "the merge keeps what both rested on");
  const beforeRetry = (await memory.changes(person(), { limit: 50 }));
  await env.close();
  memory = await env.open();
  const retry = await memory.upkeep(maintenance, {});
  assert.deepEqual([retry.expired, retry.merged], [0, 0]);
  assert.deepEqual((await memory.list(person())).items.find(item => item.memory_id === auto1.memory_id), survivor);
  assert.deepEqual((await memory.changes(person(), { limit: 50 })), beforeRetry, "the same operation after restart does not add changes");
  // The person's own words are never merged: the pair goes to them.
  const pairs = await memory.pairs(person());
  assert.deepEqual(pairs.map(pair => [pair.kind, [pair.a.memory_id, pair.b.memory_id].sort().join()]), [["duplicate", [said1.memory_id, said2.memory_id].sort().join()]]);
  await memory.resolvePair(person(), pairs[0]!.pair_id, "a");
  assert.equal((await memory.list(person())).items.find(item => item.memory_id === pairs[0]!.b.memory_id)!.state, "disabled");
  assert.equal((await memory.pairs(person())).length, 0);

  // Undo cannot silently renew an expired value; merge undo still restores its original value.
  const changes = (await memory.changes(person(), { limit: 50 }));
  await assert.rejects(memory.undo(person(), changes.find(change => change.memory_id === expiring.memory_id && change.kind === "auto_disabled")!.change_id), { code: "memory.invalid", text_key: "workbench.memory.error.undo-expired" });
  const back = (await memory.list(person())).items.find(item => item.memory_id === expiring.memory_id)!;
  assert.deepEqual([back.state, back.expires_at], ["disabled", "2026-10-01T00:00:00.000Z"]);
  await memory.undo(person(), changes.find(change => change.kind === "merged")!.change_id);
  assert.ok((await memory.list(person())).items.some(item => item.text === "周报要把风险放到最前面"), "merge undone");
  // Nothing was ever deleted by upkeep: a second pass with nothing new does nothing more.
  const quiet = await memory.upkeep(person(null), {});
  assert.deepEqual([quiet.expired, quiet.merged], [0, 0]);
});

test("upkeep retains short child operations for a long parent when a merge is retried after restart", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "merge-keep", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "merge-drop", "project", "发布之前先跑全量回归", "convention");
  clock.now = new Date(Math.max(Date.parse(keep.created_at!), Date.parse(drop.created_at!)) + 91 * 86_400_000);
  const maintenance = { ...person(), operation_id: "m".repeat(200) };
  const calls: Array<{ kind: string; operation_id: string; expected_version: number }> = [];
  let failTwin = true;
  const controlled = () => new MemoryService({ access: openAccess, ledger: env.ledger(), timeZone: "Asia/Shanghai", now: () => clock.now,
    backend: observeMemoryBackend(env.raw(), bound => ({ ...bound,
      update: async input => { calls.push({ kind: "update", operation_id: input.operation_id, expected_version: input.expected_version }); return bound.update(input); },
      disable: async input => {
        calls.push({ kind: input.memory_id === drop.memory_id ? "merge-away" : "disable", operation_id: input.operation_id, expected_version: input.expected_version });
        if (failTwin && input.memory_id === drop.memory_id) { failTwin = false; throw new Error("isolated switch-off unavailable"); }
        return bound.disable(input);
      },
    })),
  });
  const options = { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id] as [string, string]], conflicts: [] }) };
  memory = controlled();
  await assert.rejects(memory.upkeep(maintenance, options), /isolated switch-off unavailable/);
  const afterMerge = (await memory.list(person())).items.find(item => item.memory_id === keep.memory_id)!;
  assert.equal(afterMerge.version, keep.version + 1, "the real SDK committed the merge before the duplicate was switched off");
  assert.deepEqual(afterMerge.evidence, [...keep.evidence, ...drop.evidence]);
  assert.ok((await memory.list(person())).items.some(item => item.memory_id === drop.memory_id));
  const linked = env.ledger().sources(LOCAL_PERSON_ACTOR_ID, keep.memory_id);
  assert.deepEqual(linked, ["merge-keep:input-1", "merge-keep:input-2", "merge-drop:input-1", "merge-drop:input-2"].map(event_id => ({ event_id, version: "1" })));

  await env.close();
  await env.open();
  memory = controlled();
  const report = await memory.upkeep(maintenance, options);
  assert.equal(report.merged, 1);
  const survivor = (await memory.list(person())).items.find(item => item.memory_id === keep.memory_id)!;
  assert.deepEqual([survivor.state, survivor.version], ["active", keep.version + 1]);
  assert.deepEqual(survivor.evidence, afterMerge.evidence, "replaying a committed merge does not append its provenance twice");
  assert.deepEqual(env.ledger().forgetting.read().decisions, [], "a maintenance merge is not a person's irreversible forgetting decision");
  assert.equal(memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, 
    ["merge-keep:input-1", "merge-keep:input-2", "merge-drop:input-1", "merge-drop:input-2"].map(event_id => ({ event_id, version: "later" }))), true,
    "the merged survivor retains both originals without a source suppression barrier");
  assert.ok(!(await memory.list(person())).items.some(item => item.memory_id === drop.memory_id));
  assert.deepEqual(calls.filter(call => call.kind === "update").map(call => [call.operation_id, call.expected_version]),
    Array.from({ length: 2 }, () => [calls[0]!.operation_id, keep.version]), "the retry retains the original CAS, not a new write");
  assert.equal(new Set(calls.filter(call => call.kind === "merge-away").map(call => call.operation_id)).size, 1, "and so does switching the duplicate off");
  assert.ok(calls.every(call => call.operation_id.length <= 200), "the parent and full target identity remain in the ledger, not the SDK operation ID");
  const changes = (await memory.changes(person(), { limit: 50 }));
  assert.equal(changes.filter(change => change.kind === "merged").length, 1);
  const completedCalls = calls.length;
  await env.close();
  await env.open();
  memory = controlled();
  const retry = await memory.upkeep(maintenance, options);
  assert.equal(retry.merged, 0);
  assert.equal(calls.length, completedCalls, "completed steps are not dispatched again");
  assert.deepEqual((await memory.changes(person(), { limit: 50 })), changes);
  assert.deepEqual(env.ledger().sources(LOCAL_PERSON_ACTOR_ID, keep.memory_id), linked);
});

test("tidying switched off while the model is asked merges nothing and asks nothing; off, the model is not asked at all, and what needs no model goes on", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open();
  const a = await env.automatic(memory, "merge-a", "project", "发布前先跑全量回归", "convention");
  const b = await env.automatic(memory, "merge-b", "project", "Run the regression suite before shipping", "convention");
  let asked = 0;
  const options = (during = () => {}) => ({ tidy: async () => { asked += 1; during(); return { duplicates: [[a.memory_id, b.memory_id]] as [string, string][], conflicts: [] }; }, patterns: async () => { asked += 1; return null; } });
  const there = async () => (await memory.list(person(), { spaces: ["project-a"] })).items.filter(item => item.state === "active").map(item => item.memory_id);
  assert.equal((await memory.upkeep(person(), options(() => savePrefs(memory, person(), "project", { auto_merge: false })))).merged, 0);
  assert.deepEqual([asked, await memory.pairs(person(), { spaces: ["project-a"] }), new Set(await there())], [1, [], new Set([a.memory_id, b.memory_id])]);
  await memory.change(person(), { memory_id: b.memory_id, action: "update", expires_at: new Date(clock.now.getTime() + 60_000).toISOString() });
  clock.now = new Date(clock.now.getTime() + 120_000);
  assert.deepEqual([(await memory.upkeep(person(), options())).expired, asked], [1, 1], "it still ends what is past its day");
  assert.deepEqual(await there(), [a.memory_id]);
});

test("a lesson the AI noted is switched off when a later one says otherwise, with its way back; put back, or not the AI's alone, the person is asked", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open();
  const early = await env.automatic(memory, "early", "project", "导出失败时重启就好", "experience");
  clock.now = new Date(clock.now.getTime() + 60_000);
  const late = await env.automatic(memory, "late", "project", "导出失败重启没有用，要清缓存", "experience");
  const options = { tidy: async () => ({ duplicates: [], conflicts: [{ a: late.memory_id, b: early.memory_id, why: "一个说重启有用，一个说没用" }] }) };
  assert.equal((await memory.upkeep(person(), options)).overturned, 1);
  const state = async () => (await memory.list(person())).items.find(item => item.memory_id === early.memory_id)!;
  assert.deepEqual([(await state()).state, (await state()).state_reason, await memory.pairs(person())], ["disabled", "overturned", []]);
  const [change] = await memory.changes(person(), { limit: 1 });
  // The log names the later one and repeats none of its words: they go when it is forgotten.
  assert.ok(change!.undoable && change!.overturned_by === late.memory_id && !JSON.stringify(change).includes("要清缓存"));
  await memory.undo({ ...person(), operation_id: "back" }, change!.change_id);
  assert.equal((await state()).state, "active");
  assert.equal((await memory.upkeep(person(), options)).overturned, 0);
  assert.deepEqual([(await state()).state, (await memory.pairs(person())).map(pair => pair.kind)], ["active", ["conflict"]]);
});

test("of two lessons the one worded later stands, and one the person switched on again is asked about", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open(), pass = () => { clock.now = new Date(clock.now.getTime() + 60_000); };
  const first = await env.automatic(memory, "first", "project", "导出失败时重启就好", "experience");
  pass();
  const second = await env.automatic(memory, "second", "project", "导出失败重启没有用，要清缓存", "experience");
  pass();
  // Corrected in a later round, the first one is the newer word.
  const corrected = await env.automatic(memory, "corrected", "project", "清缓存也没用，重启两次才好", "experience", first);
  assert.equal(corrected.memory_id, first.memory_id);
  const options = { tidy: async () => ({ duplicates: [], conflicts: [{ a: first.memory_id, b: second.memory_id, why: "两种说法" }] }) };
  const states = async () => { const all = (await memory.list(person())).items; return [first, second].map(({ memory_id }) => all.find(one => one.memory_id === memory_id)!.state); };
  assert.equal((await memory.upkeep(person(), options)).overturned, 1);
  assert.deepEqual(await states(), ["active", "disabled"]);
  pass();
  await memory.change({ ...person(), operation_id: "on" }, { action: "enable", memory_id: second.memory_id });
  assert.equal((await memory.upkeep(person(), options)).overturned, 0);
  assert.deepEqual([await states(), (await memory.pairs(person())).length], [["active", "active"], 1]);
});

test("116-4: a duplicate merged into what a pattern rests on is told by the pattern still: undone and forgotten, it takes the pattern along", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open(), change = (operation_id: string, request: Parameters<typeof memory.changeCards>[1]) => memory.changeCards({ ...person(), operation_id }, request);
  const category_id = (await change("cat", { action: "add-category", name: "写作", keeps: "怎么写东西", open_when: "要写东西时" })).id!, card = (await change("card", { action: "add-card", category_id, name: "通知", keeps: "通知怎么写", open_when: "写通知时" })).id!;
  const first = await env.automatic(memory, "first", "project", "通知先写时间", "convention");
  clock.now = new Date(clock.now.getTime() + 60_000);
  const twin = await env.automatic(memory, "twin", "project", "通知要先写时间", "convention"), more = [await env.automatic(memory, "more", "project", "通知第一行说完事情", "convention"), await env.automatic(memory, "most", "project", "通知先写要做什么", "convention")];
  await change("file", { action: "file", id: card, memory_ids: [twin, ...more].map(one => one.memory_id) });
  const night = (operation_id: string, options: Parameters<typeof memory.upkeep>[1]) => memory.upkeep({ ...person(), operation_id }, options);
  assert.equal((await night("n1", { patterns: async data => ({ file: [], new_cards: [], patterns: data.memories.some(one => one.card) ? [{ kind: "convention", text: "通知先写对方要知道的，再写来由。", rests_on: data.memories.map(one => one.id) }] : [] }) })).patterns, 1);
  const pattern = async () => (await memory.list(person())).items.find(one => one.pattern)!;
  clock.now = new Date(clock.now.getTime() + 60_000);
  assert.equal((await night("n2", { tidy: async () => ({ duplicates: [[first.memory_id, twin.memory_id]], conflicts: [] }) })).merged, 1);
  assert.deepEqual([(await pattern()).state, (await pattern()).pattern!.rests_on.includes(first.memory_id), (await pattern()).pattern!.rests_on.includes(twin.memory_id)], ["active", true, false]);
  const merge = (await memory.changes(person(), { limit: 5 })).find(one => one.kind === "merged")!;
  await memory.undo({ ...person(), operation_id: "apart" }, merge.change_id);
  const { memory_id } = await pattern();
  assert.deepEqual(new Set((await memory.forget({ ...person(), operation_id: "forget" }, [twin.memory_id])).memory_ids), new Set([twin.memory_id, memory_id]));
});

test("at night a memory leaves the card it is on only when the AI noted it, the person never placed it and the card is closed to nobody, and goes back when they say so", async t => {
  const shut = new Set<string>(), clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock, { brought: () => [], opens: () => "usual", closed: card => shut.has(card.card_id) }), memory = await env.open(), change = (operation_id: string, request: Parameters<typeof memory.changeCards>[1]) => memory.changeCards({ ...person(), operation_id }, request);
  const category_id = (await change("cat", { action: "add-category", name: "写作", keeps: "怎么写东西", open_when: "要写东西时" })).id!, card = async (name: string) => (await change(name, { action: "add-card", category_id, name, keeps: name, open_when: name })).id!;
  const notices = await card("通知"), pictures = await card("图片"), at = clock.now.toISOString();
  const noted = await env.automatic(memory, "noted", "project", "图片放进附件里", "convention"), placed = await env.automatic(memory, "placed", "project", "图片名写日期", "convention");
  const { memory: mine } = await memory.write(person(), { text: "图片一律压缩" });
  for (const id of [noted.memory_id, mine!.memory_id]) env.ledger().file(LOCAL_PERSON_ACTOR_ID, notices, id, at);
  await change("place", { action: "file", id: notices, memory_ids: [placed.memory_id] });
  const cards = async () => { const all = (await memory.list(person())).items; return [noted, placed, mine!].map(({ memory_id }) => all.find(one => one.memory_id === memory_id)!.cards); };
  let asked = 0;
  const options = { patterns: async (data: PatternsAsked) => { asked += 1; return { patterns: [], new_cards: [], file: data.memories.map(one => ({ memory: one.id, card: data.cards.find(place => place.name === "图片")!.id })) }; } };
  shut.add(notices);
  assert.deepEqual([(await memory.upkeep(person(), options)).filed, asked], [0, 1], "elsewhere it would be read by whom this card is closed to");
  shut.clear(); asked = 0;
  await memory.write(person(), { text: "图片一律横版" }).then(({ memory: one }) => env.ledger().file(LOCAL_PERSON_ACTOR_ID, notices, one!.memory_id, at));
  assert.equal((await memory.upkeep(person(), options)).filed, 1);
  assert.deepEqual(await cards(), [[pictures], [notices], [notices]]);
  await memory.upkeep(person(), options);
  assert.equal(asked, 1, "what the night moved itself is nothing new");
  const [line] = await memory.changes(person(), { limit: 1 });
  assert.deepEqual(line!.filed, { card_id: pictures, count: 1 });
  await memory.undo({ ...person(), operation_id: "back" }, line!.change_id);
  assert.deepEqual(await cards(), [[notices], [notices], [notices]]);
  await memory.write(person(), { text: "图片右下角写来源" }).then(({ memory: one }) => env.ledger().file(LOCAL_PERSON_ACTOR_ID, notices, one!.memory_id, at));
  await memory.upkeep(person(), options);
  assert.deepEqual([asked, await cards()], [2, [[notices], [notices], [notices]]], "it is not moved again");
});

test("116-5: what the person closed to the Assistant, by its card or altogether, is in no question of the night", async t => {
  const shut = new Set<string>(), clock = { now: new Date("2026-09-30T08:00:00Z") }, off = { assistant: false };
  const env = await memoryServiceHome(t, { projects: ["project-a"], now: () => clock.now, access: { ...openAccess, mayUse: (space, reader) => !(off.assistant && reader.consumer === "assistant") && openAccess.mayUse(space, reader) },
    cards: { brought: () => [], opens: (card, reader) => shut.has(card.card_id) && reader.consumer === "assistant" ? "none" : "usual", closed: card => shut.has(card.card_id) } }), memory = await env.open();
  const category_id = (await memory.changeCards({ ...person(), operation_id: "cat" }, { action: "add-category", name: "生活", keeps: "生活", open_when: "说到生活时" })).id!;
  const card = async (name: string) => (await memory.changeCards({ ...person(), operation_id: name }, { action: "add-card", category_id, name, keeps: name, open_when: name })).id!, health = await card("健康"), food = await card("吃饭");
  for (const [at, [text, card_id]] of ([["血压偏高，在吃药", health], ["每周三去复诊", health], ["点菜少放盐", food], ["早饭喝豆浆", food]] as const).entries()) await memory.write({ ...person(), operation_id: `keep-${at}` }, { text, card_id });
  const night = async () => { const sent: string[] = []; clock.now = new Date(clock.now.getTime() + 86_400_000);
    await memory.upkeep(person(), { asked: true, tidy: async entries => { sent.push(...entries.map(one => one.text)); return { duplicates: [], conflicts: [] }; },
      patterns: async asked => { sent.push(...asked.memories.map(one => one.text)); return { patterns: [], file: [], new_cards: [] }; } });
    return [...new Set(sent)].sort(); };
  shut.add(health);
  assert.deepEqual(await night(), ["早饭喝豆浆", "点菜少放盐"].sort());
  shut.clear();
  assert.deepEqual(await night(), ["血压偏高，在吃药", "每周三去复诊", "点菜少放盐", "早饭喝豆浆"].sort(), "opened again, they are looked at");
  off.assistant = true;
  await memory.write({ ...person(), operation_id: "later" }, { text: "家里有人得糖尿病", card_id: food });
  assert.deepEqual(await night(), []);
});

test("116-5: more than one question holds is compared in several, until every new one stood beside every other once; nothing new asks nothing", () => {
  const one = (memory_id: string, size: number) => ({ entry: { memory_id, version: 1, text: "字".repeat(size) }, meta: { state: "active" } }) as Parameters<typeof tidyPortion>[0][number], mark = (id: string) => `${id}:1:active`;
  const ask = (all: ReturnType<typeof one>[], known: string[]) => {
    const settled = new Set(known.map(mark)), through = new Set<string>(), asked: string[][] = [];
    let open: { part: string[]; with: string[] } | undefined;
    for (let next; (next = tidyPortion(all, { settled, through, ...open })); ) {
      assert.ok(asked.push([...next.part, ...next.beside].map(item => item.entry.memory_id)) < 40, "it comes to an end");
      const part = next.part.map(item => mark(item.entry.memory_id));
      if (next.last) { for (const item of part) { settled.add(item); through.add(item); } open = undefined; }
      else open = { part, with: next.with };
    }
    return asked;
  };
  const together = (asked: string[][], a: string, b: string) => asked.filter(ids => ids.includes(a) && ids.includes(b)).length;
  const many = ["a", "b", "c", "d"].map(id => one(id, 16_000)), fresh = one("new", 100);
  assert.deepEqual(ask([one("a", 10), one("b", 10)], ["a"]), [["b", "a"]], "while they fit it is one question");
  assert.deepEqual(ask(many, ["a", "b", "c", "d"]), []);
  const later = ask([...many, fresh], ["a", "b", "c", "d"]);
  assert.deepEqual(["a", "b", "c", "d"].map(id => together(later, "new", id)), [1, 1, 1, 1]);
  const first = ask([...many, fresh], []), ids = ["a", "b", "c", "d", "new"];
  for (const [at, a] of ids.entries()) for (const b of ids.slice(at + 1)) assert.ok(together(first, a, b) >= 1, `${a} with ${b} the first time`);
});

test("116-5: with fewer questions a night than it takes, tidying goes on the next night from where it was, and what was found is kept", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T04:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open(), ids: string[] = [], seen = new Map<string, number>();
  for (let at = 0; at < 5; at++) ids.push((await memory.write({ ...person(), operation_id: `long-${at}` }, { text: `第 ${at} 条` + "字".repeat(15_000) })).memory!.memory_id);
  saveNightlyMost(env.ledger(), LOCAL_PERSON_ACTOR_ID, 2);
  let asked = 0, nights = 0;
  const tidy = async (entries: { memory_id: string }[]) => { asked += 1; const at = entries.map(one => one.memory_id).sort();
    for (const [n, a] of at.entries()) for (const b of at.slice(n + 1)) seen.set(`${a} ${b}`, (seen.get(`${a} ${b}`) ?? 0) + 1);
    return { duplicates: [], conflicts: at.includes(ids[0]!) && at.includes(ids[1]!) ? [{ a: ids[0]!, b: ids[1]!, why: "相反" }] : [] }; };
  for (let before = -1; before !== asked && nights < 30; nights++) { before = asked; clock.now = new Date(clock.now.getTime() + 86_400_000); await memory.upkeep(person(), { tidy }); if (nights === 0) assert.ok(asked > 0 && asked <= 2, `${asked} the first night`); }
  assert.ok(nights < 30, "it comes to an end");
  assert.equal(seen.size, 10, "every two stood in one question");
  assert.equal((await memory.pairs(person())).length, 1);

  // Reworded when it was compared with some of the others only, it is compared with all of them anew.
  const fresh = (await memory.write({ ...person(), operation_id: "fresh" }, { text: "新的一条" + "字".repeat(100) })).memory!, night = async () => { clock.now = new Date(clock.now.getTime() + 86_400_000); const before = asked; await memory.upkeep(person(), { tidy }); return asked - before; };
  saveNightlyMost(env.ledger(), LOCAL_PERSON_ACTOR_ID, 1);
  await night(); await night();
  const met = () => ids.filter(id => seen.has([id, fresh.memory_id].sort().join(" ")));
  assert.ok(met().length > 1 && met().length < ids.length, `${met().length} of ${ids.length}`);
  await memory.change({ ...person(), operation_id: "reworded" }, { memory_id: fresh.memory_id, action: "update", text: "改过的一条" + "字".repeat(100) });
  for (const id of ids) seen.delete([id, fresh.memory_id].sort().join(" "));
  for (let left = 30; await night() && left > 0; left--);
  assert.deepEqual(met(), ids);
});

test("116-5: what the night did is listed however much the person did since", async t => {
  const clock = { now: new Date("2026-09-30T08:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open();
  const noted = await env.automatic(memory, "noted", "project", "图片放进附件里", "convention");
  for (let at = 0; at < 6; at++) await memory.write({ ...person(), operation_id: `mine-${at}` }, { text: `本人写的第 ${at} 条` });
  assert.ok((await memory.changes(person(), { limit: 5 })).every(one => one.by === "person"));
  assert.deepEqual((await memory.changes(person(), { limit: 5, not_mine: true })).map(one => one.memory_id), [noted.memory_id]);
});

test("the person's own limit for a night: half is kept for summing up, what is not reached waits for the next night, and what they press for is not held back", async t => {
  const clock = { now: new Date("2026-09-30T04:00:00Z") }, env = await memoryHome(t, clock), memory = await env.open(), asked: string[] = [];
  for (const [at, text] of ["发布前先跑全量回归", "周报先写结论", "图片放进附件"].entries()) for (const place of ["project", "personal"] as const) await env.automatic(memory, `${place}-${at}`, place, text + place, "convention");
  const options = { tidy: async () => { asked.push("tidy"); return { duplicates: [], conflicts: [] }; }, patterns: async () => { asked.push("sum-up"); return { patterns: [], file: [], new_cards: [] }; } };
  const night = async (more: object = {}) => { asked.length = 0; await memory.upkeep(person(), { ...options, ...more }); return asked.slice(); };
  saveNightlyMost(env.ledger(), LOCAL_PERSON_ACTOR_ID, 2);
  assert.deepEqual(await night(), ["tidy", "sum-up"]);
  assert.deepEqual(memory.askedLast(LOCAL_PERSON_ACTOR_ID), { night: "2026-09-30", calls: 2, put_off: true });
  assert.deepEqual(await night(), [], "the same night has no more");
  assert.deepEqual(await night({ asked: true }), ["tidy", "sum-up"], "pressed for, the rest is done now");
  assert.deepEqual(memory.askedLast(LOCAL_PERSON_ACTOR_ID), { night: "2026-09-30", calls: 2 }, "that is none of the night's, and nothing waits any more");
  clock.now = new Date("2026-10-01T04:00:00Z");
  assert.deepEqual(await night(), [], "nothing is new");
  await env.automatic(memory, "project-new", "project", "合同先发给法务", "convention");
  saveNightlyMost(env.ledger(), LOCAL_PERSON_ACTOR_ID, null);
  assert.deepEqual(await night(), ["tidy", "sum-up"]);
  await env.automatic(memory, "project-newer", "project", "会议先定议题", "convention");
  await memory.upkeep(person(), { tidy: async () => { throw Object.assign(new Error("away"), { code: "actions.model_required", text_key: "common.error.model-required" }); } });
  assert.deepEqual(memory.askedLast(LOCAL_PERSON_ACTOR_ID)!.failed, { code: "actions.model_required", text_key: "common.error.model-required" });
});

for (const deletion of ["remove", "clear"] as const) test(`upkeep merge keeps original sources until the person chooses ${deletion}`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "source-keep", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "source-drop", "project", "发布之前先跑全量回归", "convention");
  const refs = ["source-keep:input-1", "source-keep:input-2", "source-drop:input-1", "source-drop:input-2"].map(event_id => ({ event_id, version: "1" }));
  const candidates = await env.raw().candidates.list();
  assert.equal(candidates.length, 0, "a source-bound promotion settles the candidate record itself into the memory (one table); no separate copy is left to erase");
  assert.ok(memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, refs));
  const report = await memory.upkeep({ ...person(), operation_id: `merge-before-${deletion}` }, { 
    tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) });
  assert.equal(report.merged, 1);
  assert.equal(memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, refs), true, "maintenance did not forget any contributing original");
  assert.deepEqual(await env.raw().candidates.list(), candidates, "maintenance adds no candidate");
  assert.deepEqual(env.ledger().sources(LOCAL_PERSON_ACTOR_ID, keep.memory_id), refs);
  const merged = (await memory.changes(person())).find(change => change.kind === "merged")!;
  assert.equal(merged.undoable, true, "the existing merge undo remains available");
  await env.close(); memory = await env.open();
  assert.equal(memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, refs), true, "the originals remain available after restart");
  const survivor = (await memory.list(person(), { spaces: ["project-a"] })).items;
  assert.equal(survivor.length, 1);
  assert.deepEqual(survivor[0]!.evidence, [...keep.evidence, ...drop.evidence]);
  if (deletion === "remove") {
    await memory.change({ ...person(), operation_id: "person-forgets-survivor" }, { action: "remove", memory_id: survivor[0]!.memory_id, expected_version: survivor[0]!.version });
  } else {
    const cleared = await memory.clear(person(), ["project-a"]);
    assert.equal(cleared.complete, true); assert.equal(cleared.removed, 1);
  }
  assert.deepEqual((await memory.list(person(), { spaces: ["project-a"] })).items, []);
  assert.deepEqual(await env.raw().candidates.list(), []);
  assert.ok(refs.every(ref => !memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, [ref])), "the person's deletion suppresses the full merged union");
  await assert.rejects(memory.undo(person(), merged.change_id), { code: "memory.invalid", text_key: "workbench.memory.error.undo-unavailable" });
  assert.deepEqual((await memory.list(person(), { spaces: ["project-a"] })).items, [], "merge undo cannot restore a forgotten item");
});

test("contradictions the model finds go to the person; until settled, recall takes the person's own words and names the other; an object gone switches off what rests on it", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  const table = await env.automatic(memory, "work-1", "project", "周报用表格", "convention");
  const bullets = (await keep(memory, assistant(), { text: "周报用要点列表", said: "周报用要点列表" })).memory!;
  const doc = (await keep(memory, assistant(), { text: "方案结构按「背景-目标-计划」", said: "方案结构按「背景-目标-计划」", rests_on: { kind: "page", id: "page-1" } })).memory!;
  const report = await memory.upkeep(person(), { 
    tidy: async entries => ({ duplicates: [], conflicts: entries.some(item => item.memory_id === table.memory_id) ? [{ a: table.memory_id, b: bullets.memory_id, why: "周报格式一个说表格一个说要点" }] : [] }),
    objectState: async ref => ref.id === "page-1" ? "missing" : "unknown" });
  assert.equal(report.tidied, true);
  assert.equal(report.basis_gone, 1);
  const [pair] = await memory.pairs(person());
  assert.equal(pair!.kind, "conflict");
  const recalled = await memory.recall(assistant("work-9"), { card_id: "unfiled" });
  assert.ok(recalled.items.some(item => item.memory_id === bullets.memory_id));
  assert.ok(!recalled.items.some(item => item.memory_id === table.memory_id));
  assert.deepEqual(recalled.omitted.find(item => item.memory_id === table.memory_id)?.reason, "conflict");
  // Switched off because its object is gone: listed with that reason, never recalled.
  const off = (await memory.list(person())).items.find(item => item.memory_id === doc.memory_id)!;
  assert.equal(off.state, "disabled");
  assert.equal(off.state_reason, "basis-gone");
  assert.ok(!(await memory.recall(assistant("work-9"), { card_id: "unfiled" })).items.some(item => item.memory_id === doc.memory_id));
  // The object is back: it resumes.
  const again = await memory.upkeep(person(), { objectState: async () => "ok" });
  assert.equal(again.resumed, 1);
  assert.equal((await memory.list(person())).items.find(item => item.memory_id === doc.memory_id)!.state, "active");
  // The model is asked again only when something changed.
  let asked = 0;
  await memory.upkeep(person(), { tidy: async () => { asked += 1; return { duplicates: [], conflicts: [] }; } });
  assert.equal(asked, 1, "the resume changed the scope");
  await memory.upkeep(person(), { tidy: async () => { asked += 1; return { duplicates: [], conflicts: [] }; } });
  assert.equal(asked, 1, "nothing changed since: no model call");
});

// #188: one stop, one closed reason. Only `basis-gone` comes back by itself; the person's own switch-off never does.
test("a memory switched off because its basis is gone resumes by itself when the basis is back; one the person switched off stays off", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  const rests = (await keep(memory, assistant(), { text: "发布清单按页面上的顺序", said: "发布清单按页面上的顺序", rests_on: { kind: "page", id: "page-a" } })).memory!;
  const theirs = (await keep(memory, assistant(), { text: "评审意见写在页面末尾", said: "评审意见写在页面末尾", rests_on: { kind: "page", id: "page-b" } })).memory!;
  await memory.change(person(), { action: "disable", memory_id: theirs.memory_id, expected_version: theirs.version });
  const item = async (id: string) => (await memory.list(person())).items.find(one => one.memory_id === id)!;
  assert.equal((await item(theirs.memory_id)).state_reason, "person");

  const gone = await memory.upkeep(person(), { objectState: async () => "missing" });
  assert.equal(gone.basis_gone, 1, "only the active one is switched off for its basis");
  assert.deepEqual([(await item(rests.memory_id)).state, (await item(rests.memory_id)).state_reason], ["disabled", "basis-gone"]);
  assert.equal((await item(theirs.memory_id)).state_reason, "person", "the person's reason is not replaced");
  const autoChange = (await memory.changes(person())).find(change => change.memory_id === rests.memory_id && change.kind === "auto_disabled");
  assert.ok(autoChange?.undoable, "the automatic switch-off is in recent changes and can be undone");

  const back = await memory.upkeep(person(), { objectState: async () => "ok" });
  assert.equal(back.resumed, 1);
  assert.equal((await item(rests.memory_id)).state, "active", "basis back: it resumes by itself");
  assert.deepEqual([(await item(theirs.memory_id)).state, (await item(theirs.memory_id)).state_reason], ["disabled", "person"],
    "the person switched it off: it stays off though its basis is readable");
});

test("a deleted memory does not come back through upkeep, a merge record or a restart", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "work-1", "project", "发布前先跑全量回归", "convention");
  clock.now = new Date(clock.now.getTime() + 1000);
  await env.automatic(memory, "work-2", "project", "发布之前先跑全量回归", "convention");
  await memory.upkeep(person(), { tidy: async entries => ({ duplicates: [[entries[0]!.memory_id, entries[1]!.memory_id]], conflicts: [] }) });
  const merged = (await memory.changes(person())).find(change => change.kind === "merged")!;
  assert.equal(merged.undoable, true);
  assert.equal(merged.memory_id, keep.memory_id, "the first item has the earlier creation time and survives the merge");
  await memory.change(person(), { memory_id: keep.memory_id, action: "remove" });
  assert.equal((await memory.changes(person())).find(change => change.change_id === merged.change_id)!.undoable, false, "the merge record no longer carries the deleted text");
  assert.ok(!JSON.stringify(env.ledger().changes("web-user", 100)).includes("全量回归"), "recent changes keep none of its words");
  assert.ok(!JSON.stringify(await env.raw().candidates.list()).includes("全量回归"), "nor does the candidate it was promoted from");
  await env.close();
  memory = await env.open();
  assert.equal((await memory.list(person())).items.length, 0);
  assert.equal((await memory.recall(assistant(), { card_id: "unfiled" })).items.length, 0);
});

test("a reader that says the object is gone, archived or not ours pauses what rests on it; a failing service changes nothing", () => {
  for (const code of ["goals.not_found", "actions.subject_unavailable", "todo.not_found", "actions.forbidden"]) assert.equal(readerOutcome(code), "missing", code);
  for (const code of ["actions.service_unavailable", "actions.timeout", ""]) assert.equal(readerOutcome(code), "unknown", code);
});

test("upkeep recovers a committed pause after the ledger fails, survives restart and can undo the exact change", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const original = (await memory.write(person(), { text: "发布文档附核对表", rests_on: { kind: "page", id: "release-page" } })).memory!;
  const operation = { ...person(), operation_id: "upkeep-pause-receipt" };
  const save = env.ledger().saveChange.bind(env.ledger());
  t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.kind === "auto_disabled") throw new Error("ledger unavailable after SDK commit");
    return save(record);
  });
  await assert.rejects(memory.upkeep(operation, { objectState: async () => "missing" }), /ledger unavailable/);
  const committed = (await memory.list(person())).items.find(item => item.memory_id === original.memory_id)!;
  assert.deepEqual([committed.state, committed.state_reason], ["disabled", "basis-gone"]);
  assert.equal(committed.version, original.version + 1);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 0);
  await env.close();
  memory = await env.open();
  await memory.upkeep({ ...person(), operation_id: "next-scheduled-maintenance" }, { objectState: async () => "missing" });
  const changes = (await memory.changes(person())).filter(change => change.kind === "auto_disabled");
  assert.equal(changes.length, 1, "the original operation must recover the missing change, not skip the entry already switched off");
  assert.equal(env.ledger().change(changes[0]!.change_id)!.applied_version, committed.version);
  await memory.upkeep(operation, { objectState: async () => "missing" });
  assert.equal((await memory.list(person())).items.find(item => item.memory_id === original.memory_id)!.version, committed.version);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 1);
  await memory.undo(person(), changes[0]!.change_id);
  assert.equal((await memory.list(person())).items.find(item => item.memory_id === original.memory_id)!.state, "active");
});

for (const failure of ["before-disable", "after-disable", "ledger-transaction"] as const) {
  test(`upkeep merge recovers ${failure} from original versions, then preserves one usable undo after restart`, { timeout: 60_000 }, async t => {
    const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
    const env = await memoryHome(t, clock);
    let memory = await env.open();
    const kept = await env.automatic(memory, "recovery-a", "project", "发布前先跑完整回归", "convention");
    clock.now = new Date(clock.now.getTime() + 1_000);
    const dropped = await env.automatic(memory, "recovery-b", "project", "发布之前先跑完整回归", "convention");
    const operation = { ...person(), operation_id: "merge-recovery-parent" };
    let armed = true;
    const backend = observeMemoryBackend(env.raw(), bound => ({ ...bound, disable: async input => {
      if (armed && failure === "before-disable") { armed = false; throw new Error("before-disable"); }
      const result = await bound.disable(input);
      if (armed && failure === "after-disable") { armed = false; throw new Error("after-disable"); }
      return result;
    } }));
    const saveTask = env.ledger().saveTask.bind(env.ledger());
    t.mock.method(env.ledger(), "saveTask", (...args: Parameters<typeof saveTask>) => {
      if (armed && failure === "ledger-transaction" && args[0] === "upkeep-step" && (args[3] as { phase?: string }).phase === "committed") {
        armed = false; throw new Error("ledger-transaction");
      }
      return saveTask(...args);
    });
    memory = new MemoryService({ access: openAccess, backend, ledger: env.ledger(), now: () => clock.now });
    const options = { tidy: async () => ({ duplicates: [[kept.memory_id, dropped.memory_id] as [string, string]], conflicts: [] }) };
    await assert.rejects(memory.upkeep(operation, options), new RegExp(failure));
    assert.equal((await env.raw().list()).find(entry => entry.memory_id === kept.memory_id)!.version, kept.version + 1);
    assert.equal((await memory.changes(person())).filter(change => change.kind === "merged").length, 0);
    assert.ok(env.ledger().revisions(dropped.memory_id).length > 0, "a missing ledger receipt must not erase the only original undo history");
    await env.close();
    memory = await env.open();
    await memory.upkeep({ ...person(), operation_id: "a-new-scheduler-pass" }, options);
    const merge = (await memory.changes(person())).filter(change => change.kind === "merged");
    assert.equal(merge.length, 1);
    assert.equal(env.ledger().change(merge[0]!.change_id)!.applied_version, kept.version + 1);
    assert.equal((await memory.list(person())).items.length, 1);
    const away = (await env.raw().list()).find(entry => entry.memory_id === dropped.memory_id)!;
    assert.deepEqual([away.version, away.text, away.disabled?.reason], [dropped.version + 1, dropped.text, "merged"], "the duplicate is switched off once and keeps its own words");
    await memory.upkeep(operation, options);
    assert.equal((await memory.changes(person())).filter(change => change.kind === "merged").length, 1);
    assert.equal((await memory.list(person())).items[0]!.version, kept.version + 1);
    await memory.undo(person(), merge[0]!.change_id);
    assert.deepEqual((await memory.list(person())).items.map(item => item.text).sort(), [kept.text, dropped.text].sort());
  });
}

test("upkeep object-restored undo restores the original pause reason and rejects later edits", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  const original = (await memory.write(person(), { text: "发布文档附检查表", rests_on: { kind: "page", id: "release" } })).memory!;
  await memory.upkeep(person(), { objectState: async () => "missing" });
  const paused = (await memory.list(person())).items.find(item => item.memory_id === original.memory_id)!;
  await memory.upkeep(person(), { objectState: async () => "ok" });
  const resumed = (await memory.changes(person())).find(change => change.kind === "resumed")!;
  assert.equal(resumed.undoable, true);
  await memory.undo(person(), resumed.change_id);
  const undone = (await memory.list(person())).items.find(item => item.memory_id === original.memory_id)!;
  assert.deepEqual([undone.state, undone.state_reason], ["disabled", "basis-gone"], "undoing the resume switches it off for the same reason");
  assert.equal(paused.state_reason, "basis-gone");
  await memory.upkeep(person(), { objectState: async () => "ok" });
  const next = (await memory.changes(person())).find(change => change.kind === "resumed" && change.state === "active")!;
  await memory.change(person(), { memory_id: original.memory_id, action: "update", text: "人工改成提交前复核" });
  await assert.rejects(memory.undo(person(), next.change_id), { code: "memory.conflict", text_key: "workbench.memory.error.undo-newer" });
});

for (const later of ["edit", "forget"] as const) test(`an upkeep step cut short is given up after a later ${later}, without inventing a receipt, and upkeep goes on`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const original = (await memory.write(person(), { text: "发布前核对引用", rests_on: { kind: "page", id: "release" } })).memory!;
  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.kind === "auto_disabled") throw new Error("receipt interrupted");
    return save(record);
  });
  await assert.rejects(memory.upkeep(person(), { objectState: async () => "missing" }), /receipt interrupted/);
  fault.mock.restore();
  await memory.change(person(), { memory_id: original.memory_id, action: later === "forget" ? "remove" : "update", ...(later === "edit" ? { text: "人工后继决定" } : {}) });
  const before = env.ledger().revisions(original.memory_id);
  await env.close(); memory = await env.open();
  if (later === "edit") await assert.rejects(memory.upkeep(person(), { objectState: async () => "missing" }), { code: "STORAGE_CONFLICT" });
  else assert.equal((await memory.upkeep(person(), { objectState: async () => "missing" })).basis_gone, 0);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 0);
  assert.deepEqual(env.ledger().revisions(original.memory_id), before);
  const entries = (await memory.list(person())).items;
  if (later === "forget") assert.deepEqual(entries, []);
  else assert.equal(entries[0]!.text, "人工后继决定");
  assert.equal((await memory.upkeep(person(), { objectState: async () => "missing" })).basis_gone, 0, "the run after it completes; what the interrupted step had already paused stays paused");
});

test("forgetting a partially merged survivor suppresses every original, and upkeep goes on", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "partial-a", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "partial-b", "project", "发布之前先跑全量回归", "convention");
  const fault = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now,
    backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, disable: async () => { throw new Error("switch-off not dispatched"); } })) });
  await assert.rejects(fault.upkeep(person(), { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) }), /not dispatched/);
  await memory.change(person(), { memory_id: keep.memory_id, action: "remove" });
  const sources = ["partial-a:input-1", "partial-a:input-2", "partial-b:input-1", "partial-b:input-2"].map(event_id => ({ event_id, version: "1" }));
  assert.ok(sources.every(source => !memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, [source])));
  await env.close(); memory = await env.open();
  assert.deepEqual([(await memory.upkeep(person(), {})).merged, env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" })], [0, []]);
  assert.ok(!(await memory.list(person())).items.some(item => item.memory_id === keep.memory_id));
  assert.equal((await memory.changes(person())).filter(change => change.kind === "merged").length, 0);
});

test("cancellation after the real maintenance preview prepares no new history or SDK state", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  const original = (await memory.write(person(), { text: "提交前核对列表", rests_on: { kind: "page", id: "release" } })).memory!;
  const before = env.ledger().revisions(original.memory_id), controller = new AbortController();
  let previewed = false;
  const cancelling = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now,
    backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, previewMutation: async input => {
      await bound.previewMutation(input); previewed = true; controller.abort();
    } })) });
  await assert.rejects(cancelling.upkeep({ ...person(), signal: controller.signal }, { objectState: async () => "missing" }), { name: "AbortError" });
  assert.equal(previewed, true, "cancellation occurs after an actual accepted SDK preview");
  assert.deepEqual(env.ledger().revisions(original.memory_id), before);
  assert.equal((await memory.list(person())).items[0]!.version, original.version);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 0);
});

test("merge undo only switches the merged item back on and leaves a later human survivor edit untouched", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock), memory = await env.open();
  const keep = await env.automatic(memory, "undo-a", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "undo-b", "project", "发布之前先跑全量回归", "convention");
  await memory.upkeep(person(), { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) });
  // MEM-19: a finished upkeep step never keeps the words it merged.
  for (const row of env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID)) {
    const serialized = JSON.stringify(row.body);
    assert.doesNotMatch(serialized, /发布前先跑全量回归|发布之前先跑全量回归/);
  }
  const merge = (await memory.changes(person())).find(change => change.kind === "merged")!;
  await memory.change(person(), { memory_id: keep.memory_id, action: "update", text: "人工新决定：先做发布审阅" });
  const before = (await env.raw().list()).find(entry => entry.memory_id === keep.memory_id)!;
  await memory.undo(person(), merge.change_id);
  assert.deepEqual((await env.raw().list()).find(entry => entry.memory_id === keep.memory_id), before);
  assert.equal((await memory.list(person())).items.find(item => item.memory_id !== keep.memory_id)!.text, drop.text);
});

test("concurrent maintenance passes cannot lose an in-flight plan or leave a second stale plan", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock), memory = await env.open();
  const original = (await memory.write(person(), { text: "发布前核对发布页", rests_on: { kind: "page", id: "release" } })).memory!;
  let arrived = 0, release!: () => void;
  const together = new Promise<void>(resolve => { release = resolve; });
  const racing = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now,
    backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, previewMutation: async input => {
      await bound.previewMutation(input); arrived++; if (arrived === 2) release(); await together;
    } })) });
  const options = { objectState: async () => "missing" as const };
  const outcomes = await Promise.allSettled(["pass-a", "pass-b"].map(operation_id => racing.upkeep({ ...person(), operation_id }, options)));
  assert.equal(arrived, 2); assert.ok(outcomes.some(item => item.status === "fulfilled"));
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 1);
  assert.equal((await memory.list(person())).items[0]!.version, original.version + 1);
  await memory.upkeep(person(), options);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "auto_disabled").length, 1);
});

test("an automatic merge without the exact prior history fails before either formal item changes", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock), memory = await env.open();
  const keep = await env.automatic(memory, "missing-a", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "missing-b", "project", "发布之前先跑全量回归", "convention");
  const before = await env.raw().list(), revisions = env.ledger().revisions.bind(env.ledger());
  t.mock.method(env.ledger(), "revisions", (id: string) => id === drop.memory_id ? [] : revisions(id));
  await assert.rejects(memory.upkeep(person(), { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) }), { code: "memory.conflict", text_key: "workbench.memory.error.upkeep-snapshot" });
  assert.deepEqual(await env.raw().list(), before);
  assert.equal((await memory.changes(person())).filter(change => change.kind === "merged").length, 0);
});

for (const failure of ["final-receipt", "resume-history"] as const) test(`merge undo retries after ${failure} fails without losing the restored source identities`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "receipt-keep", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "receipt-drop", "project", "发布之前先跑全量回归", "convention");
  const sources = env.ledger().sources(LOCAL_PERSON_ACTOR_ID, drop.memory_id);
  await memory.upkeep(person(), { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) });
  // MEM-19: a finished upkeep step never keeps the words it merged.
  for (const row of env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID)) {
    const serialized = JSON.stringify(row.body);
    assert.doesNotMatch(serialized, /发布前先跑全量回归|发布之前先跑全量回归/);
  }
  const merge = (await memory.changes(person())).find(change => change.kind === "merged")!;
  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (failure === "final-receipt" && record.change_id === merge.change_id && record.state === "undone") throw new Error("undo receipt interrupted");
    return save(record);
  });
  const revision = env.ledger().addRevision.bind(env.ledger());
  const historyFault = t.mock.method(env.ledger(), "addRevision", (...args: Parameters<typeof revision>) => {
    if (failure === "resume-history" && args[0] === drop.memory_id) throw new Error("undo history interrupted");
    return revision(...args);
  });
  await assert.rejects(memory.undo({ ...person(), operation_id: "first-recreate-undo" }, merge.change_id), /undo (receipt|history) interrupted/);
  const written = await env.raw().list();
  assert.equal(written.length, 2);
  const restored = written.find(entry => entry.memory_id !== keep.memory_id)!;
  const back = failure === "final-receipt";
  assert.deepEqual([restored.memory_id, restored.version, restored.disabled?.reason], [drop.memory_id, drop.version + (back ? 2 : 1), back ? undefined : "merged"],
    back ? "the real SDK switched it back on before the final undo receipt failed" : "nothing is switched on whose version the log could not take");
  fault.mock.restore(); historyFault.mock.restore();
  await env.close(); memory = await env.open();
  const result = await memory.undo({ ...person(), operation_id: "a-new-undo-request" }, merge.change_id);
  assert.equal(result.change.state, "undone");
  const settled = await env.raw().list();
  if (back) assert.deepEqual(settled, written, "a new request does not repeat the completed step");
  assert.deepEqual(settled.map(entry => [entry.version, entry.disabled]).at(settled.findIndex(entry => entry.memory_id === drop.memory_id)), [drop.version + 2, undefined]);
  const after = (await memory.changes(person(), { limit: 50 })).filter(change => change.memory_id === restored.memory_id && change.kind === "enabled");
  assert.deepEqual(after.map(change => [change.text, change.undoable]), [[drop.text, false]]);
  assert.deepEqual(env.ledger().revisions(restored.memory_id).map(one => one.version), [drop.version, drop.version + 1, drop.version + 2]);
  assert.deepEqual(env.ledger().sources(LOCAL_PERSON_ACTOR_ID, restored.memory_id), sources);
});

test("a step another run opened meanwhile holds the one upkeep slot, without ledger or SDK writes here", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock), memory = await env.open();
  await memory.write(person(), { text: "项目发布前核对清单", rests_on: { kind: "page", id: "project-release" } });
  const personal = (await memory.write(person(null), { spaces: ["*"], text: "我的发布检查清单", rests_on: { kind: "page", id: "personal-release" } })).memory!;
  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.kind === "auto_disabled") throw new Error("pending project receipt");
    return save(record);
  });
  await assert.rejects(memory.upkeep(person(), { objectState: async ref => ref.id === "project-release" ? "missing" : "ok" }), /pending project receipt/);
  fault.mock.restore();
  const pending = env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" });
  assert.equal(pending.length, 1);
  const [step] = pending, open = env.ledger().saveTask.bind(env.ledger());
  env.ledger().dropTask("upkeep-step", LOCAL_PERSON_ACTOR_ID, step!.id);
  const recorded = () => [env.ledger().revisions(personal.memory_id), env.ledger().changesOf(personal.memory_id)], before = await env.raw().list(), log = recorded();
  // The other run opens its step while this one asks after the first source item.
  await assert.rejects(memory.upkeep(person(null), { objectState: async ref => { open("upkeep-step", LOCAL_PERSON_ACTOR_ID, step!.id, step!.body, step!.at); return ref.id === "personal-release" ? "missing" : "ok"; } }),
    { code: "memory.conflict", text_key: "workbench.memory.error.upkeep-pending" });
  assert.deepEqual(recorded(), log, "capacity refusal does not prepare a new identity, history or change");
  assert.deepEqual(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }), pending);
  assert.deepEqual(await env.raw().list(), before);
  assert.equal((await memory.list(person(null))).items.find(item => item.memory_id === personal.memory_id)!.state, "active");
});

test("not looked at for long, a memory stays on: it comes last on its card, until it is looked at, moved back or changed", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-06-01T08:00:00.000Z") }, start = clock.now.getTime(), on = (day: number) => { clock.now = new Date(start + day * 86_400_000); };
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const env = await memoryHome(t, clock), memory = await env.open(), at = (day: number) => { on(day); t.mock.timers.setTime(clock.now.getTime()); };
  const [first, second, third] = [await env.automatic(memory, "one", "project", "评审至少两个人", "convention"), await env.automatic(memory, "two", "project", "发布说明先写破坏性变更", "convention"), await env.automatic(memory, "three", "project", "发布前先跑全量回归", "convention")];
  const ids = { [first!.memory_id]: "first", [second!.memory_id]: "second", [third!.memory_id]: "third" };
  const listed = async () => (await memory.list(person(), { spaces: ["project-a"] })).items, order = async () => (await listed()).map(item => ids[item.memory_id]);
  const looked = async (id: string) => (await listed()).find(item => item.memory_id === id)!.looked_at;
  at(60); noteUse(env.ledger(), first!.memory_id, { at: clock.now.toISOString() });
  at(95); await memory.upkeep(person(), {});
  assert.deepEqual((await listed()).map(item => item.state), ["active", "active", "active"]);
  assert.equal((await order())[0], "first", "the one an AI opened since is ahead of the two nobody did");
  assert.equal(await looked(first!.memory_id), new Date(start + 60 * 86_400_000).toISOString());
  // Moved back to the list, it counts as looked at from then on, and as used in nothing.
  assert.deepEqual(await memory.look(person(), [third!.memory_id, "gone"]), { memory_ids: [third!.memory_id] });
  assert.equal(await looked(third!.memory_id), clock.now.toISOString());
  assert.equal((await listed()).find(item => item.memory_id === third!.memory_id)!.last_used, null);
  assert.equal((await order()).at(-1), "second");
  await memory.change(person(), { action: "update", memory_id: second!.memory_id, text: "发布说明先写不兼容的改动" });
  assert.equal((await order())[0], "second", "reworded just now");
  await assert.rejects(memory.look({ ...person(), person: false, consumer: "assistant" }, [first!.memory_id]), { code: "memory.forbidden" });
});

test("a step cut short where memory is switched off since holds up no other space, and is finished once it is on again", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") }, after = (days: number) => new Date(Date.parse("2026-09-30T08:00:00.000Z") + days * 86_400_000);
  const env = await memoryHome(t, clock), memory = await env.open(), nightly = () => memory.upkeep(person(), {});
  const lapsing = async (place: "project" | "personal", days: number) => (await memory.write(person(place === "project" ? "project-a" : null), { text: `${place} until launch`, kind: "fact", expires_at: after(days).toISOString() })).memory!.memory_id;
  const there = await lapsing("project", 1), here = await lapsing("personal", 3), save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => { if (record.kind === "auto_disabled") throw new Error("stopped"); return save(record); });
  clock.now = after(2);
  await assert.rejects(nightly(), /stopped/); fault.mock.restore();
  savePrefs(memory, person(), "project", { enabled: false });
  clock.now = after(4);
  assert.equal((await nightly()).expired, 1);
  assert.equal(memory.lastUpkeep(LOCAL_PERSON_ACTOR_ID)!.at, clock.now.toISOString());
  assert.deepEqual(env.ledger().changesOf(here).map(change => change.kind).sort(), ["auto_disabled", "kept"]);
  savePrefs(memory, person(), "project", { enabled: true });
  await nightly();
  assert.deepEqual([env.ledger().changesOf(there).map(change => change.kind).sort(), env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" })], [["auto_disabled", "kept"], []]);
});

/** Two projects whose second one has something due, so that a run which stops at the first shows. */
async function twoProjects(t: Parameters<typeof memoryServiceHome>[0], clock: { now: Date }, home?: string, projects = ["project-a", "project-b"]) {
  const env = await memoryServiceHome(t, { projects, now: () => clock.now, ...(home ? { home } : {}) }), memory = await env.open();
  return { ...env, memory, saved: async (project: string, text: string, more: Partial<MemoryWriteRequest> = {}) => (await memory.write(person(project), { text, kind: "convention", ...more })).memory!,
    due: async (id: string) => (await env.raw(person("project-b")).list()).find(entry => entry.memory_id === id)?.disabled?.reason };
}

test("a memory upkeep may not change from here is left as it is, and the others are tidied every night", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env;
  const session = await env.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id: CODING, install_id: "coding", role_id: "coding", title: "Business" });
  const own = (await memory.write({ ...person(), session_id: session.session_id, current_scene: "coding", memory_session: { session, current_scene: "coding",
    target: { kind: "coding", id: "business", project_id: "project-a", plugin_id: CODING, provider_id: CODING } } }, { text: "Only in this conversation", kind: "convention",
    classification: { scenes: ["coding"], lifecycle: "session" }, expires_at: "2026-03-02T00:00:00.000Z" })).memory!;
  // Rests on a page that cannot be read for a night, and has ended by the time the page is back.
  const lapsed = await env.saved("project-a", "See the release page this week", { expires_at: "2026-03-03T00:00:00.000Z", rests_on: { kind: "page", id: "release" } });
  const due = await env.saved("project-b", "Until tomorrow", { expires_at: "2026-03-02T00:00:00.000Z" }), night = (day: number, page: "ok" | "missing") => {
    clock.now = new Date(`2026-03-0${day}T04:00:00.000Z`);
    return memory.upkeep(person(null), { objectState: async () => page });
  };
  assert.deepEqual([(await night(2, "missing")).basis_gone, await env.due(due.memory_id)], [1, "expired"]);
  for (const day of [3, 4]) assert.equal((await night(day, "ok")).at, clock.now.toISOString());
  const raw = await env.raw().list(), stored = (id: string) => raw.find(entry => entry.memory_id === id)!;
  assert.deepEqual([stored(own.memory_id).disabled, stored(lapsed.memory_id).disabled?.reason], [undefined, "basis-gone"], "the conversation's own is its own; what has ended is not switched back on");
});

test("one memory or space that cannot be tidied keeps no other waiting, and the run still says so", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, ends = { expires_at: "2026-03-02T00:00:00.000Z" };
  const stuck = await env.saved("project-a", "Alpha", ends), beside = await env.saved("project-a", "Beta", ends), due = await env.saved("project-b", "Gamma", ends);
  clock.now = new Date("2026-03-02T04:00:00.000Z");
  const failing = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound,
    previewMutation: async input => { if (input.memory_id === stuck.memory_id) throw new Error("this one cannot be asked about"); return bound.previewMutation(input); } })) });
  await assert.rejects(failing.upkeep(person(null), {}), /this one cannot be asked about/);
  assert.deepEqual([(await env.raw().list()).find(entry => entry.memory_id === beside.memory_id)!.disabled?.reason, await env.due(due.memory_id)], ["expired", "expired"]);
  assert.equal(memory.lastUpkeep(LOCAL_PERSON_ACTOR_ID), null, "a run that failed in part is not the last one that went through");
});

test("a step cut short in a project the person then put in the trash holds up no other project", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock);
  await env.saved("project-a", "Alpha", { expires_at: "2026-03-02T00:00:00.000Z" });
  const due = await env.saved("project-b", "Gamma", { expires_at: "2026-03-03T00:00:00.000Z" });
  clock.now = new Date("2026-03-02T04:00:00.000Z");
  const stopping = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, projectExists: async () => true, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, disable: async () => { throw new Error("stopped"); } })) });
  await assert.rejects(stopping.upkeep(person(null), {}), /stopped/);
  assert.equal(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }).length, 1);
  await env.close();
  const later = await twoProjects(t, clock, env.home, ["project-b"]);
  clock.now = new Date("2026-03-03T04:00:00.000Z");
  assert.equal((await later.memory.upkeep(person(null), {})).expired, 1);
  assert.equal(await later.due(due.memory_id), "expired");
  await later.close();
});

test("memory switched off, or one of them forgotten, while the model is asked: nothing is written for it, and nothing more is sent", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, sent: string[] = [];
  const one = await env.saved("project-a", "Deploy on Fridays", { rests_on: { kind: "page", id: "release" } }), two = await env.saved("project-a", "Never deploy on Fridays");
  const contradiction = { duplicates: [], conflicts: [{ a: one.memory_id, b: two.memory_id, why: "They contradict" }] }, off = () => { savePrefs(memory, person(), "project", { enabled: false }); };
  const run = (options: Partial<Parameters<MemoryService["upkeep"]>[1]>) => memory.upkeep(person(null), { ...options });
  const written = () => [env.ledger().pairs(LOCAL_PERSON_ACTOR_ID).length, env.ledger().tasks("tidy", LOCAL_PERSON_ACTOR_ID).length];

  await run({ tidy: async () => { off(); return contradiction; } });
  assert.deepEqual(written(), [0, 0], "switched off while the model answered");
  savePrefs(memory, person(), "project", { enabled: true });
  await run({ objectState: async () => { off(); return "unknown"; }, tidy: async entries => { sent.push(...entries.map(entry => entry.text)); return null; } });
  assert.deepEqual(sent, [], "switched off before the model was asked");
  savePrefs(memory, person(), "project", { enabled: true });

  const due = await env.saved("project-b", "Until tomorrow", { expires_at: "2026-03-02T00:00:00.000Z" });
  clock.now = new Date("2026-03-02T04:00:00.000Z");
  await run({ tidy: async () => { await memory.change(person(), { action: "remove", memory_id: two.memory_id }); return contradiction; } });
  assert.deepEqual([env.ledger().pairs(LOCAL_PERSON_ACTOR_ID).length, await env.due(due.memory_id)], [0, "expired"]);
});

test("two runs at once ask about a pair once", { timeout: 60_000 }, async t => {
  const env = await twoProjects(t, { now: new Date("2026-03-01T04:00:00.000Z") }), { memory } = env, one = await env.saved("project-a", "Deploy on Fridays"), two = await env.saved("project-a", "Never deploy on Fridays");
  let waiting = 0, go!: () => void; const both = new Promise<void>(resolve => { go = resolve; });
  const tidy = async () => { if (++waiting === 2) go(); await both; return { duplicates: [], conflicts: [{ a: one.memory_id, b: two.memory_id, why: "They contradict" }] }; };
  await Promise.all(["night", "tapped"].map(operation_id => memory.upkeep({ ...person(), operation_id }, { tidy })));
  assert.equal((await memory.pairs(person())).length, 1);
});

test("finished clears and batches are cleared a month later; what is still to be finished, or for the person to tap, stays", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, rows = (kind: "batch" | "scope-clear" | "operation") => env.ledger().tasks(kind, LOCAL_PERSON_ACTOR_ID).map(row => row.id).sort();
  const as = (operation_id: string, project = "project-a") => ({ ...person(project), operation_id }), stop = async (): Promise<never> => { throw new Error("stopped"); };
  const cut = (part: object) => new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, ...part })) }), removing = { tombstone: stop, remove: stop, clearScope: stop, applyBatch: stop };
  await env.saved("project-a", "Cleared"); await memory.clear(as("cleared"), ["project-a"]);
  const batched = await env.saved("project-a", "Batched"); await memory.changeBatch(as("batched"), { action: "remove", items: [{ memory_id: batched.memory_id }] });
  const session = await env.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id: CODING, install_id: "coding", role_id: "coding", title: "Business" });
  const there: MemoryCaller = { ...as("session-write"), session_id: session.session_id, current_scene: "coding", memory_session: { session, current_scene: "coding", target: { kind: "coding", id: "business", project_id: "project-a", plugin_id: CODING, provider_id: CODING } } };
  await memory.write(there, { text: "Only in this conversation", kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" } });
  assert.equal((await memory.sessionClear.clear({ ...there, operation_id: "session-cleared" })).complete, true);

  const kept = await env.saved("project-a", "Left alone"), pausing = { action: "disable", items: [{ memory_id: kept.memory_id }] } as const;
  const refusing = t.mock.method(env.ledger().forgetting, "accept", () => { throw new Error("stopped before anything was decided"); });
  await assert.rejects(memory.clear(as("never-decided"), ["project-a"]), { code: "memory.unavailable" }); refusing.mock.restore();
  await cut(removing).changeBatch(as("half-paused"), pausing).catch(() => undefined);
  const going = await env.saved("project-b", "On its way out"), clearing = await env.saved("project-b", "Being cleared");
  await assert.rejects(cut(removing).change(as("deciding", "project-b"), { action: "remove", memory_id: going.memory_id }), { code: "memory.unavailable" });
  await assert.rejects(cut(removing).changeBatch(as("decided", "project-b"), { action: "remove", items: [{ memory_id: clearing.memory_id }] }), { code: "memory.unavailable" });
  const listed = async () => (await memory.listOperations(person(), {})).items.map(item => item.operation_id).sort(), before = await listed();
  assert.deepEqual(before, ["decided", "deciding", "half-paused", "never-decided"]);

  clock.now = new Date("2026-05-01T04:00:00.000Z");
  await cut(removing).upkeep(person(null), {});
  assert.deepEqual([rows("scope-clear"), rows("batch"), rows("operation").includes("deciding")], [["never-decided"], ["decided", "half-paused"], true]);
  assert.deepEqual(await listed(), before, "nothing finished is listed as unfinished, and nothing unfinished is gone from the list");
  assert.deepEqual((await memory.resumeUnfinished(person(null))).failures, []);
  assert.deepEqual([(await env.raw(person("project-b")).list()).filter(entry => entry.meta.applies_when?.spaces?.includes("project-b")).length, (await memory.list(person())).items.map(item => item.memory_id)], [0, [kept.memory_id]]);
});

for (const kind of ["resume", "merge", "merge whose duplicate is off already"] as const) test(`a ${kind} cut short that may never be finished holds up nothing, and asks the model nothing for it`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, ends = { expires_at: "2026-03-04T00:00:00.000Z" }, day = (at: number) => { clock.now = new Date(Date.UTC(2026, 2, at, 4)); };
  const stop = async (): Promise<never> => { throw new Error("stopped"); }, automatic = async (text: string) => {
    const entry = await env.raw().write({ operation_id: `seed-${text}`, text, origin: `Seen: ${text}`, meta: { kind: "convention", source: "auto", basis: "repeated", approved_by: { by: "person" },
      classification: { scenes: ["common"], lifecycle: "long-term" }, expires_at_ms: Date.parse(ends.expires_at), evidence: [{ kind: "said", text, at_ms: clock.now.getTime() }], applies_when: { spaces: ["project-a"] } } });
    return (await memory.change({ ...person(), operation_id: `confirm-${text}` }, { action: "update", memory_id: entry.memory_id, expected_version: entry.version, text })).memory!.memory_id;
  };
  const due = await env.saved("project-b", "Gamma", { expires_at: "2026-03-05T00:00:00.000Z" });
  let duplicates: [string, string][] = [];
  if (kind !== "resume") { const one = await automatic("Deploys wait for tests"), two = await automatic("Deploys wait for the tests"); duplicates = [[one, two]]; }
  else await env.saved("project-a", "See the release page this week", { ...ends, rests_on: { kind: "page", id: "release" } });
  day(2); await memory.upkeep(person(null), { objectState: async () => "missing" });
  day(3); const stopped = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, projectExists: async () => true, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, resume: stop, ...(kind === "merge" ? { update: stop } : {}),
    disable: async input => { await bound.disable(input); return stop(); } })) });
  await assert.rejects(stopped.upkeep(person(null), { objectState: async () => "ok", tidy: async () => ({ duplicates, conflicts: [] }) }), /stopped/);
  assert.equal(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }).length, 1);
  let asked = 0;
  for (const at of [5, 6, 7]) { day(at); assert.equal((await memory.upkeep(person(null), { objectState: async () => "ok", tidy: async () => { asked++; return null; } })).at, clock.now.toISOString()); }
  assert.deepEqual([await env.due(due.memory_id), asked], ["expired", 0]);
  // The duplicate that is off already is still known as the kept one's, and goes with it.
  if (duplicates.length) await memory.change(person(), { action: "remove", memory_id: duplicates[0]![0] });
  if (kind === "merge whose duplicate is off already") assert.deepEqual((await env.raw().list()).filter(entry => entry.meta.applies_when?.spaces?.includes("project-a")), []);
});

test("a step that fails as it is written waits for the next night, and the others go on that same night", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, ends = { expires_at: "2026-03-02T00:00:00.000Z" };
  const stuck = await env.saved("project-a", "Alpha", ends), beside = await env.saved("project-a", "Beta", ends), also = await env.saved("project-a", "Delta", ends), due = await env.saved("project-b", "Gamma", ends), told: string[] = [];
  const reason = async (id: string) => (await env.raw().list()).find(entry => entry.memory_id === id)!.disabled?.reason;
  clock.now = new Date("2026-03-02T04:00:00.000Z");
  const failing = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound,
    disable: async input => { if (input.memory_id === stuck.memory_id || input.memory_id === also.memory_id) throw new Error(`not taken: ${input.memory_id}`); return bound.disable(input); } })) });
  await assert.rejects(failing.upkeep(person(null), { onFailed: error => told.push((error as Error).message) }), /not taken/);
  assert.deepEqual([await reason(beside.memory_id), await env.due(due.memory_id), told.length], ["expired", "expired", 1], "the first failure ends the run, the other one is told");
  await assert.rejects(failing.upkeep(person(null), {}), /not taken/);
  assert.equal(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }).length, 2, "still one step for each");
  assert.equal((await memory.upkeep(person(null), {})).expired, 2);
  assert.deepEqual([await reason(stuck.memory_id), await reason(also.memory_id)], ["expired", "expired"]);
});

for (const later of ["edits", "renews"] as const) test(`a merge cut short with its duplicate off already, whose kept memory the person then ${later}: nothing fails, and the duplicate goes with the kept one`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, stop = async (): Promise<never> => { throw new Error("stopped"); };
  const automatic = async (text: string) => { const entry = await env.raw().write({ operation_id: `seed-${text}`, text, origin: `Seen: ${text}`, meta: { kind: "convention", source: "auto", basis: "repeated",
    approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" }, expires_at_ms: Date.parse("2026-03-04T00:00:00.000Z"), evidence: [{ kind: "said", text, at_ms: clock.now.getTime() }], applies_when: { spaces: ["project-a"] } } });
    return (await memory.change({ ...person(), operation_id: `confirm-${text}` }, { action: "update", memory_id: entry.memory_id, expected_version: entry.version, text })).memory!; };
  const keep = await automatic("Deploys wait for tests"), twin = await automatic("Deploys wait for the tests"), stored = async (id: string) => (await env.raw().list()).find(entry => entry.memory_id === id);
  clock.now = new Date("2026-03-03T04:00:00.000Z");
  const stopped = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, projectExists: async () => true, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, resume: stop, disable: async input => { await bound.disable(input); return stop(); } })) });
  await assert.rejects(stopped.upkeep(person(null), { tidy: async () => ({ duplicates: [[keep.memory_id, twin.memory_id]], conflicts: [] }) }), /stopped/);
  // Only what has ended can be renewed.
  if (later === "renews") clock.now = new Date("2026-03-04T02:00:00.000Z");
  await memory.change(person(), later === "edits" ? { action: "update", memory_id: keep.memory_id, text: "Deploys always wait for tests" }
    : { action: "renew", memory_id: keep.memory_id, expected_version: (await stored(keep.memory_id))!.version, expires_at: "2027-03-04T00:00:00.000Z" });
  for (const day of ["2026-03-05", "2026-03-06", ...(later === "renews" ? ["2026-08-01"] : [])]) { clock.now = new Date(`${day}T04:00:00.000Z`); assert.equal((await memory.upkeep(person(null), {})).at, clock.now.toISOString()); }
  assert.deepEqual([(await stored(keep.memory_id))!.disabled?.reason, (await stored(twin.memory_id))!.disabled?.reason], [later === "edits" ? "expired" : undefined, "merged"], "the kept one is tidied like any other");
  await memory.change(person(), { action: "remove", memory_id: keep.memory_id });
  assert.deepEqual([await stored(keep.memory_id), await stored(twin.memory_id)], [undefined, undefined]);
});

test("a pause taken but not written down keeps its line and its undo, though memory is switched off as it is finished", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-03-01T04:00:00.000Z") }, env = await twoProjects(t, clock), { memory } = env, ends = await env.saved("project-a", "Alpha", { expires_at: "2026-03-02T00:00:00.000Z" });
  const taking = (then: (bound: ReturnType<typeof env.raw>, input: Parameters<ReturnType<typeof env.raw>["disable"]>[0]) => ReturnType<ReturnType<typeof env.raw>["disable"]>) =>
    new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, projectExists: async () => true, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, disable: async input => then(bound, input) })) });
  clock.now = new Date("2026-03-02T04:00:00.000Z");
  await assert.rejects(taking(async (bound, input) => { await bound.disable(input); throw new Error("stopped"); }).upkeep(person(null), {}), /stopped/);
  clock.now = new Date("2026-03-03T04:00:00.000Z");
  await taking(async (bound, input) => { savePrefs(memory, person(), "project", { enabled: false }); return bound.disable(input); }).upkeep(person(null), {});
  savePrefs(memory, person(), "project", { enabled: true });
  clock.now = new Date("2026-03-04T04:00:00.000Z"); await memory.upkeep(person(null), {});
  assert.deepEqual(env.ledger().changesOf(ends.memory_id).map(change => change.kind).sort(), ["auto_disabled", "kept"]);
});

test("nights that fail in the same place leave one open step for each memory", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-06-01T08:00:00.000Z") }, env = await memoryHome(t, clock), memory = await env.open(), stop = async (): Promise<never> => { throw new Error("not taken"); };
  const keep = await env.automatic(memory, "twice-keep", "project", "发布前先跑全量回归", "convention"), drop = await env.automatic(memory, "twice-drop", "project", "发布之前先跑全量回归", "convention");
  const lapsing = (await memory.write(person(null), { text: "回复用中文", kind: "convention", expires_at: "2026-08-01T00:00:00.000Z" })).memory!;
  const failing = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, update: stop, disable: stop })) });
  const steps = () => env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }).map(row => (row.body as { memory_id: string }).memory_id).sort();
  for (const after of [0, 100, 101]) {
    clock.now = new Date(Date.parse("2026-06-01T08:00:00.000Z") + after * 86_400_000);
    await assert.rejects(failing.upkeep(person(), { tidy: async (_entries, spaces) => ({ duplicates: spaces.includes("project-a") ? [[keep.memory_id, drop.memory_id]] : [], conflicts: [] }) }), /not taken/);
  }
  assert.deepEqual(steps(), [lapsing.memory_id, keep.memory_id].sort());
});

test("a duplicate whose merge failed is asked about again the next night", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") }, env = await memoryHome(t, clock), memory = await env.open();
  const keep = await env.automatic(memory, "again-keep", "project", "发布前先跑全量回归", "convention"), drop = await env.automatic(memory, "again-drop", "project", "发布之前先跑全量回归", "convention");
  let asked = 0; const tidy = async () => { asked++; return { duplicates: [[keep.memory_id, drop.memory_id]] as [string, string][], conflicts: [] }; };
  const failing = new MemoryService({ access: openAccess, ledger: env.ledger(), now: () => clock.now, backend: observeMemoryBackend(env.raw(), bound => ({ ...bound, previewMutation: async () => { throw new Error("cannot be asked about now"); } })) });
  await assert.rejects(failing.upkeep(person(), { tidy }), /cannot be asked about now/);
  assert.equal((await memory.upkeep(person(), { tidy })).merged, 1);
  await memory.upkeep(person(), { tidy });
  assert.equal(asked, 2, "and once settled, not again");
});

for (const later of ["edit", "forget"] as const) test(`merge undo after an interrupted final receipt preserves a later ${later}`, { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  let memory = await env.open();
  const keep = await env.automatic(memory, "later-keep", "project", "发布前先跑全量回归", "convention");
  const drop = await env.automatic(memory, "later-drop", "project", "发布之前先跑全量回归", "convention");
  await memory.upkeep(person(), { tidy: async () => ({ duplicates: [[keep.memory_id, drop.memory_id]], conflicts: [] }) });
  // MEM-19: a finished upkeep step never keeps the words it merged.
  for (const row of env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID)) {
    const serialized = JSON.stringify(row.body);
    assert.doesNotMatch(serialized, /发布前先跑全量回归|发布之前先跑全量回归/);
  }
  const merge = (await memory.changes(person())).find(change => change.kind === "merged")!;
  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.change_id === merge.change_id && record.state === "undone") throw new Error("final undo receipt interrupted");
    return save(record);
  });
  await assert.rejects(memory.undo({ ...person(), operation_id: "undo-before-later-action" }, merge.change_id), /receipt interrupted/);
  fault.mock.restore();
  const restored = (await env.raw().list()).find(entry => entry.memory_id !== keep.memory_id)!;
  await memory.change(person(), { memory_id: restored.memory_id, expected_version: restored.version,
    action: later === "edit" ? "update" : "remove", ...(later === "edit" ? { text: "人工后续决定：发布前做专项审阅" } : {}) });
  const before = await env.raw().list();
  await env.close(); memory = await env.open();
  if (later === "edit") assert.equal((await memory.undo({ ...person(), operation_id: "retry-after-edit" }, merge.change_id)).change.state, "undone");
  else {
    const refs = ["later-drop:input-1", "later-drop:input-2"].map(event_id => ({ event_id, version: "1" }));
    assert.equal(memory.sourceAllowed(LOCAL_PERSON_ACTOR_ID, refs), false);
    await assert.rejects(memory.undo({ ...person(), operation_id: "retry-after-forget" }, merge.change_id), { code: "memory.invalid", text_key: "workbench.memory.error.undo-unavailable" });
  }
  assert.deepEqual(await env.raw().list(), before, "retry neither changes the later decision nor creates a second copy");
});

test("MEM-10 MEM-19 automatic changes record structured policy version and trigger_evidence, stay undoable across multi-day upkeep windows, and scrub trigger_evidence on forgetting", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-01T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();

  // 1. Automatic promotion (gate) records structured policy + source trigger_evidence; undoing removal scrubs trigger_evidence.
  const promoted = await env.automatic(memory, "auto-gate-ev", "project", "接口错误码统一用小写下划线", "convention");
  const gateChange = (await memory.changes(person())).find(item => item.memory_id === promoted.memory_id && item.kind === "auto_kept")!;
  assert.deepEqual(gateChange.policy, { policy: "memory.write-gate", version: 1 });
  assert.equal(gateChange.rule, "Auto-remember · Rule v1");
  assert.ok(gateChange.trigger_evidence && gateChange.trigger_evidence.length >= 2);
  assert.deepEqual([...new Set(gateChange.trigger_evidence!.map(ev => `${ev.kind} ${typeof ev.ref === "object" ? ev.ref?.kind : ""}`))], ["said memory-source", "work work"], "their words, and the work they were said in");
  const undoneGate = await memory.undo({ ...person(), operation_id: "undo-auto-gate-ev" }, gateChange.change_id);
  assert.equal(undoneGate.change.state, "undone");
  assert.equal(undoneGate.change.text, "");
  assert.equal(undoneGate.change.trigger_evidence, undefined);

  // 2. Upkeep (Dreaming) automatic changes: switched off for a gone basis, resumed, merged, expired all carry policy + trigger_evidence.
  const anchored = (await keep(memory, assistant("work-obj"), {
    text: "接口契约参考规范页",
    said: "接口契约参考规范页",
    rests_on: { kind: "page", id: "spec-page-7" },
  })).memory!;
  const expiring = (await memory.write(person(), {
    text: "九月中旬冻结旧接口",
    kind: "fact",
    expires_at: "2026-09-10T00:00:00.000Z",
  })).memory!;
  const keepDup = await env.automatic(memory, "dup-keep-ev", "project", "所有日志统一输出结构化 JSON", "convention");
  clock.now = new Date("2026-09-02T08:00:00.000Z");
  const dropDup = await env.automatic(memory, "dup-drop-ev", "project", "所有日志统一输出结构化的 JSON", "convention");

  clock.now = new Date("2026-09-15T08:00:00.000Z");
  const firstPass = await memory.upkeep(person(), {
    objectState: async ref => ref.id === "spec-page-7" ? "missing" : "ok",
    tidy: async () => ({ duplicates: [[keepDup.memory_id, dropDup.memory_id]], conflicts: [] }),
  });
  assert.equal(firstPass.basis_gone, 1);
  assert.equal(firstPass.expired, 1);
  assert.equal(firstPass.merged, 1);

  clock.now = new Date("2026-09-20T08:00:00.000Z");
  const secondPass = await memory.upkeep(person(), {
    objectState: async () => "ok",
  });
  assert.equal(secondPass.resumed, 1);

  // Advance >90 days: SDK count-based history has no TTL, so the earlier merge remains undoable, and nothing is switched off for not being used.
  clock.now = new Date("2026-12-25T08:00:00.000Z");
  await memory.upkeep(person(), {});

  const changes = await memory.changes(person(), { limit: 50 });
  const pausedChange = changes.find(item => item.memory_id === anchored.memory_id && item.kind === "auto_disabled")!;
  const resumedChange = changes.find(item => item.memory_id === anchored.memory_id && item.kind === "resumed")!;
  const expiredChange = changes.find(item => item.memory_id === expiring.memory_id && item.kind === "auto_disabled")!;
  const mergedChange = changes.find(item => item.memory_id === keepDup.memory_id && item.kind === "merged")!;
  assert.equal(changes.some(item => item.memory_id === keepDup.memory_id && item.kind === "auto_disabled"), false);

  for (const auto of [pausedChange, resumedChange, expiredChange, mergedChange]) {
    assert.equal(auto.rule, "Upkeep · Rule v1");
    assert.deepEqual(auto.policy, { policy: "memory.upkeep", version: 1 });
    assert.ok(auto.trigger_evidence && auto.trigger_evidence.length >= 1, `missing trigger_evidence on ${auto.kind}`);
  }
  assert.equal(pausedChange.trigger_evidence![0]!.kind, "object");
  assert.equal(resumedChange.trigger_evidence![0]!.kind, "object");
  assert.equal(expiredChange.trigger_evidence![0]!.kind, "expiry");
  assert.deepEqual(mergedChange.trigger_evidence![0]!.ref, { kind: "memory", id: dropDup.memory_id, revision: String(dropDup.version) });

  // Undone more than 90 days after it was made.
  assert.equal((await memory.undo({ ...person(), operation_id: "undo-merge-after-90d" }, mergedChange.change_id)).change.state, "undone");
  assert.equal((await memory.list(person(), { spaces: ["project-a"] })).items.filter(item => item.text.includes("结构化")).length, 2);

  // Removing a memory scrubs trigger_evidence alongside text and reason in recent changes.
  const latestAnchored = (await memory.list(person(), { spaces: ["project-a"] })).items.find(item => item.memory_id === anchored.memory_id)!;
  await memory.change({ ...person(), operation_id: "forget-anchored-ev" }, { action: "remove", memory_id: anchored.memory_id, expected_version: latestAnchored.version });
  const afterForget = (await memory.changes(person(), { limit: 50 })).filter(item => item.memory_id === anchored.memory_id);
  assert.ok(afterForget.length >= 2);
  for (const scrubbed of afterForget) {
    assert.equal(scrubbed.text, "");
    assert.equal(scrubbed.reason, null);
    assert.equal(scrubbed.trigger_evidence, undefined);
  }
});

test("F-horiz-runtime-18: upkeep recovers pending steps across all enabled scopes before starting new maintenance steps", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  t.mock.timers.enable({ apis: ["Date"], now: clock.now.getTime() });
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  await memory.write(person(), { text: "项目发布核对清单", rests_on: { kind: "page", id: "project-release" } });
  await memory.write(person(), { spaces: ["*"], text: "九月底前的临时提醒", kind: "fact", expires_at: "2026-10-01T00:00:00.000Z" });

  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.kind === "auto_disabled") throw new Error("pending project receipt");
    return save(record);
  });
  await assert.rejects(
    memory.upkeep(person(), { objectState: async ref => ref.id === "project-release" ? "missing" : "ok" }),
    /pending project receipt/,
  );
  fault.mock.restore();
  clock.now = new Date("2026-10-02T00:00:00.000Z");
  t.mock.timers.setTime(clock.now.getTime());

  const report = await memory.upkeep(person(null), { objectState: async ref => ref.id === "project-release" ? "missing" : "ok" });
  assert.equal(report.basis_gone, 1);
  assert.equal(report.expired, 1);
  assert.deepEqual(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }), []);
});

test("F-horiz-runtime-18: purging a deleted project clears its upkeep-pending steps so remaining scopes keep running", { timeout: 60_000 }, async t => {
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  t.mock.timers.enable({ apis: ["Date"], now: clock.now.getTime() });
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  await memory.write(person(), { text: "将随项目删除的记忆", rests_on: { kind: "page", id: "project-release" } });
  await memory.write(person(), { spaces: ["*"], text: "个人过期记忆", kind: "fact", expires_at: "2026-10-01T00:00:00.000Z" });

  const save = env.ledger().saveChange.bind(env.ledger());
  const fault = t.mock.method(env.ledger(), "saveChange", (record: Parameters<typeof save>[0]) => {
    if (record.kind === "auto_disabled") throw new Error("pending project receipt");
    return save(record);
  });
  await assert.rejects(
    memory.upkeep(person(), { objectState: async ref => ref.id === "project-release" ? "missing" : "ok" }),
    /pending project receipt/,
  );
  fault.mock.restore();
  clock.now = new Date("2026-10-02T00:00:00.000Z");
  t.mock.timers.setTime(clock.now.getTime());

  await purgeProjectMemories(
    { backend: env.raw(), ledger: env.ledger(), caller: { ...person("project-a"), operation_id: "delete-project-a-upkeep" } },
    "project-a",
  );
  assert.deepEqual(env.ledger().tasks("upkeep-step", LOCAL_PERSON_ACTOR_ID, { state: "pending" }), []);

  const report = await memory.upkeep(person(null), {});
  assert.equal(report.expired, 1);
});

// Daily upkeep keys name the local day the upkeep is for. The UTC date of a catch-up and of the next four o'clock can be the
// same day east of UTC, and a key shared that way kept every later night out of the queue until the Host restarted.
function upkeepQueue() {
  const tasks = new Map<string, AgentScheduledTask>(), queued: string[] = [];
  const schedule = { find: (key: string) => tasks.get(key) ?? null,
    async enqueue(input: { key: string; session_id: string; kind: string; payload: Record<string, unknown>; due_at: string }) {
      const task: AgentScheduledTask = { task_id: input.key, key: input.key, session_id: input.session_id, kind: input.kind, payload: input.payload,
        due_at: input.due_at, state: "queued", attempts: 0, runs: 0 };
      tasks.set(input.key, task); queued.push(`${input.key} @ ${input.due_at}`); return task;
    } };
  const queue = (after: string, lastAt: string | undefined, current?: string) => queueMemoryUpkeep({ schedule, kind: "memory.upkeep", after: new Date(after),
    lastAt, now: new Date(after), ...(current ? { current } : {}), session: async () => "upkeep-session", assertCurrent() {} });
  const settle = (key: string, state: AgentScheduledTask["state"]) => { tasks.set(key, { ...tasks.get(key)!, state }); };
  return { queue, settle, queued };
}
function inZone(t: { after(fn: () => void): void }, zone: string) {
  const was = process.env.TZ; process.env.TZ = zone;
  t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
}

test("east of UTC, a catch-up after ten in the morning still leaves the next nights queued", async t => {
  inZone(t, "Asia/Shanghai");
  const q = upkeepQueue();
  // First start at 10:00 local (02:00 UTC): no upkeep yet, so a catch-up soon after start.
  await q.queue("2026-12-02T02:00:00.000Z", undefined);
  assert.deepEqual(q.queued, ["memory-upkeep:catch-up:2026-12-02 @ 2026-12-02T02:01:00.000Z"]);
  // The catch-up runs and queues four o'clock tomorrow local time — the same UTC date as the catch-up.
  await runMemoryUpkeepTask(async () => undefined,
    () => q.queue("2026-12-02T02:01:30.000Z", "2026-12-02T02:01:20.000Z", "memory-upkeep:catch-up:2026-12-02"), error => assert.fail(String(error)));
  q.settle("memory-upkeep:catch-up:2026-12-02", "done");
  assert.equal(q.queued[1], "memory-upkeep:2026-12-03 @ 2026-12-02T20:00:00.000Z");
  // That night's upkeep queues the next one, and so on.
  await runMemoryUpkeepTask(async () => undefined,
    () => q.queue("2026-12-02T20:00:40.000Z", "2026-12-02T20:00:30.000Z", "memory-upkeep:2026-12-03"), error => assert.fail(String(error)));
  q.settle("memory-upkeep:2026-12-03", "done");
  assert.equal(q.queued[2], "memory-upkeep:2026-12-04 @ 2026-12-03T20:00:00.000Z");
  // A restart while the next night is waiting adds nothing.
  await q.queue("2026-12-03T09:00:00.000Z", "2026-12-02T20:00:30.000Z");
  assert.equal(q.queued.length, 3);
});

test("an upkeep that fails still queues the next one, and a failed catch-up falls back to four o'clock", async t => {
  inZone(t, "Asia/Shanghai");
  const q = upkeepQueue(), warned: unknown[] = [];
  await q.queue("2026-12-02T02:00:00.000Z", undefined);
  // The catch-up itself is still running when it asks for its successor: it does not count as the one waiting.
  await assert.rejects(runMemoryUpkeepTask(async () => { throw new Error("upkeep failed"); },
    () => q.queue("2026-12-02T02:01:30.000Z", undefined, "memory-upkeep:catch-up:2026-12-02"), error => warned.push(error)), /upkeep failed/,
    "the failure still reaches the queue, which retries or records it");
  assert.equal(q.queued[1], "memory-upkeep:2026-12-03 @ 2026-12-02T20:00:00.000Z");
  q.settle("memory-upkeep:catch-up:2026-12-02", "failed");
  // A restart the same day after that failed catch-up: today's catch-up is spent, tomorrow's four o'clock is already waiting.
  await q.queue("2026-12-02T05:00:00.000Z", undefined);
  assert.equal(q.queued.length, 2);
  // Four o'clock fails too: the night after is queued all the same, and a failure to queue is reported without hiding the first.
  q.settle("memory-upkeep:2026-12-03", "running");
  await assert.rejects(runMemoryUpkeepTask(async () => { throw new Error("upkeep failed again"); },
    () => q.queue("2026-12-02T20:00:40.000Z", undefined, "memory-upkeep:2026-12-03"), error => warned.push(error)), /upkeep failed again/);
  assert.deepEqual(q.queued.slice(2), ["memory-upkeep:catch-up:2026-12-03 @ 2026-12-02T20:01:40.000Z"],
    "still more than a day without upkeep: a catch-up for the new local day");
  await assert.rejects(runMemoryUpkeepTask(async () => { throw new Error("upkeep failed"); }, async () => { throw new Error("queue closed"); },
    error => warned.push(error)), /upkeep failed/);
  assert.deepEqual(warned.map(error => (error as Error).message), ["queue closed"]);
});

const sortedMemories = async (client: BoundActionClient, space: string): Promise<MemoryManagementItem[]> =>
  (await client.invoke(memoryActions.page, { spaces: [space] })).items.sort((a, b) => a.memory_id.localeCompare(b.memory_id));

function assertImportedEntries(imported: MemoryManagementItem[], pack: MemoryExportPackage, projectId: string): void {
  assert.equal(imported.length, pack.entries.length);
  for (const entry of pack.entries) {
    const item = imported.find(one => one.text === entry.text);
    assert.ok(item);
    assert.deepEqual(item.spaces, [projectId]);
    assert.equal(item.kind, entry.kind);
    assert.equal(item.source, entry.source === "auto" ? "auto" : "imported");
    assert.equal(item.basis, entry.basis, "import keeps the original basis rather than inventing evidence");
    assert.equal(item.approved_by, null, "import does not invent a person or policy approval");
    assert.deepEqual(item.evidence, []);
    assert.match(item.origin, /导入/u);
    assert.ok(item.origin.endsWith(entry.origin));
    assert.deepEqual(item.classification, entry.classification);
    assert.equal(item.expires_at, entry.expires_at);
    assert.deepEqual(item.applies, entry.applies);
    assert.equal(item.state, "active");
    assert.equal(item.version, 1);
  }
}

async function seedRoundtripMemories(t: Parameters<typeof serveHomeRuntime>[0]) {
  const f = await serveHomeRuntime(t);
  const project = await f.project("当前记忆包的目标项目");
  const client = bindActionClient(f.host.actionClient(project.reference), () => runtimePerson(MEMORY_PERMISSIONS, project.project_id));
  const expiry = new Date(Date.now() + 3 * 86_400_000).toISOString();
  for (const request of [
    { text: "交付说明先列结论和可核对依据", kind: "preference" as const,
      classification: { scenes: ["assistant", "common"], lifecycle: "long-term" as const }, expires_at: null },
    { text: "本轮周报提交前复核引用的出处", kind: "convention" as const, applies: { task: "提交本轮周报时" },
      classification: { scenes: ["coding"], lifecycle: "short-term" as const }, expires_at: expiry },
  ]) assert.equal((await client.invoke(memoryActions.write, { spaces: ["personal"], ...request })).outcome, "written");
  await client.invoke(memoryActions.write, { text: "目标项目的原有约定必须保留", kind: "convention" });
  const source = await sortedMemories(client, "personal");
  const before = await sortedMemories(client, project.project_id);
  const exported = await f.request("/api/memory/export", { method: "POST", body: { spaces: ["personal"] } });
  assert.equal(exported.status, 200);
  const { package: pack } = await exported.json() as { package: MemoryExportPackage };
  assert.equal(pack.format, "molis.memory");
  assert.equal(pack.version, 1);
  assert.equal(pack.entries.length, source.length);
  for (const item of source) {
    const entry = pack.entries.find(one => one.text === item.text);
    assert.ok(entry);
    assert.deepEqual(entry.classification, item.classification);
    assert.equal(entry.kind, item.kind);
    assert.equal(entry.expires_at, item.expires_at);
    assert.deepEqual(entry.applies, item.applies);
    assert.equal(entry.basis, item.basis);
    assert.equal(entry.source, item.source);
    assert.equal(entry.origin, item.origin);
  }
  assert.equal(pack.entries.find(one => one.expires_at !== null)?.expires_at, expiry, "exported package retains the absolute deadline");
  return { f, project, client, pack, source, before };
}

test("MEM-PAGE-03 personal-to-project /api/memory/import roundtrip skips repeat without changing originals or history", { timeout: 60_000 }, async t => {
  const { f, project, client, pack, source, before } = await seedRoundtripMemories(t);
  const importPath = `/projects/${project.project_id}/api/memory/import`;

  const firstResp = await f.request(importPath, { method: "POST", body: { spaces: [project.project_id], package: pack, operation_id: randomUUID() } });
  assert.equal(firstResp.status, 200);
  assert.deepEqual(await firstResp.json(), { written: 2, skipped: 0, refused: 0 });
  const first = await sortedMemories(client, project.project_id);
  const imported = first.filter(one => !before.some(old => old.memory_id === one.memory_id));
  assertImportedEntries(imported, pack, project.project_id);
  assert.deepEqual(first.filter(one => before.some(old => old.memory_id === one.memory_id)), before);
  const changes = await client.invoke(memoryActions.changes, { limit: 50 });
  const histories = await Promise.all(imported.map(one => client.invoke(memoryActions.history, { memory_id: one.memory_id })));

  // Second distinct import decision skips repeats without modifying project entries, personal originals, changes or history.
  const repeatResp = await f.request(importPath, { method: "POST", body: { spaces: [project.project_id], package: pack, operation_id: randomUUID() } });
  assert.equal(repeatResp.status, 200);
  assert.deepEqual(await repeatResp.json(), { written: 0, skipped: 2, refused: 0 });
  assert.deepEqual(await sortedMemories(client, project.project_id), first, "a second import does not replace or bump existing entries");
  assert.deepEqual(await sortedMemories(client, "personal"), source, "export and import leave personal originals unchanged");
  assert.deepEqual(await client.invoke(memoryActions.changes, { limit: 50 }), changes);
  assert.deepEqual(await Promise.all(imported.map(one => client.invoke(memoryActions.history, { memory_id: one.memory_id }))), histories);
});

test("MEM-PAGE-03 damaged package writes nothing and committed /api/memory/import retries idempotently across Home reopen", { timeout: 60_000 }, async t => {
  const { f, project, client, pack, source, before } = await seedRoundtripMemories(t);
  const importPath = `/projects/${project.project_id}/api/memory/import`;

  // Damaged package: refused whole with zero writes to project, personal, or change log.
  const damaged = { ...pack, entries: [...pack.entries.map(one => ({ ...one, text: one.text + "（损坏包不得写入）" })), { ...pack.entries[0], text: "" }] };
  const changesBefore = await client.invoke(memoryActions.changes, { limit: 50 });
  const badResp = await f.request(importPath, { method: "POST", body: { spaces: [project.project_id], package: damaged, operation_id: randomUUID() } });
  assert.equal(badResp.status, 400);
  const badBody = await badResp.json() as { code: string; text_key: string; text_args: unknown };
  assert.deepEqual([badBody.code, badBody.text_key, badBody.text_args],
    ["memory.invalid", "workbench.memory.error.import-text", { position: damaged.entries.length }]);
  assert.deepEqual(await sortedMemories(client, project.project_id), before);
  assert.deepEqual(await sortedMemories(client, "personal"), source);
  assert.deepEqual(await client.invoke(memoryActions.changes, { limit: 50 }), changesBefore);

  // Committed-but-lost reply: Host commits, HTTP transport reports failure, retrying same operation_id with fresh HTTP idempotency key succeeds without duplicates.
  const originalImport = MemoryService.prototype.importPackage;
  const outcomes: MemoryImportResult[] = [];
  const operations: Array<string | undefined> = [];
  let loseReply = true;
  t.mock.method(MemoryService.prototype, "importPackage", async function(this: MemoryService, ...args: Parameters<MemoryService["importPackage"]>) {
    const result = await originalImport.apply(this, args);
    outcomes.push(structuredClone(result));
    operations.push(args[0].operation_id);
    if (loseReply) { loseReply = false; throw new Error("Committed import response unavailable"); }
    return result;
  });

  const opId = randomUUID();
  const lostResp = await f.request(importPath, { method: "POST", body: { spaces: [project.project_id], package: pack, operation_id: opId } });
  assert.ok(lostResp.status >= 400, `lost reply must fail HTTP response (${lostResp.status})`);
  assert.deepEqual(outcomes, [{ written: 2, skipped: 0, refused: 0 }], "the fault follows the real complete submission");
  const committed = await sortedMemories(client, project.project_id);
  const imported = committed.filter(one => !before.some(old => old.memory_id === one.memory_id));
  assert.equal(imported.length, 2, "the real Host committed even though the HTTP caller received a failure");
  const changes = await client.invoke(memoryActions.changes, { limit: 50 });
  const histories = await Promise.all(imported.map(one => client.invoke(memoryActions.history, { memory_id: one.memory_id })));

  // Retry with the exact same operation_id and package (f.request sends a fresh x-molis-work-idempotency-key).
  const retryResp = await f.request(importPath, { method: "POST", body: { spaces: [project.project_id], package: pack, operation_id: opId } });
  assert.equal(retryResp.status, 200);
  assert.deepEqual(await retryResp.json(), { written: 2, skipped: 0, refused: 0 });
  assert.deepEqual(outcomes, [{ written: 2, skipped: 0, refused: 0 }, { written: 2, skipped: 0, refused: 0 }]);
  assert.deepEqual(operations, [opId, opId]);
  assert.deepEqual(await sortedMemories(client, project.project_id), committed);
  assert.deepEqual(await client.invoke(memoryActions.changes, { limit: 50 }), changes);
  assert.deepEqual(await Promise.all(imported.map(one => client.invoke(memoryActions.history, { memory_id: one.memory_id }))), histories);
  assertImportedEntries(imported, pack, project.project_id);

  // Close Host and reopen the same Home: committed items, personal originals, changes and histories all survive cleanly.
  await f.host.close();
  const reopened = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  try {
    served = await serveTestHost(null, { home: f.home, host: reopened });
    const read = bindActionClient(reopened.actionClient(project.reference), () => runtimePerson(MEMORY_PERMISSIONS, project.project_id));
    assert.deepEqual(await sortedMemories(read, project.project_id), committed);
    assert.deepEqual(await sortedMemories(read, "personal"), source);
    assert.deepEqual(await read.invoke(memoryActions.changes, { limit: 50 }), changes);
    assert.deepEqual(await Promise.all(imported.map(one => read.invoke(memoryActions.history, { memory_id: one.memory_id }))), histories);
    const reopenedRetry = await fetch(`${served.origin}${importPath}`, {
      method: "POST",
      headers: { origin: served.origin, "content-type": "application/json", "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ spaces: [project.project_id], package: pack, operation_id: opId }),
    });
    assert.equal(reopenedRetry.status, 200);
    assert.deepEqual(await reopenedRetry.json(), { written: 2, skipped: 0, refused: 0 });
    assert.deepEqual(await sortedMemories(read, project.project_id), committed, "retrying the same operation_id after Home reopen stays idempotent");
  } finally {
    await served?.close();
    await reopened.close();
  }
});

test("memory page resolves every distinct object through its owner and only omits unreadable ones", async () => {
  const objects = Array.from({ length: 41 }, (_, i) => ({ plugin_id: "owner", kind: "doc", id: String(i) }));
  const title = "a".repeat(79) + "😀", reads: string[] = [];
  const client = {
    discover: () => [{ provider: { plugin_id: "owner", provider_id: "docs", title: "Documents" }, availability: { available: true },
      action: { subject_kinds: ["doc"], input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE } }],
    async invoke(_context: unknown, _reader: unknown, { subject_id }: { subject_id: string }) {
      reads.push(subject_id);
      if (subject_id === "1") throw new Error("unreadable");
      return { title: subject_id === "0" ? title : "Document " + subject_id };
    },
  };
  const host = { homeActionClient: () => client } as unknown as MolisWorkLocalHost;
  const titles = await objectTitles(host, undefined, [...objects, objects[0]!], { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });
  assert.equal(titles[memoryObjectKey(objects[40]!)]?.title, "Document 40");
  assert.equal(titles[memoryObjectKey(objects[0]!)]?.title, title);
  assert.equal(titles[memoryObjectKey(objects[1]!)], undefined);
  assert.deepEqual(reads, objects.map(object => object.id));
});

test("PR-07 / P0-13: runUpkeep propagates AbortSignal, stops subsequent projects, and writes zero observation rows after abort (C-09)", async t => {
  const { existsSync } = await import("node:fs");
  const { openExistingHomeBlockDatabase, homeSqlitePath } = await import("@molis-ai/molis-work-storage");
  const clock = { now: new Date("2026-09-30T08:00:00.000Z") };
  const env = await memoryHome(t, clock);
  const memory = await env.open();
  await memory.write(person(null), { spaces: ["*"], text: "个人记忆一" });
  await memory.write(person(null), { spaces: ["*"], text: "个人记忆二" });
  await memory.write(person("project-a"), { text: "项目记忆一" });
  await memory.write(person("project-a"), { text: "项目记忆二" });

  const controller = new AbortController();
  const seenSignals: Array<AbortSignal | undefined> = [];
  let generateCalls = 0;
  const host = {
    projects: () => [],
    homeActionClient: () => ({ discover: async () => [], invoke: async () => ({}) }),
    actionClient: () => ({ discover: async () => [], invoke: async () => ({}) }),
  } as unknown as MolisWorkLocalHost;

  await assert.rejects(
    runUpkeep(memory, {
      homeDirectory: env.home,
      localHost: host,
      caller: { ...person(null), signal: controller.signal },
      signal: controller.signal,
      generate: async (_prompt, options) => {
        generateCalls += 1;
        seenSignals.push(options?.signal);
        controller.abort(new Error("caller cancelled"));
        return {
          state: "completed",
          run_ref: { kind: "run", id: "tidy-aborted", revision: 1 },
          configuredModel: "fake",
          reportedModels: [],
          usage: [],
          attempts: [],
          value: "not structured json",
          structured: undefined,
          kept: "structure_invalid",
          validateResult: () => {},
        };
      },
    }),
    (error: unknown) => error instanceof Error && (/caller cancelled/i.test(error.message) || error.name === "AbortError" || (error as { code?: string }).code === "actions.cancelled"),
  );

  assert.equal(generateCalls, 1, "subsequent projects must not dispatch after abort");
  assert.equal(seenSignals[0]?.aborted, true, "generate must receive the caller AbortSignal");
  const observationFile = homeSqlitePath(env.home, "observation");
  if (existsSync(observationFile)) {
    const db = openExistingHomeBlockDatabase(env.home, { block: "observation", owner: "test", schema: "" }, { allowUnbound: true });
    try {
      const table = db?.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'observation_events'").get();
      if (table) {
        const count = (db!.prepare("SELECT COUNT(*) AS n FROM observation_events WHERE fact = 'agent.reply'").get() as { n: number }).n;
        assert.equal(count, 0, "aborted upkeep must write zero agent.reply rows");
      }
    } finally {
      db?.close();
    }
  }
});

test("B-05 promoted memory extraction, tidy pair parsing, and upkeep slot rules stay pure and deterministic", t => {
  inZone(t, "Asia/Shanghai");
  const request: Pick<AgentMemoryExtractionRequest, "slots" | "sources" | "context"> = {
    sources: [{ event_id: "e1", version: "1", text: "Use concise diffs", occurred_at_ms: 1, speaker: { kind: "person", id: "u1" }, derivation: "original" }],
    slots: [
      { id: "new:pref:0", scope: "user", owner: "u1", origin: "test", meta: { kind: "preference", source: "accepted" } },
      { id: "new:pref:1", scope: "user", owner: "u1", origin: "test", meta: { kind: "preference", source: "accepted" } },
      { id: "new:pref:2", scope: "user", owner: "u1", origin: "test", meta: { kind: "preference", source: "accepted" } },
      { id: "replace:mem-1:pref", scope: "user", owner: "u1", origin: "test", meta: { kind: "preference", source: "accepted" }, replacement: { memory_id: "mem-1", expected_version: 2 } },
    ],
    context: {
      replaying: false,
      existing: [{ memory_id: "mem-1", version: 2, used_in: "everywhere", kind: "preference", text: "Always use dark mode" }],
    },
  };
  const { slots, payload } = prepareMemoryExtraction(request);
  assert.equal(payload.destinations.length, 2);
  assert.deepEqual(payload.destinations[0], { slots: { preference: "new:preference" } });
  assert.deepEqual(payload.destinations[1], { replacement: "m0", slots: { preference: "m0:preference" } });
  const projected = projectMemoryExtractionDrafts(request, slots, [
    // Replacement returned first by model must sort last (D-18).
    { slot_id: "m0:preference", text: "Prefer light mode", suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: "light" }] },
    // Duplicate of existing memory is filtered out.
    { slot_id: "new:preference", text: "Always use dark mode.", suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: "dark" }] },
    // Distinct new draft keeps blank applies_when stripped and sorts ahead of replacement.
    { slot_id: "new:preference", text: "Use concise diffs", applies_when: { task: " " }, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: "concise" }] },
  ]);
  assert.deepEqual(projected.map(d => ({ slot_id: d.slot_id, text: d.text, applies_when: d.applies_when })), [
    { slot_id: "new:pref:1", text: "Use concise diffs", applies_when: undefined },
    { slot_id: "replace:mem-1:pref", text: "Prefer light mode", applies_when: undefined },
  ]);

  assert.equal(parseMemoryTidyPairs(undefined), null);
  assert.deepEqual(parseMemoryTidyPairs({
    duplicates: [["a", "b"], ["only-one"], [1, "x"]],
    conflicts: [{ a: "a", b: "c", why: "opposites" }, { a: "d", b: "e" }, { a: 1, b: "f" }],
  }), {
    duplicates: [["a", "b"]],
    conflicts: [{ a: "a", b: "c", why: "opposites" }, { a: "d", b: "e", why: "" }],
  });

  const now = new Date("2026-12-02T02:00:00.000Z");
  assert.deepEqual(memoryUpkeepSlots(now, "2026-12-01T20:00:00.000Z", now).map(slot => slot.key), ["memory-upkeep:2026-12-03"]);
  assert.deepEqual(memoryUpkeepSlots(now, undefined, now).map(slot => slot.key), ["memory-upkeep:catch-up:2026-12-02", "memory-upkeep:2026-12-03"]);
});
