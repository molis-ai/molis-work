import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import test from "node:test";
import { fillMessage } from "@molis-ai/molis-work-plugin-sdk";
import { catalogBoardText } from "@molis-ai/molis-work-app-workbench/board";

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

const countPacks = ["zh", "en"].flatMap(locale => [projectedLocalePack(catalogBoardText.pack(locale)!, catalogBoardText.textOwner), pagePack("git", locale), pagePack("inbox", locale), pagePack("coding", locale), pagePack("plugin-builder", locale)]);

test("VUX-40 FSS-39 QEA-165: Host and browser fill the same whole sentences; every plural form shows its count", () => withPagePacks("en", countPacks, () => {
  const page = { document: { documentElement: {} }, t: undefined as typeof t | undefined };
  runInNewContext(pageTextScriptForPacks("en", countPacks), page);
  assert.ok(page.t);
  for (const read of [t.text, page.t.text]) {
    assert.equal(read("workbench.kit.tools-open", { open: 0, total: 1 }), "0 of 1 tool available");
    assert.equal(read("workbench.kit.tools-open", { open: 1, total: 2 }), "1 of 2 tools available");
    assert.equal(read("git.commit.staged", { count: 1 }), "Commit 1 file");
    assert.equal(read("git.commit.staged", { count: 2 }), "Commit 2 files");
    assert.equal(read("workbench.import.remaining-files", { count: 1 }), "1 file remains. Select Import to continue.");
    assert.equal(read("workbench.import.remaining-files", { count: 2 }), "2 files remain. Select Import to continue.");
    const history = { first: "Guide", then: "Form", of: 5 };
    assert.equal(read("workbench.matters.habit-counted", { ...history, n: 1 }),
      "Of the last 5 changes to “Guide”, 1 was followed by a change to “Form” within 30 minutes");
    assert.equal(read("workbench.matters.habit-counted", { ...history, n: 4 }),
      "Of the last 5 changes to “Guide”, 4 were followed by a change to “Form” within 30 minutes");
    for (const count of [0, 1, 2]) {
      assert.equal(read("inbox.client.resume-materials", { count }), count === 1
        ? "Continue editing the draft with 1 source" : `Continue editing the draft with ${count} sources`);
      assert.equal(read("coding.reading.plan-left", { count }), count === 1 ? "1 plan step left" : `${count} plan steps left`);
      const suffix = count === 1 ? "" : "s";
      assert.equal(read("coding.home-background.n-unclaimed-steps", { n: count }), `${count} unclaimed step${suffix}`);
      assert.equal(read("coding.round.plan-left", { count }), `Turn ended with ${count} plan step${suffix} left`);
      assert.equal(read("coding.turns.show-earlier", { count }), `Show ${count} earlier turn${suffix}`);
      assert.equal(read("plugin-builder.studio.build-has-errors", { count }), `The build reported ${count} error${suffix}. Fix ${count === 1 ? "it" : "them"} first, or still try installing.`);
      assert.equal(read("plugin-builder.studio.preview-no-client", { count }), `Sandbox started with ${count} registered action${suffix}. Add src/client.ts to preview the interface.`);
      const pages = pagePack("workbench", "en").messages["workbench.assistant-attachments.pages"];
      assert.ok(pages && typeof pages !== "string");
      assert.equal(read("workbench.assistant-attachments.pages", { count }), fillMessage(pages.forms[count === 1 ? "one" : "other"]!, { count }));
      assert.equal(read("workbench.catalog-skill-packs.count-count-skill-skills-off-choose-which-to", { count }), count === 1
        ? "1 skill is off. Enable it under Skills." : `${count} skills are off. Choose which to enable under Skills.`);
      // T01-MODEL-COUNT-01, T01-REPOSITORY-COUNT-01.
      assert.equal(read("workbench.settings-models.service-offers-count-count-pick-one-add", { count }),
        `The service offers ${count} ${count === 1 ? "model" : "models"}. Pick one to add it.`);
      const noun = count === 1 ? "repository" : "repositories";
      assert.equal(read("workbench.service-connection-specimens.account-personal-sees-count-count", { account: "sample", count }), `sample · personal · sees ${count} ${noun}`);
      assert.equal(read("workbench.service-connection-specimens.account-team-sees-count-count-molis-ai", { account: "sample", count }), `sample · team · sees ${count} ${noun} in molis-ai`);
    }
  }
  let found = 0;
  for (const owner of ["workbench", ...PAGE_REGISTRATIONS.filter(entry => entry.manifest.ui.locales).map(entry => entry.manifest.ui.locales!.text_prefix!)]) {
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
