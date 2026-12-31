import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ASSISTANT_WORK_KIND, AssistantStore, assistantRoundActions, withContextJourneys } from "@molis-ai/molis-work-app-local-host/testing";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ARRANGEMENT_PROVIDER_ID, arrangementActions as tools } from "@molis-ai/molis-work-contracts/services/arrangement";
import { blueprintActions as scenes } from "@molis-ai/molis-work-contracts/services/blueprints";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { inspectBlueprint } from "@molis-ai/molis-work-plugin-sdk";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { hostWithProject, plugin, scene, states } from "./fixtures/scene-adoption.js";
import { selectMaterials } from "./fixtures/arrangement.js";

// 118-2: the arranging tools reach the rounds of the Assistant's conversations and nobody else, and what they save is an ordinary scene draft.

const todo = builtinPluginUuid("todo"), pages = builtinPluginUuid("pages");
const ids = Object.values(tools).map(tool => tool.capability_id).sort().filter(id => id !== tools.tidy.capability_id && id !== tools.setup.capability_id);
type Served = Awaited<ReturnType<typeof hostWithProject>>;

/** An open arrangement for this project and the conversation that belongs to it, as the arranging entry makes them. */
function arrange({ host, home, project }: Served, target: "project" | "new_project" = "project") {
  const id = randomUUID();
  withContextJourneys(home, store => {
    const journey = store.create(id, target === "project" ? project.reference.project_id : undefined);
    journey.arrangement = { target, proposal: null };
    store.save(journey);
  });
  const store: AssistantStore = host.assistantStore!();
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "整理", scope: project.reference.project_id, origin: null, project_ref: project.reference, arrangement: { id } });
  return { id, work, store };
}
const roundOf = async ({ host }: Served, work: ReturnType<typeof arrange>["work"]): Promise<AgentActionClient> =>
  (await assistantRoundActions(host, work).actions!("prologue"));
const call = <I, O>(round: AgentActionClient, tool: ActionDefinition<I, O>, input: I) =>
  round.invoke({ capability_id: tool.capability_id, provider_id: ARRANGEMENT_PROVIDER_ID }, input) as Promise<O>;
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

async function served(t: TestContext) {
  const all = await hostWithProject(t);
  return { ...all, ...arrange(all) };
}

test("118-2 every conversation of the Assistant's holds the arranging tools beside its own, and nobody else is offered them", async t => {
  const all = await served(t), round = await roundOf(all, all.work), linked = (await round.discover()).filter(view => view.availability.available).map(view => view.capability_id);
  assert.ok(linked.length > 50 && ids.every(id => linked.includes(id)), "the conversation an arranging entry opened keeps its own actions as well");

  const ordinary = all.store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "平时", scope: all.project.reference.project_id, origin: null, project_ref: all.project.reference });
  const plain = await roundOf(all, ordinary), offered = (await plain.discover()).filter(view => view.availability.available).map(view => view.capability_id);
  assert.ok([...ids, tools.tidy.capability_id, tools.setup.capability_id].every(id => offered.includes(id)), "one no entry opened holds them too");

  // The person's page, an outside client and a plugin's own Agent: none is a conversation of the Assistant's, whatever it writes in its call.
  const person = (await all.user.discover()).map(view => view.capability_id).filter(id => ids.includes(id));
  assert.deepEqual(person, [tools.undo.capability_id], "the person can only take a proposal back");
  const client = all.host.actionClient(all.project.reference);
  for (const caller of [
    { actor_id: "outside", audience: "mcp", principal: { kind: "mcp", client_id: "outside" } },
    { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "plugin", plugin_uuid: pages } },
    // Nor does a plugin's Agent that names one of the Assistant's conversations as the work it is doing.
    { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: { kind: "plugin", plugin_uuid: pages }, acting_for: { provider_id: ASSISTANT_PLUGIN_ID, kind: ASSISTANT_WORK_KIND, id: ordinary.work_id } },
  ] as Pick<ActionCallContext, "actor_id" | "audience" | "principal" | "acting_for">[]) {
    const context: ActionCallContext = { ...caller, project_id: all.project.reference.project_id, permissions: [] };
    assert.deepEqual((await client.discover(context)).filter(view => view.availability.available).map(view => view.capability_id).filter(id => ids.includes(id)), [], caller.audience);
    // A plugin is refused by what it was granted before the tool is asked whose it is: either way nothing runs.
    const refused = (error: unknown) => ["actions.forbidden", "actions.plugin_permission"].includes((error as { code?: string }).code ?? "");
    for (const tool of [tools.state, tools.undo])
      await assert.rejects(client.invoke(context, { capability_id: tool.capability_id, provider_id: ARRANGEMENT_PROVIDER_ID }, tool === tools.undo ? { change_id: randomUUID() } : {}), refused, caller.audience);
  }
});

