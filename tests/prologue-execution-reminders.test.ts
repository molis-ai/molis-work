import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentRunRef, AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_AGENT_EXECUTION_REMINDERS, type AgentExecutionReminderFacts, type AgentExecutionReminders } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AgentReviewQueue, COORDINATION_PROMPTS, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import {
  applyRunEvent,
  emptyPrologueStreamState,
  type PrologueEvent,
  executionReminders,
  projectHostInput,
  supplementIdentity,
  queuedForLater,
  type SessionIndex,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// 62-4B-1f: the platform's execution reminders judge only what the Host recorded of each write (path, length, SHA-256), with the
// file's earlier bytes read back through the Host to tell an append from a rewrite. These tests stand in for the Host's ports with
// an in-memory directory and record, and check what was read, written and sent.

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const living = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.living-document")!;

const encode = (text: string) => new TextEncoder().encode(text), decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function harness(switches: AgentExecutionReminders) {
  const files = new Map<string, Uint8Array>();
  // Each write is recorded under its own checkpoint with what the file was before, as the Host's checkpoints do.
  const checkpoints = new Map<string, { paths: string[]; before: Map<string, Uint8Array | undefined> }>();
  const index = { living_documents: undefined } as Partial<SessionIndex> as SessionIndex;
  const calls = { reads: 0, updates: 0, lists: 0, previews: 0 };
  const steers: Array<{ text: string; prompt: OwnedPrompt; reminder: AgentExecutionReminderFacts }> = [], withdrawn: string[] = [];
  let current = true, turn = 0, written = 0;
  const at = { step: { key: "run:1", checkpoints: [] as string[] } };
  /** A Host read that fails, to see the other reminders go on. */
  const failing = { listDir: false, previewRewind: false, checkpointPaths: false, contents: false };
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
    listDir: async dir => {
      calls.lists++;
      if (failing.listDir) throw new Error("listing failed");
      const prefix = dir === "." ? "" : dir + "/", entries = new Map<string, "file" | "dir">();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length), slash = rest.indexOf("/");
        entries.set(prefix + (slash < 0 ? rest : rest.slice(0, slash)), slash < 0 ? "file" : "dir");
      }
      return [...entries].map(([path, kind]) => ({ path, kind }));
    },
    step: () => at.step,
    checkpointPaths: async ids => { if (failing.checkpointPaths) throw new Error("checkpoints unreadable"); return ids.flatMap(id => checkpoints.get(id)?.paths ?? []); },
    previewRewind: async (id, contents) => {
      calls.previews++;
      if (failing.previewRewind || contents && failing.contents) throw new Error("preview failed");
      const taken = checkpoints.get(id)!;
      return { files: taken.paths.map(path => {
        const now = files.get(path), was = taken.before.get(path);
        return { path, current: now && sha(now), restored: was && sha(was),
          ...(contents ? { contents: { current: { exists: !!now, text: now ? decode(now) : "" }, restored: { exists: !!was, text: was ? decode(was) : "" } } } : {}) };
      }) };
    },
    steer: async (text, prompt, reminder) => { steers.push({ text, prompt, reminder }); return `steer-${steers.length}`; },
    withdraw: async steerId => { withdrawn.push(steerId); },
  });
  /** One turn that wrote these files, as the runtime reports it; answers the checkpoints they were recorded under. */
  const writes = async (...files_: Array<[string, string]>) => {
    const changes = files_.map(([path, text]) => {
      const checkpointId = `cp-${++written}`, bytes = encode(text);
      checkpoints.set(checkpointId, { paths: [path], before: new Map([[path, files.get(path)]]) });
      files.set(path, bytes);
      return { path, byteLength: bytes.byteLength, digest: sha(bytes), checkpointId };
    });
    reminders.observe({ type: "turn-changes", turn: turn++, changes });
    await reminders.idle();
    return changes.map(change => change.checkpointId);
  };
  const write = (path: string, text: string) => writes([path, text]);
  /** A file that was there before the round. */
  const seed = (path: string, text: string) => { files.set(path, encode(text)); };
  return { reminders, index, calls, steers, withdrawn, write, writes, seed, files, at, failing, stop: () => { current = false; } };
}

