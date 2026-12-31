import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CharacterChange } from "@molis-ai/molis-work-contracts/modules/characters";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { CHARACTERS_ACTIONS, charactersActions as c, originalUsagesAction } from "@molis-ai/molis-work-module-characters";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";

// RAC-63: the Module's handlers, bound by the Host's provider (CHR-1), are what the project's directory redeems; RAC-64: other people are refused.
// RAC-70: no plugin answers for Characters: the Host registers the provider system.characters with every Characters action.
test("Character management is redeemed by the project Runtime and bound to the person who owns the drafts", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "characters-actions-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "角色动作", actor_id: "web-user" });
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write"] };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => owner);
  try {
    const directory = (await client.discover(owner)).filter(row => row.provider.provider_id === "system.characters");
    // The person's directory lists every Characters action offered to the person, and what their own roles use, which the Home answers; the role list and the resolution answer plugins
    // too (role-service-design §5), `characters.execution` the person only.
    assert.deepEqual(directory.map(row => row.capability_id).sort(), [...CHARACTERS_ACTIONS, originalUsagesAction].filter(row => row.action.audiences.includes("user")).map(row => row.capability_id).sort());
    assert.ok(directory.some(row => row.capability_id === c.rolesList.capability_id), "the person reads the roles, as the Assistant's picker does");
    assert.ok(c.rolesList.action.audiences.includes("plugin") && c.resolve.action.audiences.includes("plugin"));
    assert.ok(!c.execution.action.audiences.includes("plugin"), "the launch details stay the person's");
    assert.ok(directory.every(row => row.availability.available));

    const { character } = await bound.invoke(c.create, { title: "核对员", instructions: "先验证再下结论。", host_tools: ["read-file"] });
    const edited = await bound.invoke(c.update, { id: character.character_id, title: "核对员", instructions: "先验证，再下结论。", host_tools: ["read-file"] });
    assert.equal(edited.character.character_id, character.character_id);
    const listed = await bound.invoke(c.rolesList, {});
    assert.equal(listed.originals.length, 1);
    assert.deepEqual(listed.originals[0]!.availability, { available: true });
    const role = listed.originals[0]!.ref;
    assert.deepEqual(role, { kind: "personal", character_id: character.character_id });
    assert.equal((await bound.invoke(c.content, { role })).instructions, "先验证，再下结论。");

    // A2-ROLE. Joining a project edits the original's membership; its asset grant decides even for the local owner ID.
    const assistant = bindActionClient(client, () => ({ ...owner, audience: "agent", principal: { kind: "assistant" } }));
    await assert.rejects(assistant.invoke(c.memberAdd, { character_id: character.character_id }), { code: "actions.forbidden" });
    assert.deepEqual((await bound.invoke(c.rolesList, {})).members, []);
    const joined = await bound.invoke(c.memberAdd, { character_id: character.character_id });
    assert.equal((await bound.invoke(c.rolesList, {})).members.length, 1);
    const press = bindActionClient(client, () => ({ ...owner, user_action: { source: "web", conversation_ref: "roles", message_ref: "remove" } }));
    const removal = { member_id: joined.role.current.member_id, state: "removed" as const };
    // Each change is put back by the undo it gives, and refused once the role was changed again.
    const undo = async (change: { undo?: CharacterChange }) => bound.invoke(c.restore, { change: change.undo! });
    const now = async () => (await bound.invoke(c.rolesList, {}));
    const removed = await press.invoke(c.memberState, removal);
    assert.deepEqual([removed.role, removed.title], [null, "核对员"], "「最近删除」 lists it by its name");
    await undo(removed);
    assert.equal((await now()).members.length, 1);
    const own = await bound.invoke(c.memberSave, { member_id: removal.member_id, work_style: { instructions: "本项目的写法" } });
    const followed = await bound.invoke(c.memberSection, { member_id: removal.member_id, section: "work_style", to: "follow" });
    await assert.rejects(undo(own), { code: "characters.conflict" });
    await undo(followed);
    assert.equal((await bound.invoke(c.content, { role: { kind: "project", member_id: removal.member_id } })).instructions, "本项目的写法");
    const chosen = await bound.invoke(c.defaults, { layer: "personal", selection: role });
    await undo(chosen);
    assert.equal((await now()).defaults.personal, null);
    const later = await bound.invoke(c.update, { id: character.character_id, title: "核对员二", instructions: "改过", host_tools: null });
    await undo(later);
    assert.deepEqual([(await now()).originals[0]!.title, (await bound.invoke(c.content, { role })).instructions], ["核对员", edited.character.instructions]);
    await assert.rejects(undo(later), { code: "characters.conflict" });
    const fresh = await bound.invoke(c.create, { title: "临时", instructions: "", host_tools: null });
    await undo(fresh);
    assert.equal((await now()).originals.length, 1);
    // A direct caller without a protected action can edit, but cannot redeem a destructive state change.
    await assert.rejects(bound.invoke(c.delete, { id: character.character_id }), { code: "actions.forbidden" });
    assert.equal((await bound.invoke(c.content, { role })).instructions, edited.character.instructions);
    assert.equal((await press.invoke(c.delete, { id: character.character_id })).character.state, "tombstoned");

    // Another identity sees the directory rows but cannot use them: the drafts and publications are this person's.
    const agent: ActionCallContext = { ...owner, actor_id: "agent:runtime", audience: "agent" };
    const foreign = (await client.discover(agent)).filter(row => row.provider.provider_id === "system.characters");
    assert.ok(foreign.length > 0 && foreign.every(row => !row.availability.available));
    assert.ok(!foreign.some(row => ["characters.launch", "characters.imports.discover", "characters.imports.import"].includes(row.capability_id)),
      "local Agent imports and launches never reach an Agent or MCP client");
    await assert.rejects(client.invoke(agent, c.create, {}), (error: { code?: string }) => ["actions.owner_mismatch", "actions.forbidden"].includes(error.code ?? ""));
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
