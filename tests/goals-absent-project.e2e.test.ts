import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { createProjectWithoutGoals } from "./fixtures/goals-agreement.js";

// ac-trust T3b (RAC-400, specs/archive/repository-anti-corruption/slices/ac-trust-install.md §3.4.1), in a real browser: the person took back the
// agreement that keeps Goals in every project, and a project made after that has no Goals. Its page opens on its home and offers no Goals;
// a link to a Goal opens nothing; Goals is one to add again from the plugin list, and added, it opens as in any other project.

const RECORD_ERRORS = "window.__errors = []; addEventListener('error', event => window.__errors.push(String(event.message))); addEventListener('unhandledrejection', event => window.__errors.push(String(event.reason)));";

// BCC-09: this is the old brief link shape after its owner was removed (`?openPlugin=goals&openItem=…`): it opens no dialog and
// writes nothing. The contextual half of BCC-09 is tests/contextual-interaction.test.ts; the brief HTML click-through is not
// generated in this file.
test("RAC-400 a project without Goals opens on its home, offers no Goals and opens no Goal from a link, without a page error", { timeout: 240_000 }, async t => {
  let project!: Awaited<ReturnType<typeof createProjectWithoutGoals>>;
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { project = await createProjectWithoutGoals(home, undefined, ["pages"]); },
  });
  if (!b) return;
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: RECORD_ERRORS }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project.project_id}/?openPlugin=goals&openItem=goal-x` }, b.sessionId));
  await b.waitFor("Boolean(document.querySelector('[data-plugin-tile]'))");
  const page = await b.evaluate<{ surface: string | null; tile: string | null; open: number; goalNodes: number; errors: string[] }>(`new Promise(resolve => setTimeout(() => resolve({
    surface: document.querySelector('[data-desktop-surface]')?.getAttribute('data-desktop-surface') ?? null,
    tile: document.querySelector('[data-plugin-tile="goals"]')?.className ?? null,
    open: document.querySelectorAll('dialog[open]').length,
    goalNodes: document.querySelectorAll('iframe[data-plugin-frame="goals"], #molis-work-data, [data-goal-canvas-shell], [data-goal-frame-surface], [data-create-dialog], [data-goal-trash-dialog]').length,
    errors: window.__errors }), 1500))`);
  assert.equal(page.surface, "home", "the page opens on the project's home");
  assert.match(page.tile ?? "", /is-available/, "Goals is one to add, not one the project has");
  assert.equal(page.open, 0, "the link opened no dialog");
  assert.equal(page.goalNodes, 0, "an absent owner supplies no Goal data, canvas or dialogs");
  // PEQ-07 (as the user changed it on 2026-11-22, specs/screen-polish §八之二「新项目」): the empty Project Home says so in one line and
  // gives three places to begin (bring material, start a piece of work, add a plugin), the first one primary, with zero Goal words.
  await b.waitFor("Boolean(document.querySelector('[data-home-group=\"start\"] [data-home-control=\"picker\"]'))");
  const homeStart = await b.evaluate<{ text: string; entries: string[]; primary: string[] }>(`(() => {
    const start = document.querySelector('[data-home-group="start"]');
    const steps = [...start.querySelectorAll('.mw-first-page__step')].map(step => step.querySelector('a,button'));
    const name = node => node?.getAttribute('data-home-start') || node?.getAttribute('data-home-control') || '';
    return { text: start?.textContent || '', entries: steps.map(name), primary: steps.filter(node => node?.classList.contains('mw-btn--primary')).map(name) };
  })()`);
  assert.deepEqual(homeStart.entries, ["bring", "write", "picker"], "PEQ-07: three places to begin");
  assert.deepEqual(homeStart.primary, ["bring"], "PEQ-07: one primary button, the first entry");
  assert.doesNotMatch(homeStart.text, /goal|目标/i, "PEQ-07: zero Goal wording on Project Home when Goals is absent");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-home-group^=\"outline:\"]').length"), 0, "POLISH-78: no progress section without a plugin that declares one");
  await b.click('[data-home-group="start"] [data-home-control="picker"]');
  await b.waitFor("document.querySelector('[data-plugin-picker-popover]')?.hidden === false");
  await b.click('[data-plugin-picker-toggle]');
  assert.equal((await b.web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins")).projects.find(row => row.project_id === project.project_id)!.plugins.includes("goals"), false);
  assert.deepEqual(page.errors, [], "the page's program did not fail");
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project.project_id}/` }, b.sessionId));
  await b.click('[data-plugin-strip] [data-plugin-id="pages"]');
  await b.waitFor("document.body.dataset.desktopSurface === 'pages'");
  await b.reloadPage();
  await b.waitFor("document.body.dataset.desktopSurface === 'pages'");
  assert.deepEqual(await b.evaluate("window.__errors"), [], "personal navigation and its restored tab remain usable without Goals");
});

