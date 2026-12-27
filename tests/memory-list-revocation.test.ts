import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentMemoryCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { openTestHome } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { STORE } from "./fixtures/memory-service-home.js";
import { changeMemoryPrefsByPage } from "./fixtures/memory-prefs.js";

// MEM-20/31: Hold the real store read after the memory's body has been read, before the list is answered.
// The model reply, public permission and preference changes, SDK storage and Service result remain real.
for (const change of ["none", "revoke", "form-off"] as const) {
  test(`list-memories retains current read authority through a read: ${change}`, { timeout: 60_000 }, async t => {
    const gate = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
    t.after(() => gate.resolve());
    const home = await openTestHome(t), project = await home.createProject("Memory read authority");
    const system = ensureSystemAgentService(home.host, home.home); await system.ready;
    const capability = system.agentHost.adapter("prologue").memory!;
    const person = bindActionClient(home.host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
      audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
    const text = "个人交付默认使用简洁要点";
    const saved = await person.invoke(memoryActions.write, { spaces: ["*"], text, kind: "preference" });
    assert.equal(saved.outcome, "written");
    const owner = capability.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true,
      current_scene: "common", purpose: "management" });
    const before = await owner.list(STORE.scope, STORE.owner);
    let listing = false, held = false;
    const completed = Promise.withResolvers<{ items?: Array<{ text: string }>; error?: string }>();
    const list = MemoryService.prototype.list;
    t.mock.method(MemoryService.prototype, "list", async function (this: MemoryService, ...args: Parameters<MemoryService["list"]>) {
      if (args[0].consumer !== "assistant") return list.apply(this, args);
      listing = true;
      try { const result = await list.apply(this, args); completed.resolve({ items: result.items }); return result; }
      catch (error) { completed.resolve({ error: String(error) }); throw error; }
      finally { listing = false; }
    });
    const withCaller = capability.withCaller.bind(capability);
    const observe = (bound: AgentMemoryCapability): AgentMemoryCapability => {
      const read = bound.list.bind(bound), controlled = bound.withExecution!.bind(bound);
      bound.list = async (scope, ownerId) => {
        const found = await read(scope, ownerId);
        if (listing && !held) { held = true; reached.resolve(); await gate.promise; }
        return found;
      };
      bound.withExecution = control => observe(controlled(control));
      return bound;
    };
    t.mock.method(capability, "withCaller", (who: Parameters<typeof withCaller>[0]) => observe(withCaller(who)));
    await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1
      ? { name: "list-memories", input: { card_id: "unfiled" } } : "已查看当前允许读取的记忆。", home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
    const sent = await home.web.post<AssistantSendResult>(`/projects/${project.project_id}/api/assistant/send`, {
      text: "列出你目前记住的内容", request_id: randomUUID(),
    });
    await untilSetup(async () => held ? true : undefined, "the list has read the stored memory");
    await reached.promise;
    if (change === "revoke") await home.web.post("/api/memory/readers", { scope: "personal", reader: "assistant", allowed: false });
    if (change === "form-off") await changeMemoryPrefsByPage((path, body) => body ? home.web.post(path, body) : home.web.get(path), "personal", { form: false });
    gate.resolve();
    const result = await completed.promise;
    await untilSetup(async () => {
      const run = await system.agentHost.adapter("prologue").read({ session_id: sent.work.session_id!, run_id: sent.run_id! });
      return ["completed", "failed", "stopped", "cancelled"].includes(run.phase) ? run : undefined;
    }, "the actual list tool Run settles");
    assert.deepEqual(await owner.list(STORE.scope, STORE.owner), before, "reading or revocation never rewrites formal memory");
    t.diagnostic(JSON.stringify({ change, ...result }));
    if (change === "revoke") assert.equal(result.items?.some(item => item.text === text) ?? false, false,
      "a body accumulated before withdrawal is not returned after its read permission was revoked");
    else {
      assert.equal(result.error, undefined);
      assert.equal(result.items?.some(item => item.text === text), true, "forming and reading are independent permissions");
    }
  });
}
