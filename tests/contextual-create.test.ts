import assert from "node:assert/strict";
import test from "node:test";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createChosen, dropDestinations, draftIntake, findTargets, makeConfirmed, putInto, handleContextualHttp, intakeKey, molisWorkHostProjectReference, undoCreated, type DraftPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionError, FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, takesSelectedText, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import { contextualCandidates, fragmentCandidates } from "../apps/local-host/dist/contextual/ranking.js";
/** Drafting sets no clock of its own (SUP-06): every draft is given the signal that ends it; nothing here cancels it. */
const live = new AbortController().signal;

/**
 * W4-1 (specs/context-program §21, quick-create §8 point 3, AC Q02/Q04/Q08): a creation entry chosen on the bar is drafted and,
 * when its owner declared how it is undone, made at once; 「撤销」 is the owner's own undo, spent once, refused by the owner
 * when the Item changed since. Without an undo, as a proposal or with a field left to fill, it is a draft for a card.
 */
const OWNER = { project: "s1", actor: "user" };
const ports: DraftPorts = { instruction: () => ({ system: "DRAFT-INSTRUCTION" }), screen: screenModelMaterial, today: () => "2026-10-18" };
const PASSAGE = "下周三前完成新手引导改版，周五发给二十个老用户试用并收集反馈。";
const focus = (context_id: string, text = PASSAGE): SurfaceFocus => ({ context_id, plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", activity: "selecting", granularity: "range",
  object: { kind: "pages_document", id: "doc-1", version: 3, title: "留存计划" }, targets: [{ kind: "text_range", role: "paragraph", text }] });

