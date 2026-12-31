import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharacterTemplateAdoptionInput } from "@molis-ai/molis-work-contracts/modules/characters";
import { forgetHomeProject } from "@molis-ai/molis-work-storage";
import { CHARACTERS_HOME_TABLES, openCharacters } from "./fixtures/characters-store.js";
import { bindOriginalUsages, createCharactersActionHandlers } from "@molis-ai/molis-work-module-characters";

// The role service (specs/onboarding-coverage/role-service-design.md §2–§4, §9): members whose two sections each follow the original
// or are the project's own, the prompt when the original changes, how a new task's role is chosen, template adoption and the reads
// the picker, the settings pages and the kit catalog make.

const PROJECT = "project-a";
const content = { title: "核对者", instructions: "先核对证据。", host_tools: ["read-file"] };

function space(t: { after(callback: () => void): void }, actor = "actor-a") {
  const home = mkdtempSync(join(tmpdir(), "molis-roles-service-")), store = openCharacters(home, actor);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return store.service;
}
const refused = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test("undo removal brings back the same member's local instructions and effective project default", t => {
  const service = space(t), original = service.create(content);
  const member = service.roles.addMember(PROJECT, original.character_id);
  const ref = { kind: "project" as const, member_id: member.current.member_id };
  service.roles.saveMember(PROJECT, ref.member_id, { work_style: { instructions: "Local instructions" } });
  service.roles.setDefault(PROJECT, { layer: "project", selection: ref });
  service.roles.setMemberState(PROJECT, ref.member_id, "removed");
  assert.equal(service.roles.effective(PROJECT).kind, "assistant");
  service.roles.setMemberState(PROJECT, ref.member_id, "active", true);
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "role", source: "project", role: member.current });
  assert.equal(service.roles.content(PROJECT, ref).content.instructions, "Local instructions");
  service.roles.setMemberState(PROJECT, ref.member_id, "removed");
  service.roles.addMember(PROJECT, original.character_id);
  assert.throws(() => service.roles.setMemberState(PROJECT, ref.member_id, "active", true), refused("characters.conflict"));
});

// QEA-148 verifies that merged role settings still resolve and persist through the Characters owner.
test("ROLE-02: a member follows the original's latest version in both sections; overriding one keeps the other following and an earlier override", t => {
  const service = space(t), original = service.create(content), member = service.roles.addMember(PROJECT, original.character_id);
  assert.deepEqual(member.sections, { work_style: { mode: "follow" }, capabilities: { mode: "follow" } });
  // The original changes: a member following both sections reads the new version.
  service.update(original.character_id, { ...content, instructions: "先读需求。" });
  const following = service.roles.memberRole(PROJECT, member.current.member_id)!;
  assert.equal(following.current.original.character_id, original.character_id);
  assert.equal(service.roles.content(PROJECT, following.current).content.instructions, "先读需求。");
  // Override the way of working: the capabilities still follow the original.
  const styled = service.roles.saveMember(PROJECT, member.current.member_id, { work_style: { instructions: "本项目先列清单。" } });
  assert.equal(styled.sections.work_style.mode, "override");
  assert.deepEqual(styled.sections.capabilities, { mode: "follow" });
  service.update(original.character_id, { ...content, instructions: "先读需求。", host_tools: ["read-file", "search"] });
  const later = service.roles.memberRole(PROJECT, member.current.member_id)!, built = service.roles.content(PROJECT, later.current).content;
  assert.deepEqual([built.instructions, built.host_tools], ["本项目先列清单。", ["read-file", "search"]], "the followed section takes the original's newer tools");
  // Then change only what it may use: the earlier override of the way of working is kept.
  const both = service.roles.saveMember(PROJECT, member.current.member_id, { capabilities: { host_tools: [] } });
  assert.deepEqual([both.sections.work_style.mode, both.sections.capabilities.mode], ["override", "override"]);
  const final = service.roles.content(PROJECT, both.current).content;
  assert.deepEqual([final.title, final.instructions, final.host_tools], ["核对者", "本项目先列清单。", []], "the title always comes from the original");
});

