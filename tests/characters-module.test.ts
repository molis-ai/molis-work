import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { charactersActions, createCharactersActionHandlers } from "@molis-ai/molis-work-module-characters";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { parseCharacterContent, parseCharacterTools } from "@molis-ai/molis-work-contracts/modules/characters";

const patch = { title: "核对者", instructions: "先核对证据，再给结论。\n保留未验证项。", host_tools: ["read-file", "search"] };
/** A role created with a name and nothing written yet: it can be edited after creation (role-service-design §3). */
const blank = { title: "未定", instructions: "", host_tools: null };
function home(t: { after(callback: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), "molis-characters-"));
  const handles: ReturnType<typeof openCharacters>[] = [];
  t.after(() => { for (const handle of handles.reverse()) handle.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, open(actor = "actor-a") { const handle = openCharacters(directory, actor); handles.push(handle); return handle.service; } };
}
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

test("personal Characters survive reopening, isolate actors and do not expose mutable stored objects", t => {
  const fixture = home(t), first = fixture.open(), other = fixture.open("actor-b");
  const created = first.create(blank);
  assert.equal(Object.hasOwn(created, "revision"), false);
  assert.equal(created.host_tools, null);
  const edited = first.update(created.character_id, patch);
  const reopened = fixture.open();
  assert.deepEqual(reopened.get(created.character_id), edited);
  edited.host_tools!.push("run-command");
  assert.deepEqual(reopened.get(created.character_id)?.host_tools, patch.host_tools);
  assert.deepEqual(other.list(), []);
  assert.equal(other.get(created.character_id), null);
  const unchanged = reopened.get(created.character_id);
  assert.throws(() => other.update(created.character_id, patch), (error: unknown) => {
    // CHAR-01: another actor still cannot see or modify this draft.
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "characters.not_found");
    assert.equal(error.text_key, "workbench.characters.error.not-found");
    assert.equal(error.kind, "not_found");
    assert.equal(actionHttpStatus(error), 404);
    return true;
  });
  assert.deepEqual(first.get(created.character_id), unchanged);
});

test("SLIM-08: saving a Character changes the next read through the same member and personal references", t => {
  const store = home(t).open(), original = store.create(blank);
  const accepts = compileActionSchema(charactersActions.create.action.input_schema);
  assert.deepEqual([accepts(blank), accepts({ ...blank, title: " " })], [true, false], "a role needs a name");
  assert.throws(() => store.create({ ...blank, title: " " }), code("characters.invalid"), "direct create rejects blank titles");
  assert.throws(() => store.update(original.character_id, { ...patch, title: "   " }), code("characters.invalid"), "direct update rejects blank titles");
  const member = store.roles.addMember("project-a", original.character_id);
  const personal = { kind: "personal", character_id: original.character_id } as const;
  const admitted = store.roles.snapshot("project-a", member.current);
  store.update(original.character_id, patch);
  assert.equal(store.roles.snapshot(null, personal).instructions, patch.instructions);
  assert.deepEqual(store.roles.snapshot("project-a", member.current).host_tools, patch.host_tools);
  assert.equal(admitted.instructions, "");
  assert.deepEqual(store.roles.personalRole(original.character_id)?.current, personal);
  assert.deepEqual(member.current, { kind: "project", member_id: member.current.member_id, original: personal });
  store.setState(original.character_id, "disabled");
  assert.throws(() => store.requireActive(original.character_id), code("characters.disabled"));
  store.setState(original.character_id, "tombstoned");
  assert.equal(store.get(original.character_id)?.state, "tombstoned");
  assert.throws(() => store.setState(original.character_id, "active"), code("characters.deleted"));
  assert.throws(() => store.update(original.character_id, patch), code("characters.deleted"));
  assert.throws(() => store.roles.snapshot("project-a", member.current), code("characters.not_found"));
  assert.notEqual(store.create(blank).character_id, original.character_id);
  assert.equal(admitted.instructions, "");
});

test("Character payload validation distinguishes inherited tools from no tools and strips non-contract authority", () => {
  const input = { character_id: "character-a", ...patch, approved: true, workspace: "/private" };
  const parsed = parseCharacterContent(input);
  assert.equal("approved" in parsed, false);
  assert.equal("workspace" in parsed, false);
  parsed.host_tools!.push("run-command");
  assert.deepEqual(input.host_tools, patch.host_tools);
  assert.equal(parseCharacterTools(null), null);
  assert.deepEqual(parseCharacterTools([]), []);
  for (const tools of [undefined, "inherit", ["read-file", "read-file"], ["mcp:*"], [42]]) assert.throws(() => parseCharacterTools(tools), { message: /invalid or duplicate .*tool/i });
  for (const [value, message] of [[null, /character object/], [{}, /content or source/], [{ ...input, instructions: 2 }, /content or source/]] as const) assert.throws(() => parseCharacterContent(value), { message });
});


test("SLIM-08 C-09: losing the edit grant before commit rolls back the saved Character", async t => {
  const store = home(t).open(), original = store.create(patch);
  let permitted = true;
  const scoped = Object.create(store) as typeof store;
  scoped.update = (id, next) => {
    const saved = store.update(id, next);
    permitted = false;
    return saved;
  };
  const handlers = createCharactersActionHandlers({ actorId: "actor-a", open: () => ({ service: scoped, close() {} }), mayEdit: id => permitted && id === original.character_id }, { projectId: "project-a" });
  await assert.rejects(handlers.update({ ...patch, title: "已失去权限", id: original.character_id }), code("actions.forbidden"));
  assert.deepEqual(store.get(original.character_id), original);
  assert.throws(() => handlers.discover({}), code("actions.unavailable"), "missing import ports throw typed actions.unavailable");
  await assert.rejects(() => handlers.actions(), code("actions.unavailable"), "missing agent catalog throws typed actions.unavailable");
  handlers.dispose();
});
