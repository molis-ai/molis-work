import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEMO_PROJECT_ID, LocalProjectDatabase} from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

// A Goal's inputs have one entry (artifact-positioning 五.1, 「合成一种入口」): 「加输入…」 lists what the project holds, and
// the person chooses whether the Goal follows the original or fixes this version.
test("「加输入…」 on a Goal takes a document either following the original or as a version fixed now, into one list", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId, homeDirectory, goals } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  const pages = openPagesStore(homeDirectory, projectId!);
  const [fixed, followed] = (() => {
    try { return [pages.create({ title: "访谈纪要", body: { type: "doc", content: [] } }), pages.create({ title: "竞品清单", body: { type: "doc", content: [] } })]; }
    finally { pages.close(); }
  })();
  // A Goal's work view is reached by a link that names it (`openView=work`), as placement's and the Feed's links do: the Frame's
  // 打开工作区 is gone with the Goal's terminal (decision 77; specs/slimming-and-unified-permissions §65).
  const goal = `/projects/${projectId}/?openPlugin=goals&openItem=V1&openView=work`;
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: origin + goal }, sessionId));
    await goals.clientReady();
    await goals.waitFor("Boolean(document.querySelector('[data-goal-view=\"V1\"] [data-goal-materials-entry]'))", 15_000);
    await goals.click('[data-goal-view="V1"] [data-goal-materials-entry]');
    await goals.waitFor("[...document.querySelectorAll('[data-goal-inputs] [data-placement-input-add]')].some(button => button.getClientRects().length)", 10_000);
  };
  const add = async (title: string, mode: "live" | "fixed") => {
    await goals.click("[data-goal-inputs] [data-placement-input-add]");
    await waitFor("document.querySelector('dialog.placement-dialog')?.open === true", 15_000);
    // The project's own items are offered, the documents among them.
    await evaluate(`(() => { const row = [...document.querySelectorAll('dialog.placement-dialog .placement-choice')].find(label => label.querySelector('strong')?.textContent === ${JSON.stringify(title)});
      row.querySelector('input').checked = true;
      document.querySelector('dialog.placement-dialog input[name=mode][value=${mode}]').checked = true; })()`);
    await click("dialog.placement-dialog [data-placement-confirm]");
    await waitFor("!document.querySelector('dialog.placement-dialog')", 15_000);
  };

  await open();
  assert.match(await goals.evaluate<string>("document.querySelector('[data-goal-inputs]').innerText"), /还没有输入|跟着原文|固定的第/);
  await add("访谈纪要", "fixed");
  await add("竞品清单", "live");

  // After the Goal is read again, both are in one list, each saying which way the Goal takes it.
  await open();
  await goals.waitFor(`(document.querySelector('[data-goal-inputs]')?.innerText || '').includes('访谈纪要') && (document.querySelector('[data-goal-inputs]')?.innerText || '').includes('竞品清单')`, 15_000);
  const list = await goals.evaluate<string>("document.querySelector('[data-goal-inputs] .bound-list').innerText");
  assert.match(list, /访谈纪要[\s\S]*固定的第 1 版|固定的第 1 版[\s\S]*访谈纪要/);
  assert.equal(await goals.evaluate(`Boolean(document.querySelector('[data-goal-inputs] [data-placement-material][data-placement-id="${followed.id}"] [data-placement-input-mode="live"]'))`), true);
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-goal-inputs] [data-placement-input-fixed]').length"), 1);
  assert.equal(await goals.evaluate(`Boolean(document.querySelector('[data-goal-inputs] [data-placement-material][data-placement-id="${fixed.id}"]'))`), false, "the fixed document is a version, not a followed object");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await goals.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);

  // A fixed input can be taken off the Goal from the same list; the version stays in the 成果库.
  await goals.click("[data-goal-inputs] [data-placement-input-fixed] [data-placement-input-remove]");
  await goals.waitFor("!document.querySelector('[data-goal-inputs] [data-placement-input-fixed]')", 10_000);
  const left = await evaluate<{ items: unknown[]; next_cursor: string | null }>(`fetch('/projects/${projectId}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/V1/artifact-inputs').then(r => r.json())`);
  assert.deepEqual([left.items, left.next_cursor], [[], null]);
});