test("ROLE-03: only a change to a section the member overrode prompts; keeping clears it until that section changes again; following reads the original again", t => {
  const service = space(t), original = service.create(content), member = service.roles.addMember(PROJECT, original.character_id);
  const id = member.current.member_id;
  let role = service.roles.saveMember(PROJECT, id, { work_style: { instructions: "本项目的做法。" } });
  service.update(original.character_id, { ...content, host_tools: ["search"] });
  role = service.roles.memberRole(PROJECT, id)!;
  assert.equal((role.sections.work_style as { original_changed: boolean }).original_changed, false, "a change to the followed section does not prompt");
  service.update(original.character_id, { ...content, instructions: "原件新做法。", host_tools: ["search"] });
  role = service.roles.memberRole(PROJECT, id)!;
  assert.equal((role.sections.work_style as { original_changed: boolean }).original_changed, true, "a change to the overridden section prompts");
  // 「保持本项目的」 acknowledges the original section.
  const kept = service.roles.setSection(PROJECT, id, "work_style", "keep");
  assert.equal((kept.sections.work_style as { original_changed: boolean }).original_changed, false);
  assert.deepEqual(kept.current, member.current);
  // A later change to the other section does not prompt; a change to this section prompts again.
  service.update(original.character_id, { ...content, instructions: "原件新做法。", host_tools: ["read-file"] });
  assert.equal((service.roles.memberRole(PROJECT, id)!.sections.work_style as { original_changed: boolean }).original_changed, false);
  service.update(original.character_id, { ...content, instructions: "原件再改。", host_tools: ["read-file"] });
  role = service.roles.memberRole(PROJECT, id)!;
  assert.equal((role.sections.work_style as { original_changed: boolean }).original_changed, true);
  // 「改为跟随」 reads the original's current section.
  const followed = service.roles.setSection(PROJECT, id, "work_style", "follow");
  assert.deepEqual(followed.sections.work_style, { mode: "follow" });
  assert.deepEqual(followed.current, member.current);
  assert.equal(service.roles.content(PROJECT, followed.current).content.instructions, "原件再改。");
  assert.throws(() => service.roles.setSection("another-project", id, "work_style", "keep"), refused("characters.not_found"));
  assert.throws(() => service.roles.saveMember("another-project", id, { work_style: { instructions: "x" } }), refused("characters.not_found"));
});

test("ROLE-05: a new task's role is the task's own, else the project's, else the person's, else the Assistant; an explicit Assistant is not inheriting", t => {
  const service = space(t), mine = service.create(content), theirs = service.create({ ...content, title: "写作者" });
  const member = service.roles.addMember(PROJECT, theirs.character_id), memberRef = { kind: "project", member_id: member.current.member_id } as const;
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "assistant", source: "assistant" }, "nothing set: the Assistant itself");
  service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } });
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "role", source: "personal", role: { kind: "personal", character_id: mine.character_id } });
  service.roles.setDefault(PROJECT, { layer: "project", selection: memberRef });
  assert.equal(service.roles.effective(PROJECT).source, "project");
  assert.equal(service.roles.effective(PROJECT, { kind: "personal", character_id: mine.character_id }).source, "task", "the task's own choice comes first");
  assert.deepEqual(service.roles.effective(PROJECT, { kind: "assistant" }), { kind: "assistant", source: "task" });
  // The project choosing the Assistant is told apart from the project inheriting the person's default.
  service.roles.setDefault(PROJECT, { layer: "project", selection: { kind: "assistant" } });
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "assistant", source: "project" });
  service.roles.setDefault(PROJECT, { layer: "project", selection: null });
  assert.equal(service.roles.effective(PROJECT).source, "personal");
  assert.deepEqual(service.roles.defaults(PROJECT).project, null);
  assert.throws(() => service.roles.setDefault(null, { layer: "project", selection: { kind: "assistant" } }), refused("characters.invalid"));
  assert.equal(service.roles.effective(PERSONAL_SPACE_PROJECT_ID).source, "personal");
  service.roles.setDefault(PERSONAL_SPACE_PROJECT_ID, { layer: "project", selection: { kind: "assistant" } });
  assert.equal(service.roles.effective(PERSONAL_SPACE_PROJECT_ID).source, "project");
  assert.equal(service.roles.effective(null).source, "personal");
});