/** Only the living-document reminder, with these limits. */
const switched = (living_document: AgentExecutionReminders["living_document"]): AgentExecutionReminders =>
  ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, scope: false, macro: false, living_document });
const only = (kind: "scope" | "macro"): AgentExecutionReminders =>
  ({ scope: kind === "scope", macro: kind === "macro", repeat_notice: true, living_document: { ...DEFAULT_AGENT_EXECUTION_REMINDERS.living_document, enabled: false } });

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

test("62-4B-1f: a file written several times in one turn is judged once, on what the turn left in it", async () => {
  const { steers, index, write, writes } = harness(switched({ enabled: true, appends: 2, min_bytes: 1 }));
  await write("notes.md", "one\n");
  await writes(["notes.md", "one\ntwo\n"], ["notes.md", "one\ntwo\nthree\n"]);
  assert.equal(index.living_documents?.["notes.md"]?.appends, 1, "the turn appended, and that is one append");
  await write("notes.md", "one\ntwo\nthree\nfour\n");
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "living-document", path: "notes.md", bytes: 19, appends: 2 }]);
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
  assert.deepEqual([calls.reads, calls.updates, calls.lists, calls.previews, steers.length], [0, 0, 0, 0, 0]);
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

/** A small workspace: a root package, two packages under `packages/`, and documents outside any package of their own. */
function workspace(kind: "scope" | "macro") {
  const held = harness(only(kind));
  held.seed("package.json", JSON.stringify({ name: "root", private: true }));
  held.seed("packages/a/package.json", JSON.stringify({ name: "@x/a", dependencies: { old: "1.0.0" } }, null, 2));
  held.seed("packages/a/src/index.ts", "export {};\n");
  held.seed("packages/b/package.json", JSON.stringify({ name: "@x/b" }));
  held.seed("packages/b/src/index.ts", "export {};\n");
  held.seed("crates/c/Cargo.toml", "[package]\nname = \"c\"\n");
  held.seed("docs/guide.md", "Guide\n");
  return held;
}

test("62-4B-1f: a written path belongs to the nearest directory holding a manifest; a turn writing outside its step's modules is told once, and only of the new ones", async () => {
  const { steers, writes, reminders } = workspace("scope");
  await writes(["packages/a/src/index.ts", "export const a = 1;\n"]);
  assert.equal(steers.length, 0, "the step's first writes are its scope");
  await writes(["packages/a/src/more.ts", "export const more = 1;\n"]);
  assert.equal(steers.length, 0, "a write in the same module");
  await writes(["packages/b/src/index.ts", "export const b = 1;\n"], ["docs/guide.md", "Guide, revised\n"], ["packages/b/src/other.ts", "export {};\n"]);
  assert.equal(steers.length, 1, "one reminder for the turn");
  const [sent] = steers;
  assert.equal(sent!.prompt, COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.scope"));
  assert.ok(sent!.text.startsWith(sent!.prompt.body));
  assert.deepEqual(sent!.reminder, { kind: "scope", step_modules: ["packages/a"], new_modules: [".", "packages/b"] }, "the root holds a manifest too");
  await writes(["packages/b/src/index.ts", "export const b = 2;\n"], ["packages/a/src/index.ts", "export const a = 2;\n"]);
  assert.equal(steers.length, 1, "a module told of has joined the step");
  await reminders.dispose();
});

test("62-4B-1f: taking up another step starts its scope from what the board recorded for that step, not from this turn's own writes", async () => {
  const { steers, writes, at } = workspace("scope");
  const [earlier] = await writes(["packages/b/src/index.ts", "export const b = 1;\n"]);
  // The round takes up a cell whose handling already wrote in packages/b; the board's receipts already count this turn's write too.
  at.step = { key: "board:cell:1", checkpoints: [earlier!, "cp-2"] };
  await writes(["packages/a/src/index.ts", "export const a = 1;\n"]);
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "scope", step_modules: ["packages/b"], new_modules: ["packages/a"] }]);
  // A step with nothing written yet has no scope to leave.
  at.step = { key: "board:other:1", checkpoints: [] };
  await writes(["crates/c/src/lib.rs", "pub fn c() {}\n"]);
  assert.equal(steers.length, 1);
});

