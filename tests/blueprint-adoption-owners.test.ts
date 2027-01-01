import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition, type ActionExecutionContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { sceneIdOf, BLUEPRINT_ANSWER, type BlueprintProposal, type ContentAdoptionInput, type ContentAdoptionReadInput, type ContentAdoptionReadOutput, type ContentAdoptionResult, type ContentAdoptionRevertInput, type ContentAdoptionRevertResult } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions as a } from "@molis-ai/molis-work-contracts/services/blueprints";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { blueprintProvider, type AdoptionAccess, type ContentOwner } from "@molis-ai/molis-work-service-blueprints";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { adopt, hostWithProject, plugin, role, scene, states } from "./fixtures/scene-adoption.js";

// 118-2: every kind of part goes to its own owner. Plugins, Skills and roles run through a real Host; content runs against a stand-in owner here,
// and against a real one (Workflows) in blueprint-saved-setups.

const USUAL_THREE = "0703d68c-0142-494e-aff9-f44cd9b7cb65", INDUSTRY_WATCH = "2b7e4c91-5d38-4f0a-9c6e-71a4d0b85f23", CODING_PROJECT = "4c8f1a27-93be-4d65-8a10-6e2b7f50c9d4", PERSONAL_DAY = "f245c5bf-f5a1-41c2-8c78-3a022142e346", PLANNING = "475194e3-663f-4855-87af-a64ff4b4b3d0";
const pages = builtinPluginUuid("pages"), risk = builtinPluginUuid("risk"), dataset = builtinPluginUuid("dataset");
test("118-2 plugins: a scene opens what is closed, uses what is open, says what is missing, and undo closes only what it opened", async t => {
  const { user, open } = await hostWithProject(t);
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: pages, enabled: true }, { plugin_id: risk, enabled: false }, { plugin_id: dataset, enabled: false }] });
  const before = await open();
  assert.ok(before.includes(pages) && !before.includes(risk));
  const missing = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
  const first = await adopt(user, scene({ risk: plugin(risk), pages: plugin(pages), gone: plugin(missing, "看板") }), "first");
  assert.deepEqual(first.decisions, { risk: "create", pages: "reuse", gone: "not_installed" });
  assert.deepEqual(first.preview.parts.find(part => part.part_id === "gone")?.title, { literal: "看板" }, "the person is told which plugin is missing");
  assert.deepEqual(states(first.applied.steps), { risk: "modified", pages: "reused", gone: "not_installed" });
  assert.ok((await open()).includes(risk));
  assert.deepEqual(states((await user.invoke(a.apply, first.request)).steps), states(first.applied.steps), "asked again, nothing is written twice");

  // A second scene in the same project uses the plugin the first one opened: taking the first away leaves it open.
  const second = await adopt(user, scene({ risk: plugin(risk) }), "second");
  assert.deepEqual(states(second.applied.steps), { risk: "reused" });
  const kept = await user.invoke(a.remove, { adoption_id: first.applied.adoption_id, request_id: "remove-first" });
  assert.deepEqual(states(kept.undo.steps), { risk: "shared", pages: "detached", gone: "detached" });
  assert.ok((await open()).includes(risk));

  const third = await adopt(user, scene({ dataset: plugin(dataset) }), "third");
  assert.ok((await open()).includes(dataset));
  const undone = await user.invoke(a.revert, { adoption_id: third.applied.adoption_id, request_id: "undo-third" });
  assert.deepEqual(states(undone.undo.steps), { dataset: "restored" });
  assert.deepEqual((await open()).filter(id => id !== risk).sort(), before.sort(), "only what the scene opened is closed again");

  const closed = await adopt(user, scene({ dataset: plugin(dataset) }), "fourth");
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: dataset, enabled: false }] });
  const read = (await user.invoke(a.read, { adoption_id: closed.applied.adoption_id })).apply_steps[0];
  assert.ok(read?.state === "applied" && read.current === "changed");
  assert.deepEqual(states((await user.invoke(a.revert, { adoption_id: closed.applied.adoption_id, request_id: "undo-fourth" })).undo.steps), { dataset: "revision_changed" });
});