test("B36F-05 saving to the original and undoing use one guarded write for both roles", async t => {
  const service = space(t), original = service.create(content), member = service.roles.addMember(PROJECT, original.character_id);
  let allowOriginal = false;
  const id = member.current.member_id;
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close() {} }),
    mayEdit: target => target === id || target === original.character_id && allowOriginal }, { projectId: PROJECT });
  const previous = { work_style: { instructions: "项目原先的做法" }, capabilities: { host_tools: [] } };
  const before = service.roles.saveMember(PROJECT, id, previous);
  const input = { member_id: id, original: { work_style: { instructions: "以后原件也这样做" } }, follow: ["work_style" as const] };
  await assert.rejects(handlers.memberSave(input), refused("actions.forbidden"));
  assert.deepEqual(service.get(original.character_id), original);
  assert.deepEqual(service.roles.memberRole(PROJECT, id), before);
  allowOriginal = true;
  const saved = await handlers.memberSave(input);
  assert.deepEqual(saved.role.current, member.current);
  assert.equal(service.get(original.character_id)?.instructions, "以后原件也这样做");
  assert.deepEqual(service.get(original.character_id)?.host_tools, original.host_tools);
  assert.deepEqual(saved.role.sections.work_style, { mode: "follow" });
  assert.deepEqual(saved.role.sections.capabilities, before.sections.capabilities);
  const undo = { member_id: id, ...previous, original: { work_style: { instructions: original.instructions } } };
  allowOriginal = false;
  await assert.rejects(handlers.memberSave(undo), refused("actions.forbidden"));
  assert.deepEqual(service.roles.memberRole(PROJECT, id), saved.role);
  assert.equal(service.get(original.character_id)?.instructions, "以后原件也这样做");
  allowOriginal = true;
  const restored = await handlers.memberSave(undo);
  assert.equal(restored.role.layer, "project");
  assert.equal(service.get(original.character_id)?.instructions, original.instructions);
  assert.deepEqual(restored.role.sections, before.sections);
  assert.equal(service.roles.content(PROJECT, restored.role.current).content.instructions, "项目原先的做法");
});

test("ROLE-06: a turned-off project default gives the Assistant naming it, without falling back to the person's default; the setting stays", t => {
  const service = space(t), mine = service.create(content), original = service.create({ ...content, title: "写作者" });
  const member = service.roles.addMember(PROJECT, original.character_id), memberRef = { kind: "project", member_id: member.current.member_id } as const;
  service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } });
  service.roles.setDefault(PROJECT, { layer: "project", selection: memberRef });
  service.roles.setMemberState(PROJECT, memberRef.member_id, "disabled")!;
  assert.throws(() => service.roles.resolve(PROJECT, memberRef), { code: "characters.disabled", text_key: "common.error.character-disabled" });
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "assistant", source: "assistant", stopped_project_default: memberRef });
  assert.deepEqual(service.roles.defaults(PROJECT).project, memberRef, "the project's setting is kept");
  // The member back on, its original turned off: the same.
  service.roles.setMemberState(PROJECT, memberRef.member_id, "active");
  assert.equal(service.roles.effective(PROJECT).source, "project");
  service.setState(original.character_id, "disabled");
  assert.deepEqual(service.roles.effective(PROJECT), { kind: "assistant", source: "assistant", stopped_project_default: memberRef });
  assert.equal(service.roles.resolve(PROJECT).selection.kind, "assistant");
  service.roles.setMemberState(PROJECT, memberRef.member_id, "removed");
  assert.throws(() => service.roles.resolve(PROJECT, memberRef), { code: "characters.disabled", text_key: "common.error.character-removed" });
});

test("ROLE-09: personal work can use roles: the person's default resolves and a chosen original is kept as a stable choice", t => {
  const service = space(t), mine = service.create(content);
  for (const personal of [null, PERSONAL_SPACE_PROJECT_ID]) {
    const chosen = service.roles.resolve(personal, { kind: "personal", character_id: mine.character_id });
    assert.deepEqual(chosen.selection, { kind: "personal", character_id: mine.character_id });
    assert.equal(chosen.title, "核对者");
  }
  service.roles.setDefault(PERSONAL_SPACE_PROJECT_ID, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } });
  const resolved = service.roles.resolve(PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual([resolved.effective.source, resolved.selection], ["personal", { kind: "personal", character_id: mine.character_id }]);
  assert.equal(service.roles.snapshot(PERSONAL_SPACE_PROJECT_ID, { kind: "personal", character_id: mine.character_id }).instructions, content.instructions);
});

