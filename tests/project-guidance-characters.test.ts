import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import type { ProjectGuidanceKind } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { createProjectGuidance, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

// A project's guidance is the long-lived rules the user confirmed for it. The platform keeps each entry whole, however long, and sets
// no total for a project (113 SUP-01: what reaches a model is the model's budget to fit, not a cap on what the person keeps). A
// character may take two UTF-16 units (an emoji does). This file drives the platform's guidance store over a project library.

const PROJECT = "board-guidance-characters";
const PAIR = "\u{1F600}"; // one character, two UTF-16 units (U+D83D U+DE00)

type Kind = ProjectGuidanceKind;
type Data = ReturnType<typeof fixture>;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-project-guidance-characters-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  writeProjectRoot(store.db, PROJECT, "2026-11-18T00:00:00.000Z");
  const guidance = createProjectGuidance({ db: store.db, journal: new LocalSqliteJournal(store.db),
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex") });
  return { directory, store, guidance };
}

function close(data: Data) {
  data.store.close();
  rmSync(data.directory, { recursive: true, force: true });
}

/** Runs `body` on a fresh project library with its project root, and closes the library after. */
function withProject(body: (data: Data) => void) {
  const data = fixture();
  try {
    body(data);
  } finally {
    close(data);
  }
}

let writes = 0;
/** What every guidance write carries besides its own fields; each call gets a key of its own. */
const writeNotes = () => ({
  reason: "项目长期规则",
  confirmation_summary: "用户确认了这条原文",
  idempotency_key: `write-${++writes}`,
});

function add(data: Data, content: string, kind: Kind = "context") {
  return data.guidance.add(PROJECT, "user-1", { ...writeNotes(), kind, content });
}

function edit(data: Data, guidanceId: string, content: string, kind: Kind = "context") {
  return data.guidance.update(PROJECT, "user-1", { ...writeNotes(), guidance_id: guidanceId, action: "edit", kind, content });
}

function change(data: Data, guidanceId: string, action: "deactivate" | "restore") {
  return data.guidance.update(PROJECT, "user-1", { ...writeNotes(), guidance_id: guidanceId, action });
}

const view = (data: Data) => data.guidance.read(PROJECT);
const contents = (data: Data) => view(data).entries.map((entry) => entry.content);

function refusedWith(code: string, textKey: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ActionError, "an ActionError");
    assert.equal(error.code, code);
    assert.equal(error.text_key, textKey);
    return true;
  };
}

for (const { name, text } of [
  { name: "4000 two-unit characters (8000 units)", text: PAIR.repeat(4000) },
  { name: "3999 plain characters and one two-unit character (4001 units)", text: `${"a".repeat(3999)}${PAIR}` },
  { name: "2500 two-unit characters (5000 units)", text: PAIR.repeat(2500) },
  { name: "4000 plain characters (4000 units)", text: "a".repeat(4000) },
  { name: "4001 plain characters, past the old limit", text: "a".repeat(4001) },
  { name: "200000 units", text: "a".repeat(200_000) },
]) {
  test(`RAC-2110 adding an entry of ${name} is accepted and kept whole`, () => {
    withProject((data) => {
      const added = add(data, text);
      assert.equal(added.created, true);
      assert.equal(added.entry.content, text);
      assert.deepEqual(contents(data), [text]);
      assert.ok(projectGuidancePrompt(view(data).entries).includes(text), "the prompt prefix carries it whole");
    });
  });

  test(`RAC-2110 editing an entry to ${name} is accepted and kept whole`, () => {
    withProject((data) => {
      const first = add(data, "原来的说明");
      const edited = edit(data, first.entry.guidance_id, text);
      assert.equal(edited.entry.revision, 2);
      assert.equal(edited.entry.content, text);
      assert.equal(edited.revision.content, text);
      assert.deepEqual(contents(data), [text]);
    });
  });
}