test("118-2 plugins: undoing a scene leaves open each plugin another scene uses, and away each one another scene put away", async t => {
  const { user, open } = await hostWithProject(t);
  const has = async (id: string) => (await open()).includes(id), away = (id: string): BlueprintProposal => ({ ...plugin(id), put_away: true } as BlueprintProposal);
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: risk, enabled: false }, { plugin_id: dataset, enabled: false }] });
  const first = await adopt(user, scene({ risk: plugin(risk), dataset: plugin(dataset) }), "both");
  await adopt(user, scene({ risk: plugin(risk) }), "one");
  const undone = await user.invoke(a.revert, { adoption_id: first.applied.adoption_id, request_id: "undo-both" });
  assert.deepEqual([states(undone.undo.steps), await has(risk), await has(dataset)], [{ risk: "shared", dataset: "restored" }, true, false]);

  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: risk, enabled: true }, { plugin_id: dataset, enabled: true }] });
  const tidied = await adopt(user, scene({ pages: plugin(pages), risk: away(risk), dataset: away(dataset) }), "away-both");
  assert.deepEqual([await has(risk), await has(dataset)], [false, false]);
  await adopt(user, scene({ pages: plugin(pages), risk: away(risk) }), "away-one");
  await user.invoke(a.revert, { adoption_id: tidied.applied.adoption_id, request_id: "undo-away" });
  assert.deepEqual([await has(risk), await has(dataset)], [false, true], "the second scene wanted it away too");
});

test("118-2 the usual three come with the application as one scene and open in a new project", async t => {
  const { pack, decisions, steps, open } = await inNewProject(await hostWithProject(t), USUAL_THREE);
  assert.ok("literal" in pack.title && pack.title.literal.length > 0 && !pack.title.literal.includes("usual-three"), "its words are said, not its keys");
  assert.deepEqual(decisions, { pages: "create", todo: "create", jelly: "create" });
  assert.deepEqual(states(steps), { pages: "modified", todo: "modified", jelly: "modified" });
  for (const id of ["pages", "todo", "jelly"]) assert.ok(open.includes(builtinPluginUuid(id)), id);
});

test("118-3 writing code opens its plugins in a new project without an account, and the setup page knows to ask for the folder", async t => {
  const served = await hostWithProject(t), { pack, steps, open } = await inNewProject(served, CODING_PROJECT);
  assert.deepEqual(states(steps), { coding: "modified", git: "modified", diff: "modified", todo: "modified", "source-control": "needs_connection" });
  assert.ok(pack.plugins.length === 4 && pack.plugins.every(id => open.includes(id)));
  const { folder_takers } = await served.web.get<{ folder_takers: { plugin_id: string }[] }>("/api/onboarding/context");
  assert.ok(folder_takers.some(taker => pack.plugins.includes(taker.plugin_id)));
});

/** One of the scenes that come with the application, taken whole into a new project the way the setup page does: the project first, then its parts from inside it. */
async function inNewProject(served: Awaited<ReturnType<typeof hostWithProject>>, pluginId: string) {
  const { user } = served, pack = (await user.invoke(a.library, {})).packs.find(one => sceneIdOf(one.source) === pluginId)!, { part_ids } = pack;
  const preview = await user.invoke(a.preview, { source: pack.source, target: { kind: "new_project", display_name: "新项目" }, part_ids });
  const request = { preview_id: preview.preview_id, part_ids, request_id: "ready-made" }, made = await user.invoke(a.apply, request);
  assert.ok(made.target.kind === "project");
  const inside = await inSpace(served, made.target.project_id), { steps } = await inside.invoke(a.apply, request);
  return { pack, steps, decisions: Object.fromEntries(preview.parts.map(part => [part.part_id, part.decision])), open: (await inside.invoke(partitionPluginActions.get, {})).plugins };
}

/** The person's calls in one space of this Home, the way its own pages make them. */
async function inSpace({ host, home, withCatalog }: Pick<Awaited<ReturnType<typeof hostWithProject>>, "host" | "home" | "withCatalog">, projectId: string) {
  const { database_path: databasePath } = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
  const reference = molisWorkHostProjectReference({ projectId, databasePath }), caller = await host.localPersonContext(reference);
  return bindActionClient(host.actionClient(reference), () => caller);
}

