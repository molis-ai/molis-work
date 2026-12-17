import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import type { ActionDefinition, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationFactInput } from "@molis-ai/molis-work-contracts/services/observation";
import { ASSISTANT_ROLE_ID } from "../apps/local-host/dist/assistant/assistant-agent.js";
import { actionToolRefs } from "../horizontal/agent-host/dist/adapters/prologue-action-tools.js";
import { assistantGateway, count, until, write } from "./fixtures/assistant-gateway.js";
import { offeredAction } from "./fixtures/agent-prompts.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { toolField } from "./fixtures/connector-assistant-model.js";
import { userBlocks } from "./fixtures/compaction.js";

installHostUiText();
type Fixture = Awaited<ReturnType<typeof assistantGateway>>;
type Wire = { tools: { name: string; description: string }[]; messages: unknown[] };
const names = (body: Wire) => body.tools.map(tool => tool.name);
const read = (provider_id: string, capability_id = "notes.read") =>
  ({ name: "read-capability", input: { provider_id, capability_id, input: {} } });
const change = (provider_id: string, capability_id: string, text: string) =>
  ({ name: "change-capability", input: { provider_id, capability_id, input: { text } } });
const query: ActionDefinition = { ...count, capability_id: "notes.read", action: { ...count.action, title: "Read note", description: "Read the current note" } };

async function send(f: Fixture, text: string) {
  const sent = await f.service.send({ text, request_id: randomUUID() }, { project_ref: f.project });
  assert.equal(sent.outcome, "started");
  const work = f.store.get("web-user", sent.work.work_id);
  assert.ok(work.session_id && sent.run_id);
  const session = { session_id: work.session_id, runtime_id: "prologue" };
  return { work, session, ref: { session_id: work.session_id, run_id: sent.run_id } };
}

async function completed(f: Fixture, ref: AgentRunRef) {
  return until(async () => {
    const view = await f.adapter.read(ref);
    if (["failed", "cancelled", "stopped"].includes(view.phase)) assert.fail(view.stop_reason ?? view.phase);
    return view.phase === "completed" && !f.adapter.sessionTransitionPending({ runtime_id: "prologue", session_id: ref.session_id }) ? view : undefined;
  }, "completed run " + ref.run_id);
}

async function pending(f: Fixture, id: string, previous?: string) {
  return until(async () => {
    const view = await f.service.read(id);
    const rows = view.reviews.filter(row => row.review_id !== previous);
    if (!rows.length) return;
    assert.equal(rows.length, 1);
    assert.deepEqual(f.queue.list("project", "pending").map(row => row.review_id), [rows[0]!.review_id]);
    return rows[0]!;
  }, "a single review on " + id);
}