function adoption(t: { after(callback: () => void): void }, mayEdit = (_id: string) => true) {
  const service = space(t), origin = { source: { kind: "saved", setup_id: "notes" }, part_id: "editor" } as const;
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close() {} }), mayEdit }, { projectId: PROJECT });
  t.after(() => handlers.dispose());
  const create = (layer: "personal" | "project", title = content.title) => handlers.fromTemplate({
    origin, request_id: "first", layer, selection: { kind: "create" },
    template: { title: { literal: title }, instructions: content.instructions, host_tools: content.host_tools },
  });
  const revert = (layer: "personal" | "project") => handlers.revertTemplate({ adopt_request_id: "first", layer });
  return { service, handlers, create, revert, origin };
}

test("An unconfirmed original replays only its own saved input and never overwrites a later edit", async t => {
  const { service, handlers } = adoption(t);
  const request = { ...content, request_id: "new-role" };
  const { character } = await handlers.create(request);
  assert.deepEqual((await handlers.create(request)).character, character);
  assert.equal(service.list().length, 1);
  await assert.rejects(handlers.create({ ...request, instructions: "Another task" }), refused("characters.conflict"));
  const another = await handlers.create(content);
  assert.notEqual(another.character.character_id, character.character_id);
  service.update(character.character_id, { ...content, instructions: "Changed elsewhere" });
  await assert.rejects(handlers.create(request), refused("characters.conflict"));
  assert.equal(service.get(character.character_id)?.instructions, "Changed elsewhere");
});

test("An unconfirmed join is the same member only in that project and does not restore an edited or removed member", async t => {
  const { service, handlers } = adoption(t);
  const { character_id } = service.create(content);
  const join = { character_id, request_id: "join" };
  const { role } = await handlers.memberAdd(join);
  const { member_id } = role.current;
  assert.deepEqual((await handlers.memberAdd(join)).role, role);
  const other = service.roles.addMember("project-b", character_id, null, join.request_id);
  assert.notEqual(other.current.member_id, member_id);
  await assert.rejects(handlers.memberAdd({ character_id }), refused("characters.conflict"));
  await assert.rejects(handlers.memberAdd({ ...join, character_id: service.create(content).character_id }), refused("characters.conflict"));
  service.roles.saveMember(PROJECT, member_id, { work_style: { instructions: "Check the map first" } });
  await assert.rejects(handlers.memberAdd(join), refused("characters.conflict"));
  assert.equal(service.roles.content(PROJECT, role.current).content.instructions, "Check the map first");
  service.roles.setMemberState(PROJECT, member_id, "removed");
  await assert.rejects(handlers.memberAdd(join), refused("characters.conflict"));
  assert.deepEqual(service.roles.memberIds(PROJECT), []);
  assert.notEqual((await handlers.memberAdd({ character_id })).role.current.member_id, member_id);
});

test("undoing a project template leaves the person's chosen default available for new tasks", async t => {
  const { service, create, revert } = adoption(t);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  const original = role.current.original;
  service.roles.setDefault(null, { layer: "personal", selection: original });
  await revert("project");
  assert.deepEqual(service.roles.effective(null), { kind: "role", source: "personal", role: original });
});

for (const layer of ["personal", "project"] as const) {
  test(`a later explicit reuse of a ${layer} role prevents its creator's earlier undo`, async t => {
    const { service, handlers, origin, create, revert } = adoption(t);
    const { role } = await create(layer);
    const other = { request_id: "other", origin: { ...origin, part_id: "another-role" } };
    if (role.layer === "project") {
      await handlers.fromTemplate({ ...other, layer: "project", selection: { kind: "reuse", role: { kind: "project", member_id: role.current.member_id } } });
    } else {
      await handlers.fromTemplate({ ...other, layer: "personal", selection: { kind: "reuse", role: role.current } });
    }
    assert.deepEqual(await revert(layer), { outcome: "kept", role: null });
    assert.equal(service.roles.snapshot(PROJECT, role.current).instructions, content.instructions);
  });
}