test("62-4B-1f: a file written three times in one turn is this turn's write, not the step's earlier scope", async () => {
  const { steers, writes, at } = workspace("scope");
  const [earlier] = await writes(["packages/b/src/index.ts", "export const b = 1;\n"]);
  // The board's receipts for the step already hold all three of this turn's writes, the middle one included.
  at.step = { key: "board:cell:1", checkpoints: [earlier!, "cp-2", "cp-3", "cp-4"] };
  await writes(["packages/a/src/index.ts", "one\n"], ["packages/a/src/index.ts", "two\n"], ["packages/a/src/index.ts", "three\n"]);
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "scope", step_modules: ["packages/b"], new_modules: ["packages/a"] }]);
});

test("62-4B-1f: a turn that changes the project's structure is told once: a new manifest of any kind, dependency names a package.json gained or lost, those pointing at the workspace marked by their own version", async () => {
  const { steers, writes } = workspace("macro");
  await writes(["packages/a/package.json", JSON.stringify({ name: "@x/a", scripts: { test: "node --test" }, dependencies: { old: "1.0.0" } }, null, 2)]);
  assert.equal(steers.length, 0, "a package.json edit that leaves its dependencies alone is no structural change");
  await writes(["packages/a/package.json", JSON.stringify({ name: "@x/a", dependencies: { "@x/b": "workspace:*", "left-pad": "1.3.0" },
    devDependencies: { tsx: "4.0.0", vendored: "file:../../vendor/v" } }, null, 2)],
  ["packages/d/package.json", JSON.stringify({ name: "@x/d" })], ["crates/e/Cargo.toml", "[package]\nname = \"e\"\n"],
  ["crates/c/Cargo.toml", "[package]\nname = \"c\"\n\n[dependencies]\nserde = \"1\"\n"], ["docs/guide.md", "Guide 2\n"]);
  assert.equal(steers.length, 1, "one reminder for the turn");
  const [sent] = steers;
  assert.equal(sent!.prompt, COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.macro"));
  assert.deepEqual(sent!.reminder, { kind: "macro", changes: [
    { path: "packages/a/package.json", change: "dependencies", added: ["@x/b", "left-pad", "tsx", "vendored"], removed: ["old"], local: ["@x/b", "vendored"] },
    { path: "packages/d/package.json", change: "new-module" },
    { path: "crates/e/Cargo.toml", change: "new-module" },
  ] }, "another kind of manifest counts only when new: its dependencies are not parsed");
});

test("62-4B-1f: a manifest written twice in one turn is judged from before the turn to what the turn left", async () => {
  const { steers, writes } = workspace("macro");
  await writes(["packages/c/package.json", JSON.stringify({ name: "@x/c" })], ["packages/c/package.json", JSON.stringify({ name: "@x/c", version: "0.1.0" })]);
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "macro", changes: [{ path: "packages/c/package.json", change: "new-module" }] }], "created, then edited: new");
  await writes(["packages/a/package.json", JSON.stringify({ name: "@x/a", dependencies: { old: "1.0.0", added: "2.0.0" } })],
    ["packages/a/package.json", JSON.stringify({ name: "@x/a", scripts: { build: "tsc" }, dependencies: { old: "1.0.0", added: "2.0.0" } })]);
  assert.deepEqual(steers.at(-1)!.reminder, { kind: "macro", changes: [{ path: "packages/a/package.json", change: "dependencies", added: ["added"], removed: [], local: [] }] },
    "a dependency added, then the scripts edited: still the dependency");
});

test("62-4B-1f: a package.json that is not valid JSON, or too long to preview with its texts, says nothing of its dependencies; a new one still counts", async () => {
  const { steers, writes, failing } = workspace("macro");
  await writes(["packages/a/package.json", "{ not json"]);
  assert.equal(steers.length, 0, "not valid JSON: nothing is said");
  // The runtime refuses a preview whose texts are over its byte limit: whether the file existed is all that is known.
  failing.contents = true;
  await writes(["packages/a/package.json", JSON.stringify({ name: "@x/a", dependencies: { other: "1.0.0" } })]);
  assert.equal(steers.length, 0, "too long to compare: nothing is said, rather than an edit or a partial comparison");
  await writes(["packages/z/package.json", JSON.stringify({ name: "@x/z" })]);
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "macro", changes: [{ path: "packages/z/package.json", change: "new-module" }] }]);
});

