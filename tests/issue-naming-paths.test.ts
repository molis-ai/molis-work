import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ISSUES_PLUGIN_ID, issuesActions as actions } from "@molis-ai/molis-work-plugin-issues";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

const description = "  关闭编辑器后\n  输入的内容消失了。  ";
const answer = { status: "named", type: "bug", title: "关闭编辑器后内容丢失" };
const fresh = { ...answer, title: "重新打开时内容丢失" };

function gate() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  return {
    pause: () => { entered.resolve(); return release.promise; },
    reached: (pending: Promise<unknown>) => Promise.race([entered.promise, pending.then(() => assert.fail("Action skipped the expected wait"))]),
    release: release.resolve,
  };
}

async function issues(t: TestContext, waiting?: ReturnType<typeof gate>) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const model = await recordingTextModel(t, env.home, async () => {
    if (model.requests.length > 1) return JSON.stringify(fresh);
    await waiting?.pause();
    return JSON.stringify(answer);
  }, env.withCatalog);
  const project = await env.createProject("Issue naming", [ISSUES_PLUGIN_ID]);
  const caller = await env.host.localPersonContext(project.reference);
  const bound = bindActionClient(env.host.actionClient(project.reference), () => caller);
  const draft = { draft_id: crypto.randomUUID() };
  const rows = () => {
    const db = openPartitionLibraryDatabase(env.home, project.project_id, ISSUES_PLUGIN_ID);
    try {
      return [db.prepare("SELECT id FROM issues").all().length, db.prepare("SELECT issue_id FROM issue_creations").all().length];
    } finally { db.close(); }
  };
  return { home: env.home, bound, draft, requests: model.requests, rows,
    disable: async () => env.web.delete(`/api/settings/projects/${project.project_id}/plugins`, {
      plugin_id: ISSUES_PLUGIN_ID, expected_revision: await projectPluginRevision(env.web, project.project_id),
    }),
    enable: () => addProjectPlugin(env.web, project.project_id, ISSUES_PLUGIN_ID),
    prepare: () => bound.invoke(actions.prepare, { ...draft, description }),
    grant: (enabled: boolean) => setServiceSwitch(env.host.permissions!.service, ISSUES_PLUGIN_ID, project.project_id, "model:invoke", enabled) };
}

for (const change of ["saved", "retired"] as const) {
  test(`104-1b T1 issues.name_draft respects a draft ${change} by hand after the answer`, { timeout: 60_000 }, async t => {
    const f = await issues(t), ready = gate();
    await f.prepare();
    // host-complete-text checks authority after inference returns. Pause that check before
    // delivery, while a manual save can still finish independently of the naming transaction.
    const pending = f.bound.invoke(actions.nameDraft, f.draft, {
      async beforeEffect() {
        if (f.requests.length && currentPluginAction()?.checked?.passed === false) await ready.pause();
      },
    });
    const manual = { ...f.draft, title: "我写的标题", type: "experience" as const };
    try {
      await ready.reached(pending);
      assert.equal(f.requests.length, 1);
      assert.deepEqual(f.rows(), [0, 0]);
      if (change === "saved") {
        const saved = await f.bound.invoke(actions.capture, manual);
        assert.equal(typeof saved.creation_token, "string");
      } else {
        assert.deepEqual(await f.bound.invoke(actions.cancel, f.draft), { saved_id: null });
      }
    } finally { ready.release(); }
    if (change === "saved") {
      const result = await pending;
      const saved = await f.bound.invoke(actions.read, { id: f.draft.draft_id });
      assert.deepEqual([saved.title, saved.type, saved.description, saved.entered_via, saved.version],
        [manual.title, manual.type, description, "manual", 1]);
      assert.deepEqual(result, { status: "saved", issue: saved }, "only the manual writer owns the undo token");
      assert.deepEqual(f.rows(), [1, 1]);
    } else {
      await assert.rejects(pending, { code: "actions.conflict" });
      await assert.rejects(f.bound.invoke(actions.capture, manual), { code: "actions.conflict" });
      assert.deepEqual(f.rows(), [0, 0]);
    }
    assert.equal(f.requests.length, 1);
  });
}

for (const change of ["cancel", "revoke", "disable"] as const) {
  test(`104-1b T2 issues.suggest_name: ${change} after dispatch stops delivery and permits a fresh suggestion`, { timeout: 60_000 }, async t => {
    const waiting = gate(), f = await issues(t, waiting);
    const { creation_token: _token, ...original } = await f.bound.invoke(actions.create, { description, title: "原标题", type: "feature" });
    const controller = new AbortController();
    const pending = f.bound.invoke(actions.suggestName, { description }, { signal: controller.signal, beforeEffect: async () => {} });
    try {
      await waiting.reached(pending);
      const refused = assert.rejects(pending, {
        cancel: { name: "AbortError" }, revoke: { code: "plugin.grant_denied" }, disable: { code: "extension_host.plugin_stopped" },
      }[change]);
      if (change === "cancel") controller.abort();
      else if (change === "disable") await f.disable();
      else await f.grant(false);
      await refused;
      assert.deepEqual(f.rows(), [1, 1], "only the original issue and its undo record remain");
      if (change === "revoke") await f.grant(true);
      if (change === "disable") await f.enable();
    } finally { waiting.release(); }
    assert.equal(f.requests.length, 1);
    assert.deepEqual(await f.bound.invoke(actions.read, { id: original.id }), original);
    assert.deepEqual(await f.bound.invoke(actions.suggestName, { description }), fresh);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(await f.bound.invoke(actions.read, { id: original.id }), original);
    assert.deepEqual(f.rows(), [1, 1]);
  });
}