test("a newly disabled member cannot be reused, but an existing receipt still replays", async t => {
  const { service, handlers, origin, create } = adoption(t);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  const member_id = role.current.member_id;
  const reuse = { request_id: "before", origin, layer: "project", selection: { kind: "reuse", role: { kind: "project", member_id } } } as const;
  const receipt = await handlers.fromTemplate(reuse);
  service.roles.setMemberState(PROJECT, member_id, "disabled");
  assert.deepEqual(await handlers.fromTemplate(reuse), receipt);
  await assert.rejects(handlers.fromTemplate({ ...reuse, request_id: "after" }), { code: "characters.disabled" });
  assert.deepEqual(service.roles.read(PROJECT, [{ by: "request", layer: "project", request_id: "after" }]), [{ kind: "missing" }]);
});

test("restoring a member after removing it makes the earlier template undo stale", async t => {
  const { service, create, revert } = adoption(t);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  const id = role.current.member_id;
  service.roles.setMemberState(PROJECT, id, "removed");
  service.roles.setMemberState(PROJECT, id, "active", true);
  assert.equal((await revert("project")).outcome, "kept");
  assert.equal(service.roles.memberRole(PROJECT, id)?.state, "active");
});

test("the edit grant for a matching original still applies when a template adds it as a member", async t => {
  const { service, create } = adoption(t, id => id === "create");
  service.create(content);
  await assert.rejects(create("project"), refused("actions.forbidden"));
  assert.deepEqual(service.roles.memberIds(PROJECT), []);
});

test("undoing a template checks the original too and leaves both roles intact if permission is missing", async t => {
  let denied: string | undefined;
  const { service, create, revert } = adoption(t, id => id !== denied);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  denied = role.current.original.character_id;
  await assert.rejects(revert("project"), refused("actions.forbidden"));
  assert.deepEqual(service.roles.memberRole(PROJECT, role.current.member_id), role);
  denied = undefined;
  assert.equal((await revert("project")).outcome, "removed");
});

test("project undo keeps an original separately adopted as a personal role", async t => {
  const { service, handlers, create, revert, origin } = adoption(t);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  const original = role.current.original;
  await handlers.fromTemplate({ origin, request_id: "also-mine", layer: "personal", selection: { kind: "reuse", role: original } });
  assert.equal((await revert("project")).outcome, "removed");
  assert.equal(service.roles.snapshot(null, original).instructions, content.instructions);
});

test("a restored original from the library and its member both survive undo after an edit", async t => {
  const { service, create, revert } = adoption(t);
  const original = service.create(content);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  assert.equal(role.current.original.character_id, original.character_id);
  service.setState(original.character_id, "disabled");
  service.setState(original.character_id, "active");
  assert.equal((await revert("project")).outcome, "kept");
  assert.deepEqual(service.roles.memberRole(PROJECT, role.current.member_id), role);
});

test("a template cannot pick up extra rules from an imported original of the same name", async t => {
  const { service, create } = adoption(t);
  const path = "/fixture/AGENTS.md";
  const imported = service.import({ runtime_id: "codex", config_root: "/fixture", captured_at: new Date().toISOString(),
    rules: [{ path, content: "Local instructions", scope: "global" }], skills: [] }, { rule_paths: [path], skill_ids: [] });
  const original = service.update(imported.character.character_id, content);
  const { role } = await create("project");
  assert.equal(role.layer, "project");
  assert.notEqual(role.current.original.character_id, original.character_id);
  assert.equal(service.roles.snapshot(PROJECT, role.current).import_snapshot, undefined);
});