test("118-3 following a field goes into the person's own space with its two roles, and its Skills start by themselves only there", async t => {
  const served = await hostWithProject(t), mine = await inSpace(served, PERSONAL_SPACE_PROJECT_ID);
  const { packs } = await mine.invoke(a.library, {}), watch = packs.find(pack => sceneIdOf(pack.source) === INDUSTRY_WATCH)!;
  assert.equal(watch.place, "personal");
  assert.equal(watch.first_task, undefined, "no first message until the person names a field");
  assert.ok(watch.ask && watch.ask.options.length > 0 && [watch.ask.title, watch.ask.first_task].every(ref => "literal" in ref && ref.literal.split(BLUEPRINT_ANSWER).length === 2), "each sentence takes the answer once");
  const preview = await mine.invoke(a.preview, { source: watch.source, target: { kind: "current_project" }, part_ids: watch.part_ids });
  assert.deepEqual(preview.parts.filter(part => part.decision === "skip"), []);
  const applied = await mine.invoke(a.apply, { preview_id: preview.preview_id, part_ids: watch.part_ids, request_id: "watch" });
  assert.ok(applied.steps.every(step => step.state === "applied"), JSON.stringify(applied.steps));

  const open = (await mine.invoke(partitionPluginActions.get, {})).plugins;
  assert.ok(watch.plugins.every(id => open.includes(id)));
  const starts = async (user: BoundActionClient) => (await user.invoke(skillCatalogActions.list, {})).skills.filter(skill => skill.pack.plugin_id === INDUSTRY_WATCH).map(skill => skill.state);
  assert.deepEqual([await starts(mine), await starts(served.user)], [["auto", "auto"], ["manual", "manual"]]);
  const { members } = await mine.invoke(characterRoleActions.list, {});
  assert.equal(members.length, 2);
  for (const { role } of members) {
    const { skills } = await mine.invoke(characterRoleActions.content, { role: { kind: "project", member_id: role.current.member_id } });
    assert.deepEqual(skills?.map(({ source }) => source), [{ kind: "plugin", plugin_id: INDUSTRY_WATCH }], "each works by its own method");
  }

  await mine.invoke(a.remove, { adoption_id: applied.adoption_id, request_id: "stop" });
  assert.deepEqual([await starts(mine), (await mine.invoke(characterRoleActions.list, {})).members.length], [["manual", "manual"], 0]);
});

test("118-5 personal tasks and a daily brief: everything opens in the person's own space or in a project, nothing is asked for first, and removing the scene keeps what they wrote", async t => {
  const served = await hostWithProject(t), mine = await inSpace(served, PERSONAL_SPACE_PROJECT_ID), inbox = builtinPluginUuid("inbox");
  const day = (await mine.invoke(a.library, {})).packs.find(pack => sceneIdOf(pack.source) === PERSONAL_DAY)!;
  assert.deepEqual([day.place, day.ask], ["personal", undefined]);
  const open = async (user: BoundActionClient) => (await user.invoke(partitionPluginActions.get, {})).plugins, before = await open(mine);
  const preview = await mine.invoke(a.preview, { source: day.source, target: { kind: "current_project" }, part_ids: day.part_ids });
  assert.ok(preview.parts.every(part => part.proposal.kind === "plugin" && part.decision === (before.includes(part.proposal.plugin_uuid) ? "reuse" : "create")), JSON.stringify(preview.parts));
  const applied = await mine.invoke(a.apply, { preview_id: preview.preview_id, part_ids: day.part_ids, request_id: "day" });
  assert.ok(applied.steps.every(step => step.state === "applied"), JSON.stringify(applied.steps));
  // Feed brings the Inbox along, so the scene does not name it: left out of the plan by itself, it would open all the same.
  const opened = await open(mine);
  assert.ok([...day.plugins, inbox].every(id => opened.includes(id)));
  assert.ok(!day.plugins.includes(inbox));

  // What a call can reach is settled as it begins, so each step after the space changed is a new one.
  const now = () => inSpace(served, PERSONAL_SPACE_PROJECT_ID), { item } = await (await now()).invoke(todoActions.create, { title: "周五前交房租" });
  await (await now()).invoke(a.remove, { adoption_id: applied.adoption_id, request_id: "stop" });
  assert.deepEqual((await open(await now())).toSorted(), before.toSorted(), "what it opened is closed, the Inbox that came along too");
  const back = await now(), again = await back.invoke(a.preview, { source: day.source, target: { kind: "current_project" }, part_ids: day.part_ids });
  await back.invoke(a.apply, { preview_id: again.preview_id, part_ids: day.part_ids, request_id: "day-again" });
  assert.equal((await (await now()).invoke(todoActions.get, { id: item.id })).item.title, "周五前交房租");

  const made = await inNewProject(served, PERSONAL_DAY);
  assert.ok(made.steps.every(step => step.state === "applied"), JSON.stringify(made.steps));
  assert.ok([...made.pack.plugins, inbox].every(id => made.open.includes(id)));
});

