import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { reply } from "./fixtures/fixture-replies.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

// Batch 110-1d (spec R15, S21): a personal work runs in the personal space, a partition like any project, wherever the person asked
// for it from. It stores the personal space's reference, so its round, memory and permissions are bound there and never to "no partition".

const personal = { project_id: PERSONAL_SPACE_PROJECT_ID, storage_key: "memory:personal" };
const board = { project_id: "board", storage_key: "memory:board" };

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-personal-partition-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const modelEndpoint = await loopbackModel(t, answeringEndingReviews(text => reply(undefined, text), async () => reply(undefined, "好的。")));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.work.personal-partition", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  let asked = 0;
  const service: AssistantService = new AssistantService(store, { pages: async () => ["home"], host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目",
    personalSpace: async () => { asked++; return personal; },
    scopeActions: async () => ({ discover: async () => [], invoke: async () => ({ events: [], issues: [] }) }) }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  return { service, store, asked: () => asked };
}

test("110-1d: personal work asked from a project page, the Home or the personal space runs in the personal space", { timeout: 90_000 }, async t => {
  const { service, store, asked } = await fixture(t);
  const fromProject = await service.send({ text: "记一下我自己的事", scope: { kind: "personal" }, request_id: "req-personal-0001" }, { project_ref: board });
  assert.deepEqual(store.get("web-user", fromProject.work.work_id).project_ref, personal, "the person's own work leaves the project for the personal space");
  assert.equal(asked(), 1);
  const fromHome = await service.send({ text: "今天有什么要办", request_id: "req-personal-0002" }, {});
  assert.deepEqual(fromHome.work.scope, { kind: "personal" });
  assert.deepEqual(store.get("web-user", fromHome.work.work_id).project_ref, personal);
  assert.equal(asked(), 2);
  // On the personal space's own page the page's reference is the partition: nothing else is asked.
  const here = await service.send({ text: "在个人空间里整理", scope: { kind: "personal" }, request_id: "req-personal-0003" }, { project_ref: personal });
  assert.deepEqual(store.get("web-user", here.work.work_id).project_ref, personal);
  assert.equal(asked(), 2);
  // Project work stays in its project.
  const inProject = await service.send({ text: "项目里的事", request_id: "req-personal-0004" }, { project_ref: board });
  assert.deepEqual(store.get("web-user", inProject.work.work_id).project_ref, board);
  // Memory binds the personal work to the personal space, like any partition's work.
  assert.deepEqual(service.memorySessionBinding(fromHome.work.work_id).project_ref, personal);
});
