import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { actionReachesAudience, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";

import { createOwnScheduleJobs, getScheduleReminder, scheduleActions, SCHEDULE_ACTION_PERMISSIONS, reminderActions } from "@molis-ai/molis-work-plugin-schedule";
import { molisWorkHostProjectReference, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { openScheduleDatabase, scheduledOwnerPlugin, scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";

async function fixture(t: Parameters<typeof scheduleRuntimeFixture>[0], reschedule = false) {
  const f = await scheduleRuntimeFixture(t, undefined, { reschedule }), store = await f.store();
  const caller = { actor_id: "web-user", project_id: f.project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const person = bindActionClient(f.client, () => caller);
  const view = async (id: string) => { const found = (await person.invoke(scheduleActions.list, {})).jobs.find(row => row.job_id === id); assert.ok(found); return found; };
  return { ...f, person, caller, view, mainDb: store.db, get db() { return f.scheduleDb(); }, get clock() { return f.jobs(); } };
}

test("W3-02-E: inactive or foreign installations cannot set or cancel reminders and receive coded failures", async t => {
  const f = await fixture(t), installed = await f.record(), repository = pluginInstallRecords(f.mainDb);
  const at = new Date(Date.now() + 86400000).toISOString(), refused = { code: "schedule.job_invalid", kind: "invalid" };
  const unissued = bindActionClient(f.client, () => ({ ...f.caller, actor_id: "plugin:" + f.id, audience: "plugin", permissions: [], plugin_install_id: installed.install_id }));
  await assert.rejects(unissued.invoke(reminderActions.add, { at, text: "复习" }), { code: "host.plugin_caller_invalid" });
  await assert.rejects(unissued.invoke(reminderActions.cancel, { reminderId: "any" }), { code: "host.plugin_caller_invalid" });
  for (const state of ["installed", "disabled", "crashed", "quarantined", "uninstalled"] as const) {
    repository.save({ ...installed, state });
    await assert.rejects(f.sdk.invoke(reminderActions.add, { at, text: "复习" }), refused);
    await assert.rejects(f.sdk.invoke(reminderActions.cancel, { reminderId: "any" }), refused);
  }
  repository.save({ ...installed, plugin_id: "dc4887e6-a584-4817-ac50-1d5ec3825367", state: "running" });
  await assert.rejects(f.sdk.invoke(reminderActions.add, { at, text: "复习" }), { code: "actions.forbidden" });
  repository.save(installed);
  const reminder = await f.sdk.invoke(reminderActions.add, { at, text: "复习" });
  assert.deepEqual(await f.sdk.invoke(reminderActions.cancel, reminder), { cancelled: true });
});

test("Decision 70: same plugin UUID delivers reminders seamlessly after reinstall generation change and restart, while disabled plugins stay blocked (C-09)", async t => {
  const f = await fixture(t), repository = pluginInstallRecords(f.mainDb), original = await f.record();
  const at = new Date(Date.now() + 3600000).toISOString();
  const daily = await f.sdk.invoke(reminderActions.add, { at, text: "复习 <今天> 的笔记", repeat: "daily" });
  const once = await f.sdk.invoke(reminderActions.add, { at, text: "复习 <今天> 的笔记", repeat: "none" });
  const dailyJobId = getScheduleReminder(f.db, daily.reminderId)!.jobId;
  // Simulate reinstall generation change for the same plugin UUID: no needs_confirmation, keeps running seamlessly.
  repository.save({ ...original, installation_generation: "reinstalled" });
  // While disabled (C-09), delivery is refused without losing the reminders.
  repository.save({ ...original, installation_generation: "reinstalled", state: "disabled" });
  await f.tick(at);
  assert.equal((await f.inbox()).length, 0);
  assert.ok(getScheduleReminder(f.db, once.reminderId));
  repository.save({ ...original, installation_generation: "reinstalled", state: "running" });
  await f.reopen();
  const retryAt = new Date(Date.parse(at) + 60_000).toISOString();
  await f.tick(retryAt);
  const items = await f.inbox(); assert.equal(items.length, 2);
  assert.ok(items.every(item => item.summary === "复习 <今天> 的笔记" && item.url === `/projects/${f.project.project_id}/plugins/${f.id}`));
  assert.equal(getScheduleReminder(f.db, once.reminderId), null);
  assert.equal(f.clock.get(dailyJobId)?.next_due_at, new Date(Date.parse(at) + 86400000).toISOString());
  assert.equal(f.clock.get(dailyJobId)?.enabled, true);
});

/** A reminder the plugin set, turned off and marked skipped as Schedule's missed-run pass leaves it. */
async function skippedReminder(f: Awaited<ReturnType<typeof fixture>>, text: string, skippedAt = new Date().toISOString()) {
  const { reminderId } = await f.sdk.invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text });
  const record = getScheduleReminder(f.db, reminderId)!;
  await f.person.invoke(scheduleActions.setJobEnabled, { job_id: record.jobId, enabled: false });
  f.db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record, skippedAt }), reminderId);
  return { id: reminderId, jobId: record.jobId };
}

