import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { watchSelfRefresh } from "./fixtures/home-runtime.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SCHEDULE_ACTION_PERMISSIONS, handleScheduleTaskWakeup, scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { molisWorkHostProjectReference, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { openScheduleDatabase } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const scheduleStage = (projectId: string) => `/projects/${projectId}/api/stage/${builtinPluginUuid("schedule")}`;

test("SYS-15 12-06 §5.1 Schedule isolated page creates, edits, pauses, reopens, resumes, and irreversibly deletes with danger confirmation", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome }); if (!browser) return;
  // The stage keeps its new-task chrome on a desktop window; the CI browser can start at a 780px window, where the narrow stage
  // hides the directory chrome (the shard 4 failure). Set the size the test describes before looking for the button.
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("schedule"));
  const api = `/projects/${browser.projectId}/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336`;
  const open = async () => {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
    await browser.surfaceReady(builtinPluginUuid("schedule"));
  };
  await open();
  assert.equal(await child.evaluate("(()=>{try{return Boolean(parent.document)}catch(error){return error.name}})()"), "SecurityError");
  // The stage chrome can still be settling behind the surface's loading flag on a slow runner; wait for the button to be laid out
  // before a real pointer press, rather than pressing a hidden target (the CI shard 4 failure).
  await child.waitFor("document.querySelector('[data-schedule-new]')?.getClientRects().length > 0", 20_000);
  await child.click('[data-schedule-new]');
  await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
  await child.evaluate(`(()=>{const form=document.querySelector('[data-schedule-create-form]');form.elements.title.value='Isolated daily task';form.elements.instructions.value='Read the current project';form.elements.time.value='10:30';})()`);
  await child.click('[data-schedule-create-form] button[type=submit]');
  await child.waitFor("document.querySelector('[data-schedule-task-id]') && document.querySelector('[data-schedule-create-pane]').hidden");
  const tasks = await browser.web.get<{ tasks: Array<{ task_id: string; title: string; enabled: boolean; clock_label: string }> }>(api + '/list');
  assert.equal(tasks.tasks.length, 1); assert.equal(tasks.tasks[0]!.title, 'Isolated daily task');
  await child.click('[data-schedule-task-edit]');
  await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
  await child.evaluate("document.querySelector('[data-schedule-create-form]').elements.title.value='Updated daily task'");
  await child.click('[data-schedule-create-form] button[type=submit]');
  await child.waitFor("document.querySelector('[data-schedule-detail] h1')?.textContent==='Updated daily task' && document.querySelector('[data-schedule-create-pane]').hidden");
  // A daily task's edit offers its time (a one-off task's: BL-schedule-one-off-detail below).
  const timeField = "(()=>{const input=document.querySelector('[data-schedule-create-form]').elements.time;return {disabled:input.disabled,shown:input.closest('.schedule-time-field').getClientRects().length>0};})()";
  await child.click('[data-schedule-task-edit]');
  await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
  assert.deepEqual(await child.evaluate(timeField), { disabled: false, shown: true }, "a daily task's edit shows its time");
  await child.click('[data-schedule-create-close]');
  await child.waitFor("document.querySelector('[data-schedule-create-pane]').hidden");
  await child.click('[data-schedule-new]');
  await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
  assert.deepEqual(await child.evaluate(timeField), { disabled: false, shown: true }, "a new task asks for its time again");
  await child.click('[data-schedule-create-close]');
  await child.waitFor("document.querySelector('[data-schedule-create-pane]').hidden && document.querySelector('[data-schedule-row]')?.getClientRects().length");
  await child.click('[data-schedule-row]');
  await child.waitFor("document.querySelector('[data-schedule-task-enabled-action=false]')?.getClientRects().length");
  await child.click('[data-schedule-task-enabled-action=false]');
  await child.waitFor("document.querySelector('[data-schedule-task-enabled-action=true]')");
  await open();
  // Reload may restore the selected task's detail, where the directory is intentionally collapsed.
  await child.waitFor("document.querySelector('[data-schedule-task-enabled-action=true]') || document.querySelector('[data-schedule-row]')?.getClientRects().length");
  if (!await child.evaluate("Boolean(document.querySelector('[data-schedule-task-enabled-action=true]'))")) await child.click('[data-schedule-row]');
  await child.waitFor("document.querySelector('[data-schedule-task-enabled-action=true]')");
  assert.equal((await browser.web.get<typeof tasks>(api + '/list')).tasks[0]!.enabled, false);
  await child.click('[data-schedule-task-enabled-action=true]');
  await child.waitFor("document.querySelector('[data-schedule-task-enabled-action=false]')");
  // Deleting a task is irreversible (C-08, 12-06 §5.1): requires danger host.confirm with mw-btn--danger + concrete verb (no undo toast).
  await child.click('[data-schedule-task-delete]');
  await child.waitFor("Boolean(document.querySelector('dialog[data-page-dialog=\"confirm\"][data-tone=\"danger\"]')?.open)");
  const dangerText = await child.evaluate<string>("document.querySelector('dialog[data-page-dialog=\"confirm\"] button.mw-btn--danger')?.textContent?.trim() ?? ''");
  assert.ok(dangerText.length > 0 && !/^(确定|提交|Confirm|Submit)$/u.test(dangerText), `expected concrete danger verb, got ${dangerText}`);
  await child.click('dialog[data-page-dialog="confirm"] button[type="button"]');
  await child.waitFor("!document.querySelector('dialog[data-page-dialog=\"confirm\"]')");
  assert.equal((await browser.web.get<typeof tasks>(api + '/list')).tasks.length, 1, "cancelling danger confirmation keeps the task");
  await child.click('[data-schedule-task-delete]');
  await child.waitFor("Boolean(document.querySelector('dialog[data-page-dialog=\"confirm\"][data-tone=\"danger\"]')?.open)");
  await child.click('dialog[data-page-dialog="confirm"] button.mw-btn--danger');
  await child.waitFor("document.querySelector('[data-schedule-empty]')");
  assert.deepEqual((await browser.web.get<typeof tasks>(api + '/list')).tasks, []);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-toast] [data-toast-action]'))"), false, "irreversible delete shows no undo toast");
});

