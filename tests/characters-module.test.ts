import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { bindCharactersActions, CHARACTERS_ACTIONS, charactersActions, createCharactersActionHandlers, type CharactersActionPorts, type CharactersImportPorts } from "@molis-ai/molis-work-module-characters";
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

const HANDLER_PROJECT = "project-a", HANDLER_OWNER = "actor-a";
const handlerPatch = { title: "核对者", instructions: "先核对证据，再给结论。", host_tools: ["read-file"] };
const unusedImportPort = () => { throw new Error("not used by this test"); };
/** The local Agent imports are not the subject here; a run only asks what the Character would start with. */
const handlerImports: CharactersImportPorts = { previewFile: unusedImportPort, discover: () => [], source: unusedImportPort, launch: unusedImportPort, runs: async () => [],
  execution: async content => ({ executable: null, workspaces: [], notice: content.character_id }) };

function handlerFixture(t: { after(callback: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), "molis-characters-handlers-")), opened: ReturnType<typeof openCharacters>[] = [];
  t.after(() => { for (const handle of opened.reverse()) handle.close(); rmSync(directory, { recursive: true, force: true }); });
  const handlersFor = (actorId: string) => {
    const handle = openCharacters(directory, actorId); opened.push(handle);
    const ports: CharactersActionPorts = { actorId, open: () => ({ service: handle.service, close() {} }), mayEdit: () => true, imports: handlerImports };
    return { drafts: handle.service, handlers: createCharactersActionHandlers(ports, { projectId: HANDLER_PROJECT }) };
  };
  return { handlersFor };
}

test("RAC-63 every Characters action has exactly one handler in the Module, and the Module binds each one once for the Host's provider", t => {
  const person = handlerFixture(t).handlersFor("actor-a");
  // `dispose` closes the store the handlers opened for one call; it is the binding's lifecycle, not an action.
  assert.deepEqual(Object.keys(person.handlers).filter(name => name !== "dispose").sort(), Object.keys(charactersActions).sort());
  // CHR-1: no plugin package holds the definitions any more; the binding the Host registers covers every action, none twice.
  const bound = bindCharactersActions("actor-a", () => person.handlers).map(binding => binding.capability_id).sort();
  assert.deepEqual(bound, CHARACTERS_ACTIONS.map(definition => definition.capability_id).sort());
});

test("RAC-64 the handlers serve one person: another person's role cannot be read, changed or run", async t => {
  const space = handlerFixture(t), owner = space.handlersFor("actor-a"), other = space.handlersFor("actor-b");
  const draft = owner.drafts.create(handlerPatch);
  const who = (actor_id: string) => ({ actor_id, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as const);
  assert.deepEqual(owner.handlers.subject({ subject_id: draft.character_id }, who("actor-a")).subject, { kind: "character", id: draft.character_id });
  assert.throws(() => other.handlers.subject({ subject_id: draft.character_id }, who("actor-b")), code("characters.not_found"));
  await assert.rejects(async () => other.handlers.update({ id: draft.character_id, title: "改名", instructions: "改写", host_tools: null }), code("characters.not_found"));
  assert.deepEqual(other.handlers.rolesList().originals, []);
  assert.deepEqual(owner.handlers.rolesList().originals.map(row => row.ref.character_id), [draft.character_id]);
  assert.throws(() => other.handlers.execution({ character_id: draft.character_id }), code("characters.not_found"));
  assert.deepEqual(owner.drafts.get(draft.character_id), draft);
});

test("RAC-65 RAC-66 only active roles belonging to the caller can run", async t => {
  const owner = handlerFixture(t).handlersFor(HANDLER_OWNER), role = owner.drafts.create(handlerPatch);
  const input = { character_id: role.character_id };
  assert.equal((await owner.handlers.execution(input)).notice, role.character_id);
  owner.drafts.setState(role.character_id, "disabled");
  assert.throws(() => owner.handlers.execution(input), code("characters.disabled"));
  owner.drafts.setState(role.character_id, "active");
  assert.equal((await owner.handlers.execution(input)).notice, role.character_id);
  owner.drafts.setState(role.character_id, "tombstoned");
  assert.throws(() => owner.handlers.execution(input), code("characters.deleted"));
  assert.throws(() => owner.handlers.execution({ character_id: "foreign" }), code("characters.not_found"));
});

test("RAC-67 saving the same role again keeps its identity and subsequent reads use the new content", async t => {
  const owner = handlerFixture(t).handlersFor(HANDLER_OWNER), role = owner.drafts.create(handlerPatch);
  const ref = { kind: "personal" as const, character_id: role.character_id };
  const before = owner.handlers.content({ role: ref });
  for (const instructions of [handlerPatch.instructions, "新的做法"]) {
    const saved = await owner.handlers.update({ ...handlerPatch, id: role.character_id, instructions });
    assert.equal(saved.character.character_id, ref.character_id);
    assert.equal(owner.handlers.content({ role: ref }).instructions, instructions);
    assert.deepEqual(owner.handlers.rolesList().originals.map(entry => entry.ref), [ref]);
  }
  assert.equal(before.instructions, handlerPatch.instructions);
});

test("W1-18-CHARACTER-SCHEMA-01 SLIM-05 an empty Character store initializes in home/home.db and current drafts reopen", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "character-baseline-"));
  try {
    const first = openCharacters(homeDir, "owner");
    const draft = first.service.create({ title: "核对者", instructions: "", host_tools: null });
    first.close();
    const reopened = openCharacters(homeDir, "owner");
    try { assert.deepEqual(reopened.service.get(draft.character_id), draft); }
    finally { reopened.close(); }
    const db = new DatabaseSync(homeSqlitePath(homeDir, "home"), { readOnly: true });
    try { assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'character_records'").get()); }
    finally { db.close(); }
  } finally { releaseHeldHomeSqlite(homeDir); rmSync(homeDir, { recursive: true, force: true }); }
});