test("118-2 a conversation no entry opened arranges the space it is in, and nothing is kept of that until it proposes", async t => {
  const all = await hostWithProject(t), store: AssistantStore = all.host.assistantStore!(), space = all.project.reference.project_id;
  const talk = () => store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "平时", scope: space, origin: null, project_ref: all.project.reference });
  const round = await roundOf(all, talk()), before = await all.open(), state = await call(round, tools.state, {});
  assert.deepEqual([state.target, state.space?.title, state.materials, state.proposal], ["project", "采用", [], null]);
  assert.ok((await call(round, tools.scenes, {})).scenes.length > 0);
  assert.equal(withContextJourneys(all.home, journeys => journeys.arrangingIn(space)), null, "looking keeps nothing");

  const proposed = await call(round, tools.propose, { understanding: "像是一次放映的筹备", title: "河岸放映会", plugins: [pages, todo], first_task: "写好周六的入场指引" });
  assert.deepEqual(await all.open(), before, "saving a proposal opens nothing");
  const kept = withContextJourneys(all.home, journeys => journeys.arrangingIn(space));
  assert.deepEqual([kept?.phase, kept?.arrangement?.target, kept?.arrangement?.proposal], ["arranging", "project", proposed.proposal]);
  // The space has one open proposal: another conversation there corrects the same one.
  const other = await roundOf(all, talk());
  assert.deepEqual((await call(other, tools.state, {})).proposal, proposed.proposal);
  const again = await call(other, tools.propose, { understanding: "放映", title: "河岸放映会", plugins: [pages], first_task: "写指引" });
  assert.ok(again.proposal.source.kind === "draft" && proposed.proposal.source.kind === "draft" && again.proposal.source.draft_id === proposed.proposal.source.draft_id);
  assert.equal(withContextJourneys(all.home, journeys => journeys.arrangingIn(space))?.id, kept?.id);
});

test("118-2 a proposal opens nothing until the person adopts it, names what is missing, and adopts as any scene does", async t => {
  const all = await served(t), round = await roundOf(all, all.work), missing = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
  const before = await all.open(), state = await call(round, tools.state, {});
  assert.deepEqual([state.target, state.space?.title, state.proposal], ["project", "采用", null]);
  assert.deepEqual(state.space?.plugins.map(one => one.plugin_uuid).sort(), [...before].filter(id => state.available_plugins.some(one => one.plugin_uuid === id)).sort());
  assert.ok(state.available_plugins.some(one => one.plugin_uuid === todo && one.name.length > 0));

  const proposed = await call(round, tools.propose, { understanding: "像是一次放映的筹备", title: "河岸放映会", plugins: [pages, missing, todo],
    roles: [{ title: "编辑", instructions: "先列提纲，再写。" }], first_task: "写好周六的入场指引", gaps: ["收报名"] });
  assert.deepEqual([proposed.proposal.plugins, proposed.unknown_plugins, proposed.proposal.gaps], [[pages, todo], [missing], ["收报名"]]);
  assert.deepEqual(await all.open(), before, "saving a proposal opens nothing");
  assert.deepEqual((await call(round, tools.state, {})).proposal, proposed.proposal);

  const parts = [pages, todo, "role-1"];
  const preview = await all.user.invoke(scenes.preview, { source: proposed.proposal.source, target: { kind: "current_project" }, part_ids: parts });
  const applied = await all.user.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids: parts, request_id: "go" });
  assert.equal(states(applied.steps)["role-1"], "created");
  assert.ok([pages, todo].every(id => ["reused", "modified"].includes(states(applied.steps)[id]!)));

  await assert.rejects(call(round, tools.propose, { understanding: "x", title: "x", plugins: [missing], first_task: "x" }), code("actions.input_invalid"));
});

