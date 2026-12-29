import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

test("a late recurrence reading respects later edits to the rule, sentence and start date", async t => {
  const profile = await mkdtemp(join(tmpdir(), "recurrence-edit-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
  browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  const bundle = await build({ entryPoints: ["@molis-ai/molis-work-plugin-sdk/recurrence-editor"], bundle: true, write: false, platform: "browser", format: "iife", globalName: "recurrence" });
  await page.evaluate(pageTextScriptForPacks("zh", chinesePagePacks()));
  await page.evaluate(bundle.outputFiles[0]!.text);
  for (const edit of ["manual", "typing", "sentence", "start", "closed", "unchanged"]) {
    const actual = await page.evaluate<{ value: unknown; count: string | null; aborted: boolean; changes: number; reads: number }>(`(async edit => {
      const root = document.createElement("div");
      document.body.replaceChildren(root);
      const life = new AbortController();
      let release, reading, changes = 0, reads = 0;
      const editor = recurrence.mountRecurrenceEditor(root, {
        value: { rule: { unit: "day", every: 1, count: 3 }, start: "2030-01-02", time: null, time_zone: null },
        signal: life.signal,
        read: (_, signal) => new Promise(resolve => { reads++; release = resolve; reading = signal; }),
        onChange: () => changes++,
      });
      const sentence = root.querySelector("[data-rec-say]");
      sentence.value = "每周三";
      sentence.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      sentence.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }));
      if (edit === "manual" || edit === "typing") {
        const count = root.querySelector("[data-rec=count]");
        count.value = "5";
        count.dispatchEvent(new Event(edit === "manual" ? "change" : "input", { bubbles: true }));
      } else if (edit === "sentence") {
        sentence.value = "每周五";
        sentence.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (edit === "start") editor.set({ start: "2030-01-04" });
      else if (edit === "closed") life.abort();
      release({ rule: { unit: "week", every: 1, weekdays: [3] }, time: null, unclear: null });
      await Promise.resolve();
      const result = { value: editor.value(), count: root.querySelector("[data-rec=count]")?.value ?? null, aborted: reading.aborted, changes, reads };
      life.abort();
      return result;
    })(${JSON.stringify(edit)})`);
    const kept = edit === "unchanged";
    assert.equal(actual.reads, 1, "holding Enter should not send the same sentence to the model twice");
    const rule = kept ? { unit: "week", every: 1, weekdays: [3] } : { unit: "day", every: 1, count: edit === "manual" ? 5 : 3 };
    assert.deepEqual(actual.value, { rule, start: edit === "start" ? "2030-01-04" : "2030-01-02", time: null, time_zone: null }, edit);
    assert.equal(actual.count, kept ? null : edit === "manual" || edit === "typing" ? "5" : "3", edit);
    assert.equal(actual.aborted, !kept, edit);
    assert.equal(actual.changes, kept || edit === "manual" ? 1 : 0, edit);
  }
});