test("RAC-400 Goals added again from the plugin list to a project without it opens as in any other project, and takes the lock off again", { timeout: 240_000 }, async t => {
  let project!: Awaited<ReturnType<typeof createProjectWithoutGoals>>;
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { project = await createProjectWithoutGoals(home); },
  });
  if (!b) return;
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: RECORD_ERRORS }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project.project_id}/` }, b.sessionId));
  await b.waitFor("Boolean(document.querySelector('[data-plugin-tile=\"goals\"]'))");
  await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] [data-plugin-toggle]').click(); true");
  await b.waitFor("!document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-busy') && !document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-available') && Boolean(document.querySelector('[data-work-surface=\"goals\"]'))");
  assert.equal((await b.web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins")).projects.find(row => row.project_id === project.project_id)!.plugins.includes("goals"), true);
  assert.equal(await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] [data-plugin-toggle]').disabled"), false,
    "the agreement was taken back, so the project may remove it again");
  await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] > .plugin-rail-item').click(); true");
  await b.waitFor("document.querySelector('[data-desktop-surface]')?.getAttribute('data-desktop-surface') === 'goals'");
  await b.goals.clientReady();
  assert.deepEqual(await b.evaluate("window.__errors"), [], "the page's program did not fail");
  await b.goals.evaluate("document.querySelector('[data-create-dialog][open]')?.close(); true");
  await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] [data-plugin-toggle]').click(); true");
  await b.waitFor("document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-confirming')");
  assert.match(await b.evaluate<string>("document.querySelector('[data-plugin-tile=\"goals\"] .plugin-rail-confirm')?.textContent || ''"), /数据保留/, "PEQ-02: confirmation line explains data is kept");
  await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] [data-plugin-toggle]').click(); true");
  await b.waitFor("!document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-busy') && document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-available') && document.body.dataset.desktopSurface === 'home'");
  await b.waitFor("Boolean(document.querySelector('[data-toast] [data-toast-action]'))");
  const removeReceipt = await b.evaluate<{ toast: string; retained: string }>(`({
    toast: document.querySelector('[data-toast]')?.textContent || '',
    retained: document.querySelector('[data-plugin-tile="goals"] [data-plugin-retained]')?.textContent || '',
  })`);
  assert.match(removeReceipt.toast, /已移除.*数据保留/, "PEQ-02: remove toast confirms data retention");
  assert.match(removeReceipt.retained, /数据已保留/, "PEQ-02: removed tile shows Data kept badge");
  assert.equal((await b.web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins")).projects.find(row => row.project_id === project.project_id)!.plugins.includes("goals"), false);
  assert.equal(await b.evaluate("document.querySelectorAll('iframe[data-plugin-frame=\"goals\"], #molis-work-data, [data-goal-canvas-shell], [data-goal-frame-surface], [data-create-dialog], [data-goal-trash-dialog]').length"), 0);
  assert.deepEqual(await b.evaluate("window.__errors"), [], "taking Goals away also keeps the platform page usable");
  // PEQ-02: clicking Undo on the remove toast adds Goals back and displays the re-add receipt.
  await b.evaluate("document.querySelector('[data-toast] [data-toast-action]').click(); true");
  await b.waitFor("!document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-busy') && !document.querySelector('[data-plugin-tile=\"goals\"]').classList.contains('is-available') && Boolean(document.querySelector('[data-work-surface=\"goals\"]'))");
  await b.waitFor("/已加回/.test(document.querySelector('[data-toast]')?.textContent || '')");
  assert.equal(await b.evaluate("Boolean(document.querySelector('[data-plugin-tile=\"goals\"] [data-plugin-retained]'))"), false, "PEQ-02: Data kept badge clears on re-add");
  await b.evaluate("document.querySelector('[data-plugin-tile=\"goals\"] > .plugin-rail-item').click(); true");
  await b.waitFor("document.body.dataset.desktopSurface === 'goals'");
  await b.goals.clientReady();
  await b.goals.waitFor("Boolean(document.querySelector('#molis-work-data'))");
  assert.equal((await b.web.get<{ projects: { project_id: string; plugins: string[] }[] }>("/api/settings/project-plugins")).projects.find(row => row.project_id === project.project_id)!.plugins.includes("goals"), true);
  assert.deepEqual(await b.evaluate("window.__errors"), [], "adding Goals after removal rebuilds the real owner controller");
});
