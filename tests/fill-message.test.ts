import assert from "node:assert/strict";
import test from "node:test";
import { fillMessage } from "@molis-ai/molis-work-plugin-sdk";
import { BUILTIN_PLUGIN_CATALOG, catalogBoardText } from "@molis-ai/molis-work-app-workbench";

import { runInNewContext } from "node:vm";
import { projectedLocalePack, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack } from "./fixtures/page-text.js";
import { pageTextScriptForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

// specs/visual-ui-experience VUX-40「数量」and specs/font-and-skin-system FSS-39: a message's values are filled in one way
// (the SDK's `fillMessage`) on the Host and in the page, and an English count agrees with its number.

test("VUX-40: fillMessage fills named values once and picks the word that agrees with a number", () => {
  assert.equal(fillMessage("{count} {count|file|files}", { count: 1 }), "1 file");
  assert.equal(fillMessage("{count} {count|file|files}", { count: 0 }), "0 files");
  assert.equal(fillMessage("{count} {count|file has|files have} conflicts", { count: "1" }), "1 file has conflicts", "a count given as text is read as its number");
  assert.equal(fillMessage("{count} {count|file|files}", { count: "1.2k" }), "1.2k files", "a count that is not a number takes the plural");
  assert.equal(fillMessage("Handle {count|this|these} {count} {count|decision|decisions}", { count: 1 }), "Handle this 1 decision");
  assert.equal(fillMessage("提交 {count} 个文件", { count: 3 }), "提交 3 个文件");
  assert.equal(fillMessage("{标题} · {n}", { 标题: "甲", n: 2 }), "甲 · 2", "a placeholder in Chinese is filled like any other");
  assert.equal(fillMessage("{a} and {b}", { a: "{b}", b: "x" }), "{b} and x", "a value is put in as it is, never read again");
  assert.equal(fillMessage("{a} {missing} {missing|one|other}", { a: 1 }), "1 {missing} {missing|one|other}", "a name with no value stays as written");
  assert.equal(fillMessage('{ "json": true }', { json: 1 }), '{ "json": true }', "braces that are not a name stay");
  assert.equal(fillMessage("{count} items", undefined), "{count} items");
});

const countPacks = ["zh", "en"].flatMap(locale => [projectedLocalePack(catalogBoardText.pack(locale)!, catalogBoardText.textOwner), pagePack("git", locale)]);

test("VUX-40 FSS-39 QEA-165: Host and browser fill the same whole sentences; every plural form shows its count", () => withPagePacks("en", countPacks, () => {
  const page = { document: { documentElement: {} }, t: undefined as typeof t | undefined };
  runInNewContext(pageTextScriptForPacks("en", countPacks), page);
  assert.ok(page.t);
  for (const read of [t.text, page.t.text]) {
    assert.equal(read("git.commit.staged", { count: 1 }), "Commit 1 staged file…");
    assert.equal(read("git.commit.staged", { count: 2 }), "Commit 2 staged files…");
    assert.equal(read("workbench.import.remaining-files", { count: 1 }), "1 file remains. Select Import to continue.");
    assert.equal(read("workbench.import.remaining-files", { count: 2 }), "2 files remain. Select Import to continue.");
    for (const count of [0, 1, 2]) {
      assert.equal(read("workbench.settings-sync.batch-confirm", { count, collection: "Notes" }),
        `Resolve ${count} ${count === 1 ? "conflict" : "conflicts"} in “Notes”? Changed versions will be skipped. Items waiting for related content are unaffected.`);
      assert.equal(read("workbench.settings-sync.copy-owner", { count, title: "Notes", bytes: 42, attachments: 1 }),
        `Notes · ${count} ${count === 1 ? "item" : "items"} · 42 B including 1 B of attachments`);
      assert.equal(read("workbench.settings-sync.purge-held", { count }),
        `Local cleanup is pending for ${count} ${count === 1 ? "project" : "projects"}. Check unsynced changes, tasks and terminals, then retry.`);
      const skills = count === 1 ? "skill" : "skills";
      assert.equal(read("workbench.settings-skills.count-count-skill-skills-enabled-enabled", { count, enabled: 0 }), `${count} ${skills}, 0 enabled`);
      assert.equal(read("workbench.catalog-skill-packs.count-count-skill-skills-off-choose-which-to", { count }), `${count} ${skills} off. Choose which to use under Skills.`);
      // T01-MODEL-COUNT-01, T01-TAB-COUNT-01, T01-REPOSITORY-COUNT-01.
      assert.equal(read("workbench.settings-models.service-offers-count-count-pick-one-add", { count }),
        `The service offers ${count} ${count === 1 ? "model" : "models"}. Pick one to add it.`);
      assert.equal(read("workbench.navigation-specimens.n-n", { n: count }), `${count} ${count === 1 ? "tab" : "tabs"}`);
      const noun = count === 1 ? "repository" : "repositories";
      assert.equal(read("workbench.service-connection-specimens.account-personal-sees-count-count", { account: "sample", count }), `sample · personal · sees ${count} ${noun}`);
      assert.equal(read("workbench.service-connection-specimens.account-team-sees-count-count-molis-ai", { account: "sample", count }), `sample · team · sees ${count} ${noun} in molis-ai`);
    }
  }
  let found = 0;
  for (const owner of ["workbench", ...BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.ui.locales).map(entry => entry.project_plugin_id)]) {
    const zh = pagePack(owner, "zh").messages, en = pagePack(owner, "en").messages;
    for (const [key, word] of Object.entries(en)) {
      if (typeof word === "string") {
        assert.doesNotMatch(word, /\{(?:count|n|total)\} (?!(?:has|is|was|does)\b)[a-z]+s\b/u, key);
        continue;
      }
      found++;
      const defaultWord = zh[key];
      for (const text of [...Object.values(word.forms), ...(typeof defaultWord === "string" ? [defaultWord] : Object.values(defaultWord!.forms))]) {
        assert.ok(text.includes("{" + word.plural_arg + "}"), key + ": " + text);
      }
    }
  }
  assert.ok(found > 120, `plural entries in the checked packs: ${found}`);
}));
