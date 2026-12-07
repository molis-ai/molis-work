import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { charactersActions as c } from "@molis-ai/molis-work-module-characters";
import { WORKFLOWS_ACTION_PERMISSIONS, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { inboxActions, INBOX_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-inbox";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, recordShippedEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host";
import { NATIVE_CONTENT_PERMISSIONS } from "../apps/local-host/dist/native-content-permissions.js";
import { actionUsageActions, type ActionUsagesResult } from "../apps/local-host/dist/action-usage-actions.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("where a capability is used comes from each owner of saved references: workflow steps, Character scopes and client grants", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "action-usages-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "使用位置", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "workflows", actor_id: "web-user" });
  // The workflow's first station is Feed's: Feed and the Inbox are Runtime plugins (FI-6), so their actions are there only in a project that uses them.
  for (const plugin_id of ["feed", "inbox"]) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "web-user" });
  catalog.close();
  // The person turned these plugins on (batch 113 P3): what they use of the person's accounts (Inbox's connections:use) is agreed as that
  // enable records it, which writing the catalog directly does not, or the plugin does not start.
  await recordShippedEnabledConsentAtHome(home, project.project_id, ["workflows", "feed", "inbox"]);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // The Home is served so that the client's grant is saved the way a person saves it; this file keeps its own host (it needs `src` imports of the usage action).
  const served = await serveTestHost(t, { home, host });
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...new Set(["artifact:read", "artifact:write", ...WORKFLOWS_ACTION_PERMISSIONS, ...NATIVE_CONTENT_PERMISSIONS, ...INBOX_ACTION_PERMISSIONS])] };
  const client = host.actionClient(ref), actions = bindActionClient(client, () => owner);
  try {
    const status = (await client.discover(owner)).find(row => row.capability_id === inboxActions.setStatus.capability_id)!;
    const target = { capability_id: status.capability_id, version: status.version, provider_id: status.provider.provider_id };
    const usagesOf = async (action = target, caller = owner) => await client.invoke(caller, actionUsageActions.read, { action }) as ActionUsagesResult;
    assert.deepEqual((await usagesOf()).usages, [], "nothing saved yet");

    // A workflow step, a Character scope and a client grant each save a reference to the same version.
    const step = (await workflowChoices(cursor => actions.invoke(w.actionSteps, { cursor }))).find(row => row.ref.capability_id === target.capability_id)!;
    const { workflow } = await actions.invoke(w.create, { title: "完成事项", chain: { stations: [{ plugin: "feed" },
      { plugin: "action", action: { ref: step.ref, title: step.title, group: step.group, mapping: { entry_key: { from: "title" }, status: { value: "done" } } } }],
      links: [{ kind: "function", title_template: "", body_template: "{正文}", instructions: "" }] } });
    // A saved role takes effect immediately, so grant its action to the built-in Agent first, as the access page does.
    await served.grant("agent:prologue", project.project_id, [status]);
    const { character } = await actions.invoke(c.create, { title: "收尾员", instructions: "只做收尾", host_tools: null });
    await actions.invoke(c.update, { id: character.character_id, title: "收尾员", instructions: "只做收尾", host_tools: null, action_tools: [target] });
    await served.grant("client-x", project.project_id, [status]);

    const { usages, issues } = await usagesOf();
    assert.deepEqual(issues, []);
    const byReporter = Object.fromEntries(usages.map(usage => [usage.reporter, usage]));
    assert.equal(byReporter["工作流程"]?.title, `流程「完成事项」第 2 步`);
    assert.match(byReporter["工作流程"]!.detail!, /entry_key ← 标题，status = done/);
    assert.equal(byReporter["Characters"]?.title, "角色「收尾员」");
    assert.equal(byReporter["Characters"]?.enabled, true);
    const grant = usages.find(usage => usage.title === "MCP 客户端「client-x」")!;
    assert.equal(grant.enabled, true);
    assert.equal(grant.href, `/settings/runtimes?client=client-x&project=${project.project_id}`);
    assert.ok(usages.some(usage => usage.title === "内置 AI（Prologue）" && usage.enabled), "the built-in Agent's grant is a saved reference too");
    assert.ok(usages.every(usage => usage.source.provider_id && usage.usage_id));

    // Another version is not the same saved Workflow/Character reference; BLIND-14 client grants (`mcp.grants.usages`) are versionless by capability_id.
    assert.deepEqual((await usagesOf({ ...target, version: 2 })).usages.filter(usage => usage.source.capability_id !== "mcp.grants.usages"), []);
    assert.deepEqual((await usagesOf({ ...target, capability_id: inboxActions.list.capability_id })).usages, []);
    // Owners the caller may not read stay out of its answer; an owner that is there but refuses this caller is named.
    const limited = await usagesOf(target, { ...owner, permissions: owner.permissions.filter(permission => permission !== "workflows:read") });
    assert.ok(!limited.usages.some(usage => usage.title.startsWith("流程")));
    const agent = await usagesOf(target, { ...owner, actor_id: "agent:runtime", audience: "agent" });
    assert.ok(!agent.usages.some(usage => usage.reporter === byReporter["Characters"]!.reporter || usage.title.startsWith("MCP")), JSON.stringify(agent.usages));
    assert.ok(agent.issues.some(issue => issue.startsWith(byReporter["Characters"]!.reporter + "：")), JSON.stringify(agent.issues));

    // Deleting the workflow removes its usage; the others stay.
    await actions.invoke(w.delete, { id: workflow.workflow_id });
    assert.deepEqual((await usagesOf()).usages.map(usage => usage.title).sort(), ["MCP 客户端「client-x」", "内置 AI（Prologue）", "角色「收尾员」"].sort());
  } finally {
    await served.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
