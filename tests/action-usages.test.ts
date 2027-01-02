import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { TODO_ORGANIZER_ROLE } from "@molis-ai/molis-work-plugin-todo";
import { homeLayoutActions } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { charactersActions as c, originalUsagesAction } from "@molis-ai/molis-work-module-characters";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { WORKFLOWS_ACTION_PERMISSIONS } from "./fixtures/workflows-home.js";
import { inboxActions, INBOX_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-inbox";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordProjectEnabledConsentAtHome, writeNavigationPins } from "@molis-ai/molis-work-app-local-host/testing";
import { actionUsageActions, type ActionUsagesResult, type PluginUsagesResult } from "../apps/local-host/dist/action-usages.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome, serveTestHost, type TestHome } from "./fixtures/test-home.js";

test("where a capability is used comes from each owner of saved references: workflow steps, Character scopes and client grants", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "action-usages-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "使用位置", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("workflows"), actor_id: "web-user" });
  // Feed and the Inbox are Runtime plugins (FI-6), so their actions are there only in a project that uses them.
  for (const plugin_id of ["feed", "inbox"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "web-user" });
  catalog.close();
  // The person turned these plugins on (batch 113 P3): what they use of the person's accounts (Inbox's connections:use) is agreed as that
  // enable records it, which writing the catalog directly does not, or the plugin does not start.
  await recordProjectEnabledConsentAtHome(home, project.project_id, ["workflows", "feed", "inbox"].map(builtinPluginUuid));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // The Home is served so that the client's grant is saved the way a person saves it; this file keeps its own host (it needs `src` imports of the usage action).
  const served = await serveTestHost(t, { home, host });
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...new Set(["artifact:read", "artifact:write", ...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(ref)).permissions, ...INBOX_ACTION_PERMISSIONS])] };
  const client = host.actionClient(ref), actions = bindActionClient(client, () => owner);
  try {
    const status = (await client.discover(owner)).find(row => row.capability_id === inboxActions.setStatus.capability_id)!;
    const target = { capability_id: status.capability_id, provider_id: status.provider.provider_id };
    const usagesOf = async (action = target, caller = owner) => await client.invoke(caller, actionUsageActions.read, { action }) as ActionUsagesResult;
    assert.deepEqual((await usagesOf()).usages, [], "nothing saved yet");

    // A workflow step, a Character scope and a client grant each save a reference to the same version.
    const ability = (await workflowChoices(cursor => actions.invoke(w.abilities, { cursor }))).find(row => row.action.capability_id === target.capability_id)!;
    const { workflow } = await actions.invoke(w.create, { title: "完成事项", steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "写一句", uses: [] },
      { step_id: "step-done1", type: "ability", action: ability.action, title: ability.title, group: ability.group, input: { entry_key: { step: "step-write", path: "title" }, status: { value: "done" } } }] });
    // A saved role takes effect immediately, so grant its action to the built-in Agent first, as the access page does.
    await served.grant("agent:prologue", project.project_id, [status]);
    const { character } = await actions.invoke(c.create, { title: "收尾员", instructions: "只做收尾", host_tools: null });
    await actions.invoke(c.update, { id: character.character_id, title: "收尾员", instructions: "只做收尾", host_tools: null, action_tools: [target] });
    await served.grant("client-x", project.project_id, [status]);

    const { usages, issues } = await usagesOf();
    assert.deepEqual(issues, []);
    const inRole = usages.find(usage => usage.source.capability_id === originalUsagesAction.capability_id)!;
    const used = usages.find(usage => usage.source.provider_id === WORKFLOWS_PLUGIN_ID);
    assert.deepEqual([used?.title.includes("完成事项"), used?.detail], [true, `${ability.group} · ${ability.title}`]);
    assert.equal(inRole.title, 'Role "收尾员"');
    assert.equal(inRole.enabled, true);
    const named = async (locale: string) => (await usagesOf(target, { ...owner, locale })).usages.find(usage => usage.source.capability_id === originalUsagesAction.capability_id)!.reporter;
    assert.deepEqual([await named("zh"), await named("en")], ["角色", "Roles"], "each owner is named in the reader's language");
    const grant = usages.find(usage => usage.title === "MCP 客户端「client-x」")!;
    assert.equal(grant.enabled, true);
    assert.equal(grant.href, `/settings/runtimes?client=client-x&project=${project.project_id}`);
    assert.ok(usages.some(usage => usage.title === "内置 AI" && usage.enabled), "the built-in Agent's grant is a saved reference too");
    assert.ok(usages.every(usage => usage.source.provider_id && usage.usage_id));

    // Asked about the whole plugin, each place says what of it is used, and a client is one place however many of its actions it may call.
    await served.grant("client-x", project.project_id, [(await client.discover(owner)).find(row => row.capability_id === inboxActions.list.capability_id)!]);
    const whole = await client.invoke(owner, actionUsageActions.read, { plugin_id: target.provider_id }) as ActionUsagesResult, says = (title: string) => whole.usages.filter(usage => usage.title === title).map(usage => usage.uses!.map(({ kind, id }) => `${kind} ${id}`).sort());
    assert.deepEqual(says('Role "收尾员"'), [[`action ${target.capability_id}`]]);
    assert.deepEqual(says("MCP 客户端「client-x」"), [[inboxActions.list, status].map(({ capability_id }) => `action ${capability_id}`).sort()]);
    await served.revoke("client-x", project.project_id, [status]);
    const left = (await client.invoke(owner, actionUsageActions.read, { plugin_id: target.provider_id }) as ActionUsagesResult).usages.find(usage => usage.title === "MCP 客户端「client-x」")!;
    assert.deepEqual([left.enabled, left.uses], [true, [{ kind: "action", id: inboxActions.list.capability_id }]], "what it may not call any more is not what it uses");
    // Asked each time, the built-in AI still gets there: it can ask the person. An outside client cannot, so the call is refused.
    const askEachTime = (client: string) => host.permissions!.service.setAnswer(owner, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `mcp_client:${client}`, capability: capability.actionOf(target.provider_id, target.capability_id), answer: "ask" });
    await askEachTime("client-x"); await askEachTime("agent:prologue");
    const asked = (await usagesOf()).usages.filter(usage => usage.detail === "每次都问");
    assert.deepEqual(asked.map(usage => [usage.title, usage.enabled, usage.uses]).sort(), [["MCP 客户端「client-x」", false, [{ kind: "action", id: target.capability_id }]], ["内置 AI", true, [{ kind: "action", id: target.capability_id }]]]);
    const mixed = (await client.invoke(owner, actionUsageActions.read, { plugin_id: target.provider_id }) as ActionUsagesResult).usages.find(usage => usage.title === "MCP 客户端「client-x」")!;
    assert.deepEqual([mixed.enabled, mixed.uses], [true, [{ kind: "action", id: inboxActions.list.capability_id }]], "what it would have to ask for is not what it can use");
    await served.grant("client-x", project.project_id, [status]); await served.grant("agent:prologue", project.project_id, [status]);

    assert.deepEqual((await usagesOf({ ...target, capability_id: inboxActions.list.capability_id })).usages.map(usage => usage.title), ["MCP 客户端「client-x」"]);
    // Owners the caller may not read stay out of its answer; an owner that is there but refuses this caller is named.
    const limited = await usagesOf(target, { ...owner, permissions: owner.permissions.filter(permission => permission !== "workflows:read") });
    assert.ok(!limited.usages.some(usage => usage.source.provider_id === WORKFLOWS_PLUGIN_ID));
    const agent = await usagesOf(target, { ...owner, actor_id: "agent:runtime", audience: "agent" });
    assert.ok(!agent.usages.some(usage => usage.reporter === inRole.reporter || usage.title.startsWith("MCP")), JSON.stringify(agent.usages));
    assert.ok(agent.issues.some(issue => issue.startsWith(inRole.reporter + "：")), JSON.stringify(agent.issues));

    // Deleting the workflow removes its usage; the others stay.
    await actions.invoke(w.delete, { id: workflow.workflow_id });
    assert.deepEqual((await usagesOf()).usages.map(usage => usage.title).sort(), ["MCP 客户端「client-x」", "内置 AI", 'Role "收尾员"'].sort());
  } finally {
    await served.close();
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

const TODO = builtinPluginUuid("todo"), WORKFLOWS = builtinPluginUuid("workflows"), FEED = builtinPluginUuid("feed");
type Space = Awaited<ReturnType<TestHome["createProject"]>>;
/** The person in one space, as its own page calls. */
function personIn({ host }: TestHome, { reference }: Space) {
  const actions = { invoke: async <I, O>(action: ActionDefinition<I, O>, input: I) => host.actionClient(reference).invoke(await host.localPersonContext(reference), action, input) as Promise<O> };
  return { actions, switched: (plugin_id: string, enabled: boolean) => actions.invoke(partitionPluginActions.set, { changes: [{ plugin_id, enabled }] }) };
}

test("what uses a plugin is asked in every open space as the person: its steps, its home blocks and its pin are named, an owner that is off is unknown, a closed space is only listed", { timeout: 120_000 }, async t => {
  const home = await openTestHome(t), { host } = home;
  const [trips, films, shut] = [await home.createProject("出差", [TODO, WORKFLOWS, FEED]), await home.createProject("放映", [TODO, WORKFLOWS]), await home.createProject("旧的", [TODO])];
  const elsewhere = await home.createProject("没装", [WORKFLOWS]);
  const [inTrips, inFilms] = [personIn(home, trips), personIn(home, films)];
  const step = (await workflowChoices(cursor => inTrips.actions.invoke(w.abilities, { cursor }))).find(row => row.action.provider_id === TODO)!;
  const uses = (id: string) => ({ step_id: id, type: "ability" as const, action: step.action, title: step.title, group: step.group, input: {} });
  await inTrips.actions.invoke(w.create, { title: "月底交报销", steps: [uses("step-note1")] });
  await inFilms.actions.invoke(w.create, { title: "散场收拾", steps: [uses("step-tidy1")] });
  // One block the person placed and named, one they hid.
  await inTrips.actions.invoke(homeLayoutActions.save, { layout: { blocks: [{ id: "due", kind: "plugin", plugin_id: TODO, name: "本月报销" }, { id: "again", kind: "plugin", plugin_id: TODO, hidden: true }] } });

  // One role of the person's own, whichever space is open, and the plugin's role that new tasks take by default in one space.
  const { character } = await inTrips.actions.invoke(c.create, { title: "记账的", instructions: "记账", host_tools: null });
  await home.grant("agent:prologue", trips.project_id, [{ capability_id: step.action.capability_id, provider_id: TODO }]);
  await inTrips.actions.invoke(c.update, { id: character.character_id, title: "记账的", instructions: "记账", host_tools: null, action_tools: [step.action], skills: [{ source: { kind: "plugin", plugin_id: TODO }, skill_id: "todo-organize" }] });
  await inFilms.actions.invoke(characterRoleActions.defaults, { layer: "project", selection: { kind: "plugin", plugin_id: TODO, role_id: TODO_ORGANIZER_ROLE } });

  const ask = async (locale?: string) => await host.homeActionClient().invoke({ ...await host.localPersonContext(), ...(locale ? { locale } : {}) }, actionUsageActions.plugin, { plugin_id: TODO }) as PluginUsagesResult;
  writeNavigationPins(home.home, [WORKFLOWS, TODO]);
  await inFilms.switched(WORKFLOWS, false);
  // One that keeps no such references has nothing to be unsure of.
  await inTrips.switched(FEED, false);
  await host.closeProject(shut.reference);
  const before = await ask(), space = (found: PluginUsagesResult, { project_id }: Space) => found.spaces.find(row => row.project_id === project_id)!;
  const from = (row: ActionUsagesResult, provider: string) => row.usages.filter(usage => usage.source.provider_id === provider);

  assert.deepEqual(from(space(before, trips), WORKFLOWS).map(({ enabled, uses, title }) => [enabled, uses, title.includes("月底交报销")]), [[true, [{ kind: "action", id: step.action.capability_id }], true]]);
  assert.deepEqual(from(space(before, trips), "system.surfaces").map(({ usage_id, enabled, title }) => [usage_id, enabled, title.includes("本月报销")]), [["due", true, true], ["again", false, false]]);
  assert.equal(from(space(before, films), "system.surfaces").length, 1, "its own block stands on a home nobody arranged");
  assert.deepEqual(from(before.everywhere, "system.projects").map(usage => usage.usage_id), [TODO], "the sidebar is one for the whole Home");
  assert.deepEqual(from(before.everywhere, "system.characters").map(({ usage_id, uses }) => [usage_id, uses]), [[`original:${character.character_id}`, [{ kind: "action", id: step.action.capability_id }, { kind: "skill", id: "todo-organize" }]]]);
  assert.deepEqual([trips, films].map(row => from(space(before, row), "system.characters").map(({ usage_id, enabled, uses }) => [usage_id, enabled, uses])), [[], [["default", true, [{ kind: "role", id: TODO_ORGANIZER_ROLE }]]]]);
  assert.deepEqual(before.everywhere.issues, []);
  assert.ok(before.spaces.every(row => from(row, "system.projects").length === 0), "and is not said again in each space");

  // The workflow in the second space still names it; with Workflows off nobody can say so, and that is said, in whatever language.
  assert.deepEqual([from(space(before, films), WORKFLOWS), space(before, films).issues.length, space(before, trips).issues], [[], 1, []]);
  for (const locale of ["zh", "en", "ja"]) {
    const { issues } = space(await ask(locale), films);
    assert.equal(issues.length, 1, locale);
    assert.ok(issues[0]!.includes({ zh: "工作流", en: "Workflows", ja: "ワークフロー" }[locale]!), issues[0]);
  }
  await inFilms.switched(WORKFLOWS, true);
  const after = await ask();
  assert.deepEqual([from(space(after, films), WORKFLOWS).length, space(after, films).issues], [1, []]);

  assert.deepEqual(after.not_open.map(row => row.project_id), [shut.project_id]);
  assert.ok(!host.projects().some(project => project.project_id === shut.project_id), "asking opened nothing");
  assert.ok(![...after.spaces, ...after.not_open].some(row => row.project_id === elsewhere.project_id), "a space without it is not asked");

  // A running owner whose reading the person turned off is unknown to them too, and says why.
  const reading = (enabled: boolean) => setServiceSwitch(host.permissions!.service, WORKFLOWS, trips.project_id, "workflows:read", enabled);
  await reading(false);
  const closed = space(await ask("en"), trips);
  assert.deepEqual([from(closed, WORKFLOWS), closed.issues], [[], ["Workflows can’t be read right now, so its usage couldn’t be checked"]]);
  await reading(true);

  // Where the plugin is off it is still installed: what names it there is told, and that it is off.
  await inFilms.switched(TODO, false);
  const off = await ask();
  assert.deepEqual([space(off, films).off, from(space(off, films), WORKFLOWS).length, from(space(off, films), "system.characters").map(({ enabled }) => enabled), space(off, trips).off], [true, 1, [false], undefined]);
  await inFilms.switched(TODO, true);

  // One space answers whoever may read there; the others are the person's alone.
  const { usages } = await inTrips.actions.invoke(actionUsageActions.read, { plugin_id: TODO });
  assert.deepEqual(new Set(usages.map(usage => usage.source.provider_id)), new Set([WORKFLOWS, "system.surfaces", "system.projects", "system.characters", "system.action-usages"]));
  const agent = await host.actionClient(trips.reference).invoke({ ...await host.localPersonContext(trips.reference), actor_id: "agent:runtime", audience: "agent", principal: { kind: "assistant" }, locale: "en" } as ActionCallContext, actionUsageActions.read, { plugin_id: TODO }) as ActionUsagesResult;
  assert.ok(agent.issues.includes("Some locations aren’t accessible to you and weren’t checked"), "the assistant cannot take the sidebar's silence for an answer");
  const person = await host.localPersonContext();
  const refused = (caller: object, code: string) => assert.rejects(host.homeActionClient().invoke(caller as ActionCallContext, actionUsageActions.plugin, { plugin_id: TODO }), { code });
  await refused({ ...person, delegated_by: WORKFLOWS }, "actions.plugin_permission");
  await refused({ ...person, actor_id: "agent:runtime", audience: "agent", principal: { kind: "assistant" } }, "actions.forbidden");
  await refused({ ...person, actor_id: "someone-else" }, "actions.forbidden");
  await assert.rejects(inTrips.actions.invoke(actionUsageActions.read, {}), { code: "actions.input_invalid" });

  for (const { reference } of [trips, films, elsewhere]) await host.closeProject(reference);
  const none = await ask();
  assert.deepEqual([none.spaces, none.not_open.length, from(none.everywhere, "system.characters").length], [[], 3, 1], "with nothing open the person's own are still answered");
});
