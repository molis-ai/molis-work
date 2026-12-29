import "./fixtures/host-provisions-source.js";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  descriptionFromSummary,
  keepProjectLine,
  markProjectOpened,
  PROJECT_ARRIVAL_RELATIVE_PATH,
  pruneProjectArrival,
  readProjectArrival,
  setProjectDescription,
} from "../apps/local-host/src/project-arrival.js";

// What the chooser remembers about each project on this machine (specs/archive/project-arrival-flow): presentation memory only,
// so every failure to read or write it must leave the chooser working with an empty memory.

function withHome(run: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "molis-arrival-store-"));
  try { run(home); } finally { rmSync(home, { recursive: true, force: true }); }
}
const at = (iso: string) => new Date(iso);
// RAC-2432 RAC-2433: the introduction a chooser row shows is cut in whole characters, never on half of one.
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

test("a Home that has never opened a project remembers nothing", () => {
  withHome(home => {
    assert.deepEqual(readProjectArrival(home), { schema_version: 1, last_project_id: null, language: null, projects: {} });
  });
});

test("opening a project stamps it and makes it the one to preselect", () => {
  withHome(home => {
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    markProjectOpened(home, "b", at("2026-10-01T09:00:00Z"));
    const state = readProjectArrival(home);
    assert.equal(state.last_project_id, "b");
    assert.deepEqual(state.projects.a, { last_opened_at: "2026-10-01T08:00:00.000Z", description: null, line: null });
    assert.deepEqual(state.projects.b, { last_opened_at: "2026-10-01T09:00:00.000Z", description: null, line: null });
    markProjectOpened(home, "a", at("2026-10-01T10:00:00Z"));
    assert.equal(readProjectArrival(home).last_project_id, "a");
  });
});

test("a reload of the project page is not a new visit", () => {
  withHome(home => {
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    markProjectOpened(home, "a", at("2026-10-01T08:00:03Z"));
    assert.equal(readProjectArrival(home).projects.a?.last_opened_at, "2026-10-01T08:00:00.000Z", "inside the window the first stamp stands");
    markProjectOpened(home, "a", at("2026-10-01T08:00:06Z"));
    assert.equal(readProjectArrival(home).projects.a?.last_opened_at, "2026-10-01T08:00:06.000Z");
    // Another project in between ends the window: going back is a visit.
    markProjectOpened(home, "b", at("2026-10-01T08:00:07Z"));
    markProjectOpened(home, "a", at("2026-10-01T08:00:08Z"));
    assert.equal(readProjectArrival(home).last_project_id, "a");
  });
});

test("the introduction a person accepted survives later visits whole without silent truncation", () => {
  withHome(home => {
    setProjectDescription(home, "a", "  把发布流程梳理清楚。  ");
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    assert.deepEqual(readProjectArrival(home).projects.a, { last_opened_at: "2026-10-01T08:00:00.000Z", description: "把发布流程梳理清楚。", line: null });
    const longDescription = "长".repeat(400);
    setProjectDescription(home, "a", longDescription);
    assert.equal(readProjectArrival(home).projects.a?.description, longDescription);
    assert.equal(readProjectArrival(home).projects.a?.last_opened_at, "2026-10-01T08:00:00.000Z", "setting a description keeps the visit");
    setProjectDescription(home, "a", "   ");
    assert.equal(readProjectArrival(home).projects.a?.description, null);
  });
});

test("RAC-2432 a summary paragraph with astral characters is kept whole without truncation", () => {
  const original = "x".repeat(238) + "🙂".repeat(3);
  const sentence = descriptionFromSummary(original)!;
  assert.equal(sentence, original);
  assert.equal(LONE_HALF.test(sentence), false, "no half of a character in the stored sentence");
});

