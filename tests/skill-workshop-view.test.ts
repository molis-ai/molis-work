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
  const page = {
    root: new EventTarget(), project: "p", view,
    kit: () => ({ catalog: { entries: [entry] }, byKey: new Map([[entry.key, entry]]) }),
    async load() {}, draw() {}, fail(cause: unknown) { throw cause; }, say() {}, show() {},
  };
  const writing = client.skillWriting(page);
  const turns = client.editorTurns(client.writingContext(page));
  const click = async (name: string, value?: string, origin = { isConnected: true }) => {
    if (await writing.leaving(name)) await writing.run(name, value, origin);
  };
  return { view, writing, click, requests, saveCase: (): Promise<void> => turns.saveCase(view.workshop),
    confirm: () => { discard = true; }, confirmations: () => confirmations };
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

const example = { title: "Notes", task: "Write  everything", material: "First\n\nSecond", expected: "A & B" };
async function existingSkill() {
  const ui = writingPage();
  const opening = ui.writing.run("skill-edit", "first", { isConnected: true });
  for (const { path, answer } of ui.requests) answer.resolve(path.endsWith("/cases/list")
    ? { cases: [] } : { name: "Notes", description: "Summarize", body: "Keep all notes", applies_to: "assistant" });
  await opening;
  ui.requests.length = 0;
  await ui.click("sk-case-add");
  const workshop = ui.view.workshop!;
  Object.assign(workshop.caseForm!, example);
  return { ...ui, workshop };
}

for (const repeat of [false, true]) test("An example save keeps later typing and updates that same example, repeated submit " + repeat, async () => {
  const ui = await existingSkill();
  const pending = ui.saveCase();
  const expected = "A & B\n\nKeep  both";
  ui.workshop.caseForm!.expected = expected;
  const repeated = repeat && ui.saveCase();
  assert.equal(ui.requests.length, 1);
  const submitted = { scope: "project", skill_id: "first", ...example };
  assert.deepEqual(ui.requests[0]!.body, submitted);
  ui.requests[0]!.answer.resolve({ ...example, case_id: "saved" });
  await Promise.all([pending, repeated]);
  assert.equal(ui.workshop.caseForm?.expected, expected);
  assert.equal(ui.workshop.cases[0]?.expected, example.expected);
  const next = ui.saveCase();
  assert.deepEqual(ui.requests[1]!.body, { ...submitted, case_id: "saved", expected });
  ui.requests[1]!.answer.resolve({ ...example, expected, case_id: "saved" });
  await next;
  assert.equal(ui.workshop.caseForm, undefined);
  assert.deepEqual(structuredClone(ui.workshop.cases), [{ ...example, expected, case_id: "saved" }]);
});

test("An interrupted example save leaves the current wording ready for retry", async () => {
  const ui = await existingSkill();
  const pending = ui.saveCase();
  const task = "Keep the last  two\nlines.";
  ui.workshop.caseForm!.task = task;
  ui.requests[0]!.answer.reject(new Error("Offline"));
  await pending;
  assert.equal(ui.workshop.caseForm?.task, task);
  assert.ok(ui.workshop.caseErrors.title);
  const next = ui.saveCase();
  assert.deepEqual(ui.requests[1]!.body, { scope: "project", skill_id: "first", ...example, task });
  ui.requests[1]!.answer.resolve({ ...example, task, case_id: "saved" });
  await next;
  assert.equal(ui.workshop.caseForm, undefined);
  assert.deepEqual(structuredClone(ui.workshop.cases), [{ ...example, task, case_id: "saved" }]);
});

test("An example saved after a partial Skill save replaces its local row without a second create", async () => {
  const ui = writingPage();
  await ui.click("skill-new");
  await ui.click("au-self");
  const w = ui.view.workshop!;
  Object.assign(w.fields, { name: "Notes", description: "Summarize", body: "Summarize notes" });
  await ui.click("sk-case-add");
  Object.assign(w.caseForm!, example);
  await ui.saveCase();
  const local = w.cases[0]!;
  assert.equal(local.local, true);
  const saving = ui.writing.run("sk-save");
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  await tick();
  ui.requests[0]!.answer.resolve({ skill_id: "new-skill" });
  await tick();
  ui.requests[1]!.answer.reject(new Error("Offline"));
  await saving;
  assert.equal(w.skill_id, "new-skill");
  assert.ok(w.saveFailure);
  await ui.click("sk-case-edit", local.case_id);
  const retry = ui.saveCase();
  assert.deepEqual(ui.requests[2]!.body, { scope: "project", skill_id: "new-skill", ...example });
  ui.requests[2]!.answer.resolve({ ...example, case_id: "saved" });
  await retry;
  assert.deepEqual(structuredClone(w.cases), [{ ...example, case_id: "saved" }]);
  assert.equal(w.saveFailure, undefined);
  const saveAgain = ui.writing.run("sk-save");
  await tick();
  assert.ok(ui.requests[3]!.path.endsWith("/authored/save"));
  ui.requests[3]!.answer.resolve({ skill_id: "new-skill" });
  await tick();
  assert.equal(ui.requests.length, 4, "no local case left to submit a second time");
  await saveAgain;
});

