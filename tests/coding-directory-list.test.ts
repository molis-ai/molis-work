import assert from "node:assert/strict";
import test from "node:test";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingManifest, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { codingLibrary, noEffect } from "./fixtures/coding-sessions.js";

test("Coding lists the conversations somebody began, by activity, and marks only running rounds and human waits", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en"), shippedPagePack("coding", "en")] }));
  const home = mkdtempSync(join(tmpdir(), "coding-directory-")), project_id = "isolated-test-project";
  const { sessions, database, close } = codingLibrary(home, project_id);
  t.after(() => { close(); rmSync(home, { recursive: true, force: true }); });
  for (const [session_id, state, day] of [["draft", "idle", 1], ["question", "waiting-answer", 3], ["archive", "running", 6],
    ["patch", "running", 4], ["approval", "waiting-approval", 5], ["queued", "queued", 2]] as const) {
    const at = "2026-12-0" + day + "T10:00:00Z";
    await sessions.create(noEffect, { project_id, session_id, runtime_id: "prologue", at, title: session_id === "draft" ? "" : session_id,
      untitled: session_id === "draft" });
    await sessions.setState(noEffect, project_id, session_id, state, at);
    if (session_id === "archive") await sessions.archive(noEffect, project_id, session_id, at);
  }
  const plugin = await createCodingPlugin().start({ project_id, actor_id: LOCAL_PERSON_ACTOR_ID, services: { database }, host_started_at: "2026-12-01T00:00:00Z" } as PluginStartContext);
  const handlers = plugin.actions!;
  const id = codingManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: codingManifest.name };
  const source = codingManifest.actions!.find(entry => isDirectoryListSource(entry.action))!;
  const handler = handlers.find(entry => entry.capability_id === source.capability_id)!;
  const { actions, boundActions } = createIsolatedPluginHarness({
    ownerActorId: LOCAL_PERSON_ACTOR_ID,
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: source.action.permissions },
    plugins: [{ id, actions: [{ ...source, provider, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const list = (limit: number) => boundActions.invoke(source as ActionDefinition<{ limit: number }, unknown>, { limit });
  assert.deepEqual(await list(10), { tools: { page: "directory", search: { key: "common.directory-list.search" },
      add: { label: { key: "coding.session.new-title" }, target: "intake", id: "session" } },
    sections: [{ rows: [
    { id: "approval", title: "approval", state: "waiting" }, { id: "patch", title: "patch", state: "running" },
    { id: "question", title: "question", state: "waiting" }, { id: "queued", title: "queued" },
  ] }], more: 0 });
  await assert.rejects(actions.invoke({ project_id, actor_id: "someone-else", principal: { kind: "human", entry: "workbench" },
    audience: "user", permissions: ["artifact:read"] }, { capability_id: "coding.directory.list" }, { limit: 10 }), { code: "actions.owner_mismatch" });
});
