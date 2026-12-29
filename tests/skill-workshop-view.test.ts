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

function writingPage() {
  const text = pageTextForPacks("en", [shippedPagePack("workbench", "en")]);
  const requests: Array<{ path: string; body: unknown; answer: PromiseWithResolvers<unknown> }> = [];
  let discard = false;
  let confirmations = 0;
  const client = browserModule("kit/writing", {
    t: { text }, crypto,
    molisWorkPageConfirm: async () => { confirmations++; return discard; },
    molisWorkRequest: (path: string, { body }: { body: unknown }) => {
      const answer = Promise.withResolvers<unknown>();
      requests.push({ path, body: structuredClone(body), answer });
      return answer.promise;
    },
  });
  const view: import("../apps/workbench/src/browser/kit/view.js").View = {
    query: "", kind: "all", group: "all", detail: true, item: "first",
  };
  const entry = { key: "first", kind: "skill", name: "First",
    skill: { ref: { install_id: "notes", skill_id: "first" }, pack: { scope: "project", authored_here: true } } };
  const writing = client.skillWriting({
    root: new EventTarget(), project: "p", view,
    kit: () => ({ catalog: { entries: [entry] }, byKey: new Map([[entry.key, entry]]) }),
    async load() {}, draw() {}, fail(cause: unknown) { throw cause; }, say() {}, show() {},
  });
  const click = async (name: string, value?: string, origin = { isConnected: true }) => {
    if (await writing.leaving(name)) await writing.run(name, value, origin);
  };
  return { view, writing, click, requests, confirm: () => { discard = true; }, confirmations: () => confirmations };
}

test("New Skill asks before replacing the written intent or the edited draft", async () => {
  const ui = writingPage();
  await ui.click("skill-new");
  await ui.click("skill-new");
  assert.equal(ui.confirmations(), 0);
  ui.view.asking!.intent = "Summarize  the meeting\nwith names";
  await ui.click("skill-new");
  assert.equal(ui.view.asking?.intent, "Summarize  the meeting\nwith names");
  ui.confirm();
  await ui.click("skill-new");
  assert.equal(ui.view.asking?.intent, "");
  assert.equal(ui.confirmations(), 2);
  const edit = writingPage();
  await edit.click("skill-new");
  await edit.click("au-self");
  edit.view.workshop!.fields.body = "Names\n\n原文";
  await edit.click("skill-new");
  assert.equal(edit.view.workshop?.fields.body, "Names\n\n原文");
  assert.equal(edit.view.asking, undefined);
  edit.confirm();
  await edit.click("skill-new");
  assert.equal(edit.view.workshop, undefined);
  assert.deepEqual([...ui.requests, ...edit.requests], []);
});

test("A previous Skill edit or copy cannot replace a newer draft with a late read", async () => {
  for (const action of ["skill-edit", "skill-copy"]) for (const failure of [false, true]) {
    const ui = writingPage();
    const origin = { isConnected: true };
    const pending = ui.writing.run(action, "first", origin);
    assert.ok(ui.requests.length);
    await ui.click("skill-new");
    origin.isConnected = false;
    await ui.click("au-self");
    ui.view.workshop!.fields.body = "Keep  my words";
    const fields = { name: "First", description: "Summarize", body: "Prior contents", applies_to: "assistant" };
    for (const { path, answer } of ui.requests) {
      if (failure) answer.reject(new Error("Read interrupted"));
      else if (path.endsWith("/cases/list")) answer.resolve({ cases: [] });
      else answer.resolve(action === "skill-copy" ? { source: { name: "First" }, fields } : fields);
    }
    await pending;
    assert.equal(ui.view.workshop?.fields.body, "Keep  my words");
    assert.equal(ui.view.workshop?.kind, "new");
  }
});

test("An active Skill read still opens the selected text and reports a real read failure", async () => {
  const fields = { name: "First", description: "Summarize", body: "Prior contents", applies_to: "assistant" };
  const ui = writingPage();
  const pending = ui.writing.run("skill-edit", "first", { isConnected: true });
  for (const { path, answer } of ui.requests) answer.resolve(path.endsWith("/cases/list") ? { cases: [] } : fields);
  await pending;
  assert.equal(ui.view.workshop?.fields.body, "Prior contents");
  const copy = writingPage();
  const opening = copy.writing.run("skill-copy", "first", { isConnected: true });
  copy.requests[0]!.answer.reject(new Error("Offline"));
  await assert.rejects(opening, { message: "Offline" });
  assert.equal(copy.view.workshop, undefined);
});