test("Saving a Skill with an unfinished example returns to its fields without submitting either one", async () => {
  const ui = await existingSkill(), { workshop } = ui;
  workshop.tab = "edit";
  workshop.side = "compare";
  const saving = ui.writing.run("sk-save");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.requests.length, 0);
  await saving;
  assert.equal(workshop.tab, "try");
  assert.equal(workshop.side, "try");
  assert.deepEqual(structuredClone(workshop.caseForm), example);
  await ui.click("sk-case-cancel");
  const retry = ui.writing.run("sk-save");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.requests.length, 1);
  assert.ok(ui.requests[0]!.path.endsWith("/authored/save"));
  ui.requests[0]!.answer.resolve({ skill_id: "first" });
  await retry;
  assert.equal(ui.view.workshop, undefined);
});

test("Changing to another example does not replace the current example's unsaved text", async () => {
  const ui = await existingSkill();
  ui.workshop.cases.push({ case_id: "other", ...example, task: "Other" });
  await ui.click("sk-case-edit", "other");
  assert.equal(ui.workshop.caseForm?.task, example.task);
  await ui.click("sk-case-cancel");
  await ui.click("sk-case-edit", "other");
  assert.equal(ui.workshop.caseForm?.task, "Other");
  assert.deepEqual(ui.requests, []);
});

test("Blank or reverted examples leave the Skill ready to save without writing an example", async () => {
  for (const edit of [false, true]) {
    const ui = await existingSkill();
    await ui.click("sk-case-cancel");
    if (edit) {
      ui.workshop.cases.push({ case_id: "same", ...example });
      await ui.click("sk-case-edit", "same");
      ui.workshop.caseForm!.task = "Changed";
      ui.workshop.caseForm!.task = example.task;
    } else {
      await ui.click("sk-case-add");
      ui.workshop.caseForm!.expected = "  ";
    }
    const saving = ui.writing.run("sk-save");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.requests.length, 1);
    assert.ok(ui.requests[0]!.path.endsWith("/authored/save"));
    ui.requests[0]!.answer.resolve({ skill_id: "first" });
    await saving;
    assert.equal(ui.view.workshop, undefined);
    assert.equal(ui.requests.length, 1);
  }
});

for (const edit of ["same", "other", "rejected"] as const) for (const failed of [false, true]) {
  test("A Skill trial stays with its saved example after " + edit + " edit, trial failure " + failed, async () => {
    const ui = await existingSkill();
    const w = ui.workshop;
    await ui.click("sk-case-cancel");
    w.cases.push({ ...example, case_id: "first" }, { ...example, case_id: "other" });
    const item = edit === "other" ? "other" : "first";
    await ui.click("sk-case-edit", item);
    w.fields.body += " with sources";
    const tick = () => new Promise<void>(resolve => setImmediate(resolve));
    const pending = ui.click("sk-run", "first");
    await tick();
    assert.equal(ui.requests[0]!.path, "/projects/p/api/skills/trial");
    assert.deepEqual((ui.requests[0]!.body as { case: unknown }).case, example);
    const expected = "B  only\nwith names";
    w.caseForm!.expected = expected;
    const saving = ui.saveCase();
    assert.equal(ui.requests[1]!.path, "/projects/p/api/skills/cases/put");
    assert.deepEqual(ui.requests[1]!.body, { scope: "project", skill_id: "first", case_id: item, ...example, expected });
    if (edit === "rejected") ui.requests[1]!.answer.reject(new Error("Save failed"));
    else ui.requests[1]!.answer.resolve({ ...example, case_id: item, expected });
    await saving;
    const result = { cells: [{ consumer: "assistant", side: "editing", output: example.expected, verdict: "match", differences: [] }] };
    if (failed) ui.requests[0]!.answer.reject(new Error("Trial failed"));
    else ui.requests[0]!.answer.resolve(result);
    await pending;
    assert.equal(w.running, undefined);
    assert.equal(ui.requests.length, 2);
    assert.equal(w.cases[0]?.expected, edit === "same" ? expected : example.expected);
    assert.equal(w.caseForm?.expected, edit === "rejected" ? expected : undefined);
    assert.equal(Boolean(w.runFailure), failed && edit !== "same");
    assert.deepEqual(w.trial?.result, failed || edit === "same" ? undefined : result);
    if (edit !== "same") return;
    const again = ui.click("sk-run", "first");
    await tick();
    assert.deepEqual((ui.requests[2]!.body as { case: unknown }).case, { ...example, expected });
    const next = { cells: [{ ...result.cells[0], output: expected }] };
    ui.requests[2]!.answer.resolve(next);
    await again;
    assert.deepEqual(w.trial?.result, next);
    assert.equal(w.runFailure, undefined);
    assert.equal(ui.requests.length, 3);
  });
}

test("A new saved example clears its own earlier Skill trial failure", async () => {
  const ui = await existingSkill();
  const w = ui.workshop;
  await ui.click("sk-case-cancel");
  w.cases.push({ ...example, case_id: "first" }, { ...example, case_id: "other" });
  w.fields.body += " with sources";
  const pending = ui.click("sk-run", "first");
  await new Promise(resolve => setImmediate(resolve));
  ui.requests[0]!.answer.reject(new Error("Trial failed"));
  await pending;
  assert.ok(w.runFailure);
  for (const item of ["other", "first"]) {
    await ui.click("sk-case-edit", item);
    w.caseForm!.expected = "B";
    const saving = ui.saveCase();
    ui.requests.at(-1)!.answer.resolve({ ...example, case_id: item, expected: "B" });
    await saving;
    assert.equal(Boolean(w.runFailure), item !== "first");
  }
});