test("118-2 a corrected proposal replaces the last one, and the person or the round can take it back once", async t => {
  const all = await served(t), round = await roundOf(all, all.work);
  const first = await call(round, tools.propose, { understanding: "放映", title: "放映会", plugins: [pages], first_task: "写指引" });
  const second = await call(round, tools.propose, { understanding: "放映", title: "河岸放映会", plugins: [pages, todo], first_task: "写指引" });
  assert.ok(first.proposal.source.kind === "draft" && second.proposal.source.kind === "draft");
  assert.equal(second.proposal.source.draft_id, first.proposal.source.draft_id, "one draft, changed in place");
  const back = await all.user.invoke(tools.undo, { change_id: second.change_id });
  assert.equal(back.proposal?.title, "放映会");
  assert.ok(back.proposal?.source.kind === "draft");
  const { draft } = await all.user.invoke(scenes.draftRead, { draft_id: back.proposal.source.draft_id });
  assert.deepEqual([draft.source, draft.blueprint.parts.map(part => part.part_id)], [back.proposal.source, [pages]]);
  await assert.rejects(all.user.invoke(tools.undo, { change_id: second.change_id }), code("arrangement.change_gone"));
  await assert.rejects(all.user.invoke(tools.undo, { change_id: first.change_id }), code("arrangement.change_gone"));
});

test("118-2 once the round is adopted or gone its conversation has no tools to change it", async t => {
  const all = await served(t), round = await roundOf(all, all.work);
  withContextJourneys(all.home, store => { const journey = store.get(all.id); journey.phase = "complete"; store.save(journey); });
  await assert.rejects(call(round, tools.state, {}), code("arrangement.closed"));
  await assert.rejects(call(round, tools.propose, { understanding: "x", title: "x", plugins: [pages], first_task: "x" }), code("arrangement.closed"));
  await assert.rejects(call(round, tools.material, { label: "S1" }), code("arrangement.closed"));
});

test("118-2 the ready-made scenes are listed in words, and a new project has nothing in it yet", async t => {
  const all = await hostWithProject(t), { work } = arrange(all, "new_project"), round = await roundOf(all, work);
  assert.equal((await call(round, tools.state, {})).space, null);
  const listed = (await call(round, tools.scenes, {})).scenes;
  assert.ok(listed.length > 0 && listed.every(one => one.title && !one.title.startsWith("usual-three.")));
  const proposed = await call(round, tools.propose, { understanding: "放映", title: "放映会", plugins: [todo], first_task: "列待办" });
  // The draft belongs to no project: the page that makes one previews it from outside every project.
  const caller = await all.host.localPersonContext(), home = bindActionClient(all.host.homeActionClient(), () => caller);
  const preview = await home.invoke(scenes.preview, { source: proposed.proposal.source, target: { kind: "new_project", display_name: "放映会" }, part_ids: [todo] });
  assert.deepEqual(preview.parts.map(part => part.decision), ["create"]);
});

test("118-2 a round reads only the materials the person chose, whole or from an offset", async t => {
  const all = await served(t), round = await roundOf(all, all.work), long = "放映名单".repeat(9_000);
  await selectMaterials(all.home, all.id, [{ label: "S1", title: "名单", text: long }, { label: "S2", title: "没勾的", text: "不给看", selected: false }]);
  const state = await call(round, tools.state, {});
  assert.deepEqual(state.materials, [{ label: "S1", title: "名单", chars: long.length }]);
  assert.equal((await call(round, tools.material, { label: "S1" })).text, long);
  const part = await call(round, tools.material, { label: "S1", offset: 4, length: 8 });
  assert.deepEqual([part.text, part.next], ["放映名单放映名单", 12]);
  await assert.rejects(call(round, tools.material, { label: "S2" }), code("arrangement.material_missing"));
  await assert.rejects(call(round, tools.material, { label: "S1", offset: long.length + 1 }), code("actions.input_invalid"));
});

