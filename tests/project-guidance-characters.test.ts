import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import type { AddProjectGuidanceInput, ProjectGuidanceKind } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { createProjectGuidance, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";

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
const confirmed = () => ({
  reason: "项目长期规则",
  confirmation_summary: "用户确认了这条原文",
  user_confirmed: true,
  idempotency_key: `write-${++writes}`,
});

function add(data: Data, content: string, kind: Kind = "context") {
  return data.guidance.add(PROJECT, "user-1", { ...confirmed(), kind, content });
}

function edit(data: Data, guidanceId: string, content: string, kind: Kind = "context") {
  return data.guidance.update(PROJECT, "user-1", { ...confirmed(), guidance_id: guidanceId, action: "edit", kind, content });
}

function change(data: Data, guidanceId: string, action: "deactivate" | "restore") {
  return data.guidance.update(PROJECT, "user-1", { ...confirmed(), guidance_id: guidanceId, action });
}

const view = (data: Data) => data.guidance.read(PROJECT);
const contents = (data: Data) => view(data).entries.map((entry) => entry.content);

/** The check `assert.throws` takes: an `ActionError` with this code, and this message when one is given. */
function refusedWith(code: string, message?: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof ActionError, "an ActionError");
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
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
      assert.ok(view(data).runtime_prompt_prefix.includes(text), "the prompt prefix carries it whole");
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
    assert.ok(view(data).runtime_prompt_prefix.includes("第九条"));
  });
});

test("113 asset ⑤ a confirmed entry needs no reason or summary, and is kept with them empty", () => {
  withProject((data) => {
    const added = data.guidance.add(PROJECT, "user-1", { kind: "constraint", content: "只在本机保存", user_confirmed: true, idempotency_key: "no-reason" });
    assert.deepEqual([added.created, added.entry.reason, added.entry.confirmation_summary], [true, "", ""]);
    const edited = data.guidance.update(PROJECT, "user-1", { guidance_id: added.entry.guidance_id, action: "edit", kind: "constraint", content: "只在本机保存数据",
      user_confirmed: true, idempotency_key: "no-reason-edit" });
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

test("RAC-2114 the text is trimmed and its line breaks are made \\n", () => {
  withProject((data) => {
    const padded = add(data, `  \n${"a".repeat(4000)}\r\n  `);
    assert.equal(padded.entry.content, "a".repeat(4000));
    const joined = add(data, `${"a".repeat(3998)}\r\nb`);
    assert.equal(joined.entry.content, `${"a".repeat(3998)}\nb`);
  });
});

test("RAC-2114 a blank text is refused when added and when edited", () => {
  withProject((data) => {
    assert.throws(() => add(data, "  \n  "), refusedWith("projects.guidance.invalid"));
    const first = add(data, "有内容");
    assert.throws(() => edit(data, first.entry.guidance_id, "  \n  "), refusedWith("projects.guidance.invalid"));
  });
});

test("RAC-2114 an entry that is not confirmed, or has an unknown kind, is refused", () => {
  withProject((data) => {
    assert.throws(
      () => data.guidance.add(PROJECT, "user-1", { ...confirmed(), kind: "context", content: "没有确认", user_confirmed: false } satisfies AddProjectGuidanceInput),
      refusedWith("projects.guidance.user_confirmation_required"),
    );
    assert.throws(() => add(data, "不支持的分类", "temporary" as never), refusedWith("projects.guidance.kind_invalid"));
  });
});

test("RAC-2114 the same kind and text added twice is one entry, and an edit to the same text is refused", () => {
  withProject((data) => {
    const first = add(data, "只记一次");
    const again = add(data, "只记一次");
    assert.equal(again.created, false);
    assert.equal(again.entry.guidance_id, first.entry.guidance_id);
    assert.deepEqual(contents(data), ["只记一次"]);
    assert.throws(() => edit(data, first.entry.guidance_id, "只记一次"), refusedWith("projects.guidance.no_changes"));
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

test("RAC-1265: unreadable guidance source refs stop the guidance read, pointing at the row (Goals' rule, kept by the platform since batch 44)", () => {
  withProject((data) => {
    add(data, "用户数据只保存在本机。", "constraint");
    data.store.db.prepare("UPDATE guidance_entries SET source_refs_json = ? WHERE project_id = ?").run('{"unreadable":', PROJECT);
    const row = data.store.db.prepare("SELECT rowid AS r FROM guidance_entries WHERE project_id = ?").get(PROJECT) as { r: number };
    let thrown: unknown = null;
    try { view(data); } catch (error) { thrown = error; }
    assert.ok(thrown instanceof ActionError, "an unreadable value is an error, not read as no source");
    assert.equal(thrown.code, "projects.guidance.record_unreadable");
    assert.equal(thrown.kind, "internal");
    assert.deepEqual(thrown.details, { storage: { table: "guidance_entries", column: "source_refs_json", row_ref: String(row.r) } });
    assert.doesNotMatch(thrown.message, /unreadable/, "the stored text is not quoted");
  });
});