test("SCC-01 96-2: an open task's detail shows the round that just failed and why without a reload; a late answer keeps the newer choice", { timeout: 150_000 }, async t => {
  // The Host is this test's own (no model configured), so the test can reach the project's clock.
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("schedule"));
  const ref = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! });
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: browser.projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const actions = typedActionClient(browser.localHost!.actionClient(ref));
  // One-off tasks due shortly: their rounds run for real (this Home has no model, so each fails and says why). The first is due well
  // after the page is open and its detail read: on a slow runner opening the page took longer than 12 seconds, and the real round
  // landed before the test looked at the detail as it was before. The second keeps the same distance behind the first.
  const soon = async (title: string, seconds: number) => (await actions.invoke(caller, scheduleActions.createTask,
    { title, instructions: "Read the project", repeat: "none", at: new Date(Date.now() + seconds * 1000).toISOString() })).task;
  const first = await soon("First round", 30), second = await soon("Second round", 50);
  const other = (await actions.invoke(caller, scheduleActions.createTask, { title: "Other task", instructions: "Read", time: "06:00" })).task;
  // The project's own clock is told the time has come once it has: the wakeup it starts is the real one.
  const round = async (task: { next_due_at: string | null }) => {
    const due = Date.parse(task.next_due_at!);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now()) + 200));
    await runningPartitionPlatformServices(browser.homeDirectory)!.timer.fire(new Date(due + 1000));
  };
  const row = (id: string) => `[data-schedule-row][data-schedule-task-id="${id}"]`, detail = (id: string) => `[data-schedule-detail="${id}"]`;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("schedule"));
  await child.waitFor(`document.querySelector('${row(first.task_id)}')?.getClientRects().length > 0`, 20_000);
  // Marks this page: a reload would lose it.
  await child.evaluate("window.__scheduleStayed = true");

  await child.click(row(first.task_id));
  await child.waitFor(`!document.querySelector('${detail(first.task_id)}').hidden`);
  assert.equal(await child.evaluate(`document.querySelectorAll('${detail(first.task_id)} .schedule-turn--system').length`), 0);
  const before = { next: await child.evaluate<string>(`document.querySelector('${detail(first.task_id)} .mw-detail-header p').textContent`) };
  await round(first);
  await child.waitFor(`document.querySelector('${detail(first.task_id)} .schedule-turn--system')`, 30_000);
  // A one-off task that ran its time is switched off by Schedule's next pass a few seconds later; the open detail follows that too.
  await child.waitFor(`document.querySelector('${detail(first.task_id)} [data-schedule-task-enabled-action=true]')`, 30_000);
  assert.equal(await child.evaluate("window.__scheduleStayed"), true, "the detail changed in place: the page was not loaded again");
  const shown = await child.evaluate<{ open: boolean; text: string; next: string; resumable: boolean }>(`(() => { const d = document.querySelector('${detail(first.task_id)}');
    return { open: !d.hidden, text: d.querySelector('.schedule-turn--system p').textContent, next: d.querySelector('.mw-detail-header p').textContent, resumable: Boolean(d.querySelector('[data-schedule-task-enabled-action=true]')) }; })()`);
  assert.equal(shown.open, true, "the failed round shows in the detail that was open");
  assert.match(shown.text, /没跑成：\S/, "with the reason it did not run");
  assert.equal(shown.resumable, true, "a one-off task that ran its time is off: the detail offers to turn it back on");
  assert.notEqual(shown.next, before.next, "the detail no longer says the time that has passed");

  // The second task's round lands while the page is read again for it; the person has opened another task by then.
  await child.click(row(second.task_id));
  await child.waitFor(`!document.querySelector('${detail(second.task_id)}').hidden`);
  let held: { requestId: string } | null = null;
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    const paused = event as { requestId: string; request: { url: string } };
    if (!held && new URL(paused.request.url).pathname === scheduleStage(browser.projectId!)) held = paused;
    // The page also reads on its own now (every change through Schedule's actions tells it): a request paused as interception is
    // switched off below is let go by the switch itself, and continuing it then is refused.
    else browser.command("Fetch.continueRequest", { requestId: paused.requestId }, browser.sessionId).catch(() => undefined);
  });
  t.after(off);
  // Hold only the authorized Schedule read. The project guard checks continue normally.
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: `*/projects/${browser.projectId}/*`, resourceType: "Fetch", requestStage: "Request" }] }, browser.sessionId);
  await round(second);
  const deadline = Date.now() + 30_000;
  while (!held && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(held, "the landed round reads the page again");
  await child.click(row(other.task_id));
  await child.waitFor(`!document.querySelector('${detail(other.task_id)}').hidden`);
  await browser.command("Fetch.continueRequest", { requestId: held!.requestId }, browser.sessionId);
  await child.waitFor(`document.querySelector('${detail(second.task_id)} .schedule-turn--system')`, 30_000);
  await browser.command("Fetch.disable", {}, browser.sessionId);
  const after = await child.evaluate<{ open: string[]; selected: string[] }>(`({
    open: [...document.querySelectorAll('[data-schedule-detail]')].filter(d => !d.hidden).map(d => d.dataset.scheduleDetail),
    selected: [...document.querySelectorAll('[data-schedule-row].is-selected')].map(r => r.dataset.scheduleTaskId) })`);
  assert.deepEqual(after, { open: [other.task_id], selected: [other.task_id] }, "the late answer did not take the person's newer choice away");
  assert.equal(await child.evaluate(`document.querySelectorAll('${detail(other.task_id)} .schedule-turn--system').length`), 0, "nothing of the other round is written into it");
  // Opening the second task again shows its failed round.
  await child.click(row(second.task_id));
  await child.waitFor(`!document.querySelector('${detail(second.task_id)}').hidden && document.querySelector('${detail(second.task_id)} .schedule-turn--system')`);
});