test("ROLE-12: template adoption creates or reuses once per request, replays its receipt and refuses reuse after removal", async t => {
  const service = space(t), origin = { source: { kind: "package", plugin_id: "ee5e4d8b-2074-4fe2-93e3-287d9beb944a" }, part_id: "weekly-writer" } as const;
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close: () => {} }), mayEdit: () => true },
    { projectId: PROJECT });
  const create: CharacterTemplateAdoptionInput = { origin, request_id: "adopt-1", layer: "project", selection: { kind: "create" },
    template: { title: { literal: " 周报写作者 " }, instructions: "总结本周。", host_tools: null, action_tools: [] } };
  const created = await handlers.fromTemplate(create);
  assert.equal(created.outcome, "created");
  assert.equal(created.role.layer, "project");
  const member = created.role as Extract<typeof created.role, { layer: "project" }>;
  assert.deepEqual(service.roles.originOf(member.current.original.character_id), origin);
  assert.equal(service.get(member.current.original.character_id)!.title, "周报写作者");
  // The same request replays the receipt and writes nothing; the same id with other content is refused.
  assert.deepEqual(await handlers.fromTemplate(create), created);
  assert.equal(service.list().length, 1);
  await assert.rejects(handlers.fromTemplate({ ...create, template: { ...create.template, instructions: "别的" } } as CharacterTemplateAdoptionInput), refused("characters.conflict"));
  const reuse: CharacterTemplateAdoptionInput = { origin, request_id: "adopt-2", layer: "project",
    selection: { kind: "reuse", role: { kind: "project", member_id: member.current.member_id } } };
  const reused = await handlers.fromTemplate(reuse);
  assert.equal(reused.outcome, "reused");
  assert.deepEqual(reused.role, member);
  service.roles.setMemberState(PROJECT, member.current.member_id, "removed");
  await assert.rejects(handlers.fromTemplate({ ...reuse, request_id: "adopt-3" }), refused("characters.not_found"));
  // Reads return each receipt with what is current now: the released member is gone, the original stays.
  const [first, missing] = service.roles.read(PROJECT, [{ by: "request", layer: "project", request_id: "adopt-1" }, { by: "request", layer: "project", request_id: "adopt-3" }]);
  assert.equal(first!.kind, "receipt");
  assert.equal((first as { current: unknown }).current, null);
  assert.equal(missing!.kind, "missing");
  handlers.dispose();
});

test("118-4 a scene's role is made from the person's own one that says the same; taking it back leaves that one, and never a copy", async t => {
  const service = space(t), origin = { source: { kind: "saved", setup_id: "setup-1" }, part_id: "editor" } as const;
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close: () => {} }), mayEdit: () => true }, { projectId: PROJECT });
  const adopt = (request_id: string, instructions = "先给一版短的。") => handlers.fromTemplate({ origin, request_id, layer: "project", selection: { kind: "create" }, template: { title: { literal: "编辑" }, instructions, host_tools: null } });
  const revert = (adopt_request_id: string) => handlers.revertTemplate({ adopt_request_id, layer: "project" });
  await handlers.create({ title: "编辑", instructions: "先给一版短的。", host_tools: null } as never);
  const before = service.list();
  assert.equal(before.length, 1);

  const made = await adopt("one"), original = (made.role.current as { original: { character_id: string } }).original.character_id;
  assert.deepEqual([made.outcome, original, service.list().length], ["created", before[0]!.character_id, 1], "no second copy");
  assert.deepEqual(await adopt("one"), made, "the same request says the same, and nothing more than the contract does");
  assert.equal((await revert("one")).outcome, "removed");
  assert.deepEqual(service.list(), before, "nobody else used it, and it is still the person's");
  assert.equal((await revert("one")).outcome, "removed");

  // One that says something else is made anew, and goes with its adoption.
  const other = await adopt("two", "写长一点。");
  assert.notEqual((other.role.current as { original: { character_id: string } }).original.character_id, original);
  assert.equal((await revert("two")).outcome, "removed");
  assert.deepEqual(service.list().filter(one => one.state === "active"), before);
  handlers.dispose();
});