test("ACC-01 Assistant reads a note, borrows a folder for one round and drops it on restore", { timeout: 45_000 }, async t => {
  const provider_id = randomUUID(), note = "Opening date " + randomUUID(), file = "New location " + randomUUID();
  const f = await assistantGateway(t, [
    () => reply(read(provider_id)), () => reply(),
    () => reply({ name: "read", input: { path: "location.txt" } }), () => reply(),
    () => reply(read(provider_id)), () => reply(),
  ]);
  t.after(() => f.close());
  f.notes.prepare("INSERT INTO notes VALUES (?, ?, ?, NULL)").run(note, f.project.project_id, "web-user");
  const readers: string[] = [];
  f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id, title: "Notebook" },
    definitions: [query], handlers: [{ ...query, handle(caller) {
      readers.push(caller.actor_id);
      return f.notes.prepare("SELECT body AS note FROM notes WHERE project = ?").get(caller.project_id);
    } }] });
  const { work, session, ref } = await send(f, "Read the note about the move.");
  await completed(f, ref);
  assert.equal(toolField(f.requests[1].messages, "note"), note);
  const owner = (await f.adapter.readSession(session)).owner;
  const request = { ...owner, session, role_id: ASSISTANT_ROLE_ID, action_gateway: true as const };
  await mkdir(join(f.home, "shared"));
  const folder = { workspace_id: "shared", canonical_path: await realpath(join(f.home, "shared")) };
  await writeFile(join(folder.canonical_path, "location.txt"), file);
  const directory = { canonical_path: folder.canonical_path, realpath_verified: true };
  const second = await f.host.start("prologue", { ...request, directory, task: "Read location.txt." },
    { ...await f.ports.authority(work), authorizedDirectories: [folder.canonical_path],
      directories: { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" }], instructions_trusted: false } });
  await completed(f, second.ref);
  assert.ok(userBlocks(f.requests[3]).some(block => block.type === "tool_result" && JSON.stringify(block.content).includes(file)));
  await f.reopen();
  assert.deepEqual((await f.adapter.readSession(session)).runs, [ref, second.ref]);
  const revised = "Revised opening date " + randomUUID();
  f.notes.prepare("UPDATE notes SET body = ? WHERE project = ?").run(revised, f.project.project_id);
  const third = await f.host.start("prologue", { ...request, task: "Recheck the note." }, await f.ports.authority(work));
  await completed(f, third.ref);
  assert.deepEqual((await f.adapter.readSession(session)).runs, [ref, second.ref, third.ref]);
  assert.deepEqual(readers, ["web-user", "web-user"]);
  assert.equal(toolField(f.requests[5].messages, "note"), revised);
  assert.equal(f.requests.length, 6);
  for (const [index, body] of f.requests.entries()) {
    const offered = names(body);
    assert.ok(offered.includes("read-capability"));
    for (const name of ["read", "list", "search"]) assert.equal(offered.includes(name), index === 2 || index === 3, name);
    for (const name of ["write", "edit", "run-command"]) assert.ok(!offered.includes(name), name);
  }
});

test("ACC-05 Same-named providers keep their own results, reviews and observations through both entries", { timeout: 45_000 }, async t => {
  const a = randomUUID(), b = randomUUID(), calls: string[] = [], facts: ObservationFactInput[] = [];
  const updates: unknown[] = [];
  const edit: ActionDefinition = { ...write, capability_id: "notes.write" };
  const refs = [a, b].flatMap(provider_id => [query, edit].map(({ capability_id }) => ({ provider_id, capability_id })));
  const answers = new Map([[a, "Indigo " + randomUUID()], [b, "Copper " + randomUUID()]]);
  const fixed = (body: Wire, provider: string, action = query) => {
    const tool = offeredAction(body.tools, provider, action.capability_id);
    assert.ok(tool);
    return reply({ name: tool.name, input: action === query ? {} : { text: "Only A" } });
  };
  const f = await assistantGateway(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    body => {
      const candidates = toolField(body.messages, "candidates") as { provider_id: string; capabilities: ExactActionReference[] }[];
      assert.deepEqual(candidates.filter(row => row.capabilities.some(item => item.capability_id === "notes.read"))
        .map(row => row.provider_id).sort(), [a, b].sort());
      return reply(read(a));
    },
    body => { assert.deepEqual(calls, [a]); assert.equal(toolField(body.messages, "answer"), answers.get(a)); return reply(read(b)); },
    body => { assert.deepEqual(calls, [a, b]); assert.equal(toolField(body.messages, "answer"), answers.get(b)); return reply(); },
    body => fixed(body, b),
    body => { assert.deepEqual(calls, [a, b, b]); assert.equal(toolField(body.messages, "answer"), answers.get(b)); return fixed(body, a); },
    body => { assert.deepEqual(calls, [a, b, b, a]); assert.equal(toolField(body.messages, "answer"), answers.get(a)); return fixed(body, a, edit); },
    () => reply(),
  ], { observeRun: () => ({ record: fact => { if (fact.fact === "agent.tool") facts.push(fact); } }) });
  t.after(() => f.close());
  f.unregister();
  for (const provider_id of [a, b]) {
    f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id, kind: "plugin", title: "Notes" }, definitions: [query, edit],
      handlers: [{ ...query, handle() { calls.push(provider_id); return { answer: answers.get(provider_id) }; } },
        { ...edit, handle(_caller, input) { calls.push(provider_id); updates.push({ provider_id, input }); return input; } }] });
  }
  const { work, session, ref } = await send(f, "Read both notebooks.");
  await completed(f, ref);
  // An answer from the previous gateway round must not satisfy a per-action read.
  answers.set(b, "Revised copper " + randomUUID());
  answers.set(a, "Revised indigo " + randomUUID());
  const { owner } = await f.adapter.readSession(session);
  const run = await f.host.start("prologue", { ...owner, session, role_id: ASSISTANT_ROLE_ID, action_tools: refs,
    task: "Check both notebooks again, then update the first one." }, await f.ports.authority(work));
  const review = await until(() => f.queue.list("project", "pending").find(row => row.run?.run_id === run.ref.run_id), "A's review");
  const offered = names(f.requests[4]).filter(name => name.startsWith("act__"));
  const byName = actionToolRefs(refs);
  assert.deepEqual(offered.sort(), [...byName.keys()].sort());
  const reads = offered.filter(name => byName.get(name)?.capability_id === "notes.read");
  assert.equal(new Set(reads).size, 2);
  for (const name of reads) assert.match(name, /^act__notes_read__[0-9a-f]{12}$/);
  assert.equal(review.document.kind, "tool-operation");
  assert.deepEqual(byName.get(review.document.tool), { provider_id: a, capability_id: "notes.write" });
  assert.equal(review.document.fields.find(field => field.key === "provider")?.value, a);
  assert.ok(!JSON.stringify(review.document).includes(b));
  assert.deepEqual(calls, [a, b, b, a]);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: owner.actor_id, decision: "approve" });
  await completed(f, run.ref);
  assert.equal(f.queue.receipt(review.review_id)?.status, "approved");
  assert.deepEqual(calls, [a, b, b, a, a]);
  assert.deepEqual(updates, [{ provider_id: a, input: { text: "Only A" } }]);
  assert.deepEqual(facts.filter(fact => fact.work?.run_id === run.ref.run_id && byName.has(fact.stage!))
    .map(fact => [fact.detail?.provider_id, fact.detail?.capability_id, fact.outcome]),
    [[b, "notes.read", "succeeded"], [a, "notes.read", "succeeded"], [a, "notes.write", "succeeded"]]);
});