// An input an Agent only proposed reads 「待确认」 on the Goal, and the person decides it right there (specs/archive/repository-anti-corruption §1, 2026-10-10).
test("a proposed input on a Goal reads 待确认 and is accepted or removed from the same list", { timeout: 120_000 }, async t => {
  const seed = async (databasePath: string, projectId?: string) => {
    await seedDemoGoals(databasePath, projectId);
    const store = new LocalProjectDatabase(databasePath);
    try {
      for (const item of ["item-accept", "item-remove"]) new GoalProjectApplication(store).goalInputs.register({ binding_id: `binding-${item}`, project_id: projectId ?? DEMO_PROJECT_ID,
        goal_id: "V1", input_name: `来源 ${item}`, source_type: "feed_item", source_ref: `feed-item:${item}`, snapshot_digest: `sha256:${"d".repeat(64)}`, state: "proposed",
        reason: "从 Feed Item 创建 Goal 时提议该输入", created_by: "runtime:promoter:session", created_at: "2026-10-10T00:00:00.000Z" });
    } finally { store.close(); }
  };
  const b = await openGoalBrowser(t, "seeded", seed, null); if (!b) return;
  const { command, sessionId, evaluate, navigate, origin, projectId, goals } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  const openInputs = async () => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=goals&openItem=V1&openView=work` }, sessionId));
    await goals.clientReady();
    await goals.waitFor("Boolean(document.querySelector('[data-goal-view=\"V1\"] [data-goal-materials-entry]'))", 15_000);
    await goals.click('[data-goal-view="V1"] [data-goal-materials-entry]');
  };
  await openInputs();
  const row = (item: string) => `[data-goal-inputs] [data-placement-input-binding="binding-${item}"]`;
  await goals.waitFor(`Boolean(document.querySelector('${row("item-accept")} [data-placement-input-accept]')?.getClientRects().length)`, 10_000);

  // Pending, in words, with the two controls; never the raw state.
  assert.equal(await goals.evaluate(`document.querySelector('${row("item-accept")} [data-placement-input-state]').textContent`), "待确认");
  assert.equal(await goals.evaluate(`document.querySelector('${row("item-accept")} [data-placement-input-accept]').textContent`), "认可这条输入");
  assert.equal(await goals.evaluate(`document.querySelector('${row("item-accept")} [data-placement-input-release]').textContent`), "移除");
  assert.doesNotMatch(await goals.evaluate<string>("document.querySelector('[data-goal-inputs]').innerText"), /proposed|confirmed/);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await goals.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);

  // Accepting reads 已确认 in place and takes the controls away.
  await goals.click(`${row("item-accept")} [data-placement-input-accept]`);
  await goals.waitFor(`document.querySelector('${row("item-accept")} [data-placement-input-state]')?.textContent === '已确认'`, 10_000);
  assert.equal(await goals.evaluate(`Boolean(document.querySelector('${row("item-accept")} [data-placement-input-accept], ${row("item-accept")} [data-placement-input-release]'))`), false);
  assert.equal(await goals.evaluate(`document.querySelector('${row("item-remove")} [data-placement-input-state]').textContent`), "待确认", "the other proposal is untouched");

  // Reopen the list and verify the accepted state came back from storage before removing the other proposal.
  await openInputs();
  await goals.waitFor(`Boolean(document.querySelector('${row("item-accept")} [data-placement-input-state="confirmed"]'))`, 10_000);
  await goals.click(`${row("item-remove")} [data-placement-input-release]`);
  await goals.waitFor(`!document.querySelector('${row("item-remove")}')`, 10_000);

  // The Goal's own record agrees after it is read again.
  const html = await evaluate<string>(`fetch('/projects/${projectId}/api/goals/V1/document').then(r => r.text())`);
  assert.match(html, /binding-item-accept"[\s\S]*?data-placement-input-state="confirmed">已确认</);
  assert.doesNotMatch(html, /binding-item-remove/);
});

// Files retirement S5 (specs/batch-06-shared-tools/materials-ui-contract §1, SSC-28): a file of the project's folders taken by a Goal.
// Followed, the Goal keeps the digest of what was read and says so when the file changes; fixed, the platform's materials service fixes
// that version and the Goal keeps only its version, listed with no path and taken off from the same list.
test("BSH-08 SSC-28 a Goal follows a project-folder file with what was read, and keeps a version the materials service fixed", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded"); if (!b) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId, homeDirectory, web, goals } = b;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  const directory = join(homeDirectory, "goal-folder");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "跟进.txt"), "第一版\n");
  await writeFile(join(directory, "定稿.txt"), "定下来的话\n");
  await setProjectDefaultFolder(web, projectId!, directory);
  const shown = (selector: string) => `Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`;
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=goals&openItem=V1&openView=work` }, sessionId));
    await goals.clientReady();
    const item = '[data-goal-view="V1"]:not([hidden])';
    const entry = `${item} [data-goal-materials-entry]:not([hidden] *)`;
    const info = `${item} [data-goal-info]:not([open]) > summary:not([hidden] *)`;
    await goals.waitFor(`${shown(entry)} || ${shown(info)}`, 15_000);
    if (!await goals.evaluate(shown(entry))) await goals.click(info);
    await goals.waitFor(shown(entry));
    await goals.click(entry);
    await goals.waitFor("[...document.querySelectorAll('[data-goal-inputs] [data-placement-input-add]')].some(button => button.getClientRects().length)", 10_000);
  };
  const add = async (title: string, mode: "live" | "fixed") => {
    await goals.click("[data-goal-inputs] [data-placement-input-add]");
    await waitFor(`[...document.querySelectorAll('dialog.placement-dialog .placement-choice strong')].some(item => item.textContent === ${JSON.stringify(title)})`, 15_000);
    await evaluate(`(() => { const row = [...document.querySelectorAll('dialog.placement-dialog .placement-choice')].find(label => label.querySelector('strong')?.textContent === ${JSON.stringify(title)});
      row.querySelector('input').checked = true;
      document.querySelector('dialog.placement-dialog input[name=mode][value=${mode}]').checked = true; })()`);
    await click("dialog.placement-dialog [data-placement-confirm]");
    await waitFor("!document.querySelector('dialog.placement-dialog') || Boolean(document.querySelector('dialog.placement-dialog [role=alert], dialog.placement-dialog .placement-dialog-error')?.textContent)", 15_000);
    assert.equal(await evaluate("document.querySelector('dialog.placement-dialog')?.innerText ?? ''"), "", "the dialog closes once the input is taken");
  };

  await open();
  await add("跟进.txt", "live");
  await add("定稿.txt", "fixed");
  const goalPage = async () => evaluate<string>(`fetch('/projects/${projectId}/api/goals/V1/document').then(r => r.text())`);
  // What was read is kept as the digest of the file's content; the fixed version is kept by its version alone, with no path on the page.
  assert.match(await goalPage(), /data-placement-input-digest="sha256:[0-9a-f]{64}"/);
  assert.match(await goalPage(), /data-placement-snapshot="\[&quot;[^&]+&quot;,1\]"[\s\S]*?<strong>定稿\.txt<\/strong><span class="goal-input-mode" data-placement-input-mode="fixed">固定的这一版/);
  assert.doesNotMatch(await goalPage(), /goal-folder/, "no folder path reaches the Goal's page");

  // The followed file changes: the Goal says so and still reads it; the fixed version is untouched and readable.
  await writeFile(join(directory, "跟进.txt"), "第二版\n");
  await writeFile(join(directory, "定稿.txt"), "后来又改了\n");
  await open();
  await goals.waitFor("(document.querySelector('[data-goal-inputs] [data-placement-material][data-placement-kind=\"workspace_file\"] [data-placement-material-state]')?.textContent ?? '').includes('原文已改动')", 15_000);
  await goals.waitFor("document.querySelector('[data-goal-inputs] [data-placement-snapshot]')?.dataset.placementFilled === '1'", 10_000);
  await goals.waitFor("!document.querySelector('[data-goal-inputs] [data-placement-snapshot]').classList.contains('is-gone')", 10_000);
  assert.equal(await goals.evaluate("document.querySelector('[data-goal-inputs] [data-placement-snapshot] [data-placement-snapshot-state]').textContent"), "");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  assert.equal(await goals.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);

  // Taken off from the same list; the Goal no longer lists it after it is read again.
  await goals.click("[data-goal-inputs] [data-placement-snapshot] [data-placement-input-release]");
  await goals.waitFor("!document.querySelector('[data-goal-inputs] [data-placement-snapshot]')", 10_000);
  assert.doesNotMatch(await goalPage(), /data-placement-snapshot=/);

  // AC-T4-01: the workbench marks the change, opens the real file, and accepts the reviewed version via the keyboard.
  const review = '[data-goal-view="V1"] [data-event-reader-root]:not([hidden]) [data-source-review-pending="1"] [data-placement-source-review]:not([hidden] *)';
  const reviewShown = shown(review);
  await goals.waitFor(reviewShown);
  await goals.click(review);
  await click("dialog.placement-dialog [data-placement-source-open]");
  await waitFor("document.querySelector('[data-side-materials-window]')?.textContent === " + JSON.stringify("第二版\n"), 15_000);
  await open();
  await goals.waitFor(reviewShown);
  await goals.click(review);
  await waitFor("Boolean(document.querySelector('dialog.placement-dialog [data-placement-confirm]'))", 10_000);
  await evaluate("document.querySelector('dialog.placement-dialog [data-placement-confirm]').focus()");
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", {
    type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}),
  }, sessionId);
  await waitFor("!document.querySelector('dialog.placement-dialog') || Boolean(document.querySelector('dialog.placement-dialog [role=alert]')?.textContent)", 15_000);
  assert.equal(await evaluate("document.querySelector('dialog.placement-dialog')?.innerText ?? ''"), "");
  await goals.waitFor("!document.querySelector('[data-source-review-pending]')", 10_000);
  assert.equal(await goals.evaluate("Boolean(document.querySelector('[data-source-review-pending]'))"), false);
  await open();
  await goals.waitFor("Boolean(document.querySelector('[data-goal-inputs] [data-placement-material][data-placement-filled]'))");
  assert.equal(await goals.evaluate("Boolean(document.querySelector('[data-source-review-pending]'))"), false);
});
