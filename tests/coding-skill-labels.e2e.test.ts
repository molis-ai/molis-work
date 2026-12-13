import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { installHostUiText, pluginInteraction, registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";
import { codingInteractionHtml, codingManifest, CODING_STYLES } from "@molis-ai/molis-work-plugin-coding";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

test("A Coding pick and the run details follow the exact installation's current name without changing recorded facts", async t => {
  installHostUiText();
  const words = registeredBuiltinText(codingManifest);
  assert.ok(words);
  const folder = await mkdtemp(join(tmpdir(), "coding-pick-names-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const browser = await ChromeHarness.start(folder, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
      import { foldTurn } from "./plugins/native/coding/src/browser/main/run-folds.ts";
      import { visibleRun } from "./plugins/native/coding/src/rounds.ts";
      import { renderFacts } from "./plugins/native/coding/src/browser/main/run-facts.ts";
      import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      const holder = document.createElement("section"), details = document.createElement("section"), status = document.createElement("p");
      document.body.append(holder, details, status);
      const state = { phases: { completed: "Done" } };
      globalThis.redraw = (locale, packs, skills, run) => {
        const restore = installTextForTest({ locale, packs });
        try {
          holder.innerHTML = run.skills_html;
          state.state = { skills }; state.lastRun = run;
          renderFacts({ q: key => key === "[data-coding-result]" ? details : status, lifetime: { alive: true },
            s: state, readText: t.text }, [run]);
          details.querySelector("details").open = true;
          const fold = resumes => {
            const original = "📖  Review @mine.ts";
            const view = visibleRun({ turns: [{ kind: "user", text: "dispatch with @other.ts" }],
              ...(resumes ? { round: { request: original, origin_task: original, resumes } } : {}) });
            const node = document.createElement("article");
            node.textContent = view.turns[0].text;
            foldTurn({}, node, view.turns[0], view);
            return [node.querySelector("summary")?.textContent || node.textContent, node.querySelector("pre")?.textContent];
          };
          return [holder.innerText, details.innerText, fold("wait"), fold("parked_question_answered"), fold()];
        } finally { restore(); }
      };
    ` }, format: "iife", bundle: true, write: false, platform: "browser" });
    await page.evaluate(bundle.outputFiles[0]!.text);
    await page.evaluate(`{const style = document.createElement("style"); style.textContent = ${JSON.stringify(CODING_STYLES)}; document.head.append(style);}`);
    const ref = { source: { kind: "plugin" as const, plugin_id: "b74e75a3-04d1-43c9-a8d9-9a8a1cffee0a" }, skill_id: "notes", install_id: "in-use" };
    const auto = { ...ref, skill_id: "weekly" };
    const gone = { ...ref, install_id: "gone" };
    const frozen = { role_id: "reader", model_id: "test", text_materials: [], skills: [
      { ref, origin: "catalog", name: "Old method name" }, { ref: gone, origin: "catalog", name: "Saved name" },
    ] };
    const reads = [{ ref, name: "Duplicate name" }, { ref: auto, name: "weekly" }];
    const run = { ref: { run_id: "a" }, phase: "completed", turns: [], awaiting_input: [], activity: [],
      usage: { tokens: { input: 4, output: 6 } }, frozen, skill_reads: reads };
    const original = structuredClone(run);
    for (const [locale, title, other, width] of [
      ["zh", "会议纪要", "本周回顾", 1280], ["en", "Meeting notes", "Weekly review", 780], ["ja", "会議の記録", "今週のまとめ", 1280],
    ] as const) {
      const catalog = [
        { ref: { ...ref, install_id: "different" }, name: "Other installation" },
        { ref: { ...ref, source: { ...ref.source, plugin_id: codingManifest.plugin_uuid } }, name: "Other plugin" },
        { ref, name: title }, { ref: auto, name: other },
      ];
      const body = { runs: [structuredClone(run)] };
      await runWithLocale(locale, () => runWithRegisteredText(words, () => codingInteractionHtml(body, pluginInteraction, locale, async () => catalog)));
      await page.viewport(width, 820);
      const [line, facts, wake, answered, missing] = await page.evaluate<[string, string, string[], string[], string[]]>(`redraw(...${JSON.stringify([locale,
        ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale)), catalog, body.runs[0]])})`);
      assert.deepEqual(wake, [pageText(locale, "coding")("coding.turn.wait-ended"), "📖  Review @mine.ts"]);
      assert.deepEqual(answered, [pageText(locale, "coding")("coding.turn.answer-received"), "📖  Review @mine.ts"]);
      assert.equal(missing[0], pageText(locale, "coding")("coding.turn.request-unavailable"));
      assert.ok(line.includes(other), line);
      for (const part of [line, facts]) {
        assert.equal(part.split(title).length, 2, part);
        assert.ok(part.includes("Saved name"), part);
        for (const stale of ["Old method name", "Duplicate name", "Other installation", "Other plugin"]) assert.ok(!part.includes(stale), part);
      }
      assert.deepEqual(body.runs[0]!.frozen, original.frozen);
      assert.deepEqual(body.runs[0]!.skill_reads, original.skill_reads);
    }
  } finally { await browser.close(); }
});
