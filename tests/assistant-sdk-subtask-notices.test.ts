import { toldNow } from "./fixtures/told-now.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore, AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

installHostUiText();

test("SAI-07/10: original SDK results outside the page window survive notice recovery without restarting a parent", async t => {
  const directory = await mkdtemp(join(tmpdir(), "b59-sdk-notices-")), path = join(directory, "assistant.db");
  let db = new DatabaseSync(path), tick = Date.now(), store = new AssistantStore(db, () => new Date(tick++));
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = { actor_id: "web-user", project_id: "p", plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "25cd9575-4b72-42d2-ad83-fa8a18034e1b", appVersion: "1.0.0" }, storageRoot: join(directory, "sdk"),
    reviewQueue: queue, modelConfiguration: async () => null, resolveCredential: () => { throw new Error("notice cannot invoke a model"); } });
  t.after(() => adapter.close()); host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Original parent", role_id: "assistant" });
  const parent = store.create({ actor_id: "web-user", title: "Original parent", scope: "p", origin: null,
    project_ref: { project_id: "p", storage_key: "memory:p" } });
  store.update("web-user", parent.work_id, null, { session_id: session.session_id });
  for (let i = 0; i < 51; i++) store.create({ actor_id: "web-user", title: `Newer ${i}`, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const firstPage = store.workPage("web-user", {});
  assert.ok(firstPage.next_cursor);
  assert.equal(firstPage.items.some(work => work.work_id === parent.work_id), false);
  const child: AgentSubagentView = { subagent_id: "child", parent_run: { session_id: session.session_id, run_id: "parent-run" },
    child_run: { session_id: "child-session", run_id: "child-run-2" }, role_id: "reader", execution: "read-only",
    task: "Read", state: "completed", result: "Second result", workspace_path: null,
    budget: { attempt: 2, max_attempts: 2, prior_attempts: [{ attempt: 1, run_id: "child-run-1", state: "completed" }] } };
  let gate: Promise<void> | undefined, reading: (() => void) | undefined, reads = 0, starts = 0;
  const originalSession = await adapter.readSession(session);
  t.mock.method(adapter, "readSession", async () => ({ ...originalSession, runs: [child.parent_run] }));
  assert.ok(adapter.subagents);
  t.mock.method(adapter.subagents as Required<Pick<typeof adapter.subagents, "resultCandidates">>, "resultCandidates", (parents: ReadonlySet<string>) => {
    const refs = parents.has(session.session_id) ? [child.budget!.prior_attempts![0]!.run_id, child.child_run!.run_id]
      .map(attempt_run_id => ({ parent_run: child.parent_run, subagent_id: child.subagent_id, attempt_run_id })) : [];
    return [...refs, { parent_run: { session_id: "foreign", run_id: "foreign-parent" }, subagent_id: "foreign-child", attempt_run_id: "foreign-attempt" }];
  });
  t.mock.method(adapter.subagents, "list", async () => { reads++; reading?.(); await gate; return [child]; });
  t.mock.method(host, "start", async () => { starts++; throw new Error("notice must never start a run"); });
  const open = () => new AssistantService(store, { personalSpace, host: async () => host,
    authority: async () => { throw new Error("read-only notice does not acquire execution authority"); }, projectTitle: async () => "Project" }, "web-user");
  let service = open();
  const subtasks = () => service.sdkSubtasks;
  // The fixture supplies the SDK's original dispatch receipt. The version comes from the
  // real permissions service and remains fixed even when the work is reauthorized.
  const subject = { kind: "work" as const, work: { owner_id: ASSISTANT_PLUGIN_ID, id: parent.work_id },
    actor_id: owner.actor_id, project_id: owner.project_id, executor: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
      installation_generation: ASSISTANT_INSTALL_ID, role_id: "assistant" } };
  const control = { assertCurrent() {}, beforeEffect() {} };
  await adapter.delegations.ensureWork(subject, control);
  const proof = await service.delegations.dispatches.helperSlot(service.delegations.dispatches.scene.conversation(parent.work_id)!, child.child_run!.session_id, () => {});
  const admissions = new Map<string, string>();
  t.mock.method(adapter.subagents as Required<Pick<typeof adapter.subagents, "admission">>, "admission",
    async (_parent: AgentRunRef, attempt: AgentRunRef) => admissions.get(attempt.run_id) ?? proof.reservation);
  await Promise.all([subtasks().noticeResults(), subtasks().noticeResults()]);
  assert.equal(reads, 1, "concurrent global notice reads share one original scan");
  const first = toldNow(store.notices);
  assert.equal(first.length, 2, "both original attempts are recovered, including the older parent's result");
  await subtasks().noticeResults();
  assert.equal(reads, 1, "sequential reads do not replay either already-notified attempt");
  for (const notice of first) store.notices.settle({ notice_id: notice.notification_id }, "seen");
  db.close(); db = new DatabaseSync(path); store = new AssistantStore(db); service = open();
  await subtasks().noticeResults();
  assert.equal(toldNow(store.notices).length, 0, "a new service preserves durable read state for both attempts");
  assert.equal(reads, 1, "reopened store recognizes the original dedupe keys without replay");
  const previous = await adapter.delegations.read(subject);
  await adapter.delegations.grant(subject, { mode: "confirm", scopes: [], expires_at: null, expected_version: previous!.storage_version }, control);
  child.child_run = { session_id: "child-session", run_id: "old-grant" };
  await subtasks().noticeResults();
  assert.equal(reads, 2);
  assert.equal(toldNow(store.notices).length, 0, "a late result cannot use a replacement grant");
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  gate = released.promise; reading = entered.resolve;
  child.child_run = { session_id: "child-session", run_id: "child-run-3" };
  const current = await service.delegations.dispatches.helperSlot(service.delegations.dispatches.scene.conversation(parent.work_id)!, child.child_run.session_id, () => {});
  admissions.set(child.child_run.run_id, current.reservation);
  assert.notEqual(current.reservation, proof.reservation);
  const late = subtasks().noticeResults(); await entered.promise;
  store.update("web-user", parent.work_id, null, { archived: true });
  released.resolve(); await late;
  assert.equal(reads, 3, "only newly observed attempts needed an original parent projection");
  assert.equal(toldNow(store.notices).length, 0, "an archived parent cannot receive a late result notice");
  assert.equal(starts, 0);
});