test("118-2 an external session the project's AI may not read is neither listed nor read, though its text was read before", async t => {
  const all = await served(t), round = await roundOf(all, all.work);
  await selectMaterials(all.home, all.id, [{ label: "S1", title: "说明", text: "公开" }, { label: "S2", title: "昨晚的会话", text: "只在会话里", session_key: "xs_" + "a".repeat(32) }]);
  const state = await call(round, tools.state, {});
  assert.deepEqual(state.materials.map(one => one.label), ["S1"]);
  assert.ok(!JSON.stringify(state).includes("昨晚的会话"));
  await assert.rejects(call(round, tools.material, { label: "S2" }), code("arrangement.material_missing"));
  assert.equal((await call(round, tools.material, { label: "S1" })).text, "公开", "the rest stays readable");
});

test("118-2 tidying a project puts plugins away with their data left in place, and undoing it brings back exactly those", async t => {
  const all = await served(t), round = await roundOf(all, all.work);
  await all.user.invoke(partitionPluginActions.set, { changes: [pages, todo].map(plugin_id => ({ plugin_id, enabled: true })) });
  const before = await all.open();
  // The page's own grant names the actions of the plugins open when it was made.
  const person = async () => { const caller = await all.host.localPersonContext(all.project.reference); return bindActionClient(all.host.actionClient(all.project.reference), () => caller); };
  const { document } = await (await person()).invoke(pagesActions.create, { title: "入场指引", body_markdown: "东门入场" } as never) as { document: { id: string } };
  const absent = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
  const proposed = await call(round, tools.propose, { understanding: "放映结束了，要收尾", title: "河岸放映会", plugins: [], put_away: [pages, absent], first_task: "写一份复盘" });
  assert.deepEqual([proposed.proposal.plugins, proposed.proposal.put_away, proposed.unknown_plugins], [[], [pages], [absent]], "only what is open can be put away, and it is not opened");
  assert.deepEqual(await all.open(), before, "nothing changes before the person accepts");

  const part_ids = [`away-${pages}`];
  const preview = await all.user.invoke(scenes.preview, { source: proposed.proposal.source, target: { kind: "current_project" }, part_ids });
  assert.deepEqual(preview.parts.map(part => part.decision), ["update"]);
  const applied = await all.user.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids, request_id: "tidy" });
  assert.deepEqual(states(applied.steps), { [part_ids[0]!]: "modified" });
  assert.deepEqual((await all.open()).sort(), before.filter(id => id !== pages).sort(), "the rest is untouched");

  const undone = await all.user.invoke(scenes.revert, { adoption_id: applied.adoption_id, request_id: "undo-tidy" });
  assert.deepEqual(states(undone.undo.steps), { [part_ids[0]!]: "restored" });
  assert.deepEqual((await all.open()).sort(), [...before].sort());
  const kept = await (await person()).invoke(pagesActions.get, { id: document.id } as never) as { document: { title: string } };
  assert.equal(kept.document.title, "入场指引", "what the plugin keeps was never touched");
});

test("118-2 a proposal that only adds a role to a project the person has can be adopted", async t => {
  const all = await served(t), round = await roundOf(all, all.work);
  const proposed = await call(round, tools.propose, { understanding: "还差一个写复盘的人", title: "河岸放映会", plugins: [], roles: [{ title: "复盘", instructions: "写复盘。" }], first_task: "写一份复盘" });
  const preview = await all.user.invoke(scenes.preview, { source: proposed.proposal.source, target: { kind: "current_project" }, part_ids: ["role-1"] });
  assert.deepEqual(preview.parts.map(part => part.decision), ["create"]);
  const applied = await all.user.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids: ["role-1"], request_id: "one-role" });
  assert.deepEqual(states(applied.steps), { "role-1": "created" });
});