test("62-4B-1f: each reminder is switched on its own: scope without structure, structure without scope", async () => {
  const scopeOnly = workspace("scope");
  await scopeOnly.writes(["packages/a/src/index.ts", "export const a = 1;\n"]);
  await scopeOnly.writes(["packages/n/package.json", JSON.stringify({ name: "@x/n" })]);
  assert.deepEqual(scopeOnly.steers.map(one => one.reminder.kind), ["scope"]);
  assert.equal(scopeOnly.calls.previews, 0, "no manifest is previewed for structure");
  const macroOnly = workspace("macro");
  await macroOnly.writes(["packages/a/src/index.ts", "export const a = 1;\n"]);
  await macroOnly.writes(["packages/n/package.json", JSON.stringify({ name: "@x/n" })]);
  assert.deepEqual(macroOnly.steers.map(one => one.reminder.kind), ["macro"]);
  assert.equal(macroOnly.calls.lists, 0, "no directory is listed for scope");
});

test("62-4B-1f: a Host read that fails leaves the other reminders going, and the next turn asks again", async () => {
  const all = harness({ scope: true, macro: true, repeat_notice: true, living_document: { enabled: true, appends: 1, min_bytes: 1 } });
  all.seed("package.json", JSON.stringify({ name: "root" }));
  all.seed("packages/a/package.json", JSON.stringify({ name: "@x/a" }));
  all.seed("notes.md", "one\n");
  await all.writes(["packages/a/src/index.ts", "export {};\n"], ["notes.md", "one\n"]);
  // Previews fail: the living document and the scope still speak.
  all.failing.previewRewind = true;
  await all.writes(["packages/n/package.json", JSON.stringify({ name: "@x/n" })], ["notes.md", "one\ntwo\n"]);
  assert.deepEqual(all.steers.map(one => one.reminder.kind), ["living-document", "scope"]);
  // Listings fail: the living document and the structure still speak; the scope puts no path in a module it could not see.
  all.failing.previewRewind = false;
  all.failing.listDir = true;
  await all.writes(["packages/m/package.json", JSON.stringify({ name: "@x/m" })], ["notes.md", "one\ntwo\nthree\n"]);
  assert.deepEqual(all.steers.slice(2).map(one => one.reminder.kind), ["living-document", "macro"]);
  // Listings back: a failed one was not kept, so packages/m is a module again and joins the scope with a reminder.
  all.failing.listDir = false;
  await all.writes(["packages/m/src/index.ts", "export {};\n"]);
  assert.deepEqual(all.steers.at(-1)!.reminder, { kind: "scope", step_modules: [".", "packages/a", "packages/n"], new_modules: ["packages/m"] });
});

test("62-4B-1f: a step whose earlier writes the Host cannot list begins with this turn's writes, and is set from then on", async () => {
  const { steers, writes, at, failing } = workspace("scope");
  const [earlier] = await writes(["packages/b/src/index.ts", "export const b = 1;\n"]);
  at.step = { key: "board:cell:1", checkpoints: [earlier!] };
  failing.checkpointPaths = true;
  await writes(["packages/a/src/index.ts", "export const a = 1;\n"]);
  assert.equal(steers.length, 0, "nothing is reported against a scope that could not be read");
  await writes(["packages/b/src/index.ts", "export const b = 2;\n"]);
  assert.deepEqual(steers.map(one => one.reminder), [{ kind: "scope", step_modules: ["packages/a"], new_modules: ["packages/b"] }], "the step was set from that turn");
});

test("62-4B-1f: with scope and structure reminders off, no directory is listed and no rewind previewed; once the round is stopping, neither", async () => {
  const off = harness({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, scope: false, macro: false, living_document: { enabled: false, appends: 1, min_bytes: 1 } });
  off.seed("package.json", "{}");
  await off.writes(["package.json", JSON.stringify({ dependencies: { a: "1" } })], ["src/x.ts", "x"]);
  assert.deepEqual([off.calls.lists, off.calls.previews, off.steers.length], [0, 0, 0]);
  const stopping = harness({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: false, appends: 1, min_bytes: 1 } });
  stopping.seed("package.json", "{}");
  stopping.stop();
  await stopping.writes(["package.json", JSON.stringify({ dependencies: { a: "1" } })], ["lib/x.ts", "x"]);
  assert.deepEqual([stopping.calls.lists, stopping.calls.previews, stopping.steers.length], [0, 0, 0]);
});

