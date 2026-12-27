import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOCAL_OWNER_PERMISSIONS } from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActions, StudioDrafts, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";
import { localWebActionContext } from "../apps/local-host/dist/local-web-actions.js";
import { assertMcpActionAuthority, authorizeMcpActions, openByDefault } from "../apps/local-host/dist/mcp-action-client.js";
import { ownerFilesRoot } from "../apps/local-host/dist/plugin-owner-files.js";
import { openTestHome } from "./fixtures/test-home.js";

const CLIENT = "runtime:outside";

test("P0 #1: all 15 MCP-exposed plugin_builder.* actions require permissions, exit openByDefault, and metered session actions carry cost:'metered'", () => {
  const provider = { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "Plugin Studio", kind: "system" as const };
  const mcpExposed = Object.values(pluginStudioActions).filter(def => def.action.audiences.includes("mcp"));
  assert.equal(mcpExposed.length, 15, "all 15 MCP-exposed Studio actions are covered");
  for (const def of mcpExposed) {
    assert.ok(def.action.permissions.length > 0, `${def.capability_id} declares explicit permission`);
    const view: ActionView = { ...def, provider, availability: { available: true } };
    assert.equal(openByDefault(view), false, `${def.capability_id} must not be openByDefault`);
  }
  for (const metered of [pluginStudioActions.sessionSend, pluginStudioActions.sessionContinue]) {
    assert.equal(metered.action.execution?.cost, "metered", `${metered.capability_id} is metered`);
    assert.equal(metered.action.scheduling, "concurrent", `${metered.capability_id} stays concurrent`);
  }
});

test("P0 #1: external MCP client with switch off cannot call plugin_builder.drafts.create or session.send (unbound or project-bound), MCP settings exposes can_revoke:true, and local owner still works", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t, { catalogPolicy: false });
  const project = await home.createProject("MCP Studio Gate");
  const drafts = new StudioDrafts(home.home, () => ownerFilesRoot(home.home, PERSONAL_SPACE_PROJECT_ID));

  const createRef = { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create" };
  const sendRef = { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.session.send" };

  // 1. Unbound external MCP client (project_id: null) with switch off cannot discover or invoke Studio write/run actions.
  const unboundCaller: ActionCallContext = {
    actor_id: CLIENT, project_id: null, audience: "mcp",
    principal: { kind: "mcp_client", client_id: CLIENT }, permissions: [],
  };
  const unboundCatalog = await home.host.inspectActions(unboundCaller);
  assert.throws(() => assertMcpActionAuthority(unboundCaller, unboundCatalog, home.host.permissions!.service, createRef), { code: "mcp.action_revoked" });
  assert.throws(() => assertMcpActionAuthority(unboundCaller, unboundCatalog, home.host.permissions!.service, sendRef), { code: "mcp.action_revoked" });
  const unboundAuth = await authorizeMcpActions(home.host, unboundCaller);
  assert.equal((await unboundAuth.service.discover(unboundAuth.context)).some(row => row.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID), false);
  await assert.rejects(unboundAuth.service.invoke(unboundAuth.context, createRef, { title: "Blocked unbound" }), { code: "mcp.action_revoked" });
  await assert.rejects(unboundAuth.service.invoke(unboundAuth.context, sendRef, { build_uuid: "none", text: "Blocked" }), { code: "mcp.action_revoked" });
  assert.deepEqual(drafts.list(), [], "unbound blocked calls created zero drafts");

  // 2. Project-bound external MCP client with switch off cannot discover or invoke Studio write/run actions either.
  const boundMcp = await home.mcp(CLIENT, project.project_id);
  const boundCatalog = await home.host.inspectActions(boundMcp.caller, project.reference);
  assert.throws(() => assertMcpActionAuthority(boundMcp.caller, boundCatalog, home.host.permissions!.service, createRef), { code: "mcp.action_revoked" });
  assert.throws(() => assertMcpActionAuthority(boundMcp.caller, boundCatalog, home.host.permissions!.service, sendRef), { code: "mcp.action_revoked" });
  assert.equal((await boundMcp.client.discover(boundMcp.caller)).some(row => row.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID), false);
  await assert.rejects(boundMcp.client.invoke(boundMcp.caller, createRef, { title: "Blocked project" }), { code: "mcp.action_revoked" });
  await assert.rejects(boundMcp.client.invoke(boundMcp.caller, sendRef, { build_uuid: "none", text: "Blocked" }), { code: "mcp.action_revoked" });
  assert.deepEqual(drafts.list(), [], "project-bound blocked calls created zero drafts");

  // 3. MCP settings surface exposes can_revoke:true for Studio actions and revoking blocks calls even after the project switch is turned on.
  const settings = await home.web.get<{
    entries: Array<{ capability_id: string; provider_id: string; can_revoke: boolean; status: string }>;
  }>(`/api/settings/mcp/actions?client_id=${encodeURIComponent(CLIENT)}`);
  const studioEntries = settings.entries.filter(row => row.provider_id === PLUGIN_STUDIO_PROVIDER_ID);
  assert.equal(studioEntries.length, 15);
  for (const row of studioEntries) {
    assert.equal(row.can_revoke, true, `${row.capability_id} must be revocable in MCP settings`);
  }
  await home.web.post("/api/settings/mcp/actions", { client_id: CLIENT, project_id: project.project_id, client_switch: true });
  await home.web.post("/api/settings/mcp/actions", { client_id: CLIENT, project_id: null, ...createRef, enabled: false });
  const afterRevoke = await home.mcp(CLIENT, project.project_id);
  await assert.rejects(afterRevoke.client.invoke(afterRevoke.caller, createRef, { title: "Revoked even with switch on" }), { code: "mcp.action_revoked" });
  assert.deepEqual(drafts.list(), [], "explicit Home deny blocks drafts.create even with space switch on");

  // 4. Local workbench owner still has full Plugin Studio permissions and creates drafts normally.
  const owner = await localWebActionContext(home.host, undefined, LOCAL_OWNER_PERMISSIONS);
  const { draft } = await home.host.homeActionClient().invoke(owner, createRef, { title: "Owner Draft" }) as { draft: StudioDraft };
  assert.equal(draft.title, "Owner Draft");
  assert.equal(drafts.list().length, 1);
});