test("BL-schedule-one-off-detail editing a real one-off task says the day and time it runs instead of a daily time; a daily task keeps its time", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("schedule"));
  const ref = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! });
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: browser.projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const actions = typedActionClient(browser.localHost!.actionClient(ref));
  // Made the way a risk's review makes one: by Schedule's action, with a day and a time. Nothing on the page is marked by hand.
  const at = new Date(); at.setDate(at.getDate() + 2); at.setHours(14, 35, 0, 0);
  const once = (await actions.invoke(caller, scheduleActions.createTask, { title: "Review the risk", instructions: "Read the risk", repeat: "none", at: at.toISOString() })).task;
  const daily = (await actions.invoke(caller, scheduleActions.createTask, { title: "Morning summary", instructions: "Read the project", time: "10:30" })).task;
  const row = (id: string) => `[data-schedule-row][data-schedule-task-id="${id}"]`, detail = (id: string) => `[data-schedule-detail="${id}"]`;
  const form = `(() => { const form = document.querySelector('[data-schedule-create-form]'), once = form.querySelector('[data-schedule-form-once]');
    return { time: { disabled: form.elements.time.disabled, shown: form.querySelector('.schedule-time-field').getClientRects().length > 0 },
      once: { shown: once.getClientRects().length > 0, when: once.querySelector('[data-schedule-form-once-at]').textContent } }; })()`;
  type Form = { time: { disabled: boolean; shown: boolean }; once: { shown: boolean; when: string } };
  const edit = async (id: string) => {
    await child.click(row(id));
    await child.waitFor(`!document.querySelector('${detail(id)}').hidden`);
    await child.click(`${detail(id)} [data-schedule-task-edit]`);
    await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
    return child.evaluate<Form>(form);
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("schedule"));
  await child.waitFor(`document.querySelector('${row(once.task_id)}')?.getClientRects().length > 0`, 20_000);

  const oneOff = await edit(once.task_id);
  assert.deepEqual(oneOff.time, { disabled: true, shown: false }, "the daily time is left out of a one-off task's edit");
  assert.equal(oneOff.once.shown, true, "the edit says when the one-off task runs");
  assert.match(oneOff.once.when, /14:35/u, "with its time");
  assert.ok(oneOff.once.when.includes(String(at.getDate())), `and its day (${oneOff.once.when})`);
  // Saving the edit keeps the task one-off at its time.
  await child.evaluate("document.querySelector('[data-schedule-create-form]').elements.title.value='Review the risk again'");
  await child.click('[data-schedule-create-form] button[type=submit]');
  await child.waitFor(`document.querySelector('${detail(once.task_id)} h1')?.textContent === 'Review the risk again' && document.querySelector('[data-schedule-create-pane]').hidden`);
  const saved = (await actions.invoke(caller, scheduleActions.list, {})).tasks.find(task => task.task_id === once.task_id)!;
  assert.deepEqual({ repeat: saved.repeat, run_at: saved.run_at }, { repeat: "none", run_at: at.toISOString() });

  const repeating = await edit(daily.task_id);
  assert.deepEqual(repeating, { time: { disabled: false, shown: true }, once: { shown: false, when: "" } }, "a daily task's edit keeps its own time");
  assert.equal(await child.evaluate<string>("document.querySelector('[data-schedule-create-form]').elements.time.value"), "10:30");
});