test("118-2 Skills: a scene sets how a Skill starts here, and undo puts back what this space had", async t => {
  const { user } = await hostWithProject(t);
  const catalog = async () => (await user.invoke(skillCatalogActions.list, {})).skills;
  const row = (await catalog()).find(skill => skill.pack.plugin_id === PLANNING && skill.state === "auto")!;
  const now = async () => (await catalog()).find(skill => skill.ref.skill_id === row.ref.skill_id && skill.pack.plugin_id === PLANNING)!;
  const manual: BlueprintProposal = { kind: "skill", skill: { pack: PLANNING, skill_id: row.ref.skill_id }, state: "manual" };
  const unknown: BlueprintProposal = { kind: "skill", skill: { pack: "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11", skill_id: "none" }, state: "auto" };
  const first = await adopt(user, scene({ method: manual, unknown, pages: plugin(pages) }), "skill");
  assert.deepEqual([first.decisions.method, first.decisions.unknown], ["update", "not_installed"]);
  assert.equal(states(first.applied.steps).method, "modified");
  assert.equal((await now()).state, "manual");
  await user.invoke(a.revert, { adoption_id: first.applied.adoption_id, request_id: "undo" });
  assert.deepEqual([(await now()).state, (await now()).local_state], ["auto", undefined], "the space inherits again, as before");

  const second = await adopt(user, scene({ method: manual, pages: plugin(pages) }), "skill-2");
  await user.invoke(skillCatalogActions.setState, { scope: "project", install_id: row.ref.install_id, skill_id: row.ref.skill_id, state: "off" });
  assert.equal(states((await user.invoke(a.revert, { adoption_id: second.applied.adoption_id, request_id: "undo-2" })).undo.steps).method, "revision_changed");
  assert.equal((await now()).state, "off", "what the person set afterwards stays");
});

test("118-2 roles: a scene makes the role it describes, uses the same one when it is there, and undo leaves a role the person changed", async t => {
  const { user } = await hostWithProject(t);
  const roles = async () => user.invoke(characterRoleActions.list, {});
  const first = await adopt(user, scene({ editor: role(), pages: plugin(pages) }), "role");
  assert.equal(first.decisions.editor, "create");
  assert.equal(states(first.applied.steps).editor, "created");
  assert.deepEqual((await roles()).members.map(member => member.title), ["编辑"]);

  const second = await adopt(user, scene({ editor: role(), pages: plugin(pages) }), "role-again");
  assert.equal(second.decisions.editor, "reuse");
  assert.equal((await roles()).members.length, 1, "the same role is used, not made twice");
  assert.equal(states((await user.invoke(a.revert, { adoption_id: first.applied.adoption_id, request_id: "undo-role" })).undo.steps).editor, "shared");
  assert.equal(states((await user.invoke(a.revert, { adoption_id: second.applied.adoption_id, request_id: "undo-again" })).undo.steps).editor, "detached");
  assert.equal((await roles()).members.length, 1);

  const other = await adopt(user, scene({ editor: role("直接写。"), pages: plugin(pages) }), "other");
  assert.equal(other.decisions.editor, "create", "a role of the same name that says something else is another role");
  assert.equal((await roles()).members.length, 2);
  const undone = await user.invoke(a.revert, { adoption_id: other.applied.adoption_id, request_id: "undo-other" });
  assert.equal(states(undone.undo.steps).editor, "restored", JSON.stringify(undone.undo.steps));
  const left = await roles();
  assert.deepEqual([left.members.length, left.originals.length], [1, 1], "the role and the original it was made from are both gone");

  const edited = await adopt(user, scene({ editor: role("写短句。"), pages: plugin(pages) }), "edited");
  const step = edited.applied.steps.find(item => item.part_id === "editor");
  assert.ok(step?.state === "applied" && "receipt" in step);
  await user.invoke(characterRoleActions.memberSave, { member_id: step.receipt.subject.id, work_style: { instructions: "写短句，也写长句。" } });
  const read = (await user.invoke(a.read, { adoption_id: edited.applied.adoption_id })).apply_steps.find(item => item.part_id === "editor");
  assert.ok(read?.state === "applied" && read.current === "changed");
  assert.equal(states((await user.invoke(a.revert, { adoption_id: edited.applied.adoption_id, request_id: "undo-edited" })).undo.steps).editor, "revision_changed");
  assert.equal((await roles()).members.length, 2, "the person's own version stays");
});

