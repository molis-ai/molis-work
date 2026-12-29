import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { RoundChanges, takeBack, undoneFor, undoReader } from "../apps/local-host/dist/plugin-changes.js";
import { capabilityStepReader } from "../apps/local-host/dist/action-words.js";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageText } from "./fixtures/page-text.js";

installHostUiText();

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plugin-change-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const make: ActionView = {
    capability_id: "note.make", operation: "command", availability: { available: true },
    provider: { kind: "system", provider_id: "system.notes", title: "Notes", title_text: { owner: "workbench", key: "workbench.provider.action-usages" } },
    action: { title: "Make", title_text: { key: "workbench.capability-library.system-assistant-panel--assistant-panel-send.title" },
      description: "Add note", effect: "local_write", kind: "operation", scope: "project", audiences: ["user"], permissions: [],
      subject_kinds: ["note"], input_schema: { type: "object" }, result_subject: { id: "id" },
      undo: { capability_id: "note.remove", input: { id: "id" } } },
  };
  const remove: ActionView = { ...make, capability_id: "note.remove", action: { ...make.action, title: "Remove", undo: undefined } };
  const changes = new RoundChanges(home, "p", "child", () => new Set());
  changes.all([make, remove]);
  const run = { ref: { session_id: "parent", run_id: "r" },
    activity: [{ call_id: "a", name: "subagent", child_run: { session_id: "child", run_id: "r1" } }] } as unknown as AgentRunView;
  const read = undoReader(home);
  return {
    make: (id: string, title: string) => changes.made(make, {}, { id, title }, { run_id: "r1", call_id: id }),
    remove: (id: string) => changes.made(remove, { id }, {}, { run_id: "r1", call_id: id + "-removed" }),
    view: () => read(run).activity[0]!.undos!,
    undo: (id: string, person: Parameters<typeof takeBack>[4]) => takeBack(home, "p", run, id, person, () => {}),
    told: () => undoneFor(home, ["child"])!,
  };
}

test("later words distinguish similar object titles in a sub-task and the next round", async t => {
  const f = await fixture(t), prefix = "📄".repeat(102), first = prefix + "  校对原文", second = prefix + "  照合";
  f.make("a", first); f.make("b", second);
  assert.deepEqual(f.view().map(row => row.what), [first, second]);
  const sent: unknown[] = [];
  await f.undo(f.view()[1]!.undo_id, async () => async input => { sent.push(input); });
  assert.deepEqual(sent, [{ id: "b" }]);
  const [fact] = JSON.parse(f.told().text);
  assert.equal(fact.what, second);
  assert.deepEqual(Object.keys(fact).sort(), ["action", "undone_at", "what"]);
});

test("a sub-task's undo names the change in the reader's language and keeps the title verbatim", async t => {
  const f = await fixture(t);
  f.make("a", "Original · 変更");
  for (const locale of ["zh", "en", "ja"] as const) {
    const say = pageText(locale), named = say("workbench.provider.action-usages") + " · " + say("workbench.capability-library.system-assistant-panel--assistant-panel-send.title");
    const [shown] = runWithLocale(locale, f.view);
    assert.deepEqual(shown, { undo_id: shown!.undo_id, title: named, what: "Original · 変更", state: "available" });
  }
});

test("an exact undo spent while opening the action is not sent again, even after a failed try", async t => {
  const f = await fixture(t), attempts: unknown[] = [];
  for (const id of ["first", "retry"]) {
    f.make(id, id);
    const change = f.view().at(-1)!;
    if (id === "retry") {
      await assert.rejects(f.undo(change.undo_id, async () => async () => { throw new Error("temporarily unavailable"); }), { code: "assistant.failed" });
      assert.equal(f.view().at(-1)!.state, "failed");
    }
    const result = await f.undo(change.undo_id, async () => {
      f.remove(id);
      return async input => { attempts.push(input); };
    });
    assert.equal(result.state, "undone");
    assert.deepEqual(attempts, []);
    await assert.rejects(f.undo(change.undo_id, async () => assert.fail("must not open again")), { code: "assistant.state" });
  }
});

test("a late result preserves the time and the receipts of a change spent by the round", async t => {
  const f = await fixture(t);
  f.make("a", "buy paper");
  await f.undo(f.view()[0]!.undo_id, async () => async () => {
    f.remove("a");
    f.told().told();
  });
  assert.equal(f.told(), undefined);
});

test("P2-8② takeBack formats the returned undo title using the supplied localized capability step reader", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plugin-change-locale-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const pluginId = "11111111-1111-4111-8111-111111111111";
  const make: ActionView = {
    capability_id: "ext.notes.make", operation: "command", availability: { available: true },
    provider: { kind: "plugin", provider_id: pluginId, title: "Raw Plugin", plugin_id: pluginId, title_text: { owner: pluginId, key: "ext-notes.plugin.name" } },
    action: {
      title: "Raw Make", title_text: { key: "ext-notes.make.title" }, description: "Add note", effect: "local_write", kind: "operation", scope: "project", audiences: ["user"], permissions: [],
      subject_kinds: ["note"], input_schema: { type: "object" }, result_subject: { id: "id" },
      undo: { capability_id: "ext.notes.remove", input: { id: "id" } },
    },
  };
  const remove: ActionView = { ...make, capability_id: "ext.notes.remove", action: { ...make.action, title: "Remove", undo: undefined } };
  const changes = new RoundChanges(home, "p", "child", () => new Set());
  changes.all([make, remove]);
  changes.made(make, {}, { id: "n1", title: "Item 1" }, { run_id: "r1", call_id: "c1" });
  const run = {
    ref: { session_id: "parent", run_id: "r" },
    activity: [{ call_id: "a", name: "subagent", child_run: { session_id: "child", run_id: "r1" } }],
  } as unknown as AgentRunView;
  const projectReaders = new Map([[pluginId, {
    owner: pluginId,
    textOwner: pluginTextOwner({ plugin_uuid: pluginId, ui: { locales: { text_prefix: "ext-notes" } } }),
    default: "zh",
    pack: (locale: string) => ({ owner: pluginId, locale, messages: { "ext-notes.plugin.name": "本地化插件", "ext-notes.make.title": "新建笔记" } }),
  }]]);
  const localizedNames = capabilityStepReader({ homeDirectory: home, projectReaders: projectReaders as never });
  await runWithLocale("zh", async () => {
    const [before] = undoReader(home, localizedNames)(run).activity[0]!.undos!;
    assert.equal(before!.title, "本地化插件 · 新建笔记");
    const undone = await takeBack(home, "p", run, before!.undo_id, async () => async () => {}, () => {}, localizedNames);
    assert.equal(undone.state, "undone");
    assert.equal(undone.title, "本地化插件 · 新建笔记");
  });
});