test("118-2 a scene a package carries cannot put a plugin away", () => {
  const away = scene({ pages: { ...plugin(pages), put_away: true } as BlueprintProposal });
  assert.deepEqual(inspectBlueprint(away, { source: "draft" }), []);
  assert.ok(inspectBlueprint(away, { source: "package", owner: { owner: pages, prefix: "pages." } as never }).some(problem => problem.path?.endsWith(".put_away")));
});

test("118-3 a ready-made scene is proposed as the package it is, adopted as that scene, and not offered again while the space holds it", async t => {
  const all = await served(t), round = await roundOf(all, all.work), listed = (await call(round, tools.scenes, {})).scenes;
  const [ready] = listed.filter(one => one.source.kind === "package");
  const watch = listed.find(one => sceneIdOf(one.source) === "2b7e4c91-5d38-4f0a-9c6e-71a4d0b85f23")!;
  assert.equal(watch.first_task, undefined, "the Assistant also sees no default task for this scene");
  assert.ok(listed.some(one => one.first_task), "other scenes still offer their starting request");
  assert.ok(ready?.source.kind === "package" && !ready.in_use);
  const id = ready.source.plugin_id, said = { understanding: "想写点东西", title: "我的小刊", first_task: "列三个选题" };
  const own = await call(round, tools.propose, { ...said, plugins: [pages] });
  const proposed = await call(round, tools.propose, { ...said, scene: id });
  const { plugins } = (await all.user.invoke(scenes.library, {})).packs.find(one => sceneIdOf(one.source) === id)!;
  assert.ok(plugins.length > 0);
  assert.deepEqual(proposed.proposal, { ...said, source: ready.source, plugins, put_away: [], unknown_plugins: [], gaps: [] }, "nothing of it is copied into a draft");

  // It is the package's own or it is not that scene, and an id nobody listed is no scene at all.
  for (const extra of [{ plugins: [pages] }, { put_away: [pages] }, { roles: [{ title: "编辑", instructions: "写。" }] }])
    await assert.rejects(call(round, tools.propose, { ...said, scene: id, ...extra }), code("actions.input_invalid"));
  await assert.rejects(call(round, tools.propose, { ...said, scene: pages }), code("actions.input_invalid"));
  await assert.rejects(call(round, tools.propose, said), code("actions.input_invalid"), "neither a scene nor plugins of its own");
  assert.deepEqual((await call(round, tools.state, {})).proposal, proposed.proposal, "what was refused changed nothing");

  // Taken back, the draft it took the place of stands as it was; proposed over again, so does the scene.
  assert.deepEqual((await all.user.invoke(tools.undo, { change_id: proposed.change_id })).proposal, own.proposal);
  await call(round, tools.propose, { ...said, scene: id });
  const later = await call(round, tools.propose, { ...said, plugins: [todo] });
  assert.deepEqual((await all.user.invoke(tools.undo, { change_id: later.change_id })).proposal?.source, ready.source);

  const mine = async () => (await all.user.invoke(scenes.library, {})).packs.find(pack => sceneIdOf(pack.source) === id)!;
  const { part_ids } = await mine(), preview = await all.user.invoke(scenes.preview, { source: ready.source, target: { kind: "current_project" }, part_ids });
  assert.equal((await mine()).in_use, undefined, "a preview sets nothing up");
  const applied = await all.user.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids, request_id: "scene" });
  const used = async () => [(await mine()).in_use, (await call(round, tools.scenes, {})).scenes.find(one => one.source.kind === "package" && one.source.plugin_id === id)!.in_use];
  assert.deepEqual(await used(), [true, true]);
  await all.user.invoke(scenes.remove, { adoption_id: applied.adoption_id, request_id: "take-out" });
  assert.deepEqual(await used(), [undefined, undefined], "taken out, it can be picked again");
});