test("113 SUP-01 eight entries of 4000 characters and one more are all kept: a project's guidance has no total", () => {
  withProject((data) => {
    for (let index = 0; index < 8; index += 1) add(data, `${index}${PAIR.repeat(3999)}`);
    add(data, "第九条");
    assert.equal(view(data).entries.length, 9);
    assert.ok(projectGuidancePrompt(view(data).entries).includes("第九条"));
  });
});

test("113 asset ⑤ a confirmed entry needs no reason or summary, and is kept with them empty", () => {
  withProject((data) => {
    const added = data.guidance.add(PROJECT, "user-1", { kind: "constraint", content: "只在本机保存", idempotency_key: "no-reason" });
    assert.deepEqual([added.created, added.entry.reason, added.entry.confirmation_summary], [true, "", ""]);
    const edited = data.guidance.update(PROJECT, "user-1", { guidance_id: added.entry.guidance_id, action: "edit", kind: "constraint", content: "只在本机保存数据", idempotency_key: "no-reason-edit" });
    assert.equal(edited.revision.reason, "");
  });
});

test("RAC-2114 an ordinary entry is accepted, recorded as the first revision and read back whole", () => {
  withProject((data) => {
    const added = add(data, "所有导出必须由用户发起。", "constraint");
    assert.equal(added.created, true);
    assert.equal(added.entry.kind, "constraint");
    assert.equal(added.entry.content, "所有导出必须由用户发起。");
    assert.equal(added.entry.revision, 1);
    assert.equal(added.entry.active, true);
    assert.equal(view(data).revisions.length, 1);
  });
});

test("决定 91: only the invisible edges are trimmed; line breaks and a long text are kept as written", () => {
  withProject((data) => {
    const padded = add(data, `  \n${"a".repeat(4000)}\r\n  `);
    assert.equal(padded.entry.content, "a".repeat(4000));
    const written = `${"第一行。".repeat(5000)}\r\n第二行\r第三行\n  缩进保留`;
    const kept = add(data, written);
    assert.equal(kept.entry.content, written, "CRLF, a lone CR and the inner indentation stay");
    assert.ok(projectGuidancePrompt(view(data).entries).includes("第三行"), "and the whole entry reaches the prompt copy");
  });
});

test("RAC-2114 a blank text is refused when added and when edited", () => {
  withProject((data) => {
    const empty = refusedWith("projects.guidance.invalid", "workbench.project-guidance.error.content-required");
    assert.throws(() => add(data, "  \n  "), empty);
    const first = add(data, "有内容");
    assert.throws(() => edit(data, first.entry.guidance_id, "  \n  "), empty);
  });
});

test("RAC-2114 an entry of an unknown kind is refused", () => {
  withProject((data) => {
    assert.throws(() => add(data, "不支持的分类", "temporary" as never), refusedWith("projects.guidance.kind_invalid", "common.error.invalid"));
  });
});

test("RAC-2114 the same kind and text added twice is one entry, and an edit to the same text succeeds without a new revision", () => {
  withProject((data) => {
    const first = add(data, "只记一次");
    const again = add(data, "只记一次");
    assert.equal(again.created, false);
    assert.equal(again.entry.guidance_id, first.entry.guidance_id);
    assert.deepEqual(contents(data), ["只记一次"]);
    assert.equal(again.changed, false);
    const same = edit(data, first.entry.guidance_id, "只记一次");
    assert.deepEqual([same.changed, same.entry, same.revision.revision], [false, first.entry, 1]);
    assert.equal(view(data).revisions.length, 1, "nothing changed, so nothing is written");
  });
});