test("62-4B-1f: the run view shows a reminder by which one it is and its facts, and a repeat notice by what repeated, never by the model's wording", () => {
  const reminder: AgentExecutionReminderFacts = { kind: "living-document", path: "notes.md", bytes: 9000, appends: 3 };
  let staged = true;
  const index = { supplement: () => ({ clauses: [], named: [], categories: [], ...(staged ? { reminder } : {}) }) };
  const event: PrologueEvent = { type: "prompt", role: "user", source: "app", key: "host.1", text: "Platform notice, not from the person. …", steerId: "steer-1" };
  const shown = projectHostInput(index, "session", event);
  const state = emptyPrologueStreamState();
  applyRunEvent(state, shown, "2026-12-18T00:00:00.000Z");
  applyRunEvent(state, { type: "repeat-noticed", kind: "repeated-calls", count: 3, tool: "read" } as PrologueEvent, "2026-12-18T00:00:01.000Z");
  const [note, repeat] = state.turns;
  assert.deepEqual([note!.kind, note!.text, note!.notice, note!.reminder], ["notice", "", "execution-reminder", reminder]);
  assert.equal(note!.steer?.id, "steer-1", "its receipt is the supplement's, as for any input");
  assert.deepEqual([repeat!.kind, repeat!.text, repeat!.notice, repeat!.repeat], ["notice", "", "repeat", { kind: "repeated-calls", count: 3 }]);
  assert.ok(!JSON.stringify(repeat).includes("read"), "no tool name");
  // A note of the Host's with nothing kept for people says only that there was one (134-2).
  staged = false;
  const other = emptyPrologueStreamState();
  applyRunEvent(other, projectHostInput(index, "session", event), null);
  assert.deepEqual([other.turns[0]!.text, other.turns[0]!.notice], ["", "host-note"]);
});

test("62-4B-1f: the session's queue is read without the platform's reminders, each taken back by the Host's record of it, never by its words", async () => {
  const reminder: AgentExecutionReminderFacts = { kind: "living-document", path: "notes.md", bytes: 9000, appends: 3 };
  const note = { inputId: "steer-1", text: "Platform notice, not from the person. …", source: "app" as const, key: "host.1", atMs: 1, from: { run: "run-1", applied: true, endedBy: { state: "stopped" as const } } };
  const other = { inputId: "steer-2", text: "Plan board updated.", source: "app" as const, key: "host.2", atMs: 2 };
  const person = { inputId: "input-3", text: "Platform notice, not from the person. …", source: "person" as const, key: "send.3", atMs: 3 };
  const index = { supplements: { [supplementIdentity(note.key, note.text)]: { clauses: [], named: [], categories: [], reminder },
    [supplementIdentity(other.key, other.text)]: { clauses: [], named: [], categories: [] } } };
  const withdrawn: string[] = [];
  const kept = await queuedForLater(index, { inputQueue: async () => ({ queued: [note, other, person] }), withdrawQueuedInput: async id => { withdrawn.push(id); } });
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
  assert.deepEqual((await queuedForLater(index, refusing("SESSION_NOT_ACTIVE"))).map(input => input.inputId), ["input-2"], "an archived conversation reads without it");
  await assert.rejects(queuedForLater(index, refusing("STORAGE_UNAVAILABLE")), { code: "STORAGE_UNAVAILABLE" });
});

