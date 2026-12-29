import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

// One plugin provides both a Skill and a tool. A second installation shares the tool.
const base = { availability: { available: true }, source: { kind: "plugin", title: "Notes" }, description: "Summarize", where: [] };
const skill = (key: string, applies_to: string, state = "auto") => ({
  ...base, kind: "skill", name: "Review <" + key + ">", key,
  skill: { applies_to, state, ref: { skill_id: key }, pack: { title: "Notes" } },
});
const entries = [
  skill("report", "assistant"), skill("decide", "planning", "manual"), skill("outline", "both", "off"),
  { ...skill("lost", "planning"), availability: { available: false, reason: "connection_missing" } },
  { ...base, key: "read", name: "Read a note", kind: "tool", ref: { tool: "read-note" }, tool: { writes: false }, in_packs: ["notes", "writing"] },
  { ...base, key: "prompt", name: "Selection", kind: "prompt", prompt: { edited: false }, where: ["Calendar"] },
];
const kit = { catalog: { entries, issues: [] } };

test("SDIR-04 directory searches by source, use and tool ID without leaking unrelated entries or duplicating shared tools", () => {
  for (const locale of ["zh", "en", "ja"]) {
    const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const directory = browserModule("kit/view", { t: { text } });
    const show = (kind: string, query: string, group = "all", scene?: string) =>
      Array.from(directory.directoryEntries(kit, { kind, query, group, scene }), (entry: { key: string }) => entry.key);
    assert.deepEqual(show("tool", "READ-note"), ["read"]);
    assert.deepEqual(show("skill", "read-note"), []);
    assert.deepEqual(show("all", "Calendar"), ["prompt"]);
    assert.deepEqual(show("all", "  Notes  "), ["report", "decide", "outline", "lost", "read", "prompt"]);
    assert.deepEqual(show("skill", "", "on", "planning"), ["decide"]);
    assert.deepEqual(show("skill", "", "na"), ["lost"]);
    assert.deepEqual(show("skill", "", "auto"), ["report"]);
    assert.deepEqual(show("skill", "", "manual"), ["decide"]);
    assert.deepEqual(show("skill", "", "off", "assistant"), ["outline"]);
    assert.deepEqual(show("skill", "", "all", "planning"), ["decide", "outline", "lost"]);
    const markup = directory.directoryMarkup(kit, { kind: "skill", query: "report", group: "all" }, false, "/settings");
    assert.match(markup, /Review &lt;report&gt;/);
    assert.ok(!markup.includes("Read a note"));
  }
});