test("91B-2 Schedule asks the daily time in its own box, says its statuses quietly and steps paused rows back", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("schedule"));
  const ref = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! });
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: browser.projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const actions = typedActionClient(browser.localHost!.actionClient(ref));
  const daily = async (title: string, time: string) => (await actions.invoke(caller, scheduleActions.createTask, { title, instructions: "Read the project", time, notify_important: true })).task;
  const running = await daily("Running task", "06:00"), paused = await daily("Paused task", "07:00"), updated = await daily("Updated task", "08:00");
  await actions.invoke(caller, scheduleActions.setTaskEnabled, { task_id: paused.task_id, enabled: false });
  // An important round the person has not opened: the row says 有更新, in quiet words (amber is for what waits on the person).
  const scheduleStorage = openScheduleDatabase(browser.homeDirectory, browser.projectId!);
  try {
    await handleScheduleTaskWakeup(scheduleStorage.db, updated.task_id, { run: async () => ({ text: "Two risks got worse this week.", important: true }) });
  } finally { scheduleStorage.close(); }
  const row = (id: string) => `[data-schedule-row][data-schedule-task-id="${id}"]`;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("schedule"));
  await child.waitFor(`document.querySelector('${row(updated.task_id)}')?.getClientRects().length > 0`, 20_000);
  const rows = await child.evaluate<Record<string, { dimmed: boolean; state: string; color: string }>>(`Object.fromEntries([${[running, paused, updated].map(task => JSON.stringify(task.task_id)).join(",")}].map(id => {
    const r = document.querySelector('[data-schedule-row][data-schedule-task-id="' + id + '"]');
    return [id, { dimmed: r.hasAttribute('data-dimmed'), state: r.querySelector('[data-schedule-row-status]').dataset.mwState, color: getComputedStyle(r.querySelector('strong')).color }];
  }))`);
  assert.deepEqual([rows[running.task_id]!.dimmed, rows[paused.task_id]!.dimmed, rows[updated.task_id]!.dimmed], [false, true, false], "only the paused row steps back");
  assert.deepEqual([rows[running.task_id]!.state, rows[paused.task_id]!.state, rows[updated.task_id]!.state], ["ready", "paused", "unread"], "the rings still tell them apart");
  assert.notEqual(rows[paused.task_id]!.color, rows[running.task_id]!.color, "the paused row's title is quieter");
  assert.equal(await child.evaluate<number>("document.querySelectorAll('[data-schedule-list] .mw-status--attention, [data-schedule-list] .mw-status--progress').length"), 0,
    "no amber and no coloured word for a task at rest or an update to read");

  // The daily time is the page's own box: no system time field, three times a press away, and what is typed read as a time of day.
  await child.click("[data-schedule-new]");
  await child.waitFor("!document.querySelector('[data-schedule-create-pane]').hidden");
  const box = "document.querySelector('[data-schedule-create-form]').elements.time";
  const pressed = `[...document.querySelectorAll('[data-schedule-create-form] [data-schedule-time-choice]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.scheduleTimeChoice)`;
  assert.deepEqual(await child.evaluate(`({ native: Boolean(document.querySelector('[data-schedule-create-form] input[type=time]')), value: ${box}.value, pressed: ${pressed} })`),
    { native: false, value: "09:00", pressed: ["09:00"] });
  await child.click('[data-schedule-create-form] [data-schedule-time-choice="18:00"]');
  assert.deepEqual(await child.evaluate(`({ value: ${box}.value, pressed: ${pressed} })`), { value: "18:00", pressed: ["18:00"] });
  await child.evaluate(`(() => { const form = document.querySelector('[data-schedule-create-form]'); form.elements.title.value = 'Typed time'; form.elements.instructions.value = 'Read';
    ${box}.value = '25:00'; ${box}.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await child.click("[data-schedule-create-form] button[type=submit]");
  await child.waitFor(`${box}.validationMessage.includes('9:30')`);
  assert.equal(await child.evaluate<boolean>("!document.querySelector('[data-schedule-create-pane]').hidden"), true, "a time that is not one keeps the form open");
  assert.equal((await actions.invoke(caller, scheduleActions.list, {})).tasks.length, 3, "and creates nothing");
  await child.evaluate(`(() => { ${box}.value = '730'; ${box}.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await child.evaluate<string>(`${box}.validationMessage`), "", "typing again clears what was said");
  await child.click("[data-schedule-create-form] button[type=submit]");
  await child.waitFor("document.querySelector('[data-schedule-create-pane]').hidden");
  const made = (await actions.invoke(caller, scheduleActions.list, {})).tasks.find(task => task.title === "Typed time");
  assert.equal(made?.clock_label, "07:30", "730 is half past seven");
  // The page opens the task it made: its detail says the time as the box wrote it.
  await child.waitFor(`document.querySelector('[data-schedule-detail="${made!.task_id}"]')?.hidden === false`);
  assert.equal(await child.evaluate<string>(`document.querySelector('[data-schedule-detail="${made!.task_id}"] [data-schedule-task-time]').value`), "07:30");
});