const untilReminder = async <T>(read: () => Promise<T | undefined>, ms = 15_000): Promise<T> => {
  for (const deadline = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const endedReminderView = (view: AgentRunView) => ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined;

async function reminderRound(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "reminder-queue-")), project = join(home, "project");
  await mkdir(project);
  const bodies: string[] = [];
  const state = { calls: 0, ref: undefined as AgentRunRef | undefined, carrying: Promise.withResolvers<void>() };
  const write = (text: string) => cogniaScriptedResponse({ name: "write", input: { path: "notes.md", text } });
  const read = () => cogniaScriptedResponse({ name: "read", input: { path: "notes.md" } });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    bodies.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    switch (++state.calls) {
      case 1: return write("one\n");
      case 2: case 4: return read();
      case 3: return write("one\ntwo\n");
      case 5: return write("one\ntwo\nthree\n");
      case 6: {
        await untilReminder(async () => (await adapter.read(state.ref!)).turns.some(turn => turn.notice === "execution-reminder"));
        return read();
      }
      case 7: {
        state.carrying.resolve();
        await new Promise<void>(resolve => { if (init.signal?.aborted) resolve(); else init.signal?.addEventListener("abort", () => resolve(), { once: true }); });
        return cogniaModelResponse("Too late.");
      }
      default: return cogniaModelResponse("Done.");
    }
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    executionReminders: () => ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: true, appends: 2, min_bytes: 1 } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter = await open();
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  let approving = true;
  void (async () => {
    while (approving) {
      for (const review of queue.list("board", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "owner" }).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  t.after(() => { approving = false; });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: project, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Notes" });
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "writer", execution: "text-edit", host_tools: ["read-file", "write"],
    prompts: [resolvedPrompt("base", "You keep the notes the person asks for.", { layer: "base" })] };
  const start = async (task: string) => {
    const handle = await adapter.start({ ...owner, session, role_id: "writer", task, role, queued: "carry" },
      { beforeDispatch: modelDispatch(() => undefined, () => undefined, () => undefined) });
    state.ref = handle.ref;
    return handle.ref;
  };
  const livingSnippet = living.body.slice(0, 40);
  return { get adapter() { return adapter; }, reopen: async () => { await adapter.close(); adapter = await open(); }, session, start, state, bodies, living: livingSnippet };
}

test("62-4B-1f: a reminder in a call the round never got the answer to does not wait in the session's queue, nor ride into the next round", { timeout: 60_000 }, async t => {
  const round = await reminderRound(t);
  const first = await round.start("Keep notes.md");
  await round.state.carrying.promise;
  assert.ok(round.bodies.at(-1)!.includes(round.living), "the reminder went into the call");
  await round.adapter.control(first, { kind: "stop" });
  const view = await untilReminder(async () => endedReminderView(await round.adapter.read(first)));
  assert.notEqual(view.phase, "completed");
  const note = view.turns.find(turn => turn.notice === "execution-reminder")!;
  assert.ok(note.steer, "the reminder is an input of the round");
  assert.deepEqual(await untilReminder(async () => {
    const located = await round.adapter.inputs!.read!({ session_id: first.session_id, input_id: note.steer!.id });
    return located?.state === "queued" ? undefined : located;
  }), { state: "withdrawn", ref: { session_id: first.session_id, input_id: note.steer!.id } });
  assert.ok(!((await round.adapter.readSession(round.session)).queued_inputs ?? []).some(input => input.text.includes(round.living)), "no page shows it waiting");
  const from = round.bodies.length;
  const second = await round.start("Go on with notes.md");
  assert.ok(await untilReminder(async () => endedReminderView(await round.adapter.read(second))));
  const next = round.bodies.slice(from);
  assert.ok(next.length > 0 && next.every(body => !body.includes(round.living)), "the next round's requests do not carry it");
  assert.ok(!(await round.adapter.read(second)).turns.some(turn => turn.steer && turn.notice === "execution-reminder"), "the next round took no reminder in");
});

test("62-4B-1f: after the Home stopped under the round, the reminder the runtime puts back in the queue is not listed or carried either", { timeout: 60_000 }, async t => {
  const round = await reminderRound(t);
  const first = await round.start("Keep notes.md");
  await round.state.carrying.promise;
  await round.reopen();
  const { runs } = await round.adapter.recovery!.inspect(round.session);
  const cut = runs.find(run => run.run_id === first.run_id);
  if (cut) await round.adapter.recovery!.close(round.session, first.run_id, cut.version);
  assert.ok(!((await round.adapter.readSession(round.session)).queued_inputs ?? []).some(input => input.text.includes(round.living)), "no page shows it waiting");
  const from = round.bodies.length;
  const second = await round.start("Go on with notes.md");
  const view = await untilReminder(async () => endedReminderView(await round.adapter.read(second)));
  assert.ok(round.bodies.slice(from).every(body => !body.includes(round.living)), "the next round's requests do not carry it");
  assert.ok(!view.turns.some(turn => turn.steer && turn.notice === "execution-reminder"), "the next round took no reminder in");
});