test("ACC-07 Both reads run, writes wait in order and only the approved note survives restart", { timeout: 45_000 }, async t => {
  const notes = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const queries = ["east", "west"].map(side => ({ provider: randomUUID(),
    action: { ...query, capability_id: "office." + side, action: { ...query.action, scheduling: "concurrent" as const } } }));
  const entered: string[] = [], release = Promise.withResolvers<void>();
  const f = await assistantGateway(t, [
    () => reply(queries.map(({ provider, action }) => read(provider, action.capability_id))),
    body => {
      for (const { action } of queries) assert.equal(toolField(body.messages, action.capability_id), "open");
      return reply(["skip this", "keep this"].map(text => change(notes, write.capability_id, text)));
    },
    () => reply(undefined, "I kept the second note."),
  ]);
  t.after(() => { release.resolve(); return f.close(); });
  for (const { provider, action } of queries) f.local.actionRegistry(f.project).registerProvider({
    provider: { kind: "plugin", provider_id: provider, title: action.capability_id },
    definitions: [action], handlers: [{ ...action, async handle() {
      entered.push(action.capability_id);
      await release.promise;
      return { [action.capability_id]: "open" };
    } }] });
  const { work, ref, session } = await send(f, "Check both offices and propose one note per office.");
  await until(() => entered.length, "first read");
  // The SDK runs reads side by side only when they are also replayable by their arguments, which a capability's answer is not,
  // so the gateway declares none replayable. Until the SDK can run a fresh read concurrently the two queries run one after the other.
  await t.test("ACC-07 Independent concurrent providers enter before either query returns",
    { todo: "62-1A follow-up: the SDK runs reads concurrently only when they may be replayed by their arguments" }, async () => {
      const deadline = AbortSignal.timeout(500);
      await until(() => entered.length === 2 || deadline.aborted, "both queries in flight");
      assert.deepEqual(entered.toSorted(), ["office.east", "office.west"]);
    });
  release.resolve();
  const first = await pending(f, work.work_id);
  assert.deepEqual(entered.toSorted(), ["office.east", "office.west"]);
  assert.equal(first.fields.find(field => field.label === "内容")?.value, "skip this");
  assert.deepEqual(f.seen, []);
  assert.equal(f.requests.length, 2);
  await f.service.outcomes.decide(work.work_id, { review_id: first.review_id, version: first.version, decision: "reject" });
  const second = await pending(f, work.work_id, first.review_id);
  assert.equal(second.fields.find(field => field.label === "内容")?.value, "keep this");
  assert.equal(f.queue.receipt(first.review_id)?.status, "rejected");
  assert.deepEqual(f.seen, []);
  assert.equal(f.requests.length, 2, "the original turn proposed both writes");
  await f.service.outcomes.decide(work.work_id, { review_id: second.review_id, version: second.version, decision: "approve" });
  const check = async () => {
    const view = await completed(f, ref);
    assert.deepEqual(view.activity.filter(step => step.name === "change-capability").map(step => [step.state, step.failure_reason]),
      [["failed", "declined"], ["completed", undefined]]);
    await f.queue.refresh("project");
    const rows = f.queue.list("project").filter(row => row.run?.run_id === ref.run_id);
    assert.deepEqual(rows.map(row => row.review_id).sort(), [first.review_id, second.review_id].sort());
    assert.deepEqual([first, second].map(row => f.queue.receipt(row.review_id)?.status), ["rejected", "approved"]);
    assert.deepEqual(f.seen, [{ text: "keep this" }]);
    assert.deepEqual(f.notes.prepare("SELECT body FROM notes").all().map(row => row.body), ["keep this"]);
    assert.equal(f.requests.length, 3);
    assert.equal(entered.length, 2);
  };
  await check();
  await f.reopen();
  assert.deepEqual((await f.adapter.readSession(session)).runs, [ref]);
  await check();
});