test("118-2 the person's own layer: a role made in a space can be the person's alone, and the bare layer takes nothing that lives in a space", async t => {
  const { user } = await hostWithProject(t), blueprint = scene({ editor: role("只写结论。"), pages: plugin(pages) }, { editor: "personal" });
  const nowhere = await adopt(user, blueprint, "nowhere", { kind: "personal" });
  assert.deepEqual(nowhere.decisions, { editor: "scope_mismatch", pages: "scope_mismatch" });
  const mine = await adopt(user, blueprint, "personal");
  assert.equal(states(mine.applied.steps).editor, "created");
  const { originals, members } = await user.invoke(characterRoleActions.list, {});
  assert.deepEqual([originals.map(item => item.title), members.length], [["编辑"], 0]);
  assert.equal(states((await user.invoke(a.revert, { adoption_id: mine.applied.adoption_id, request_id: "undo-personal" })).undo.steps).editor, "restored");
  assert.equal((await user.invoke(characterRoleActions.list, {})).originals.length, 0);
});

// --- Content, against a stand-in owner ---

const OUTLINE = "notes.outline.v1", NOTES = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
function notesOwner() {
  const items = new Map<string, { body: unknown; revision: number; origin: ContentAdoptionInput["blueprint"] | null }>(), receipts = new Map<string, ContentAdoptionResult>();
  const state = { open: true, loseAnswer: false, broken: false, undoable: true, writes: 0 };
  const exact = (capability_id: string) => ({ capability_id, provider_id: "notes" });
  const owner = (): ContentOwner => ({ type: OUTLINE, title: { literal: "提纲" }, schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, ...(!state.open && { unavailable: "owner_disabled" as const }),
    binding: { provider_id: "notes", project_scoped: true, install_id: "i", generation: "g", text_owner: NOTES, adopt: exact("notes.adopt"), read: exact("notes.read"), ...(state.undoable && { revert: exact("notes.revert") }) } });
  const current = (id: string) => { const item = items.get(id); return item ? { state: "present" as const, value: item.body as never, revision: item.revision, origin: item.origin } : { state: "missing" as const }; };
  const answer = (action: string, input: unknown): unknown => {
    if (state.broken) throw new Error("the plugin crashed");
    if (action === "notes.adopt") {
      const { request_id, body, blueprint } = input as ContentAdoptionInput;
      const known = receipts.get(request_id);
      if (known) return known;
      const id = `note-${items.size + 1}`, receipt = { outcome: "created", subject: { kind: "note", id }, revision: 1 } as const;
      items.set(id, { body, revision: 1, origin: blueprint }); receipts.set(request_id, receipt); state.writes++;
      if (state.loseAnswer) { state.loseAnswer = false; throw new Error("connection lost"); }
      return receipt;
    }
    if (action === "notes.revert") {
      const { subject, expected_revision } = input as ContentAdoptionRevertInput;
      if (items.get(subject.id)?.revision !== expected_revision) throw new ActionError("notes.changed", "Changed", { kind: "conflict", text_key: "common.error.conflict" });
      items.delete(subject.id);
      return { outcome: "restored", subject, revision: 2 } satisfies ContentAdoptionRevertResult;
    }
    return { results: (input as ContentAdoptionReadInput).queries.map(query => query.by === "subject" ? { kind: "subject", current: current(query.subject.id) }
      : { kind: "proposal", candidates: [...items.keys()].map(id => ({ subject: { kind: "note", id }, current: current(id) })) }) } satisfies ContentAdoptionReadOutput;
  };
  return { items, state, owner, answer };
}

