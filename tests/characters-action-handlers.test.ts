import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { bindCharactersActions, CHARACTERS_ACTIONS, charactersActions, createCharactersActionHandlers, type CharactersActionPorts, type CharactersImportPorts } from "@molis-ai/molis-work-module-characters";

const PROJECT = "project-a", OWNER = "actor-a";
const patch = { title: "核对者", instructions: "先核对证据，再给结论。", host_tools: ["read-file"] };
const unused = () => { throw new Error("not used by this test"); };
/** The local Agent imports are not the subject here; a run only asks what the Character would start with. */
const imports: CharactersImportPorts = { previewFile: unused, discover: () => [], source: unused, launch: unused, runs: async () => [],
  execution: async content => ({ executable: null, workspaces: [], notice: content.character_id }) };
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

function fixture(t: { after(callback: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), "molis-characters-handlers-")), opened: ReturnType<typeof openCharacters>[] = [];
  t.after(() => { for (const handle of opened.reverse()) handle.close(); rmSync(directory, { recursive: true, force: true }); });
  const handlersFor = (actorId: string) => {
    const handle = openCharacters(directory, actorId); opened.push(handle);
    const ports: CharactersActionPorts = { actorId, open: () => ({ service: handle.service, close() {} }), mayEdit: () => true, imports };
    return { drafts: handle.service, handlers: createCharactersActionHandlers(ports, { projectId: PROJECT }) };
  };
  return { handlersFor };
}

test("reading a public role checks visibility and instructions on the same plugin response", t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-role-response-"));
  let reads = 0;
  const handle = openCharacters(directory, OWNER, { project_id: PROJECT, list: () => [],
    read: () => ++reads === 1
      ? { title: "Reviewer", instructions: "Public edition", internal: false }
      : { title: "Reviewer", instructions: "Private edition", internal: true } });
  t.after(() => { handle.close(); rmSync(directory, { recursive: true, force: true }); });
  const ref = { kind: "plugin", plugin_id: "review", role_id: "editor" } as const;
  assert.equal(handle.service.roles.readablePluginContent(PROJECT, ref).instructions, "Public edition");
  assert.throws(() => handle.service.roles.readablePluginContent(PROJECT, ref), code("characters.invalid"));
});

test("a plugin role changed during authorization is not copied from the earlier read", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-role-recheck-"));
  let instructions = "First draft";
  const handle = openCharacters(directory, OWNER, { project_id: PROJECT, list: () => [],
    read: () => ({ title: "Reviewer", instructions, internal: false }) });
  const handlers = createCharactersActionHandlers({ actorId: OWNER, open: () => handle, mayEdit: () => true },
    { projectId: PROJECT }, async () => { instructions = "Changed"; });
  t.after(() => { handlers.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const input = { plugin_id: "ee5e4d8b-2074-4fe2-93e3-287d9beb944a", role_id: "editor", request_id: "copy" };
  await assert.rejects(handlers.adoptPluginTemplate(input), code("characters.conflict"));
  assert.deepEqual(handle.service.list(), []);
  const made = await handlers.adoptPluginTemplate(input);
  assert.equal(handle.service.roles.snapshot(PROJECT, made.role.current).instructions, instructions);
});

test("RAC-63 every Characters action has exactly one handler in the Module, and the Module binds each one once for the Host's provider", t => {
  const person = fixture(t).handlersFor("actor-a");
  // `dispose` closes the store the handlers opened for one call; it is the binding's lifecycle, not an action.
  assert.deepEqual(Object.keys(person.handlers).filter(name => name !== "dispose").sort(), Object.keys(charactersActions).sort());
  // CHR-1: no plugin package holds the definitions any more; the binding the Host registers covers every action, none twice.
  const bound = bindCharactersActions("actor-a", () => person.handlers).map(binding => binding.capability_id).sort();
  assert.deepEqual(bound, CHARACTERS_ACTIONS.map(definition => definition.capability_id).sort());
});

test("RAC-64 the handlers serve one person: another person's role cannot be read, changed or run", async t => {
  const space = fixture(t), owner = space.handlersFor("actor-a"), other = space.handlersFor("actor-b");
  const draft = owner.drafts.create(patch);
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
  const owner = fixture(t).handlersFor(OWNER), role = owner.drafts.create(patch);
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
  const owner = fixture(t).handlersFor(OWNER), role = owner.drafts.create(patch);
  const ref = { kind: "personal" as const, character_id: role.character_id };
  const before = owner.handlers.content({ role: ref });
  for (const instructions of [patch.instructions, "新的做法"]) {
    const saved = await owner.handlers.update({ ...patch, id: role.character_id, instructions });
    assert.equal(saved.character.character_id, ref.character_id);
    assert.equal(owner.handlers.content({ role: ref }).instructions, instructions);
    assert.deepEqual(owner.handlers.rolesList().originals.map(entry => entry.ref), [ref]);
  }
  assert.equal(before.instructions, patch.instructions);
});
