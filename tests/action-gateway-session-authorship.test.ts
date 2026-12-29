import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// R-KERNEL-OWNER-01: this refusal comes from session authorship in the Kernel; missing Runtime identity remains an MCP refusal.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalActionGatewayClient, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";

/** The resident Host judges a Runtime client by what the gateway request says about its Session; a client that names none is marked on its context. */
const CLIENT = "runtime:gateway-author";
const recorded: ActionDefinition<{ text: string }, { author: string }> = { capability_id: "fixture.gateway.recorded", operation: "command", action: {
  title: "记在会话名下", description: "作者取自可信调用上下文", kind: "operation", effect: "local_write", scope: "project", audiences: ["mcp"], permissions: ["notes:write"], subject_kinds: [],
  authorship: "session",
  input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  output_schema: { type: "object", properties: { author: { type: "string" } }, required: ["author"] } } };

test("the gateway refuses a Runtime client that names no Session for an action that declares authorship, and records the Session otherwise", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "action-gateway-authorship-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => {
    const created = await catalog.createProject({ display_name: "Gateway", actor_id: "user" });
    catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
    return created;
  });
  const reference = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const handled: string[] = [];
  await host.withProject(reference, () => {
    host.actionRegistry(reference).registerProvider({ provider: { provider_id: "fixture-gateway", title: "Fixture", kind: "plugin", plugin_id: "ee1cb8db-961e-4c0a-94b1-ff06b135ba80" },
      definitions: [recorded], handlers: [{ ...recorded, handle: caller => { handled.push(caller.audit_actor_id ?? caller.actor_id); return { author: caller.audit_actor_id ?? caller.actor_id }; } }] });
  });
  // The provider above lives on this Host, so this Host serves the access settings the grant goes through, and the gateway.
  const served = await serveTestHost(null, { home, host });
  const origin = served.origin;
  const ref = { capability_id: recorded.capability_id, provider_id: "fixture-gateway" };
  try {
    await grantGoalsMcp(served, project, CLIENT, [recorded]);
    const bare: ActionCallContext = { actor_id: CLIENT, project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: CLIENT }, permissions: [] };
    const withoutSession = new LocalActionGatewayClient({ url: origin, homeDirectory: home, clientId: CLIENT, projectId: project.project_id });
    await withoutSession.discover(bare);
    await assert.rejects(withoutSession.invoke(bare, ref, { text: "no session" }), { code: "kernel.runtime_identity_missing", kind: "invalid" });
    assert.deepEqual(handled, [], "the handler never ran");

    const bound: ActionCallContext = { ...bare, audit_actor_id: `${CLIENT}:s1`, runtime_session_id: "s1" };
    const withSession = new LocalActionGatewayClient({ url: origin, homeDirectory: home, clientId: CLIENT, projectId: project.project_id, runtimeSessionId: "s1" });
    await withSession.discover(bound);
    assert.deepEqual(await withSession.invoke(bound, ref, { text: "with session" }), { author: `${CLIENT}:s1` });
    assert.deepEqual(handled, [`${CLIENT}:s1`]);
  } finally {
    await served.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
