import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { openCharacters, createCharactersReplicationBinding } from "./fixtures/characters-store.js";

// TSA-03. Personal drafts have no project or artifact dependencies.
function personalScope(spaceId: string) {
  return {
    spaceId, authorize() {}, canUploadProject: () => false, hasArtifact: () => false,
    project(): never { throw new Error("Personal draft requested a project"); },
  };
}

test("personal Character draft transfers with its stable identity, without publishing an Artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "character-sync-"));
  try {
    const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
    const homes = [join(root, "a"), join(root, "b")];
    homes.forEach(home => ensureStorageSpace(home, space));
    const owner = openCharacters(homes[0]!, LOCAL_PERSON_ACTOR_ID);
    const initial = owner.service.create({ title: "初稿", instructions: "", host_tools: null });
    const saved = owner.service.update(initial.character_id, {
      title: "跨设备角色", instructions: "先核对事实", host_tools: null,
    });
    owner.close();
    const a = createCharactersReplicationBinding(homes[0]!, "alice"), b = createCharactersReplicationBinding(homes[1]!, "alice");
    try {
      const context = personalScope(space.spaceId);
      const outgoing = a.replica(context).next();
      assert.ok(outgoing);
      b.replica(context).receive({ ...outgoing, revision: 1 });
      const received = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try {
        const draft = received.service.get(saved.character_id);
        assert.equal(draft?.title, "跨设备角色");
        assert.deepEqual(draft, saved);
      } finally { received.close(); }
      assert.equal(b.replica(context).next(), null);
      const local = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(local.service.update(saved.character_id, { ...saved, instructions: "本机修改" }).instructions, "本机修改"); }
      finally { local.close(); }
      assert.ok(b.replica(context).next(), "a subsequent local edit is available for sync");
    } finally { a.close(); b.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a named draft with empty instructions transfers after rejecting a foreign owner", () => {
  const root = mkdtempSync(join(tmpdir(), "character-sync-"));
  try {
    const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
    const homes = [join(root, "a"), join(root, "b")];
    homes.forEach(home => ensureStorageSpace(home, space));
    const owner = openCharacters(homes[0]!, LOCAL_PERSON_ACTOR_ID);
    const draft = owner.service.create({ title: "初稿", instructions: "", host_tools: null });
    owner.close();
    const a = createCharactersReplicationBinding(homes[0]!, "alice"), b = createCharactersReplicationBinding(homes[1]!, "alice");
    try {
      const context = personalScope(space.spaceId);
      const outgoing = a.replica(context).next();
      assert.ok(outgoing);
      const foreign = structuredClone(outgoing.value) as { record: { owner_actor_id: string } };
      foreign.record.owner_actor_id = "bob";
      b.replica(context).receive({ ...outgoing, value: foreign, revision: 1 });
      assert.equal(b.replica(context).conflicts().length, 1);
      assert.throws(() => b.replica(context).resolve(outgoing.key, "remote"), { code: "characters.sync_invalid" });
      const absent = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(absent.service.get(draft.character_id), null); }
      finally { absent.close(); }
      const malformed = structuredClone(outgoing.value) as { record: { state: unknown } };
      malformed.record.state = ["active"];
      b.replica(context).receive({ ...outgoing, value: malformed, revision: 2 });
      assert.throws(() => b.replica(context).resolve(outgoing.key, "remote"), { code: "characters.sync_invalid" });
      b.replica(context).receive({ ...outgoing, revision: 3 });
      b.replica(context).resolve(outgoing.key, "remote");
      const received = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(received.service.get(draft.character_id)?.instructions, ""); }
      finally { received.close(); }
    } finally { a.close(); b.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
