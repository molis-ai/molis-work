import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint, BlueprintPart, BlueprintProposal, ContentAdoptionInput, ContentAdoptionReadInput, ContentAdoptionReadOutput, ContentAdoptionResult, ContentAdoptionRevertInput, ContentAdoptionRevertResult } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions as a, type BlueprintAdoptionPreviewInput, type BlueprintApplyStep, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { blueprintProvider, type AdoptionAccess, type ContentOwner } from "@molis-ai/molis-work-service-blueprints";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

// 118-2: every kind of part goes to its own owner. Plugins, Skills and roles run through a real Host; content runs against a stand-in owner,
// since no shipped plugin takes scene content yet.

const words = { literal: "每周回顾" };
const USUAL_THREE = "0703d68c-0142-494e-aff9-f44cd9b7cb65", PLANNING = "475194e3-663f-4855-87af-a64ff4b4b3d0";
const pages = builtinPluginUuid("pages"), risk = builtinPluginUuid("risk"), dataset = builtinPluginUuid("dataset");
const plugin = (plugin_uuid: string, name = "插件"): BlueprintProposal => ({ kind: "plugin", plugin_uuid, name: { literal: name } });
const role = (instructions = "先列提纲，再写。"): BlueprintProposal => ({ kind: "role", template: { title: { literal: "编辑" }, instructions } });

function scene(proposals: Record<string, BlueprintProposal>, layers: Record<string, BlueprintPart["layer"]> = {}): Blueprint {
  const ids = Object.keys(proposals), result = ids.find(id => ["plugin", "content"].includes(proposals[id]!.kind))!;
  return { title: words, purpose: { audience: words, work: words, inputs: words, outputs: words, first_result: words },
    parts: ids.map(part_id => ({ part_id, required: false, layer: layers[part_id] ?? "project", proposal: proposals[part_id]! })),
    steps: [{ step_id: "start", title: words, part_ids: ids }],
    example_task: { title: words, input: words, step_ids: ["start"], result: { part_id: result, location: words } } };
}
const states = (steps: readonly (BlueprintApplyStep | UndoStep)[]) =>
  Object.fromEntries(steps.map(step => [step.part_id, step.state === "skipped" ? step.reason : step.state === "applied" ? step.outcome : step.state]));

async function adopt(user: BoundActionClient, blueprint: Blueprint, request_id: string, target: BlueprintAdoptionPreviewInput["target"] = { kind: "current_project" }) {
  const { draft } = await user.invoke(a.draftSave, { blueprint });
  const part_ids = blueprint.parts.map(part => part.part_id);
  const preview = await user.invoke(a.preview, { source: draft.source, target, part_ids });
  const request = { preview_id: preview.preview_id, part_ids, request_id };
  return { preview, request, decisions: Object.fromEntries(preview.parts.map(part => [part.part_id, part.decision === "skip" ? part.reason : part.decision])), applied: await user.invoke(a.apply, request) };
}

async function hostWithProject(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "molis-scene-owners-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const served = await openTestHome(t, { homeDirectory: home }), project = await served.createProject("采用");
  const caller = await served.host.localPersonContext(project.reference);
  const user = bindActionClient(served.host.actionClient(project.reference), () => caller);
  const open = async () => (await user.invoke(partitionPluginActions.get, {})).plugins;
  return { ...served, home, project, user, open };
}

test("118-2 plugins: a scene opens what is closed, uses what is open, says what is missing, and undo closes only what it opened", async t => {
  const { user, open, home, withCatalog, project } = await hostWithProject(t);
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

  // Switched off by the person in this space: still a member, but a scene neither turns it on nor says it is in use.
  await withCatalog({ homeDirectory: home }, catalog => catalog.setPartitionPluginDisabled(project.project_id, pages, LOCAL_PERSON_ACTOR_ID, true));
  assert.deepEqual((await adopt(user, scene({ pages: plugin(pages) }), "switched-off")).decisions, { pages: "owner_disabled" });

  const closed = await adopt(user, scene({ dataset: plugin(dataset) }), "fourth");
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: dataset, enabled: false }] });
  const read = (await user.invoke(a.read, { adoption_id: closed.applied.adoption_id })).apply_steps[0];
  assert.ok(read?.state === "applied" && read.current === "changed");
  assert.deepEqual(states((await user.invoke(a.revert, { adoption_id: closed.applied.adoption_id, request_id: "undo-fourth" })).undo.steps), { dataset: "revision_changed" });
});

test("118-2 the usual three come with the application as one scene and open in a new project", async t => {
  const { user, host, home, withCatalog } = await hostWithProject(t);
  const { packs } = await user.invoke(a.library, {});
  const usual = packs.find(pack => pack.source.kind === "package" && pack.source.plugin_id === USUAL_THREE);
  assert.ok(usual && "literal" in usual.title && usual.title.literal.length > 0 && !usual.title.literal.includes("usual-three"), "its words are said, not its keys");
  const preview = await user.invoke(a.preview, { source: usual.source, target: { kind: "new_project", display_name: "新项目" }, part_ids: ["pages", "todo", "jelly"] });
  assert.ok(preview.parts.every(part => part.decision === "create"));
  const request = { preview_id: preview.preview_id, part_ids: ["pages", "todo", "jelly"], request_id: "usual" };
  const made = await user.invoke(a.apply, request);
  assert.ok(made.target.kind === "project");
  const { project_id: projectId } = made.target;
  const { database_path: databasePath } = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
  const reference = molisWorkHostProjectReference({ projectId, databasePath });
  const caller = await host.localPersonContext(reference), inside = bindActionClient(host.actionClient(reference), () => caller);
  const done = await inside.invoke(a.apply, request);
  assert.ok(done.steps.every(step => step.state === "applied"));
  const now = (await inside.invoke(partitionPluginActions.get, {})).plugins;
  for (const id of ["pages", "todo", "jelly"]) assert.ok(now.includes(builtinPluginUuid(id)), id);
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

test("118-2 connections: a missing account is named and never made, and the rest of the scene goes on", async t => {
  const { user } = await hostWithProject(t);
  const result = await adopt(user, scene({ calendar: { kind: "connection", category: "calendar", purpose: { literal: "查空闲" } }, pages: plugin(pages) }), "connection");
  assert.equal(result.decisions.calendar, "needs_connection");
  assert.deepEqual(result.applied.steps.find(step => step.part_id === "calendar"), { part_id: "calendar", state: "needs_connection", category: "calendar" });
  assert.equal(result.applied.steps.find(step => step.part_id === "pages")?.state, "applied");
});

// --- Content, against a stand-in owner ---

const OUTLINE = "notes.outline.v1", NOTES = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
function notesOwner() {
  const items = new Map<string, { body: unknown; revision: number; origin: ContentAdoptionInput["blueprint"] | null }>(), receipts = new Map<string, ContentAdoptionResult>();
  const state = { open: true, loseAnswer: false, broken: false, undoable: true, writes: 0 };
  const exact = (capability_id: string) => ({ capability_id, provider_id: "notes" });
  const owner = (): ContentOwner => ({ title: { literal: "提纲" }, schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, ...(!state.open && { unavailable: "owner_disabled" as const }),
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
    contentOwners: type => type === OUTLINE ? [notes.owner()] : [],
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