test("ACC-08 Draft only leaves one draft and a declined send in the run", { timeout: 45_000 }, async t => {
  const provider_id = randomUUID(), text = "Friday at noon works for us.";
  const draft = { ...write, capability_id: "mail.draft", action: { ...write.action, title: "Save draft", description: "Save a local draft" } };
  const deliver: ActionDefinition = { ...write, capability_id: "mail.send",
    action: { ...write.action, title: "Send message", description: "Send mail to the recipient", effect: "external_send", external: true } };
  const drafts: unknown[] = [], sent: unknown[] = [];
  const f = await assistantGateway(t, [
    () => reply(change(provider_id, draft.capability_id, text)),
    body => { assert.equal(toolField(body.messages, "draft_id"), "local-1"); return reply(change(provider_id, deliver.capability_id, text)); },
    () => reply(undefined, "The message remains a draft."),
  ]);
  t.after(() => f.close());
  f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id, title: "Mail" }, definitions: [draft, deliver],
    handlers: [{ ...draft, handle(_caller, input) { drafts.push(input); return { draft_id: "local-1" }; } },
      { ...deliver, handle(_caller, input) { sent.push(input); return { sent: true }; } }] });
  const { work, ref } = await send(f, "只起草一封确认周五中午的邮件，别发。");
  const first = await pending(f, work.work_id);
  assert.equal(first.summary, "Mail · Save draft");
  assert.deepEqual([drafts, sent], [[], []]);
  await f.service.outcomes.decide(work.work_id, { review_id: first.review_id, version: first.version, decision: "approve" });
  const second = await pending(f, work.work_id, first.review_id);
  assert.equal(second.summary, "Mail · Send message");
  assert.deepEqual([drafts, sent], [[{ text }], []]);
  await f.service.outcomes.decide(work.work_id, { review_id: second.review_id, version: second.version, decision: "reject" });
  const view = await completed(f, ref);
  assert.deepEqual(view.activity.filter(step => step.name === "change-capability").map(step => [step.state, step.failure_reason]),
    [["completed", undefined], ["failed", "declined"]]);
  assert.equal(f.queue.receipt(second.review_id)?.status, "rejected");
  assert.deepEqual([drafts, sent], [[{ text }], []]);
});

test("ACC-09 The model follows every discovery cursor and reads the last page's note", { timeout: 45_000 }, async t => {
  const provider_id = randomUUID();
  const definitions = Array.from({ length: 19 }, (_, i) => ({ ...query, capability_id: "notes.entry" + String(i + 1).padStart(2, "0") }));
  const target = definitions.at(-1)!.capability_id;
  const visited: string[] = [], calls: string[] = [], cursors = new Set<string>();
  const find = (cursor?: string) => reply({ name: "find-capabilities", input: { page_size: 7, cursor } });
  const next = ({ messages }: Wire) => {
    const page = toolField(messages, "capabilities") as ExactActionReference[];
    assert.equal(toolField(messages, "found"), definitions.length);
    assert.equal(toolField(messages, "shown"), page.length);
    assert.equal(page.length, Math.min(7, definitions.length - visited.length));
    assert.ok(page.every(row => row.provider_id === provider_id));
    visited.push(...page.map(row => row.capability_id));
    const cursor = toolField(messages, "next_cursor");
    if (cursor !== null) {
      assert.ok(typeof cursor === "string" && cursor && !cursors.has(cursor));
      cursors.add(cursor);
      assert.ok(!visited.includes(target));
      return find(cursor);
    }
    const found = page.find(row => row.capability_id === target);
    assert.ok(found);
    return reply(read(found.provider_id, found.capability_id));
  };
  const f = await assistantGateway(t, [() => find(), next, next, next, () => reply()]);
  t.after(() => f.close());
  f.unregister();
  f.local.actionRegistry(f.project).registerProvider({ provider: { kind: "plugin", provider_id, title: "Archive" },
    definitions: definitions.toReversed(), handlers: definitions.map(action => ({ ...action, handle() {
      calls.push(action.capability_id);
      return { note: "From " + action.capability_id };
    } })) });
  const { ref } = await send(f, "Find and read the nineteenth entry.");
  const view = await completed(f, ref);
  assert.deepEqual(view.activity.map(step => [step.name, step.state]), [
    ["find-capabilities", "completed"], ["find-capabilities", "completed"], ["find-capabilities", "completed"], ["read-capability", "completed"],
  ]);
  assert.equal(cursors.size, 2);
  assert.deepEqual(visited.toSorted(), definitions.map(action => action.capability_id));
  assert.deepEqual(calls, [target]);
  assert.equal(toolField(f.requests.at(-1).messages, "note"), "From " + target);
});