test("118-2 the person edits a switched-off entry in one write, and switching it the way it already is succeeds", () => {
  withProject((data) => {
    const { guidance_id } = add(data, "先写测试").entry;
    assert.equal(change(data, guidance_id, "restore").changed, false, "in force already");
    change(data, guidance_id, "deactivate");
    const again = change(data, guidance_id, "deactivate");
    assert.deepEqual([again.changed, again.entry.active, again.revision.change_kind], [false, false, "deactivated"]);
    assert.equal(view(data).revisions.length, 2);

    const edited = edit(data, guidance_id, "先写测试，再写实现");
    assert.deepEqual([edited.changed, edited.entry.active, edited.entry.revision, edited.revision.change_kind], [true, true, 3, "edited"]);
    assert.deepEqual(contents(data), ["先写测试，再写实现"]);

    change(data, guidance_id, "deactivate");
    const restored = edit(data, guidance_id, "先写测试，再写实现");
    assert.equal(restored.revision.change_kind, "restored", "the same text saved again only puts the entry back in force");
    change(data, guidance_id, "deactivate");
    const added = add(data, "先写测试，再写实现");
    assert.deepEqual([added.created, added.changed, added.entry.guidance_id, added.entry.active], [false, true, guidance_id, true],
      "adding a switched-off entry's own text puts that entry back in force instead of leaving it off");
  });
});

test("RAC-2114 an entry of 4000 characters can be deactivated and restored", () => {
  withProject((data) => {
    const first = add(data, "a".repeat(4000));
    change(data, first.entry.guidance_id, "deactivate");
    assert.deepEqual(contents(data), []);
    change(data, first.entry.guidance_id, "restore");
    assert.deepEqual(contents(data), ["a".repeat(4000)]);
  });
});

test("RAC-1265: one entry's unreadable sources mark that entry only; the project's guidance still reads and writes", () => {
  withProject((data) => {
    const broken = add(data, "用户数据只保存在本机。", "constraint").entry.guidance_id;
    data.guidance.add(PROJECT, "user-1", { ...writeNotes(), kind: "context", content: "面向个人", source_refs: ["conversation://1"] });
    data.guidance.propose(PROJECT, "assistant", { action: "edit", guidance_id: broken, kind: "constraint", content: "数据只在本机", idempotency_key: "p" });
    const stored = '{"unreadable":';
    const rawSources = (table: string) => (data.store.db.prepare(`SELECT source_refs_json AS raw FROM ${table} WHERE guidance_id = ?`).all(broken) as { raw: string }[]).map(row => row.raw);
    for (const table of ["guidance_entries", "guidance_revisions", "guidance_proposals"]) {
      data.store.db.prepare(`UPDATE ${table} SET source_refs_json = ? WHERE guidance_id = ?`).run(stored, broken);
    }

    const read = view(data);
    assert.deepEqual(read.entries.map(entry => [entry.content, entry.source_refs, entry.sources_unreadable]),
      [["用户数据只保存在本机。", [], true], ["面向个人", ["conversation://1"], undefined]], "told apart from an entry with no sources");
    assert.equal(read.revisions.find(revision => revision.guidance_id === broken)?.sources_unreadable, true);
    assert.equal(read.proposals[0]?.sources_unreadable, true);
    assert.match(projectGuidancePrompt(read.entries), /用户数据只保存在本机/, "the entry stays in force");
    assert.doesNotMatch(JSON.stringify(read), /unreadable\\":/, "the stored text is not quoted");

    change(data, broken, "deactivate");
    change(data, broken, "restore");
    const accepted = data.guidance.decide(PROJECT, "user-1", { proposal_id: read.proposals[0]!.proposal_id, decision: "accept" });
    assert.deepEqual([accepted.applied, accepted.entry?.content, accepted.entry?.sources_unreadable], ["edit", "数据只在本机", true]);
    assert.deepEqual([...rawSources("guidance_entries"), ...rawSources("guidance_revisions")], Array.from({ length: 5 }, () => stored),
      "a write that does not replace the sources keeps them as stored, never as none");
    const replaced = data.guidance.update(PROJECT, "user-1", { ...writeNotes(), guidance_id: broken, action: "edit", kind: "constraint", content: "数据只在本机", source_refs: [] });
    assert.deepEqual([replaced.changed, replaced.entry.source_refs, replaced.entry.sources_unreadable], [true, [], undefined], "new sources replace the broken ones");
  });
});