// SCH-REC-03: only reversible rescheduling is offered to an authorized plugin.
test("BL-missed-runs-never-expire 重新定时 and 删除 use their declared audiences and work seamlessly across same-UUID reinstalls", async t => {
  const f = await fixture(t, true), later = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const moved = await skippedReminder(f, "重新定时"), unwanted = await skippedReminder(f, "删除");
  const reschedule = { job_id: moved.jobId, at: later }, remove = { job_id: unwanted.jobId };
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "elsewhere" }, scheduleActions.rescheduleReminder, reschedule), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "elsewhere" }, scheduleActions.deleteReminder, remove), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["schedule:read"] }, scheduleActions.rescheduleReminder, reschedule), { code: "actions.forbidden" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["schedule:read"] }, scheduleActions.deleteReminder, remove), { code: "actions.forbidden" });
  for (const definition of [scheduleActions.recoverOperation, scheduleActions.deleteReminder])
    assert.equal(actionReachesAudience(definition.action, "plugin"), false, `${definition.capability_id} is never offered to a plugin`);

  assert.equal(actionReachesAudience(scheduleActions.rescheduleReminder.action, "plugin"), true);
  // Even after a generation change for the same UUID, rescheduling works directly with zero needs_confirmation gate.
  const installed = await f.record();
  pluginInstallRecords(f.mainDb).save({ ...installed, installation_generation: "reinstalled" });
  const { job } = await f.sdk.invoke(scheduleActions.rescheduleReminder, { job_id: moved.jobId, at: later });
  assert.deepEqual([job.enabled, job.next_due_at, job.reminder?.skipped], [true, later, false], "it takes the new time directly");

  assert.deepEqual(await f.person.invoke(scheduleActions.deleteReminder, remove), { deleted: true });
  assert.deepEqual([getScheduleReminder(f.db, unwanted.id), f.clock.get(unwanted.jobId)], [null, null], "the skipped reminder and its alarm are deleted");
});