test("the same adoption request in the person layer and personal space replays independently across partition cleanup", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-adoptions-")), opened = openCharacters(home, "actor-a");
  t.after(() => { opened.close(); rmSync(home, { recursive: true, force: true }); });
  const service = opened.service, project = PERSONAL_SPACE_PROJECT_ID;
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close() {} }), mayEdit: () => true }, { projectId: project });
  t.after(() => handlers.dispose());
  const template = { request_id: "shared-request", selection: { kind: "create" }, template: { title: { literal: "Writer" }, instructions: "Write." },
    origin: { source: { kind: "draft", draft_id: "writer", revision: 1 }, part_id: "writer" } } as const;
  const mine = await handlers.fromTemplate({ ...template, layer: "personal" });
  const query = { by: "request", request_id: template.request_id } as const;
  const queries = [{ ...query, layer: "personal" }, { ...query, layer: "project" }] as const;
  const personalReceipt = { kind: "receipt", receipt: mine, current: mine.role };
  assert.deepEqual(service.roles.read(project, queries), [personalReceipt, { kind: "missing" }]);
  const member = await handlers.fromTemplate({ ...template, layer: "project" });
  assert.equal(member.role.layer, "project");
  assert.deepEqual(service.roles.read(project, queries), [personalReceipt, { kind: "receipt", receipt: member, current: member.role }]);
  assert.deepEqual(service.roles.read(null, queries), [personalReceipt, { kind: "missing" }]);
  assert.deepEqual(await handlers.fromTemplate({ ...template, layer: "project" }), member);
  forgetHomeProject(home, CHARACTERS_HOME_TABLES, project);
  assert.deepEqual(service.roles.read(project, queries), [personalReceipt, { kind: "missing" }]);
  assert.deepEqual(await handlers.fromTemplate({ ...template, layer: "personal" }), mine);
});

test("B36F-03 ROLE-12: personal reuse reads the latest edit and still replays the original receipt", async t => {
  const service = space(t), original = service.create(content);
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close: () => {} }), mayEdit: () => true },
    { projectId: PROJECT });
  t.after(() => handlers.dispose());
  const reuse = { layer: "personal", origin: { source: { kind: "package", plugin_id: "ee5e4d8b-2074-4fe2-93e3-287d9beb944a" }, part_id: "weekly-writer" },
    request_id: "first", selection: { kind: "reuse", role: { kind: "personal", character_id: original.character_id } } } as const;
  const receipt = await handlers.fromTemplate(reuse);
  service.update(original.character_id, { ...content, instructions: "新的做事方式" });
  const current = await handlers.fromTemplate({ ...reuse, request_id: "new" });
  assert.deepEqual(current.role, receipt.role);
  assert.equal(service.roles.snapshot(null, reuse.selection.role).instructions, "新的做事方式");
  await assert.rejects(handlers.fromTemplate({ ...reuse, request_id: "stale", selection: { kind: "reuse",
    role: { kind: "personal", character_id: "missing" } } }), refused("characters.not_found"));
  assert.deepEqual(service.roles.read(PROJECT, [{ by: "request", layer: "personal", request_id: "stale" }]), [{ kind: "missing" }]);
  assert.deepEqual(await handlers.fromTemplate(reuse), receipt);
  assert.equal(service.list().length, 1);
});

test("ROLE-13: one roles.list read holds everything the picker and both settings pages show", t => {
  const service = space(t), mine = service.create(content), off = service.create({ ...content, title: "停用的" });
  service.setState(off.character_id, "disabled");
  const member = service.roles.addMember(PROJECT, mine.character_id);
  service.roles.saveMember(PROJECT, member.current.member_id, { capabilities: { host_tools: [] } });
  service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } });
  const catalog = service.roles.catalog(PROJECT, service.list());
  assert.equal(catalog.in_project, true);
  assert.deepEqual(catalog.originals.map(entry => [entry.title, entry.availability, entry.use]).sort(),
    [["停用的", { available: false, reason: "disabled" }, { projects: 0, changed: 0 }], ["核对者", { available: true }, { projects: 1, changed: 1 }]]);
  assert.deepEqual(catalog.members.map(entry => [entry.title, entry.role.sections.capabilities.mode, entry.host_tools, entry.availability]),
    [["核对者", "override", [], { available: true }]]);
  assert.deepEqual(catalog.defaults, { personal: { kind: "personal", character_id: mine.character_id }, project: null });
  assert.equal(catalog.effective.source, "personal");
  // The personal space has its own partition layer, initially without members.
  const personal = service.roles.catalog(PERSONAL_SPACE_PROJECT_ID, service.list());
  assert.deepEqual([personal.in_project, personal.members, personal.defaults.project], [true, [], null]);
});