test("BL-schedule-view-refresh-followups the open page follows changes made through actions and one made before its first check; a read that answers late draws nothing; reads of its own leave an unread task unread", { timeout: 150_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("schedule"));
  const ref = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId: browser.projectId! });
  // The changes below come through Schedule's actions as the Assistant's or an MCP client's would, not through the page.
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: browser.projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const actions = typedActionClient(browser.localHost!.actionClient(ref));
  const daily = async (title: string, time: string) => (await actions.invoke(caller, scheduleActions.createTask, { title, instructions: "Read the project", time, notify_important: true })).task;
  const alpha = await daily("Alpha", "06:00"), beta = await daily("Beta", "07:00");
  const rename = (task: typeof alpha, title: string) => actions.invoke(caller, scheduleActions.updateTask, { task_id: task.task_id, title, instructions: "Read the project", time: task.clock_label, notify_important: true });
  const row = (id: string) => `[data-schedule-row][data-schedule-task-id="${id}"]`, detail = (id: string) => `[data-schedule-detail="${id}"]`;
  const titled = (id: string, title: string) => `document.querySelector('${row(id)} strong')?.textContent === ${JSON.stringify(title)}`;
  const within = <T>(value: Promise<T>, what: string) => Promise.race([value, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(what)), 20_000))]);

  // Requests are held by the test where it says so; every other one goes on. A request paused as interception is switched off is
  // let go by the switch itself, and continuing it then is refused.
  let hold: ((requestId: string) => void) | null = null, holds: (url: URL) => boolean = () => false;
  const holding = (which: (url: URL) => boolean) => new Promise<string>(resolve => { holds = which; hold = resolve; });
  const release = (requestId: string) => browser.command("Fetch.continueRequest", { requestId }, browser.sessionId);
  t.after(browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    const paused = event as { requestId: string; request: { url: string } };
    const take = hold;
    if (take && holds(new URL(paused.request.url))) { hold = null; take(paused.requestId); }
    else release(paused.requestId).catch(() => undefined);
  }));
  t.after(() => browser.command("Fetch.disable", {}, browser.sessionId).then(() => undefined, () => undefined));

  // Hold the sole stream before the Host receives its cursor. The page has already drawn Alpha when the action renames it.
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/events", requestStage: "Request" }] }, browser.sessionId);
  const checked = holding(url => url.pathname === "/api/events");
  const loading = browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
  await loading;
  await browser.surfaceReady(builtinPluginUuid("schedule"));
  await child.waitFor(`document.querySelector('${row(alpha.task_id)}')?.getClientRects().length > 0`, 20_000);
  await child.evaluate("window.__scheduleStayed = true");
  const first = await within(checked, "the shell did not attach its event stream");
  assert.equal(await child.evaluate<string>(`document.querySelector('${row(alpha.task_id)} strong').textContent`), "Alpha", "the page was drawn before the rename");
  await rename(alpha, "Alpha renamed");
  await release(first);
  await child.waitFor(titled(alpha.task_id, "Alpha renamed"), 20_000);

  // Keep a real list answer in flight while the person changes a task.
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: `*/projects/${browser.projectId}/*`, resourceType: "Fetch", requestStage: "Response" }] }, browser.sessionId);
  const stageRead = (url: URL) => url.pathname === scheduleStage(browser.projectId!);

  // ③ A read of its own starts (Beta renamed through an action, ①) and its answer, with Alpha still on, is held. Meanwhile the
  // person pauses Alpha and the page reads again for it. The held answer then arrives late and must not draw Alpha on again.
  await child.click(row(alpha.task_id));
  await child.waitFor(`!document.querySelector('${detail(alpha.task_id)}').hidden`);
  const background = holding(stageRead);
  await rename(beta, "Beta v1");
  const late = await within(background, "a change made through an action did not read the open page again");
  await child.click(`${detail(alpha.task_id)} [data-schedule-task-enabled-action=false]`);
  await child.waitFor(`document.querySelector('${detail(alpha.task_id)} [data-schedule-task-enabled-action=true]')`);
  await child.evaluate(`window.__staleDrawn = 0; window.__watching = setInterval(() => {
    if (!document.querySelector('${detail(alpha.task_id)} [data-schedule-task-enabled-action=true]')) window.__staleDrawn++; }, 5)`);
  await release(late);
  await child.waitFor(titled(beta.task_id, "Beta v1"), 20_000);
  await child.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await child.evaluate<number>("(clearInterval(window.__watching), window.__staleDrawn)"), 0, "the late answer drew nothing: Alpha stayed paused");
  assert.equal(await child.evaluate<boolean>(`!document.querySelector('${detail(alpha.task_id)}').hidden && Boolean(document.querySelector('${detail(alpha.task_id)} [data-schedule-task-enabled-action=true]'))`), true,
    "the page shows the newest state, Alpha still open");
  assert.equal((await actions.invoke(caller, scheduleActions.list, {})).tasks.find(task => task.task_id === alpha.task_id)!.enabled, false);

  // ① Alpha turned on again through an action shows on the open page.
  await actions.invoke(caller, scheduleActions.setTaskEnabled, { task_id: alpha.task_id, enabled: true });
  await child.waitFor(`document.querySelector('${detail(alpha.task_id)} [data-schedule-task-enabled-action=false]')`, 20_000);

  // ④ A round of Alpha's says something important while its detail is open: Alpha is unread. The page reads again on its own (a
  // change through an action) and shows the round, but the person has not opened it since: it stays unread.
  const reply = "IMPORTANT: no\n  Something needs a look <today>.  \n";
  const scheduleStorage = openScheduleDatabase(browser.homeDirectory, browser.projectId!);
  try {
    await handleScheduleTaskWakeup(scheduleStorage.db, alpha.task_id,
      { run: async () => ({ text: reply, important: true }) });
  } finally { scheduleStorage.close(); }
  await rename(beta, "Beta v2");
  await child.waitFor(`document.querySelector('${detail(alpha.task_id)} .schedule-turn--assistant') && ${titled(beta.task_id, "Beta v2")}`, 20_000);
  assert.equal(await child.evaluate(`document.querySelector('${detail(alpha.task_id)} .schedule-turn--assistant p').textContent`), reply);
  await child.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.deepEqual(await child.evaluate(`({ open: !document.querySelector('${detail(alpha.task_id)}').hidden,
    detail: document.querySelector('${detail(alpha.task_id)} [data-schedule-detail-status]').dataset.mwState,
    row: document.querySelector('${row(alpha.task_id)} [data-schedule-row-status]').dataset.mwState })`), { open: true, detail: "unread", row: "unread" },
    "the page shows Alpha unread");
  assert.equal((await actions.invoke(caller, scheduleActions.list, {})).tasks.find(task => task.task_id === alpha.task_id)!.unread, true, "and Alpha is still unread");
  assert.equal(await child.evaluate("window.__scheduleStayed"), true, "every change showed in place: the page was not loaded again");

  // A failed ordinary command publishes no self invalidation for Schedule.
  const count = watchSelfRefresh(t, browser.homeDirectory, browser.projectId!);
  const schedule = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
  const beforeFail = await count(schedule);
  await assert.rejects(actions.invoke(caller, scheduleActions.updateTask, {
    task_id: "missing-task-id",
    title: "Nope",
    instructions: "Read",
    time: "08:00",
    notify_important: false,
  }), { code: "schedule.task_not_found" });
  assert.equal(await count(schedule), beforeFail, "a failed ordinary command publishes no refresh");

  await child.evaluate("document.querySelector('[data-schedule-operation-dialog]').showModal()");
  const beforeDialog = await count(schedule);
  await rename(beta, "Beta while dialog open");
  await within((async () => { while (await count(schedule) <= beforeDialog) await new Promise(resolve => setTimeout(resolve, 40)); })(), "invalidation did not publish while operationDialog was open");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await child.evaluate<string>(`document.querySelector('${row(beta.task_id)} strong').textContent`), "Beta v2", "open operationDialog blocks silent refresh");
  await child.evaluate("document.querySelector('[data-schedule-operation-dialog]').close()");
  await child.waitFor(titled(beta.task_id, "Beta while dialog open"), 10_000);

  // Reopening reads the first page once. The stream handshake must not cause a second read.
  let stageReads = 0;
  const connected = Promise.withResolvers<void>();
  const stopStream = browser.on("Network.responseReceived", (event, session) => {
    const url = (event as { response?: { url?: string } }).response?.url;
    if (session === browser.sessionId && url && new URL(url).pathname === "/api/events") connected.resolve();
  });
  await browser.command("Network.enable", {}, browser.sessionId);
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: `*/projects/${browser.projectId}/*`, resourceType: "Fetch", requestStage: "Request" }] }, browser.sessionId);
  const stopCounting = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    const url = new URL((event as { request: { url: string } }).request.url);
    if (stageRead(url)) stageReads += 1;
  });
  try {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("schedule")}` }, browser.sessionId));
    await browser.surfaceReady(builtinPluginUuid("schedule"));
    // Reload may restore Alpha's selected detail (collapsing the directory list), or show its row in the list.
    await child.waitFor(`document.querySelector('${row(alpha.task_id)}')?.getClientRects().length > 0 || document.querySelector('${detail(alpha.task_id)}:not([hidden])')?.getClientRects().length > 0`, 20_000);
    await within(connected.promise.then(() => "open"), "the shell did not reconnect");
    assert.equal(stageReads, 1, "the first authorized list read also supplies the initial rows");
  } finally {
    stopStream(); stopCounting();
  }
});

// Use the real default page of fifty rows. An extra task must survive a refresh even when another task moves to the front.
async function scheduledTasks(t: TestContext, count: number) {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome }); if (!browser) return;
  await browser.setViewport(1440, 900);
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  const plugin = builtinPluginUuid("schedule"), projectId = browser.projectId!;
  const child = await pluginFrameBrowser(t, browser, plugin);
  const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId });
  const caller: ActionCallContext = { actor_id: "browser-test", project_id: projectId, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const actions = typedActionClient(browser.localHost!.actionClient(reference));
  const time = String((new Date().getHours() + 4) % 24).padStart(2, "0") + ":30";
  for (let n = 1; n <= count; n++) {
    await actions.invoke(caller, scheduleActions.createTask, { title: "Digest " + n, instructions: "Read the project", time });
  }
  return { browser, child, plugin, projectId, actions, caller, time };
}

test("Schedule returns to the list when the plugin tab is clicked during a pending record jump", { timeout: 120_000 },
  t => interruptJump(t, "reset"));

test("Schedule lets a key in the page cancel an unfinished quiet restore", { timeout: 120_000 },
  t => interruptJump(t, "key"));

test("Schedule retries a failed quiet page without opening the old task", { timeout: 120_000 },
  t => interruptJump(t, "retry"));

async function interruptJump(t: TestContext, action: "key" | "reset" | "retry") {
  const quiet = action !== "reset";
  const page = await scheduledTasks(t, 51); if (!page) return;
  const { browser, child, plugin, projectId, actions, caller } = page;
  const first = await actions.invoke(caller, scheduleActions.list, {});
  assert.ok(first.next_cursor);
  const [target] = (await actions.invoke(caller, scheduleActions.list, { cursor: first.next_cursor })).tasks;
  assert.ok(target);
  const detail = `[data-schedule-detail="${target.task_id}"]`;
  const held = Promise.withResolvers<string>();
  let reads = 0;
  const stop = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    if (++reads === 1) held.resolve(String(event.requestId));
    else void browser.command("Fetch.continueRequest", { requestId: event.requestId }, session);
  });
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: `*${scheduleStage(projectId)}?*cursor=*`, requestStage: "Response" }] }, browser.sessionId);
  try {
    await browser.navigate(() => browser.command("Page.navigate", {
      url: `${browser.origin}/projects/${projectId}/?openPlugin=${plugin}` + (quiet ? "" : `&openRecord=${target.task_id}`),
    }, browser.sessionId));
    if (quiet) {
      await browser.surfaceReady(plugin);
      await child.waitFor("document.querySelector('[data-schedule-new]')?.checkVisibility()");
      await browser.command("Page.bringToFront", {}, browser.sessionId);
      await child.evaluate("document.querySelector('[data-schedule-new]').focus()", undefined, "person");
      await child.waitFor("document.hasFocus() && document.activeElement.matches('[data-schedule-new]')");
      assert.equal(await browser.evaluate(`!document.dispatchEvent(new CustomEvent("molis-work:open-record", {
        cancelable: true, detail: { surface: "${plugin}", request: { id: "${target.task_id}", reason: "restore" },
          reply: shown => { window.restoredTask = shown; } }
      }))`), true);
    }
    await child.waitFor("document.querySelector('[data-schedule-more]')?.disabled", 20_000);
    const requestId = await held.promise;
    if (action === "retry") {
      const body = { code: "actions.unavailable", error: "Busy", call_id: "schedule-restore", recovery: "retry" };
      await browser.command("Fetch.fulfillRequest", {
        requestId, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(body)).toString("base64"),
      }, browser.sessionId);
      await child.waitFor("document.querySelector('[data-failure-toast] [data-molis-call-id]')?.dataset.molisCallId === 'schedule-restore'");
      await child.click("[data-failure-toast] [data-molis-failure-step=retry]");
      await browser.waitFor("window.restoredTask === false");
    } else if (action === "key") {
      await child.evaluate(`document.addEventListener("keydown", e => { if (e.isTrusted) window.pressed = e.key; }, { once: true })`);
      for (const type of ["keyDown", "keyUp"]) {
        await browser.command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, browser.sessionId);
      }
      await child.waitFor("window.pressed === 'Tab'");
      await browser.waitFor("window.restoredTask === false");
    } else {
      await child.evaluate(`document.addEventListener("molis-work:select-item", event => {
        if (event.detail.intent === "reset") window.returnedToList = true;
      }, true)`);
      await browser.click(`[data-tab-kind="plugin"][data-plugin="${plugin}"] .tab-item-trigger`);
      await child.waitFor("window.returnedToList");
    }
    if (action !== "retry") await browser.command("Fetch.continueRequest", { requestId }, browser.sessionId);
    await browser.surfaceReady(plugin);
    await child.waitFor(`document.querySelector('${detail}') && !document.querySelector('[data-schedule-more]')`);
    assert.equal(reads, action === "retry" ? 2 : 1);
    assert.equal(await child.evaluate("document.querySelector('[data-schedule-detail]:not([hidden])') === null"), true);
    assert.equal(await child.evaluate("document.querySelector('[data-schedule-row][aria-selected=true]') === null"), true);
  } finally {
    stop();
    await browser.command("Fetch.disable", {}, browser.sessionId);
  }
}

test("129-2 Schedule follows the list cursor and refreshes the expanded list without losing the open task", { timeout: 120_000 }, async t => {
  const page = await scheduledTasks(t, 52); if (!page) return;
  const { browser, child, plugin, projectId, actions, caller, time } = page;
  const first = await actions.invoke(caller, scheduleActions.list, {});
  assert.equal(first.tasks.length, 50);
  assert.ok(first.next_cursor);
  const last = await actions.invoke(caller, scheduleActions.list, { cursor: first.next_cursor });
  assert.equal(last.tasks.length, 2);
  const [opened, moved] = last.tasks;
  assert.ok(opened && moved);

  const reads: URLSearchParams[] = [];
  await browser.command("Network.enable", {}, browser.sessionId);
  t.after(browser.on("Network.requestWillBeSent", (event, session) => {
    if (session !== browser.sessionId) return;
    const url = new URL((event as { request: { url: string } }).request.url);
    if (url.pathname === scheduleStage(projectId)) reads.push(url.searchParams);
  }));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${plugin}` }, browser.sessionId));
  await browser.surfaceReady(plugin);
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 50", 20_000);
  assert.equal(await browser.evaluate("document.querySelector('[data-schedule-workbench]') === null"), true);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-workbench]') === document.querySelector('[data-ui-client-root]')"), true);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-hint=workspace] a').getAttribute('href')"), `/projects/${projectId}/settings/workspaces`);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-more]').dataset.scheduleMore"), first.next_cursor);
  const ids = () => child.evaluate<string[]>("[...document.querySelectorAll('[data-schedule-row]')].map(row => row.dataset.scheduleTaskId)");
  assert.deepEqual(await ids(), first.tasks.map(item => item.task_id));
  // Fail one continuation at a time. The diagnostic and retry belong to this frame.
  const failNextPage = () => browser.evaluate(`{ const request = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input, location.href);
      if (url.pathname !== ${JSON.stringify(scheduleStage(projectId))} || !url.searchParams.has("cursor")) return request(input, init);
      window.fetch = request;
      return Promise.resolve(Response.json({ code: "actions.unavailable", error: "Busy", call_id: "schedule-more-52", recovery: "retry" }, { status: 503 }));
    };
  }`);
  await failNextPage();
  await child.click("[data-schedule-more]");
  await child.waitFor("document.querySelector('[data-failure-toast] [data-molis-call-id]')?.dataset.molisCallId === 'schedule-more-52'");
  assert.deepEqual(await ids(), first.tasks.map(item => item.task_id));
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-more]').dataset.scheduleMore"), first.next_cursor);
  const retry = "[data-failure-toast] [data-molis-failure-step=retry]";
  assert.equal(await child.evaluate(`document.querySelectorAll('${retry}').length`), 1);
  await child.click(retry);
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 52 && !document.querySelector('[data-schedule-more]')", 20_000);
  assert.equal(reads.filter(params => params.get("cursor") === first.next_cursor).length, 1);
  assert.deepEqual(await ids(), [...first.tasks, ...last.tasks].map(item => item.task_id));
  const detail = `[data-schedule-detail="${opened.task_id}"]`;
  // The retry keeps its diagnostic toast focused over the middle of the last rows. Click the task title.
  await child.click(`[data-schedule-row][data-schedule-task-id="${opened.task_id}"] strong`, 1, "start");
  await child.waitFor(`!document.querySelector('${detail}').hidden`);
  // Opening marks this task read and advances updated_at. Wait for that write before changing the other task.
  const deadline = Date.now() + 20_000;
  let seen = false;
  while (!seen && Date.now() < deadline) {
    seen = (await actions.invoke(caller, scheduleActions.list, { page_size: 1 })).tasks[0]?.task_id === opened.task_id;
    if (!seen) await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.ok(seen, "the open request reached the project");
  const prior = reads.length;
  await actions.invoke(caller, scheduleActions.updateTask, { task_id: moved.task_id, title: "Priority digest", instructions: "Read the project", time });
  await child.waitFor(`document.querySelector('[data-schedule-task-id="${moved.task_id}"] strong')?.textContent === 'Priority digest'`, 20_000);
  assert.ok(reads.slice(prior).some(params => params.get("page_size") === "52" && !params.has("cursor")));
  const updated = await actions.invoke(caller, scheduleActions.list, { page_size: "52" });
  assert.equal(updated.tasks[0]?.task_id, moved.task_id);
  assert.equal(updated.tasks.length, 52);
  assert.deepEqual(await ids(), updated.tasks.map(item => item.task_id));
  assert.equal(await child.evaluate(`document.querySelector('${detail} h1')?.textContent`), opened.title);
  assert.equal(await child.evaluate(`document.querySelector('${detail}')?.hidden`), false);

  // On a fresh visit the directory can point beyond the page's first 50 rows.
  await browser.reloadPage();
  await browser.surfaceReady(plugin);
  await child.waitFor("document.querySelectorAll('[data-schedule-row]').length === 50");
  const target = updated.tasks[51]!;
  assert.ok(!(await ids()).includes(target.task_id));
  const row = `[data-directory-list] [data-directory-plugin="${plugin}"][data-directory-row="${target.task_id}"]`;
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await browser.evaluate(`document.querySelector('${row}').scrollIntoView({ block: 'center' })`);
  await failNextPage();
  await browser.click(row);
  await child.waitFor("document.querySelector('[data-failure-toast] [data-molis-call-id]')?.dataset.molisCallId === 'schedule-more-52'");
  // Hold the diagnostic toast open via focus (its own pause contract in request-client.ts) while the two updates and Fetch hold run.
  await child.evaluate("document.querySelector('[data-failure-toast] [data-molis-failure-step=retry]')?.focus()");
  // An edit moves the last row of the first page to the front, replacing both the button and its cursor.
  const cursor = () => child.evaluate<string>("document.querySelector('[data-schedule-more]').dataset.scheduleMore");
  const failedCursor = await cursor();
  const edited = updated.tasks[49]!;
  await actions.invoke(caller, scheduleActions.updateTask, { task_id: edited.task_id, title: "Edited while waiting", instructions: "Read the project", time });
  await child.waitFor(`document.querySelector('[data-schedule-task-id="${edited.task_id}"] strong')?.textContent === 'Edited while waiting'`, 20_000);
  const currentCursor = await cursor();
  assert.notEqual(currentCursor, failedCursor);

  // Hold the next fifty-row answer until the retry has opened the last task. Its mark-read write
  // waits too, so that a second change notice cannot mask a lost selection.
  const held = Promise.withResolvers<string>();
  const stop = browser.on("Fetch.requestPaused", (event, session) => {
    if (session !== browser.sessionId) return;
    const { requestId, request } = event as { requestId: string; request: { url: string } };
    const url = new URL(request.url);
    if (url.pathname !== scheduleStage(projectId)) return;
    if (!url.searchParams.has("cursor") && !url.searchParams.has("page_size")) held.resolve(requestId);
    else void browser.command("Fetch.continueRequest", { requestId }, browser.sessionId);
  });
  await browser.command("Fetch.enable", { patterns: [
    { urlPattern: `*${scheduleStage(projectId)}*`, requestStage: "Response" },
    { urlPattern: `*/tasks/${target.task_id}/open*`, requestStage: "Request" },
  ] }, browser.sessionId);
  try {
    await actions.invoke(caller, scheduleActions.updateTask, { task_id: edited.task_id, title: "Latest title", instructions: "Read the project", time });
    const late = await held.promise;
    const beforeRetry = reads.length;
    await child.click(retry);
    const selected = `[data-schedule-detail="${target.task_id}"]:not([hidden])`;
    await child.waitFor(`document.querySelector('${selected} h1')?.checkVisibility()`);
    assert.deepEqual(reads.slice(beforeRetry).filter(params => params.has("cursor")).map(params => params.get("cursor")), [currentCursor]);
    await browser.command("Fetch.continueRequest", { requestId: late }, browser.sessionId);
    await child.waitFor(`document.querySelector('[data-schedule-task-id="${edited.task_id}"] strong')?.textContent === 'Latest title'`, 20_000);
    assert.ok(reads.slice(beforeRetry).some(params => params.get("page_size") === "52"));
    assert.equal((await ids()).length, 52);
    assert.equal(await child.evaluate(`document.querySelector('${selected} h1').textContent`), target.title);
    assert.equal(await browser.evaluate("document.querySelector('[data-workspace]').dataset.directory"), "open");
    await browser.click("[data-directory-toggle]");
    await browser.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'closed'");
    assert.equal(await child.evaluate(`document.querySelector('${selected} h1').checkVisibility()`), true);
  } finally {
    stop();
    await browser.command("Fetch.disable", {}, browser.sessionId);
  }
});