test("W1-18-CHARACTER-SCHEMA-01 C-11 a foreign-space home.db refuses openCharacters without altering bytes", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "character-refused-")), filename = homeSqlitePath(homeDir, "home");
  try {
    openCharacters(homeDir, "owner").close();
    releaseHeldHomeSqlite(homeDir);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    const db = new DatabaseSync(filename);
    try {
      db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } finally { db.close(); }
    const bytes = readFileSync(filename);
    assert.throws(() => openCharacters(homeDir, "owner"), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
    assert.deepEqual(readFileSync(filename), bytes);
  } finally { releaseHeldHomeSqlite(homeDir); rmSync(homeDir, { recursive: true, force: true }); }
});

test("a role's instructions are kept once, by the prompt package, and saved with the record or not at all", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "character-text-"));
  try {
    const opened = openCharacters(homeDir, "owner"), { service } = opened;
    const draft = service.create({ title: "核对者", instructions: "先核对证据。\n\n  缩进也是原样。", host_tools: null });
    const member = service.transaction(() => service.roles.addMember("p1", draft.character_id)), memberId = member.current.member_id;
    service.saveMember("p1", { member_id: memberId, work_style: { instructions: "本项目只看合同。" } });
    const read = <Row>(sql: string): Row[] => { const db = new DatabaseSync(homeSqlitePath(homeDir, "home"), { readOnly: true }); try { return db.prepare(sql).all() as Row[]; } finally { db.close(); } };
    const stored = () => read<{ text: string }>("SELECT record AS text FROM character_records UNION ALL SELECT sections FROM character_members").map(row => row.text).join("\n");
    const texts = () => read<{ prompt_id: string; body: string }>("SELECT prompt_id, body FROM prompt_own_texts WHERE owner_id = 'system:characters' ORDER BY prompt_id");
    assert.doesNotMatch(stored(), /核对证据|只看合同/, "no copy in the role's own rows");
    const both = [{ prompt_id: `character.${draft.character_id}`, body: draft.instructions }, { prompt_id: `member.${memberId}`, body: "本项目只看合同。" }];
    assert.deepEqual(texts().map(row => ({ ...row })), both);

    // The record and its text are one save: when the rest of it fails, the old text is still there.
    assert.throws(() => service.transaction(() => {
      service.update(draft.character_id, { title: "改过", instructions: "改过的正文", host_tools: null });
      throw new Error("stopped");
    }), /stopped/);
    assert.deepEqual(texts().map(row => ({ ...row })), both);
    assert.equal(service.get(draft.character_id)!.instructions, draft.instructions);

    // The member keeps its own text and is told that the original has moved on; following it again leaves no text behind.
    const sections = () => service.roles.memberRole("p1", memberId)!.sections.work_style;
    assert.deepEqual(sections(), { mode: "override", original_changed: false });
    service.update(draft.character_id, { title: "核对者", instructions: "", host_tools: null });
    assert.deepEqual(sections(), { mode: "override", original_changed: true });
    assert.equal(service.roles.content("p1", member.current).content.instructions, "本项目只看合同。");
    service.saveMember("p1", { member_id: memberId, follow: ["work_style"] });
    assert.deepEqual(texts().map(row => ({ ...row })), [{ prompt_id: `character.${draft.character_id}`, body: "" }]);
    assert.equal(service.roles.content("p1", member.current).content.instructions, "");
    opened.close();
  } finally { releaseHeldHomeSqlite(homeDir); rmSync(homeDir, { recursive: true, force: true }); }
});
