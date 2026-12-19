import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminderFacts, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { COORDINATION_PROMPTS, applyRunEvent, emptyPrologueStreamState, type PrologueEvent } from "@molis-ai/molis-work-service-agent-host";
import { executionReminders, projectReminder, supplementIdentity, withoutQueuedReminders, type SessionIndex } from "@molis-ai/molis-work-service-agent-host/testing";

// 62-4B-1f: the platform's execution reminders judge only what the Host recorded of each write (path, length, SHA-256), with the
// file's earlier bytes read back through the Host to tell an append from a rewrite. These tests stand in for the Host's ports with
// an in-memory directory and record, and check what was read, written and sent.

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const living = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.living-document")!;

function harness(switches: AgentExecutionReminders) {
  const files = new Map<string, Uint8Array>();
  const index = { living_documents: undefined } as Partial<SessionIndex> as SessionIndex;
  const calls = { reads: 0, updates: 0 };
  const steers: Array<{ text: string; prompt: OwnedPrompt; reminder: AgentExecutionReminderFacts }> = [], withdrawn: string[] = [];
  let current = true, turn = 0;
  const reminders = executionReminders({
    switches,
    assertCurrent: () => { if (!current) throw new Error("stopping"); },
    readIndex: async () => structuredClone(index),
    updateIndex: async change => { calls.updates++; const next = structuredClone(index); change(next); Object.assign(index, next); },
    readBytes: async (path, offset, length) => {
      calls.reads++;
      const bytes = files.get(path);
      if (!bytes) throw new Error("missing");
      return { bytes: bytes.slice(offset, offset + length), totalBytes: bytes.byteLength, digest: sha(bytes) };
    },
    steer: async (text, prompt, reminder) => { steers.push({ text, prompt, reminder }); return `steer-${steers.length}`; },
    withdraw: async steerId => { withdrawn.push(steerId); },
  });
  /** One turn that wrote `text` to `path`, as the runtime reports it. */
  const write = async (path: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    files.set(path, bytes);
    reminders.observe({ type: "turn-changes", turn: turn++, changes: [{ path, byteLength: bytes.byteLength, digest: sha(bytes), checkpointId: `cp-${turn}` }] });
    await reminders.idle();
  };
  return { reminders, index, calls, steers, withdrawn, write, files, stop: () => { current = false; } };
}

const switched = (living_document: AgentExecutionReminders["living_document"]): AgentExecutionReminders => ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document });

test("62-4B-1f: a file that only grows by appending is pointed out once it reaches the count and size, then counting starts again", async () => {
  const { steers, index, write, reminders, withdrawn, calls } = harness(switched({ enabled: true, appends: 2, min_bytes: 10 }));
  await write("notes.md", "one\n");
  await write("notes.md", "one\ntwo\n");
  assert.equal(steers.length, 0, "one append is not yet the count");
  await write("notes.md", "one\ntwo\nthree\n");
  assert.equal(steers.length, 1, "the second append in a row reaches it");
  assert.equal(calls.reads, 2, "each write is judged on one read of the file's earlier bytes");
  const [sent] = steers;
  assert.equal(sent!.prompt, living);
  assert.ok(sent!.text.startsWith(living.body), "the registered wording, then the facts as fenced data");
  assert.deepEqual(sent!.reminder, { kind: "living-document", path: "notes.md", bytes: 14, appends: 2 });
  assert.deepEqual(index.living_documents?.["notes.md"], { bytes: 14, digest: sha(new TextEncoder().encode("one\ntwo\nthree\n")), appends: 0 }, "counting starts again");
  await write("notes.md", "one\ntwo\nthree\nfour\n");
  assert.equal(steers.length, 1, "pointed out once");
  assert.equal(index.living_documents?.["notes.md"]?.appends, 1);
  await reminders.dispose();
  assert.deepEqual(withdrawn, ["steer-1"], "a note the round never read is taken back when it ends");
});

test("62-4B-1f: a write that changes earlier bytes is no append and starts the count again; a short file is not pointed out", async () => {
  const { steers, index, write } = harness(switched({ enabled: true, appends: 2, min_bytes: 1_000 }));
  await write("plan.md", "first\n");
  await write("plan.md", "first\nsecond\n");
  assert.equal(index.living_documents?.["plan.md"]?.appends, 1);
  await write("plan.md", "rewritten\nsecond\nthird\n");
  assert.equal(index.living_documents?.["plan.md"]?.appends, 0, "a rewrite starts the count again");
  await write("plan.md", "rewritten\nsecond\nthird\nfourth\n");
  await write("plan.md", "rewritten\nsecond\nthird\nfourth\nfifth\n");
  assert.equal(index.living_documents?.["plan.md"]?.appends, 2, "two appends in a row");
  assert.equal(steers.length, 0, "under the size it is not pointed out");
});

test("62-4B-1f: a write the disk no longer holds as the runtime reported it is not judged an append", async () => {
  const { steers, index, write, reminders, files } = harness(switched({ enabled: true, appends: 1, min_bytes: 1 }));
  await write("log.md", "a\n");
  // The runtime reported "a\nb\n"; by the time it is looked at, someone else has changed the file again.
  const reported = new TextEncoder().encode("a\nb\n");
  files.set("log.md", new TextEncoder().encode("a\nb\nsomeone else\n"));
  reminders.observe({ type: "turn-changes", turn: 9, changes: [{ path: "log.md", byteLength: reported.byteLength, digest: sha(reported), checkpointId: "cp-9" }] });
  await reminders.idle();
  assert.equal(steers.length, 0);
  assert.deepEqual(index.living_documents?.["log.md"], { bytes: reported.byteLength, digest: sha(reported), appends: 0 });
});

