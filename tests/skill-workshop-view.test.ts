import assert from "node:assert/strict";
import test from "node:test";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("a replay shows the estimate before the action and keeps the baseline that produced each result", async () => {
  const fields = { name: "Notes", description: "Summarize", body: "Include <all> decisions.\nKeep  names.", applies_to: "assistant" };
  const known = { title: "First meeting", task: "Keep <decisions> & names", material: "A\n\nB", expected: "A & B" };
  const item = { ...known, case_id: "first" };
  const source = { install_id: "original-install", skill_id: "original-skill" };
  for (const locale of ["zh", "en", "ja"]) {
    const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const requests: Array<{ path: string; body: unknown }> = [];
    const editor = browserModule("kit/editor", {
      t: { text }, molisSkillUI: { getScenes: () => [{ scene: "notes", name: "Notes", scope: "project" }] },
      molisWorkRequest: async (path: string, { body }: { body: unknown }) => {
        requests.push({ path, body: structuredClone(body) });
        return { cells: [
          { consumer: "assistant", side: "live", output: "A", truncated: true, verdict: "unknown", differences: [] },
          { consumer: "assistant", side: "editing", output: "", failed: true, differences: [] },
        ] };
      },
    });
    const open = { scope: "project", kind: "new", name: fields.name, fields };
    const cost = (n: number) => text("workbench.skill-improve.replay-cost", { n });
    const empty = editor.workshopOf(open, true);
    assert.ok(!editor.sideMarkup(empty).includes(cost(2)));
    empty.cases.push(item);
    const fresh = editor.sideMarkup(empty);
    const lead = fresh.indexOf(text("workbench.skill-improve.try-lead"));
    assert.ok(lead >= 0 && lead < fresh.indexOf(cost(2)) && fresh.indexOf(cost(2)) < fresh.indexOf('data-kit-act="sk-run"'), locale);
    assert.ok(fresh.includes("Keep &lt;decisions&gt; &amp; names"));
    empty.fields.applies_to = "both";
    assert.ok(editor.sideMarkup(empty).includes(cost(3)), "project includes its own plugin scene");
    empty.scope = "home";
    assert.ok(editor.sideMarkup(empty).includes(cost(2)), "home excludes project-only scenes");

    const copy = editor.workshopOf({ ...open, kind: "copy", source, cases: [item] }, true);
    const replay = async () => {
      copy.trial = { ...await editor.runTrial("p", copy, known), case_id: item.case_id, fields: JSON.stringify(fields) };
    };
    await replay();
    // Installation succeeded but saving cases failed. The previous replay still compares the original.
    copy.skill_id = "installed-copy";
    const first = editor.sideMarkup(copy);
    assert.ok(first.includes(text("workbench.skill-improve.col-source")));
    assert.ok(first.includes(text("workbench.skill-improve.cell-failed-note")));
    assert.ok(first.includes(text("workbench.skill-improve.answer-truncated")));
    assert.ok(first.includes('data-kit-v="assistant:live"') && !first.includes('data-kit-v="assistant:editing"'));
    copy.fields.applies_to = "both";
    assert.ok(editor.sideMarkup(copy).includes(cost(5)), "two scenes, two versions and a comparison, even without a local snapshot");
    await replay();
    const second = editor.sideMarkup(copy);
    assert.ok(second.includes(text("workbench.skill-improve.col-live")) && !second.includes(text("workbench.skill-improve.col-source")));
    const path = "/projects/p/api/skills/trial";
    assert.deepEqual(requests, [
      { path, body: { scope: "project", source, fields, case: known } },
      { path, body: { scope: "project", skill_id: "installed-copy", fields: { ...fields, applies_to: "both" }, case: known } },
    ]);
  }
});