test("RAC-2433 the stored introduction keeps astral characters whole without truncation", () => {
  withHome(home => {
    const original = "x".repeat(239) + "🙂";
    setProjectDescription(home, "a", original);
    const description = readProjectArrival(home).projects.a?.description ?? "";
    assert.equal(description, original);
    assert.equal(LONE_HALF.test(description), false, "no half of a character is stored");
  });
});

test("a summary becomes one sentence: its first paragraph, without headings or emphasis, kept whole", () => {
  assert.equal(descriptionFromSummary("## 项目概览\n\n**核心**：整理发布清单，\n并核对版本。\n\n第二段不要。"), "核心：整理发布清单， 并核对版本。", "a heading is a title, not the description");
  assert.equal(descriptionFromSummary("# 背景\n本项目要把发布流程梳理清楚。"), "本项目要把发布流程梳理清楚。");
  assert.equal(descriptionFromSummary("# 只有标题\n\n## 另一个标题"), null);
  assert.equal(descriptionFromSummary(`张总要求周五前发 [新版方案](/projects/p/?openPlugin=${PAGES_PLUGIN_ID}) ，预算等小李确认。[S1][S2]`), "张总要求周五前发 新版方案 ，预算等小李确认。", "citations and links read as their words");
  assert.equal(descriptionFromSummary("把 **发布** 流程\n梳理清楚。\n\n另一段"), "把 发布 流程 梳理清楚。");
  assert.equal(descriptionFromSummary("   \n\n  "), null);
  assert.equal(descriptionFromSummary(""), null);
  const longParagraph = "字".repeat(500);
  assert.equal(descriptionFromSummary(longParagraph), longParagraph);
});

const kept = (extra = {}) => ({ read_at: "2026-10-01T08:00:00.000Z", waiting: 1, yours: 1, past: null, rows: [], now: { title: "确认入场指引", subjects: [{ kind: "note", id: "n1" }], reason: { code: "asked" as const, who: "编辑", since: "2026-10-01T07:00:00.000Z" }, open: null }, ...extra });

test("a project's line of matters is kept beside its visit, written once while it reads the same, and one that is damaged reads as none", () => {
  withHome(home => {
    const file = join(home, PROJECT_ARRIVAL_RELATIVE_PATH);
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    keepProjectLine(home, "a", kept());
    assert.deepEqual(readProjectArrival(home).projects.a, { last_opened_at: "2026-10-01T08:00:00.000Z", description: null, line: kept() });
    const written = readFileSync(file, "utf8");
    keepProjectLine(home, "a", kept({ read_at: "2026-10-01T09:00:00.000Z" }));
    assert.equal(readFileSync(file, "utf8"), written, "only the time of reading differs, so nothing is written");
    keepProjectLine(home, "a", kept({ waiting: 2 }));
    markProjectOpened(home, "a", at("2026-10-01T10:00:00Z"));
    assert.equal(readProjectArrival(home).projects.a?.line?.waiting, 2, "a visit keeps the line");
    for (const line of [{}, { ...kept(), rows: "x" }, { ...kept(), now: { title: "没有理由" } }, { ...kept(), read_at: "昨天" }]) {
      writeFileSync(file, JSON.stringify({ schema_version: 1, last_project_id: "a", language: "xx-none", projects: { a: { last_opened_at: "2026-10-01T10:00:00.000Z", description: "一句", line } } }));
      const state = readProjectArrival(home);
      assert.deepEqual([state.projects.a?.line, state.projects.a?.description, state.language], [null, "一句", null]);
    }
  });
});

test("a project that is no longer in the catalog leaves no memory behind, not even the preselection", () => {
  withHome(home => {
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    markProjectOpened(home, "b", at("2026-10-01T09:00:00Z"));
    setProjectDescription(home, "c", "不在目录里的项目");
    const left = pruneProjectArrival(home, new Set(["a"]));
    assert.equal(left.last_project_id, null, "b was the last one opened and is gone");
    assert.deepEqual(Object.keys(left.projects), ["a"]);
    assert.deepEqual(readProjectArrival(home), left, "what the chooser reads next is what was kept");
  });
});