test("ROLE-15: the kit catalog reads originals Home-wide and this project's members, with no description line of their own", async t => {
  const service = space(t), action = { capability_id: "io.molis.work.goals.list", provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" } as const;
  const mine = service.create({ ...content, action_tools: [action] } as never), other = service.create({ ...content, title: "写作者" });
  const member = service.roles.addMember(PROJECT, mine.character_id);
  service.roles.addMember(PROJECT, other.character_id);
  service.roles.saveMember(PROJECT, member.current.member_id, { work_style: { instructions: "本项目。" } });
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service, close: () => {} }), mayEdit: () => true,
    imports: { runs: async () => [] } as never }, { projectId: PROJECT });
  const report = await handlers.kitReport();
  const byId = new Map(report.entries.map(entry => [entry.entry_id, entry]));
  const original = byId.get(mine.character_id)!, inProject = byId.get(`member:${member.current.member_id}`)!;
  const mineRef = { kind: "personal", character_id: mine.character_id };
  const personalSource = original.source, memberSource = inProject.source;
  assert.ok(personalSource?.kind === "character"); assert.ok(memberSource?.kind === "character");
  assert.deepEqual([original.scope, original.description, personalSource.role], ["home", "", mineRef]);
  assert.deepEqual([inProject.scope, inProject.description, memberSource.role], ["project", "", { kind: "project", member_id: member.current.member_id }]);
  assert.equal(report.entries.length, 4);
  // Usages go by what each role can call: the original, kept once for the Home, and its member here, not the other role.
  const { handle } = bindOriginalUsages("actor-a", () => ({ service, close: () => {} }));
  const originals = async (actor_id = "actor-a") => (await handle({ actor_id, project_id: null, beforeEffect: async () => {} } as never, { action }) as { usages: { usage_id: string }[] }).usages.map(usage => usage.usage_id);
  assert.deepEqual([await originals(), handlers.usages({ action }).usages.map(usage => usage.usage_id)], [[`original:${mine.character_id}`], [`member:${member.current.member_id}`]]);
  await assert.rejects(originals("actor-b"), { code: "actions.owner_mismatch" });
  // A member that overrides what it may use drops the action; the original still lists.
  service.roles.saveMember(PROJECT, member.current.member_id, { capabilities: { host_tools: ["read-file"], action_tools: [] } });
  assert.deepEqual([await originals(), handlers.usages({ action }).usages], [[`original:${mine.character_id}`], []]);
  handlers.dispose();
});

test("ROLE-02 ROLE-13: a member reads the original as it is now, and restoring it keeps a following section following", t => {
  const service = space(t), original = service.create(content), member = service.roles.addMember(PROJECT, original.character_id), id = member.current.member_id;
  const styled = service.roles.saveMember(PROJECT, id, { work_style: { instructions: "本项目先列清单。" } });
  const previous = service.roles.snapshot(PROJECT, styled.current);
  service.update(original.character_id, { ...content, host_tools: ["read-file", "search"] });
  const latest = service.roles.snapshot(PROJECT, styled.current);
  assert.deepEqual(latest.ref, previous.ref);
  assert.deepEqual(previous.host_tools, ["read-file"]);
  assert.deepEqual([latest.instructions, latest.host_tools], ["本项目先列清单。", ["read-file", "search"]]);
  const restored = service.roles.saveMember(PROJECT, id, {}, ["work_style"]);
  assert.deepEqual(restored.sections, { work_style: { mode: "follow" }, capabilities: { mode: "follow" } });
  assert.deepEqual(service.roles.content(PROJECT, restored.current).content.host_tools, ["read-file", "search"]);
});

test("F-modules-server-03 saveMember rejects duplicate or unknown host_tools on override", t => {
  const service = space(t), original = service.create(content), member = service.roles.addMember(PROJECT, original.character_id);
  const id = member.current.member_id;
  assert.throws(
    () => service.roles.saveMember(PROJECT, id, { capabilities: { host_tools: ["read-file", "read-file"] } }),
    refused("characters.invalid"),
  );
  assert.throws(
    () => service.roles.saveMember(PROJECT, id, { capabilities: { host_tools: ["BAD TOOL!" as never] } }),
    refused("characters.invalid"),
  );
});