function standIn(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "molis-scene-content-")), notes = notesOwner(), members = new Set<string>();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const access: AdoptionAccess = {
    discover: async () => [], read: async () => [], write: async () => assert.fail("no settings here"),
    installedPlugins: () => new Map([[NOTES, { title: { literal: "笔记" }, switched_off: false }]]), connected: async () => false,
    contentOwners: type => type === OUTLINE ? [notes.owner()] : [], offeringOwners: () => [],
    async invoke<Input, Output>(action: ActionDefinition<Input, Output>, input: Input) {
      if (action.capability_id === partitionPluginActions.get.capability_id) return { partition_id: "p", plugins: [...members], revision: String(members.size) } as Output;
      if (action.capability_id === partitionPluginActions.set.capability_id) {
        for (const change of (input as { changes: { plugin_id: string; enabled: boolean }[] }).changes) { if (change.enabled) members.add(change.plugin_id); else members.delete(change.plugin_id); }
        notes.state.open = members.has(NOTES);
        return { partition_id: "p", plugins: [...members], revision: String(members.size) } as Output;
      }
      return notes.answer(action.capability_id, input) as Output;
    },
  };
  const { handlers } = blueprintProvider({ home, locale: () => "zh", access: async () => access, packs: () => [], projectExists: async () => true, ensureProject: async () => {}, notify() {} });
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p", permissions: [], async beforeEffect() {}, assert_authority_current() {} } as unknown as ActionExecutionContext;
  const user = { invoke: async (action: ActionDefinition, input: unknown) => handlers.find(handler => handler.capability_id === action.capability_id)!.handle(caller, input) } as unknown as BoundActionClient;
  return { user, notes, members };
}
const outline = (text: string): BlueprintProposal => ({ kind: "content", type: OUTLINE, body: { text } });

test("118-2 content: a plugin this scene opens takes the scene's content in the same adoption, and undo runs the other way round", async t => {
  const { user, notes, members } = standIn(t);
  notes.state.open = false;
  const result = await adopt(user, scene({ outline: outline("一"), notes: plugin(NOTES), bad: { kind: "content", type: OUTLINE, body: { text: 1 } }, other: { kind: "content", type: "notes.poem.v1", body: {} } }), "content");
  assert.deepEqual(result.decisions, { outline: "create", notes: "create", bad: "invalid_proposal", other: "undeclared" });
  assert.deepEqual(states(result.applied.steps), { outline: "created", notes: "modified", bad: "invalid_proposal", other: "undeclared" });
  assert.equal(notes.items.size, 1);
  const undone = await user.invoke(a.revert, { adoption_id: result.applied.adoption_id, request_id: "undo" });
  assert.deepEqual(states(undone.undo.steps), { outline: "restored", notes: "restored", bad: "detached", other: "detached" }, "the content went back while its plugin was still open");
  assert.deepEqual([notes.items.size, members.size], [0, 0]);
});

test("118-2 content: a lost answer is settled by the same request, a changed item stays, and an owner without undo says so", async t => {
  const { user, notes } = standIn(t);
  notes.state.loseAnswer = true;
  const lost = await adopt(user, scene({ outline: outline("一") }), "lost");
  assert.deepEqual(states(lost.applied.steps), { outline: "pending_verification" });
  await assert.rejects(user.invoke(a.revert, { adoption_id: lost.applied.adoption_id, request_id: "early" }), { code: "blueprints.step_conflict" });
  assert.deepEqual(states((await user.invoke(a.apply, lost.request)).steps), { outline: "created" });
  assert.equal(notes.state.writes, 1, "the owner wrote once");

  assert.equal((await adopt(user, scene({ outline: outline("一") }), "same")).decisions.outline, "reuse");
  const mine = await adopt(user, scene({ outline: outline("二") }), "mine");
  notes.items.get("note-2")!.revision = 7;
  assert.deepEqual(states((await user.invoke(a.revert, { adoption_id: mine.applied.adoption_id, request_id: "undo-mine" })).undo.steps), { outline: "revision_changed" });
  assert.ok(notes.items.has("note-2"));
  notes.state.broken = true;
  const read = await user.invoke(a.read, { adoption_id: mine.applied.adoption_id });
  assert.ok(read.apply_steps[0]?.state === "applied" && read.apply_steps[0].current === "owner_unavailable", "a crashed owner is named, and the record still reads");
  const crashed = await adopt(user, scene({ outline: outline("四"), notes: plugin(NOTES) }), "crashed");
  assert.deepEqual([crashed.decisions.outline, crashed.decisions.notes], ["owner_unavailable", "create"], "the rest of the scene goes on");
  notes.state.broken = false;
  notes.state.undoable = false;
  const fixed = await adopt(user, scene({ outline: outline("三") }), "fixed");
  assert.deepEqual(states((await user.invoke(a.revert, { adoption_id: fixed.applied.adoption_id, request_id: "undo-fixed" })).undo.steps), { outline: "no_revert" });
});