test("BL-missed-runs-never-expire a skipped reminder stays on Schedule's list marked skipped and is set for a new time from its detail", { timeout: 120_000 }, async t => {
  const ownerPlugin = scheduledOwnerPlugin();
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {}, { project: [ownerPlugin.definition] }); if (!b) return;
  const { origin, projectId, command, sessionId } = b;
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, b, builtinPluginUuid("schedule"));
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: projectId! });
  await b.localHost!.inspectActions({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref);
  const person = bindActionClient(b.localHost!.actionClient(ref), () => ({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS }));
  const scheduleStorage = openScheduleDatabase(b.homeDirectory!, projectId!);
  t.after(() => scheduleStorage.close());
  const scheduleDb = scheduleStorage.db, schedule = createOwnScheduleJobs(scheduleDb);
  const { reminderId } = await ownerPlugin.actions(projectId!).invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text: "交周报" });
  // Left as Schedule's missed-run pass leaves a missed one: off, marked skipped.
  const record = getScheduleReminder(scheduleDb, reminderId)!;
  await person.invoke(scheduleActions.setJobEnabled, { job_id: record.jobId, enabled: false });
  scheduleDb.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record, skippedAt: new Date().toISOString() }), reminderId);

  const row = `[data-schedule-row][data-schedule-job-id="${record.jobId}"]`, detail = "[data-schedule-detail]:not([hidden])";
  const open = async (lang: "zh" | "en" | "ja", theme: "light" | "dark") => {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, sessionId);
    await b.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${lang}&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=${builtinPluginUuid("schedule")}`)}` }, sessionId));
    await b.surfaceReady(builtinPluginUuid("schedule"));
    await waitFor(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length > 0 || document.querySelector(${JSON.stringify(detail)})`, 20_000);
  };
  const shoot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const directory = join(process.cwd(), REVIEW_EVIDENCE); await mkdir(directory, { recursive: true });
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(join(directory, `schedule-reminder-skipped-${name}.png`), Buffer.from(shot.data, "base64"));
  };
  await b.setViewport(1440, 900);
  for (const [lang, skipped, wasDue] of [["zh", "已跳过", "原定"], ["en", "Skipped", "Was due"]] as const) for (const theme of ["light", "dark"] as const) {
    await open(lang, theme);
    if (await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail)}))`)) await click("[data-schedule-collapse]");
    await waitFor(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length > 0`);
    assert.deepEqual(await evaluate(`(() => { const status = document.querySelector(${JSON.stringify(row + " [data-schedule-row-status]")});
      return [status.textContent, status.dataset.mwState, document.querySelector(${JSON.stringify(row + " .mw-entry-source")}).textContent.startsWith(${JSON.stringify(wasDue)})]; })()`),
    [skipped, "stale", true], "the row says it was skipped and when it was due; its ring is the platform's 已过时");
    await shoot(`list-${lang}-${theme}`);
    await click(row);
    await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")})?.getClientRects().length > 0`);
    assert.deepEqual(await evaluate(`(() => { const d = document.querySelector(${JSON.stringify(detail)});
      return [d.querySelector('[data-schedule-detail-status]').textContent, Boolean(d.querySelector('[data-schedule-reminder-delete]')), Boolean(d.querySelector('[data-schedule-enabled-action]'))]; })()`),
    [skipped, true, false], "the detail offers a new time or deleting it, in place of resume");
    assert.deepEqual(await evaluate(`(() => { const d = document.querySelector(${JSON.stringify(detail)}), note = d.querySelector('[data-schedule-reminder-skipped]');
      const box = d.querySelector('[data-schedule-reschedule-at]'), text = d.querySelector('[data-schedule-reminder-text]');
      return [Boolean(note.closest('.mw-reference-footer')), box.getAttribute('aria-describedby') === note.id,
        note.getBoundingClientRect().bottom <= box.getBoundingClientRect().top, getComputedStyle(note).color !== getComputedStyle(text).color]; })()`),
    [true, true, true, true], "the note sits right above the time it explains, is read with it, and is quieter than the reminder");
    await shoot(`detail-${lang}-${theme}`);
  }

  await click(`${detail} [data-schedule-reminder-reschedule]`);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-action-status]")})?.textContent.includes('Pick a new time first')`);
  assert.equal(schedule.get(record.jobId)?.enabled, false, "no day picked: nothing changes");
  // 91B-2: the new time is picked on the page's own calendar and time box, not the system's date field. Days gone by and days more
  // than a year out cannot be picked (Schedule's own bounds), and the calendar is one Tab stop walked with the arrow keys.
  const pad = (n: number) => String(n).padStart(2, "0"), dayOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const plusDays = (days: number) => { const at = new Date(); at.setDate(at.getDate() + days); return dayOf(at); };
  const today = plusDays(0), calendar = `${detail} [data-schedule-calendar]`, timeBox = `${detail} [data-schedule-reschedule-time]`;
  const dayButton = (day: string) => `${calendar} td[data-date="${day}"]:not(.mw-calendar__outside) .mw-calendar__day`;
  const shownMonth = () => evaluate<string>(`(() => { const c = document.querySelector(${JSON.stringify(calendar)}); return c.dataset.calendarYear + '-' + String(Number(c.dataset.calendarMonth) + 1).padStart(2, '0'); })()`);
  /** Steps the calendar a month at a time (`1` or `-1`) until that step is closed or `day`'s month is shown. */
  const walkMonths = (step: 1 | -1, day = "") => evaluate<number>(`(() => { let n = 0;
    for (; n < 14; n++) { const c = document.querySelector(${JSON.stringify(calendar)}), button = c.querySelector('[data-calendar-step="${step}"]');
      if (button.disabled || (${JSON.stringify(day)} && c.querySelector('td[data-date="' + ${JSON.stringify(day)} + '"]:not(.mw-calendar__outside)'))) break; button.click(); }
    return n; })()`);
  assert.deepEqual(await evaluate(`(() => { const d = document.querySelector(${JSON.stringify(detail)}), c = d.querySelector('[data-schedule-calendar]');
    const days = [...c.querySelectorAll('td[data-date]')], button = day => c.querySelector('td[data-date="' + day + '"] .mw-calendar__day');
    return { native: Boolean(d.querySelector('input[type=date], input[type=time], input[type=datetime-local]')),
      gone: days.filter(td => td.dataset.date < ${JSON.stringify(today)}).every(td => td.querySelector('.mw-calendar__day').disabled),
      today: button(${JSON.stringify(today)}).disabled, back: c.querySelector('[data-calendar-step="-1"]').disabled,
      stops: [...c.querySelectorAll('.mw-calendar__day')].filter(day => day.tabIndex === 0).map(day => day.closest('td').dataset.date) }; })()`),
  { native: false, gone: true, today: false, back: true, stops: [today] }, "no system date field; days gone by are closed; today takes the one Tab stop");
  const yearOut = plusDays(365), beyond = plusDays(366);
  await walkMonths(1);
  assert.equal(await shownMonth(), yearOut.slice(0, 7), "the calendar goes no further than the month a year out");
  assert.deepEqual(await evaluate(`[document.querySelector(${JSON.stringify(dayButton(yearOut))}).disabled, document.querySelector(${JSON.stringify(dayButton(beyond))})?.disabled ?? true]`),
    [false, true], "a year out can be picked, the day after cannot");
  await walkMonths(-1);
  assert.equal(await shownMonth(), today.slice(0, 7));
  // The arrows walk the days, into the next month when they need to, and not onto a day gone by; Space picks.
  const press = async (key: string, code: string, keyCode: number) => {
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode }, sessionId);
  };
  const focused = () => evaluate<string>("document.activeElement?.closest?.('td[data-date]')?.dataset.date ?? ''");
  await evaluate(`document.querySelector(${JSON.stringify(dayButton(today))}).focus()`);
  await press("ArrowRight", "ArrowRight", 39);
  await waitFor(`document.activeElement?.closest?.('td[data-date]')?.dataset.date === ${JSON.stringify(plusDays(1))}`);
  assert.equal(await evaluate<number>("document.activeElement.tabIndex"), 0, "the day reached takes the Tab stop");
  await press("ArrowLeft", "ArrowLeft", 37);
  await press("ArrowLeft", "ArrowLeft", 37);
  await waitFor(`document.activeElement?.closest?.('td[data-date]')?.dataset.date === ${JSON.stringify(today)}`);
  assert.equal(await focused(), today, "yesterday is not walked onto");
  await press(" ", "Space", 32);
  await waitFor(`document.querySelector(${JSON.stringify(dayButton(today))})?.getAttribute('aria-pressed') === 'true'`);
  /** Picks `day` and puts `time` in the time box as typed, asks for it, and waits for the page's own hint: nothing is sent. */
  const refused = async (day: string, time: string, hint: string) => {
    await walkMonths(day < `${await shownMonth()}-01` ? -1 : 1, day);
    await click(dayButton(day));
    await waitFor(`document.querySelector(${JSON.stringify(dayButton(day))})?.getAttribute('aria-pressed') === 'true'`);
    await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(timeBox)}); box.value = ${JSON.stringify(time)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click(`${detail} [data-schedule-reminder-reschedule]`);
    await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-action-status]")})?.textContent.includes(${JSON.stringify(hint)})`);
    assert.equal(schedule.get(record.jobId)?.enabled, false, `${day} ${time}: nothing changes`);
  };
  // Today at midnight has passed, except in the minute after it (Schedule allows a minute's grace).
  const pastMidnight = Date.now() - new Date().setHours(0, 0, 0, 0) > 120_000;
  await refused(today, "25:00", "Enter a time like 9:30");
  assert.equal(await evaluate<boolean>(`document.activeElement === document.querySelector(${JSON.stringify(timeBox)})`), true, "the time box that is not a time is focused");
  if (pastMidnight) await refused(today, "0:00", "already passed");
  for (const [lang, past, notATime] of [["zh", "已经过去", "请按 9:30 这样填写时间"], ["ja", "過ぎています", "時刻は 9:30 のように入力してください"]] as const) {
    await open(lang, "light");
    if (!await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")}))`)) {
      if (await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail)}))`)) await click("[data-schedule-collapse]");
      await waitFor(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length > 0`);
      await click(row);
      await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")})?.getClientRects().length > 0`);
    }
    await refused(today, "9:3", notATime);
    if (pastMidnight) await refused(today, "00:00", past);
  }
  // Two hours from now, typed without a colon. A refresh of the page meanwhile (another task added through an action) keeps the day and
  // time half picked.
  const due = new Date(Date.now() + 2 * 3600000);
  due.setSeconds(0, 0);
  const typed = `${pad(due.getHours())}${pad(due.getMinutes())}`;
  await walkMonths(dayOf(due) < `${await shownMonth()}-01` ? -1 : 1, dayOf(due));
  await click(dayButton(dayOf(due)));
  await evaluate(`(() => { const box = document.querySelector(${JSON.stringify(timeBox)}); box.value = ${JSON.stringify(typed)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const other = (await person.invoke(scheduleActions.createTask, { title: "Added meanwhile", instructions: "Read", time: "06:00" })).task;
  await waitFor(`document.querySelector('[data-schedule-row][data-schedule-task-id="${other.task_id}"]')`, 20_000);
  assert.deepEqual(await evaluate(`[document.querySelector(${JSON.stringify(dayButton(dayOf(due)))})?.getAttribute('aria-pressed'), document.querySelector(${JSON.stringify(timeBox)}).value]`),
    ["true", typed], "the page read again keeps the day picked and the time typed");
  await click(`${detail} [data-schedule-reminder-reschedule]`);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-detail-status]")})?.dataset.mwState === 'ready'`);
  assert.deepEqual([schedule.get(record.jobId)?.enabled, schedule.get(record.jobId)?.next_due_at], [true, due.toISOString()], "the same alarm, on again at the new time");
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.skippedAt, undefined, "and no longer marked skipped");

  // Another one, skipped and no longer wanted: 删除 takes it off the list at once, and 重新定时 is also available directly.
  const { reminderId: unwanted } = await ownerPlugin.actions(projectId!).invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text: "不要了" });
  const gone = getScheduleReminder(scheduleDb, unwanted)!;
  await person.invoke(scheduleActions.setJobEnabled, { job_id: gone.jobId, enabled: false });
  scheduleDb.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...gone, skippedAt: new Date().toISOString() }), unwanted);
  const goneRow = `[data-schedule-row][data-schedule-job-id="${gone.jobId}"]`;
  await open("en", "light");
  if (await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail)}))`)) await click("[data-schedule-collapse]");
  await waitFor(`document.querySelector(${JSON.stringify(goneRow)})?.getClientRects().length > 0`);
  await click(goneRow);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-delete]")})?.getClientRects().length > 0`);
  assert.equal(await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")}))`), true);
  assert.equal(await evaluate<string>(`document.querySelector(${JSON.stringify(detail + " [data-schedule-detail-next]")}).previousElementSibling.textContent`),
    "Was due", "its time has passed, so the detail calls it the time it was due, as its row does");
  await click(`${detail} [data-schedule-reminder-delete]`);
  await waitFor(`!document.querySelector(${JSON.stringify(goneRow)})`);
  assert.deepEqual([getScheduleReminder(scheduleDb, unwanted), schedule.get(gone.jobId)], [null, null], "the skipped reminder and its alarm are deleted");
});
