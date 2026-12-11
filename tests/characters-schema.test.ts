import { homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCharacters } from "@molis-ai/molis-work-module-characters";

test("W1-18-CHARACTER-SCHEMA-01 SLIM-05 an empty Character store initializes in home/home.db and current drafts reopen", () => {
  const home = mkdtempSync(join(tmpdir(), "character-baseline-"));
  try {
    const first = openCharacters(home, "owner");
    const draft = first.service.create({ title: "核对者", instructions: "", host_tools: null });
    first.close();
    const reopened = openCharacters(home, "owner");
    try { assert.deepEqual(reopened.service.get(draft.character_id), draft); }
    finally { reopened.close(); }
    const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    try { assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'character_records'").get()); }
    finally { db.close(); }
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("W1-18-CHARACTER-SCHEMA-01 C-11 a foreign-space home.db refuses openCharacters without altering bytes", () => {
  const home = mkdtempSync(join(tmpdir(), "character-refused-")), filename = homeSqlitePath(home, "home");
  try {
    openCharacters(home, "owner").close();
    releaseHeldHomeSqlite(home);
    const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
    const db = new DatabaseSync(filename);
    try {
      db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } finally { db.close(); }
    const bytes = readFileSync(filename);
    assert.throws(() => openCharacters(home, "owner"), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
    assert.deepEqual(readFileSync(filename), bytes);
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});

test("a role's instructions are kept once, by the prompt package, and saved with the record or not at all", () => {
  const home = mkdtempSync(join(tmpdir(), "character-text-"));
  try {
    const opened = openCharacters(home, "owner"), { service } = opened;
    const draft = service.create({ title: "核对者", instructions: "先核对证据。\n\n  缩进也是原样。", host_tools: null });
    const member = service.transaction(() => service.roles.addMember("p1", draft.character_id)), memberId = member.current.member_id;
    service.saveMember("p1", { member_id: memberId, work_style: { instructions: "本项目只看合同。" } });
    const read = <Row>(sql: string): Row[] => { const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true }); try { return db.prepare(sql).all() as Row[]; } finally { db.close(); } };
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
  } finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
});