async function sharedNaming(t: TestContext) {
  const waiting = gate(), writing = gate(), f = await issues(t, waiting);
  await f.prepare();
  const controller = new AbortController();
  const leader = f.bound.invoke(actions.nameDraft, f.draft, {
    signal: controller.signal,
    async beforeEffect() {
      if (currentPluginAction()?.checked?.passed) await writing.pause();
    },
  });
  await waiting.reached(leader);
  const joined = Promise.withResolvers<void>();
  const peer = f.bound.invoke(actions.nameDraft, f.draft, {
    beforeEffect: async () => {},
    assert_authority_current() {
      // name() checks this caller synchronously as it joins, in its own running action.
      if (currentPluginAction()?.definition.capability_id === actions.nameDraft.capability_id) joined.resolve();
    },
  });
  const outcomes = Promise.allSettled([leader, peer]);
  await Promise.race([joined.promise, peer.then(() => assert.fail("The second call skipped the wait"))]);
  // Let the worker finish its synchronous join before the Host can cancel the first action.
  assert.deepEqual((await f.bound.invoke(actions.list, {})).items, []);
  assert.equal(f.requests.length, 1);
  return { ...f, leader, outcomes, controller, waiting, writing };
}

test("104-1b T2 issues.name_draft shares one committed issue with the waiter, without sharing undo", { timeout: 60_000 }, async t => {
  const f = await sharedNaming(t);
  f.waiting.release();
  f.writing.release();
  const [leader, peer] = await f.outcomes;
  assert.equal(leader.status, "fulfilled");
  assert.equal(peer.status, "fulfilled");
  assert.equal(leader.value.status, "saved");
  const { creation_token, ...saved } = leader.value.issue;
  assert.equal(typeof creation_token, "string");
  assert.deepEqual([saved.id, saved.title, saved.description], [f.draft.draft_id, answer.title, description]);
  assert.deepEqual(peer.value, { status: "saved", issue: saved });
  assert.deepEqual(await f.bound.invoke(actions.read, { id: saved.id }), saved);
  assert.deepEqual(f.rows(), [1, 1]);
  assert.equal(f.requests.length, 1);
});

test("104-1b T2 issues.name_draft lets the waiter read a manual save when the first caller cancels", { timeout: 60_000 }, async t => {
  const f = await sharedNaming(t);
  try {
    const saved = await f.bound.invoke(actions.capture, { ...f.draft, title: "本人已保存", type: "experience" });
    assert.equal(typeof saved.creation_token, "string");
    f.controller.abort();
    await assert.rejects(f.leader, { name: "AbortError" });
  } finally {
    f.waiting.release();
    f.writing.release();
  }
  const [, peer] = await f.outcomes;
  const saved = await f.bound.invoke(actions.read, { id: f.draft.draft_id });
  assert.deepEqual([saved.title, saved.description, saved.entered_via, saved.version], ["本人已保存", description, "manual", 1]);
  assert.deepEqual(peer, { status: "fulfilled", value: { status: "saved", issue: saved } });
  assert.deepEqual(f.rows(), [1, 1]);
  assert.equal(f.requests.length, 1);
});

async function verifyFreshNaming(f: Awaited<ReturnType<typeof sharedNaming>>) {
  const retry = await f.bound.invoke(actions.nameDraft, f.draft);
  assert.equal(retry.status, "saved");
  const saved = await f.bound.invoke(actions.read, { id: f.draft.draft_id });
  assert.deepEqual([saved.title, saved.description, saved.version], [fresh.title, description, 1]);
  assert.equal(retry.issue.id, saved.id);
  assert.deepEqual(f.rows(), [1, 1]);
  assert.equal(f.requests.length, 2, "only a new explicit request may name the draft again");
}

for (const stage of ["while waiting", "after the answer"] as const) {
  // Interrupted before its answer, the shared call is taken over by the live waiter under its own authority (as in Goals and Form);
  // once the answer has come back, the waiter never asks the model again.
  test(`104-1b T2 issues.name_draft: cancelling the first caller ${stage} ${stage === "while waiting" ? "lets the waiter take over" : "does not repeat the model request"}`, { timeout: 60_000 }, async t => {
    const f = await sharedNaming(t);
    try {
      if (stage === "after the answer") {
        f.waiting.release();
        await f.writing.reached(f.leader);
      }
      f.controller.abort();
      await assert.rejects(f.leader, { name: "AbortError" });
    } finally {
      f.waiting.release();
      f.writing.release();
    }
    const [, peer] = await f.outcomes;
    if (stage === "while waiting") assert.deepEqual({ requests: f.requests.length, waiter: peer.status }, { requests: 2, waiter: "fulfilled" });
    else {
      assert.deepEqual({ requests: f.requests.length, rows: f.rows(), waiter: peer.status }, { requests: 1, rows: [0, 0], waiter: "rejected" });
      await verifyFreshNaming(f);
    }
  });
}

test("104-1b T3 issues.name_draft refuses both callers when the connection changes after the shared answer", { timeout: 60_000 }, async t => {
  const f = await sharedNaming(t);
  f.waiting.release();
  try {
    await f.writing.reached(f.leader);
    withConnectorConnections(f.home, store => {
      const { connection_id } = store.list("model-api")[0]!;
      store.setEnabled(connection_id, false);
      store.setEnabled(connection_id, true);
    });
  } finally { f.writing.release(); }
  const results = await f.outcomes;
  assert.deepEqual(results.map(r => r.status === "rejected" ? r.reason.code : r.value.status),
    ["actions.configuration_changed", "actions.configuration_changed"]);
  assert.deepEqual(f.rows(), [0, 0]);
  assert.equal(f.requests.length, 1);
  await verifyFreshNaming(f);
});