test("pruning leaves memory alone when every project is there, and never touches the personal space", () => {
  withHome(home => {
    markProjectOpened(home, "personal", at("2026-10-01T08:00:00Z"));
    markProjectOpened(home, "a", at("2026-10-01T09:00:00Z"));
    const file = join(home, PROJECT_ARRIVAL_RELATIVE_PATH);
    const before = readFileSync(file, "utf8");
    const state = pruneProjectArrival(home, new Set(["a"]));
    assert.equal(readFileSync(file, "utf8"), before, "nothing to drop, nothing written");
    assert.deepEqual(Object.keys(state.projects).sort(), ["a", "personal"], "the personal space is made on first use, so it is never judged by the catalog");
    markProjectOpened(home, "personal", at("2026-10-01T10:00:00Z"));
    assert.equal(pruneProjectArrival(home, new Set()).last_project_id, "personal");
  });
});

// UPG1-06 / C-11 (S-upgrade-too-new-untouched): a file of a newer version or one that cannot be read is not this build's to
// replace; the chooser still works with an empty memory, and the file stays untouched on disk.
test("a damaged or newer file reads as an empty memory, and no visit writes over it", () => {
  withHome(home => {
    const file = join(home, PROJECT_ARRIVAL_RELATIVE_PATH);
    mkdirSync(join(home, "config"), { recursive: true });
    for (const text of ["{ not json", JSON.stringify({ schema_version: 9, last_project_id: "x", projects: { ok: { last_opened_at: "2026-10-01T08:00:00Z", description: "一句" } } })]) {
      writeFileSync(file, text);
      assert.deepEqual(readProjectArrival(home).projects, {});
      assert.doesNotThrow(() => markProjectOpened(home, "c", at("2026-10-01T09:00:00Z")));
      assert.doesNotThrow(() => setProjectDescription(home, "c", "x"));
      assert.doesNotThrow(() => pruneProjectArrival(home, new Set()));
      assert.equal(readFileSync(file, "utf8"), text);
    }
  });
});

test("a file of this version with odd rows is tidied as it is read, and the next visit keeps what was good", () => {
  withHome(home => {
    const file = join(home, PROJECT_ARRIVAL_RELATIVE_PATH);
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(file, JSON.stringify({ schema_version: 1, last_project_id: 7, projects: { ok: { last_opened_at: "2026-10-01T08:00:00Z", description: " 一句 " }, bad: { last_opened_at: "yesterday", description: 3 }, worse: "x" } }));
    const state = readProjectArrival(home);
    assert.equal(state.last_project_id, null);
    assert.deepEqual(state.projects.ok, { last_opened_at: "2026-10-01T08:00:00.000Z", description: "一句", line: null });
    assert.deepEqual(state.projects.bad, { last_opened_at: null, description: null, line: null });
    assert.equal("worse" in state.projects, false);
    markProjectOpened(home, "c", at("2026-10-01T09:00:00Z"));
    assert.equal(JSON.parse(readFileSync(file, "utf8")).last_project_id, "c");
  });
});

test("the file is written whole and private, and no staging file is left beside it", () => {
  withHome(home => {
    markProjectOpened(home, "a", at("2026-10-01T08:00:00Z"));
    const file = join(home, PROJECT_ARRIVAL_RELATIVE_PATH);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(home, "config")), ["project-arrival.json"]);
  });
});

test("a Home that cannot be written to never stops a project from opening", () => {
  withHome(home => {
    // A file where the config directory should be: every write fails, and every call still returns.
    writeFileSync(join(home, "config"), "in the way");
    assert.doesNotThrow(() => markProjectOpened(home, "a"));
    assert.doesNotThrow(() => setProjectDescription(home, "a", "x"));
    assert.doesNotThrow(() => pruneProjectArrival(home, new Set()));
    assert.deepEqual(readProjectArrival(home).projects, {});
  });
});