test("W4-1 Q02/Q04/Q08: 记成待办 and 记下灵光 are creation entries, made at once and taken back only while unchanged", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "contextual-create-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Create", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["lingguang:read", "lingguang:write", "todo:read", "todo:write"] };
  const client = host.actionClient(ref);
  const actions = { discover: () => client.discover(caller), invoke: (reference: ActionReference, input: unknown) => client.invoke(caller, reference, input) };
  const invoke = <O>(capability_id: string, input: unknown) => actions.invoke({ capability_id }, input) as Promise<O>;
  try {
    const directory = await actions.discover();
    // The offers queries only prepare now: the bar shows each entry once, as a creation entry.
    const fragmentTitles = fragmentCandidates(directory, focus("c0")).map(item => item.title);
    assert.ok(!fragmentTitles.includes("添加为待办") && !fragmentTitles.includes("记下灵光"), fragmentTitles.join(" / "));
    const entries = contextualCandidates(directory, focus("c0")).filter(item => item.origin === "intake");
    const keyOf = (verb: string, at: SurfaceFocus) => contextualCandidates(directory, at).find(item => item.origin === "intake" && item.title === verb)!.key;
    assert.ok(entries.some(item => item.title === "添加为待办") && entries.some(item => item.title === "记下灵光"), entries.map(item => item.title).join(" / "));
    // Dragged (119-4): what the bar recommends first, another plugin's before the one the words come from, and which can be made by letting go.
    const drop = (at: SurfaceFocus, recommended: string[] = []) => dropDestinations(directory, at, undefined, recommended);
    const dropped = drop(focus("c0")).find(item => item.title === "添加为待办")!, own = { ...focus("c0"), plugin_id: dropped.plugin_id! };
    assert.equal(dropped.at_once, true, "its owner declared the undo");
    assert.equal(drop(own).at(-1)!.key, dropped.key);
    assert.equal(drop(own, [dropped.key])[0]!.key, dropped.key);
    const unmade = directory.filter(view => view.action.undo === undefined || view.action.intake === undefined);
    assert.ok(dropDestinations([...unmade, ...directory.filter(view => view.action.intake && view.action.undo).map(view => ({ ...view, action: { ...view.action, undo: undefined } }))], focus("c0"), undefined, [])
      .every(item => item.at_once === undefined), "without an undo it is shown before it is made");
    const create = (verb: string, at: SurfaceFocus, request: string) => createChosen(OWNER, directory, at, undefined, keyOf(verb, at), request, { actions, ports, signal: live });

    // 记下灵光: made at once from the provider's own prepare, once per request, with verbatim body and structured source (Decision 91 / P1-23).
    const spark = await create("记下灵光", focus("c1"), "req-spark");
    assert.deepEqual([spark.created, spark.draft.basis, spark.subject?.kind], [true, "prepared", "lingguang_spark"]);
    const again = await create("记下灵光", focus("c1"), "req-spark");
    assert.equal(again.subject?.id, spark.subject?.id, "the same request makes it once");
    const listed = () => invoke<{ items: { id: string; title: string; updated_at: string }[] }>("lingguang.list", {});
    // The list carries each spark's first line only; the body and structured source are read with lingguang.get.
    const createdSpark = (await invoke<{ spark: { body: string; source?: { kind: string; id: string; title?: string } } }>("lingguang.get", { id: spark.subject!.id })).spark;
    assert.equal(createdSpark.body, "下周三前完成新手引导改版，周五发给二十个老用户试用并收集反馈。", "selected body is stored verbatim without appended source suffix");
    assert.deepEqual(createdSpark.source, { kind: "pages_document", id: "doc-1", title: "留存计划" });

    // Changed since it was made: 撤销 is refused by the owner and neither discards nor changes it; the token is spent.
    const before = (await listed()).items.find(item => item.id === spark.subject!.id)!;
    await invoke("lingguang.update", { id: before.id, title: "改过的标题" });
    await assert.rejects(undoCreated(OWNER, spark.undo_token!, actions), { code: "lingguang.conflict", text_key: "lingguang.error.changed-before-discard" });
    const edited = (await listed()).items.find(item => item.id === before.id);
    assert.equal(edited?.title, "改过的标题", "still there, as edited");
    // W4-2-11: a replay returns the current record but its undo still names the first revision.
    const replayed = await create("记下灵光", focus("c1"), "req-spark");
    assert.equal(replayed.subject?.id, before.id); assert.ok(replayed.undo_token);
    await assert.rejects(undoCreated(OWNER, replayed.undo_token, actions), (error: { code?: string }) => error.code === "lingguang.conflict");
    assert.deepEqual((await listed()).items.find(item => item.id === before.id), edited, "the replayed undo preserves every field of the edited spark");
    await assert.rejects(undoCreated(OWNER, spark.undo_token!, actions), (error: Error & { code?: string }) => error.code === "contextual.stale", "spent once");

    // Unchanged: 撤销 takes it out of the list (the owner keeps the record).
    const second = await create("记下灵光", focus("c2", "也许可以让新人先看一遍历史讨论"), "req-spark-2");
    assert.deepEqual(await undoCreated(OWNER, second.undo_token!, actions), { undone: true });
    assert.equal((await listed()).items.some(item => item.id === second.subject!.id), false);
    const unchanged = await create("记下灵光", focus("c2-replay", "先画出这条路"), "req-spark-replay");
    const unchangedReplay = await create("记下灵光", focus("c2-replay", "先画出这条路"), "req-spark-replay");
    assert.equal(unchangedReplay.subject?.id, unchanged.subject?.id);
    assert.deepEqual(await undoCreated(OWNER, unchangedReplay.undo_token!, actions), { undone: true });
    assert.equal((await listed()).items.some(item => item.id === unchanged.subject!.id), false, "an unedited replay still undoes its original creation");

    // 添加为待办: the same, by Todo's own revert.
    const todo = await create("添加为待办", focus("c3"), "req-todo");
    assert.deepEqual([todo.created, todo.draft.basis, todo.subject?.kind], [true, "prepared", "todo_item"]);
    const read = (id: string) => invoke<{ item: { id: string; title: string; revision: number; archived?: boolean; sources: { subject: { kind: string; id: string } | null }[] } }>("todo.items.get", { id }).then(out => out.item);
    const made = await read(todo.subject!.id);
    assert.equal(made.title, "下周三前完成新手引导改版，周五发给二十个老用户试用并收集反馈。", "the whole first line, as written");
    assert.deepEqual(made.sources.map(source => [source.subject?.kind, source.subject?.id]), [["pages_document", "doc-1"]], "the source keeps the document it came from");
    assert.equal((await create("添加为待办", focus("c3"), "req-todo")).subject?.id, made.id, "the same request makes it once");
    await invoke("todo.items.update", { id: made.id, title: "改过的待办", expected_revision: made.revision });
    await assert.rejects(undoCreated(OWNER, todo.undo_token!, actions), { code: "todo.conflict" });
    assert.equal((await read(made.id)).title, "改过的待办", "still there, as edited");
    const other = await create("添加为待办", focus("c4", "约设计评审"), "req-todo-2");
    await undoCreated(OWNER, other.undo_token!, actions);
    await assert.rejects(read(other.subject!.id), { code: "todo.not_found" }, "Todo's revert of a creation removes the todo");
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

// ---- what decides between made at once and a card ---------------------------------------------------------------
const provider = { provider_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", title: "Notes", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" } as ActionView["provider"];
const view = (capability_id: string, action: Partial<ActionView["action"]> = {}, operation: ActionView["operation"] = "command"): ActionView => ({
  capability_id, provider_id: provider.provider_id, operation, provider, availability: { available: true },
  action: { title: capability_id, description: capability_id, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["user"], permissions: [],
    subject_kinds: ["note"], input_schema: { type: "object", required: ["title"], properties: { title: { type: "string" }, request_id: { type: "string" } } }, ...action },
} as ActionView);
const intake = (over: Record<string, unknown> = {}) => ({ intake_id: "note", item_kind: "note", title: "笔记", verb: "记成笔记", describe: "一条笔记", examples: ["一句话"],
  prepare: { capability_id: "notes.offers" }, ...over });
const offers = view("notes.offers", defineFragmentOffersAction("notes.offers", [FRAGMENT_ANY_OBJECT], "n", [], []).action, "query");
const undo = { capability_id: "notes.remove", input: { id: "note.id" } };

for (const [name, entry, prepared] of [
  ["no undo declared", view("notes.create", { intake: intake() }), { title: "一条" }],
  ["a proposal", view("notes.create", { intake: intake({ effect: "proposes" }), undo }), { title: "一条" }],
  ["a required field left to fill", view("notes.create", { intake: intake(), undo }), {}],
] as const) {
  test(`W4-1 Q08: ${name} comes back as a draft for a card, and nothing is called but the provider's prepare`, async () => {
    const directory = [entry, offers, view("notes.remove")];
    const called: string[] = [];
    const actions = { discover: async () => directory, invoke: async (reference: ActionReference) => {
      called.push(reference.capability_id);
      return { offers: [{ offer_id: "note", title: "记成笔记", action: { capability_id: "notes.create" }, input: prepared }] };
    } };
    const at = focus("n1");
    const key = contextualCandidates(directory, at).find(item => item.origin === "intake")!.key;
    const out = await createChosen(OWNER, directory, at, undefined, key, "r1", { actions, ports, signal: live });
    assert.deepEqual([out.created, out.undo_token, called], [false, undefined, ["notes.offers"]]);
  });
}

/** Notes that can be made several at a time and taken back, and a document that takes text at its end. */
function notebook() {
  const made: Record<string, unknown>[] = [], added: Record<string, unknown>[] = [];
  const directory = [view("notes.create", { intake: intake({ multiple: true }), undo, result_subject: { id: "note.id" } }), offers, view("notes.remove"),
    view("notes.append", { subject_kinds: ["note_doc"], input_schema: { type: "object", required: ["id", "text"], properties: { id: { type: "string" }, text: { type: "string" }, source: { type: "object" } } },
      attach: { attach_id: "append", item_kind: "note_doc", title: "文档", verb: "追加到文档", describe: "At the end.", material_field: "text", find: true } }),
    view("search.references", {}, "query")];
  const actions = { discover: async () => directory, invoke: async ({ capability_id }: ActionReference, input: unknown) => {
    const value = input as Record<string, unknown>;
    if (capability_id === "search.references") return { status: "complete", candidates: [["note_doc", "d1"], ["note_doc", "doc-1"], ["note", "n1"]].map(([kind, id]) => ({ kind, id, label: `${id} 周报`, revision: "1", plugin_title: "Notes", snippet: "" })) };
    if (capability_id === "notes.append") { added.push(value); return {}; }
    if (value.title === "坏的") throw new ActionError("actions.input_invalid", "refused", { text_key: "common.error.invalid" });
    made.push(value);
    return { note: { id: `n${made.length}` } };
  } };
  return { directory, actions, made, added };
}
const NOTE = { action: { capability_id: "notes.create" }, intake_id: "note" };

test("119-2: what the person confirmed is made as it stands on the page, each with its own undo; one that is refused is named and the others stay", async () => {
  const { directory, actions, made } = notebook(), context = { actions, signal: live };
  const out = await makeConfirmed(OWNER, { ...NOTE, inputs: [{ title: "领工作牌", request_id: "r:1" }, { title: "坏的", request_id: "r:2" }, { title: "去东门", request_id: "r:3" }] }, directory, context);
  assert.deepEqual(made.map(item => [item.title, item.request_id]), [["领工作牌", "r:1"], ["去东门", "r:3"]], "the inputs are the person's, unchanged");
  assert.ok(out.made[1] && "error" in out.made[1] && out.made[1].error, "the refusal is said in words");
  const tokens = out.made.flatMap(one => "undo_token" in one && one.undo_token ? [one.undo_token] : []);
  assert.equal(new Set(tokens).size, 2);
  assert.deepEqual(await undoCreated(OWNER, tokens[0]!, actions), { undone: true });
  await assert.rejects(undoCreated({ ...OWNER, actor: "someone-else" }, tokens[1]!, actions), { code: "contextual.stale" }, "S-40: another person's token takes nothing back");
});

test("119-2: only an entry that takes words is made from the page; a proposal, a gone entry, a disabled one and malformed inputs write nothing", async () => {
  const { directory, actions, made } = notebook(), context = { actions, signal: live };
  const ask = (views: readonly ActionView[], body: Record<string, unknown> = {}) => makeConfirmed(OWNER, { ...NOTE, inputs: [{ title: "一条" }], ...body }, views, context);
  await assert.rejects(ask([view("notes.create", { intake: intake({ effect: "proposes" }) })]), { code: "contextual.not_drafted" });
  await assert.rejects(ask([]), { code: "contextual.stale" });
  await assert.rejects(ask([view("notes.create")]), { code: "contextual.stale" }, "an action that declares no entry cannot be named");
  await assert.rejects(ask([{ ...directory[0]!, availability: { available: false, code: "actions.disabled", reason: "off", text_key: "common.error.unavailable" } }]), { code: "contextual.unavailable" });
  await assert.rejects(ask([view("notes.create", { intake: intake() })], { inputs: [{ title: "一" }, { title: "二" }] }), { code: "contextual.input_invalid" }, "several only where the owner says so");
  for (const inputs of [undefined, [], ["一条"], {}]) await assert.rejects(ask(directory, { inputs }), { code: "contextual.input_invalid" });
  assert.deepEqual(made, []);
});

test("119-2: words in hand are added to an object found by name, at its end; one the person may not use now is refused before anything runs", async () => {
  const { directory, actions, added } = notebook(), at = focus("p1"), context = { actions, signal: live };
  const { targets } = await findTargets({ focus: at, query: "周报" }, directory, actions);
  assert.deepEqual(targets.map(item => [item.subject.id, item.verb]), [["d1", "追加到文档"]], "only kinds an action takes, and never the page the words are on");
  const building = { ...actions, invoke: async () => ({ status: "indexing", candidates: [] }) };
  assert.deepEqual(await findTargets({ focus: at, query: "周报" }, directory, building), { indexing: true, targets: [] }, "not looked through yet is not the same as not found");
  const body = { focus: at, target: targets[0]!.subject, action: targets[0]!.action };
  await assert.rejects(putInto(OWNER, body, directory, async () => [false], context), { code: "contextual.reference_unavailable" });
  await assert.rejects(putInto(OWNER, body, directory, undefined, context), { code: "contextual.reference_unavailable" }, "without the check nothing runs");
  await assert.rejects(putInto(OWNER, { ...body, action: { capability_id: "notes.create", provider_id: provider.provider_id } }, directory, async () => [true], context), { code: "contextual.not_offered" });
  assert.deepEqual(added, []);
  await putInto(OWNER, body, directory, async () => [true], context);
  assert.deepEqual(added, [{ id: "d1", text: PASSAGE, source: { title: "留存计划" } }]);
});

test("RAC-137 R11: a page names a creation entry by the id its owner declared; one match is its key, none or two is refused unless the plugin is named too", () => {
  const entry = view("notes.create", { intake: intake() }), tasks = { ...provider, provider_id: "0b0f7c55-3b1a-4d53-9f0e-6a3c1f9d2e10", plugin_id: "0b0f7c55-3b1a-4d53-9f0e-6a3c1f9d2e10" } as ActionView["provider"],
    twin: ActionView = { ...view("notes.create", { intake: intake({ title: "任务", verb: "记成任务" }) }), provider_id: tasks.provider_id, provider: tasks };
  const theirs: ActionView = { ...offers, provider_id: tasks.provider_id, provider: tasks };
  const at = focus("n2"), key = contextualCandidates([entry, offers], at).find(item => item.origin === "intake")!.key;
  assert.equal(intakeKey([entry, offers], at, undefined, "note"), key);
  assert.throws(() => intakeKey([entry, offers], at, undefined, "nobody-declares-this"), { code: "contextual.stale", text_key: "workbench.contextual.error.destination-changed" });
  assert.throws(() => intakeKey([entry, twin, offers, theirs], at, undefined, "note"), { code: "contextual.stale", text_key: "workbench.contextual.error.destination-changed" });
  // Two plugins may call their entry, and the action that makes it, the same (a copy of one does): the plugin tells them apart.
  assert.equal(intakeKey([entry, twin, offers, theirs], at, undefined, "note", provider.plugin_id), key);
  assert.throws(() => intakeKey([entry, twin, offers, theirs], at, undefined, "note", "nobody"), { code: "contextual.stale" });
});

test("W4-1 Q08: with an undo offered now, the entry is made at once and the undo kept behind a token", async () => {
  const directory = [view("notes.create", { intake: intake(), undo, result_subject: { id: "note.id" } }), offers, view("notes.remove")];
  const called: { capability_id: string; input: unknown }[] = [];
  const actions = { discover: async () => directory, invoke: async (reference: ActionReference, input: unknown) => {
    called.push({ capability_id: reference.capability_id, input });
    return reference.capability_id === "notes.offers" ? { offers: [{ offer_id: "note", title: "记成笔记", action: { capability_id: "notes.create" }, input: { title: "一条" } }] }
      : reference.capability_id === "notes.create" ? { note: { id: "n-7" } } : { ok: true };
  } };
  const at = focus("n2");
  const out = await createChosen(OWNER, directory, at, undefined, contextualCandidates(directory, at).find(item => item.origin === "intake")!.key, "r2", { actions, ports, signal: live });
  assert.deepEqual([out.created, out.subject], [true, { kind: "note", id: "n-7" }]);
  await undoCreated(OWNER, out.undo_token!, actions);
  assert.deepEqual(called.map(call => [call.capability_id, call.input]).slice(1), [["notes.create", { title: "一条", request_id: "r2" }], ["notes.remove", { id: "n-7" }]]);
  // Without the undo offered now (switched off, not granted), nothing runs without a card.
  const without = [directory[0]!, offers];
  const card = await createChosen(OWNER, without, at, undefined, contextualCandidates(without, at).find(item => item.origin === "intake")!.key, "r3", { actions, ports, signal: live });
  assert.equal(card.created, false);
});

test("SUP-05 more than 20 live creations keep their own undo until the card is dismissed or its session ends", async () => {
  const directory = [view("notes.create", { intake: intake(), undo, result_subject: { id: "note.id" } }), offers, view("notes.remove")];
  const at = focus("many"), key = contextualCandidates(directory, at).find(item => item.origin === "intake")!.key;
  const notes = new Set<string>();
  const actions = { discover: async () => directory, invoke: async (reference: ActionReference, input: unknown) => {
    if (reference.capability_id === "notes.offers") return { offers: [{ offer_id: "note", title: "记成笔记", action: { capability_id: "notes.create" }, input: { title: "一条" } }] };
    if (reference.capability_id === "notes.create") {
      const id = (input as { request_id: string }).request_id;
      notes.add(id);
      return { note: { id } };
    }
    assert.equal(reference.capability_id, "notes.remove");
    assert.ok(notes.delete((input as { id: string }).id));
  } };
  const session = new AbortController(), otherSession = new AbortController();
  const make = async (id: string, lifetime = session.signal) => {
    const created = await createChosen(OWNER, directory, at, undefined, key, id, { actions, ports, signal: live }, lifetime);
    assert.equal(created.subject?.id, id);
    assert.ok(created.undo_token);
    return created.undo_token;
  };
  const tokens: string[] = [];
  for (let i = 1; i <= 22; i++) tokens.push(await make("note-" + i));
  const other = await make("other-page", otherSession.signal);
  const remaining = new Set(notes);
  for (const number of [1, 2, 21, 22]) {
    await undoCreated(OWNER, tokens[number - 1]!, actions);
    remaining.delete("note-" + number);
  }
  assert.deepEqual(notes, remaining);

  const dismiss = async (actor: string) => {
    const request = new IncomingMessage(new Socket()), response = new ServerResponse(request);
    request.method = "DELETE";
    request.push(JSON.stringify({ undo_token: tokens[2] }));
    request.push(null);
    await handleContextualHttp(request, response, new URL("http://local/api/contextual/undo"),
      { scope: OWNER.project, actor_id: actor, actions: () => actions });
    return response.statusCode;
  };
  assert.equal(await dismiss("someone-else"), 409);
  assert.equal(await dismiss(OWNER.actor), 200);
  const stale = { code: "contextual.stale" };
  await assert.rejects(undoCreated(OWNER, tokens[2]!, actions), stale);
  assert.ok(notes.has("note-3"), "dismissing the card keeps the note");
  session.abort();
  await assert.rejects(undoCreated(OWNER, tokens[3]!, actions), stale);
  assert.ok(notes.has("note-4"), "ending the session keeps the note");
  await undoCreated(OWNER, other, actions);
  assert.equal(notes.has("other-page"), false);
});

// ---- W4-2 (context-program §21.10): 存为文档 is made at once by Pages; 拆成目标步骤 is always a card -----------------------------
async function openHost(permissions: string[]) {
  const home = await mkdtemp(join(tmpdir(), "contextual-create-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Create", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const client = host.actionClient(ref);
  const actions = { discover: () => client.discover(caller), invoke: (reference: ActionReference, input: unknown) => client.invoke(caller, reference, input) };
  return { actions, invoke: <O>(capability_id: string, input: unknown, _version = 1) => actions.invoke({ capability_id }, input) as Promise<O>,
    close: async () => { await host.close(); await rm(home, { recursive: true, force: true }); } };
}
type PagesDocument = { id: string; title: string; version: number; body: { content?: { type: string; content?: { text?: string }[] }[] } };
const paragraphs = (document: PagesDocument) => (document.body.content ?? []).map(node => (node.content ?? []).map(part => part.text ?? "").join(""));

test("W4-2-03: draft with the prepared document alone, or put the passage in Markdown when there is no offer", async () => {
  const { intake, input_schema } = pagesActions.create.action;
  assert.ok(intake && takesSelectedText(intake));
  const text = "  **literal**  ";
  const draft = { target: { ...intake, input_schema }, material: { text }, request_id: "selection" };
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
  const prepared = await draftIntake({ ...draft, prepared: { input: { body } } }, ports, live);
  assert.deepEqual(prepared.input, { body, request_id: draft.request_id });
  const plain = await draftIntake(draft, ports, live);
  assert.deepEqual(plain.input, { markdown: text, request_id: draft.request_id });
});

test("W4-2-03 W4-2-04: 存为文档 is made at once by Pages, in Pages too, and taken back only while no one has changed it", { timeout: 60_000 }, async () => runWithLocale("zh", async () => {
  const { actions, invoke, close } = await openHost(["pages:read", "pages:write"]);
  try {
    const directory = await actions.discover();
    const at = focus("p1");
    // The passage is in a Pages document: pulling it out into a document of its own is offered there as everywhere (decision D-2).
    const entry = contextualCandidates(directory, at).find(item => item.origin === "intake" && item.title === "存为文档");
    assert.ok(entry, "offered while selecting inside Pages");
    const create = (request: string, from = at) => createChosen(OWNER, directory, from, undefined, entry!.key, request, { actions, ports, signal: live });
    const get = (id: string) => invoke<{ document: PagesDocument }>("pages.get", { id }).then(out => out.document);

    const made = await create("req-doc");
    assert.deepEqual([made.created, made.draft.basis, made.subject?.kind], [true, "prepared", "pages_document"]);
    const document = await get(made.subject!.id);
    assert.equal(document.title, PASSAGE, "no heading above it: the passage's first line");
    assert.deepEqual(paragraphs(document), [PASSAGE, "摘自「留存计划」"], "the passage as selected, then where it came from");
    const retried = await create("req-doc");
    assert.equal(retried.subject?.id, document.id, "the same request makes it once");
    assert.equal(retried.undo_token, undefined, "a retry made nothing, so it has nothing to take back");
    assert.equal((await invoke<{ items: PagesDocument[] }>("pages.list", {})).items.length, 1);

    // Under a heading, the heading is the title.
    const under = await create("req-doc-2", { ...focus("p2", "接口先不改，只加一层适配。"), surroundings: { heading_path: ["方案", "兼容性"], before: "", after: "" } });
    assert.equal((await get(under.subject!.id)).title, "兼容性");

    // Unchanged: 撤销 is the owner's own undo and removes it; the token is spent.
    assert.deepEqual(await undoCreated(OWNER, under.undo_token!, actions), { undone: true });
    await assert.rejects(get(under.subject!.id), { code: "pages.not_found" }, "gone");
    await assert.rejects(undoCreated(OWNER, under.undo_token!, actions), (error: Error & { code?: string }) => error.code === "contextual.stale", "spent once");

    // Changed since it was made: the owner refuses, says so, and the document is still there as it was edited.
    await invoke("pages.update", { id: document.id, title: "改过的标题", expected_version: document.version });
    await assert.rejects(undoCreated(OWNER, made.undo_token!, actions), (error: Error & { code?: string; text_key?: string; text_args?: Record<string, unknown> }) => {
      assert.deepEqual([error.code, error.text_key], ["pages.conflict", "pages.error.discard-changed"]);
      assert.equal(error.text_args?.title, "改过的标题", "the words name the document as it is now");
      return true;
    });
    assert.equal((await get(document.id)).title, "改过的标题");

    // The same request again after the edit (the page keeps its request id for the same selection): Pages answers with the document as it is
    // now, and that answer carries no undo, so no card can offer to delete what the person has since written in it.
    const again = await create("req-doc");
    assert.deepEqual([again.created, again.subject?.id, again.undo_token], [true, document.id, undefined]);
    assert.equal((await get(document.id)).title, "改过的标题", "still there, as it was edited");
    assert.equal((await invoke<{ items: PagesDocument[] }>("pages.list", {})).items.some(item => item.id === document.id), true);
    // The call that made it says so (`creation_token`, which the undo reads); a retry does not.
    const fields = { title: "直接调用", markdown: "正文", request_id: "req-direct" };
    const createdDirect = await invoke<{ creation_token?: string }>("pages.create", fields, 1);
    assert.equal(typeof createdDirect.creation_token, "string");
    assert.ok(createdDirect.creation_token!.length >= 32);
    assert.equal((await invoke<{ creation_token?: string }>("pages.create", fields, 1)).creation_token, undefined);
  } finally { await close(); }
}));

test("choosing the Goals split intake prepares an actionable proposal card with the original passage", { timeout: 60_000 }, async () => {
  const { actions, invoke, close } = await openHost(["goals:read", "goals:write", "attention:write", "model:invoke"]);
  try {
    const directory = await actions.discover();
    const at = focus("g1");
    const candidates = contextualCandidates(directory, at).filter(item => item.action.capability_id === "goals.fragment.split");
    assert.equal(candidates.length, 1, "one card for one operation");
    const [entry] = candidates;
    assert.equal(entry!.always_card, true);
    const proposals = () => invoke<{ proposals: unknown[] }>("goals.tree.read", {}).then(out => out.proposals);
    const before = await proposals();
    const out = await createChosen(OWNER, directory, at, undefined, entry!.key, "req-goal", { actions, ports, signal: live });
    assert.deepEqual([out.created, out.undo_token, out.draft.basis, out.draft.missing], [false, undefined, "prepared", []]);
    const input = out.draft.input as { fragment: { targets: { text: string }[] }; idempotency_key: string };
    assert.equal(input.idempotency_key, "req-goal");
    assert.deepEqual(input.fragment.targets.map(target => target.text), [PASSAGE]);
    assert.deepEqual(await proposals(), before);
  } finally { await close(); }
});