test("62-4B-1f: a reminder switched off is not computed: nothing is read, written or sent", async () => {
  const { steers, index, calls, write } = harness(switched({ enabled: false, appends: 1, min_bytes: 1 }));
  for (const text of ["a\n", "a\nb\n", "a\nb\nc\n"]) await write("notes.md", text);
  assert.deepEqual([calls.reads, calls.updates, steers.length], [0, 0, 0]);
  assert.equal(index.living_documents, undefined);
});

test("62-4B-1f: once the round is stopping, a write turn stages nothing, writes no counter and sends nothing", async () => {
  const { steers, index, calls, write, stop } = harness(switched({ enabled: true, appends: 1, min_bytes: 1 }));
  await write("notes.md", "a\n");
  const before = structuredClone(index.living_documents), updates = calls.updates, reads = calls.reads;
  stop();
  await write("notes.md", "a\nb\n");
  assert.deepEqual(index.living_documents, before, "no counter written");
  assert.equal(calls.updates, updates);
  assert.equal(calls.reads, reads, "nothing read either");
  assert.equal(steers.length, 0, "no note sent");
});

test("62-4B-1f: the run view shows a reminder by which one it is and its facts, and a repeat notice by what repeated, never by the model's wording", () => {
  const reminder: AgentExecutionReminderFacts = { kind: "living-document", path: "notes.md", bytes: 9000, appends: 3 };
  let staged = true;
  const index = { supplement: () => ({ clauses: [], named: [], categories: [], ...(staged ? { reminder } : {}) }) };
  const event: PrologueEvent = { type: "prompt", role: "user", source: "app", key: "host.1", text: "Platform notice, not from the person. …", steerId: "steer-1" };
  const shown = projectReminder(index, "session", event);
  const state = emptyPrologueStreamState();
  applyRunEvent(state, shown, "2026-12-18T00:00:00.000Z");
  applyRunEvent(state, { type: "repeat-noticed", kind: "repeated-calls", count: 3, tool: "read" } as PrologueEvent, "2026-12-18T00:00:01.000Z");
  const [note, repeat] = state.turns;
  assert.deepEqual([note!.kind, note!.text, note!.notice, note!.reminder], ["notice", "", "execution-reminder", reminder]);
  assert.equal(note!.steer?.id, "steer-1", "its receipt is the supplement's, as for any input");
  assert.deepEqual([repeat!.kind, repeat!.text, repeat!.notice, repeat!.repeat], ["notice", "", "repeat", { kind: "repeated-calls", count: 3 }]);
  assert.ok(!JSON.stringify(repeat).includes("read"), "no tool name");
  // A note of the Host's that is not a reminder keeps its text.
  staged = false;
  assert.equal(projectReminder(index, "session", event), event);
});

test("62-4B-1f: the session's queue is read without the platform's reminders, each taken back by the Host's record of it, never by its words", async () => {
  const reminder: AgentExecutionReminderFacts = { kind: "living-document", path: "notes.md", bytes: 9000, appends: 3 };
  const note = { inputId: "steer-1", text: "Platform notice, not from the person. …", source: "app" as const, key: "host.1", atMs: 1, from: { run: "run-1", applied: true, endedBy: { state: "stopped" as const } } };
  const other = { inputId: "steer-2", text: "Plan board updated.", source: "app" as const, key: "host.2", atMs: 2 };
  const person = { inputId: "input-3", text: "Platform notice, not from the person. …", source: "person" as const, key: "send.3", atMs: 3 };
  const index = { supplements: { [supplementIdentity(note.key, note.text)]: { clauses: [], named: [], categories: [], reminder },
    [supplementIdentity(other.key, other.text)]: { clauses: [], named: [], categories: [] } } };
  const withdrawn: string[] = [];
  const kept = await withoutQueuedReminders(index, { inputQueue: async () => ({ queued: [note, other, person] }), withdrawQueuedInput: async id => { withdrawn.push(id); } });
  assert.deepEqual(withdrawn, ["steer-1"]);
  assert.deepEqual(kept.map(input => input.inputId), ["steer-2", "input-3"], "the Host's other notes and the person's words, even in the same wording, stay");
});

test("62-4B-1f: a session that takes no change keeps the reminder in its queue, yet it is still left out of what is read; another failure is not hidden", async () => {
  const reminder: AgentExecutionReminderFacts = { kind: "living-document", path: "notes.md", bytes: 9000, appends: 3 };
  const note = { inputId: "steer-1", text: "Platform notice, not from the person. …", source: "app" as const, key: "host.1", atMs: 1 };
  const person = { inputId: "input-2", text: "Go on", source: "person" as const, atMs: 2 };
  const index = { supplements: { [supplementIdentity(note.key, note.text)]: { clauses: [], named: [], categories: [], reminder } } };
  const refusing = (code: string) => ({ inputQueue: async () => ({ queued: [note, person] }),
    withdrawQueuedInput: async () => { throw Object.assign(new Error("refused"), { code }); } });
  assert.deepEqual((await withoutQueuedReminders(index, refusing("SESSION_NOT_ACTIVE"))).map(input => input.inputId), ["input-2"], "an archived conversation reads without it");
  await assert.rejects(withoutQueuedReminders(index, refusing("STORAGE_UNAVAILABLE")), { code: "STORAGE_UNAVAILABLE" });
});
