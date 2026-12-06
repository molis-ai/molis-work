import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { SchedulePluginRouteTable } from "./schedule-direct-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { actionReachesAudience, bindActionClient, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";

import { createOwnScheduleJobs, getScheduleReminder, scheduleActions, SCHEDULE_ACTION_PERMISSIONS, createScheduleRouteHandlers, reminderActions, type ScheduleJobView } from "@molis-ai/molis-work-plugin-schedule";
import { molisWorkHostProjectReference, pluginInstallRecords, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { openScheduleDatabase, scheduledOwnerPlugin, scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";

/** Preserve a real public registration, then model retained domain data from before a reinstall. */
async function setBeforeReinstall(db: SqliteDatabase, sdk: BoundActionClient, person: BoundActionClient, at: string, repeat: "daily" | "none" = "none") {
  const { reminderId } = await sdk.invoke(reminderActions.add, { at, text: "复习 <今天> 的笔记", repeat });
  const record = getScheduleReminder(db, reminderId)!;
  await person.invoke(scheduleActions.setJobEnabled, { job_id: record.jobId, enabled: false });
  db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record,
    installationGeneration: "before-reinstall", pluginTitle: "原笔记插件" }), reminderId);
  return { id: reminderId, job: createOwnScheduleJobs(db).get(record.jobId)! };
}
async function fixture(t: Parameters<typeof scheduleRuntimeFixture>[0], reschedule = false) {
  const f = await scheduleRuntimeFixture(t, undefined, { reschedule }), store = await f.store();
  const caller = { actor_id: "web-user", project_id: f.project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const person = bindActionClient(f.client, () => caller);
  const view = async (id: string) => { const found = (await person.invoke(scheduleActions.list, {})).jobs.find(row => row.job_id === id); assert.ok(found); return found; };
  return { ...f, person, caller, view, mainDb: store.db, get db() { return f.scheduleDb(); }, get clock() { return f.jobs(); } };
}

// SCH-REC-01, SCH-REC-02: compare the persisted row and alarm before and after a refusal.
test("recovery respects the current installation's reminder limit and requires a running unique target", async t => {
  const f = await fixture(t), installed = await f.record(), repository = pluginInstallRecords(f.mainDb);
  const at = new Date(Date.now() + 86400000).toISOString();
  const { id, job } = await setBeforeReinstall(f.db, f.sdk, f.person, at), input = { job_id: job.job_id };
  const reminderRow = () => f.db.prepare("SELECT * FROM schedule_plugin_reminders WHERE id = ?").get(id);
  const held = reminderRow(); assert.ok(held);
  for (const state of ["disabled", "uninstalled"] as const) {
    repository.save({ ...installed, state });
    assert.equal((await f.view(job.job_id)).reminder?.installation, null);
    await assert.rejects(f.person.invoke(scheduleActions.recoverReminder, input), /安装并启用/);
    assert.deepEqual(reminderRow(), held); assert.deepEqual(f.clock.get(job.job_id), job);
  }
  repository.save(installed);
  repository.save({ ...installed, installation_generation: "another", install_id: "another" });
  assert.equal((await f.view(job.job_id)).reminder?.installation, null);
  await assert.rejects(f.person.invoke(scheduleActions.recoverReminder, input), /安装并启用/);
  repository.save({ ...repository.get("another")!, state: "uninstalled" });
  const created = [];
  for (let index = 0; index < 200; index++) created.push(await f.sdk.invoke(reminderActions.add, { at, text: "current reminder" }));
  await assert.rejects(f.person.invoke(scheduleActions.recoverReminder, input), /提醒已经太多/);
  assert.equal(f.clock.get(job.job_id)?.enabled, false); assert.equal(getScheduleReminder(f.db, id)?.installationGeneration, "before-reinstall");
  await f.sdk.invoke(reminderActions.cancel, created[0]!);
  assert.equal((await f.person.invoke(scheduleActions.recoverReminder, input)).job.enabled, true);
  await assert.rejects(f.sdk.invoke(reminderActions.add, { at, text: "overflow" }), /提醒已经太多/);
});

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

test("reminder recovery rechecks consent, rolls back atomically and preserves cadence across restart", async t => {
  const f = await fixture(t), repository = pluginInstallRecords(f.mainDb), original = await f.record();
  const at = new Date(Date.now() + 3600000).toISOString();
  const daily = await setBeforeReinstall(f.db, f.sdk, f.person, at, "daily"), once = await setBeforeReinstall(f.db, f.sdk, f.person, at);
  const enable = (enabled: boolean) => f.person.invoke(scheduleActions.setJobEnabled, { job_id: daily.job.job_id, enabled });
  const recover = (input: { job_id: string }) => f.person.invoke(scheduleActions.recoverReminder, input).then(reply => reply.job);
  assert.equal((await f.view(daily.job.job_id)).reminder?.needs_confirmation, true);
  await assert.rejects(enable(true), /确认当前插件/);
  const current = { job_id: (await f.view(daily.job.job_id)).job_id };
  repository.save({ ...original, installation_generation: "reinstalled" });
  // A trigger abort inside Schedule's own WAL DB must roll back both schedule_plugin_reminders and schedule_jobs atomically.
  f.db.exec("CREATE TRIGGER refuse_recovery BEFORE UPDATE ON schedule_plugin_reminders BEGIN SELECT RAISE(ABORT, 'disk-write-failed'); END");
  await assert.rejects(recover(current), /not authorized|disk-write-failed/);
  assert.equal(getScheduleReminder(f.db, daily.id)?.installationGeneration, "before-reinstall");
  assert.deepEqual(f.clock.get(daily.job.job_id), daily.job);
  f.db.exec("DROP TRIGGER refuse_recovery");
  const other = await fixture(t); await assert.rejects(other.person.invoke(scheduleActions.recoverReminder, current), /不存在/);
  const recovered = await recover(current); assert.equal(recovered.reminder?.needs_confirmation, false);
  assert.deepEqual([getScheduleReminder(f.db, daily.id)?.installationId, getScheduleReminder(f.db, daily.id)?.installationGeneration], [original.install_id, "reinstalled"]);
  assert.equal(recovered.next_due_at, at); assert.deepEqual(recovered.recurrence, daily.job.recurrence);
  await enable(false); assert.equal((await recover(current)).enabled, false, "duplicate confirmation cannot undo a later pause");
  await enable(true); await recover({ job_id: once.job.job_id });
  // Retain the current public installation generation as an actual restart does.
  await f.reopen(); const reopenedRecord = await f.record();
  assert.equal(reopenedRecord.installation_generation, "reinstalled");
  await f.tick(at); await f.tick(at);
  const items = await f.inbox(); assert.equal(items.length, 2);
  assert.ok(items.every(item => item.summary === "复习 <今天> 的笔记" && item.url === `/projects/${f.project.project_id}/plugins/${f.id}`));
  assert.equal(getScheduleReminder(f.db, once.id), null);
  assert.equal(getScheduleReminder(f.db, daily.id)?.installationGeneration, "reinstalled");
  assert.equal(f.clock.get(daily.job.job_id)?.next_due_at, new Date(Date.parse(at) + 86400000).toISOString());
  assert.equal(f.clock.get(daily.job.job_id)?.enabled, true);
});

test("reminder recovery through Host and HTTP uses current authorization and cannot cross Home or project", async t => {
  const f = await fixture(t), other = await fixture(t), at = new Date(Date.now() + 86400000).toISOString();
  const mine = await setBeforeReinstall(f.db, f.sdk, f.person, at), foreign = await setBeforeReinstall(other.db, other.sdk, other.person, at);
  const input = { job_id: mine.job.job_id };
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "elsewhere" }, scheduleActions.recoverReminder, input), { code: "actions.scope_mismatch" });
  // A plugin is never offered this person-only action (batch 113 P 0a: no plugin grant gate in front of it), so it is not there for it.
  await assert.rejects(f.sdk.invoke(scheduleActions.recoverReminder, input), { code: "actions.dependency_missing" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["schedule:read"] }, scheduleActions.recoverReminder, input), { code: "actions.forbidden" });
  await assert.rejects(f.client.invoke({ ...f.caller, validate_authority() { throw new Error("authority-revoked"); } }, scheduleActions.recoverReminder, input), /authority-revoked/);
  await assert.rejects(other.person.invoke(scheduleActions.recoverReminder, input), /不存在/);
  assert.equal(f.clock.get(mine.job.job_id)?.enabled, false);
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: f.person }));
  const response = await routes.handle({ method: "POST", pathname: `/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/jobs/${encodeURIComponent(input.job_id)}/recover-reminder`,
    query: new URLSearchParams(), body: {} });
  assert.equal(response?.status, 200);
  assert.equal((response?.body as { job: ScheduleJobView }).job.reminder?.needs_confirmation, false);
  assert.equal(other.clock.get(foreign.job.job_id)?.enabled, false);
  const local = await other.person.invoke(scheduleActions.recoverReminder, { job_id: foreign.job.job_id });
  assert.equal(local.job.enabled, true);
  assert.equal(getScheduleReminder(other.db, foreign.id)?.installationId, (await other.record()).install_id);
});

/** A reminder the plugin set, turned off and marked skipped as Schedule's seventh-day round leaves it (tests/schedule-missed-runs.test.ts drives that round). */
async function skippedReminder(f: Awaited<ReturnType<typeof fixture>>, text: string, skippedAt = new Date().toISOString()) {
  const { reminderId } = await f.sdk.invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text });
  const record = getScheduleReminder(f.db, reminderId)!;
  await f.person.invoke(scheduleActions.setJobEnabled, { job_id: record.jobId, enabled: false });
  f.db.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record, skippedAt }), reminderId);
  return { id: reminderId, jobId: record.jobId };
}
/** Schedule itself reinstalled since this alarm was set: the reminder's own plugin still matches, the alarm's authorization is stale. */
const staleAlarm = (f: Awaited<ReturnType<typeof fixture>>, jobId: string) =>
  f.db.prepare("UPDATE schedule_jobs SET authorization = 'needs_confirmation' WHERE job_id = ?").run(jobId);

// SCH-REC-03: only reversible rescheduling is offered to an authorized plugin.
test("BL-missed-runs-never-expire 重新定时 and 删除 use their declared audiences; a stale alarm is not rescheduled and nothing changes", async t => {
  const f = await fixture(t, true), later = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const moved = await skippedReminder(f, "重新定时"), unwanted = await skippedReminder(f, "删除");
  const reschedule = { job_id: moved.jobId, at: later }, remove = { job_id: unwanted.jobId };
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "elsewhere" }, scheduleActions.rescheduleReminder, reschedule), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "elsewhere" }, scheduleActions.deleteReminder, remove), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["schedule:read"] }, scheduleActions.rescheduleReminder, reschedule), { code: "actions.forbidden" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["schedule:read"] }, scheduleActions.deleteReminder, remove), { code: "actions.forbidden" });
  for (const definition of [scheduleActions.recoverReminder, scheduleActions.recoverOperation, scheduleActions.deleteReminder])
    assert.equal(actionReachesAudience(definition.action, "plugin"), false, `${definition.capability_id} is never offered to a plugin`);

  assert.equal(actionReachesAudience(scheduleActions.rescheduleReminder.action, "plugin"), true);
  staleAlarm(f, moved.jobId);
  assert.equal((await f.view(moved.jobId)).reminder?.needs_confirmation, true);
  const kept = [getScheduleReminder(f.db, moved.id), f.clock.get(moved.jobId)];
  await assert.rejects(f.person.invoke(scheduleActions.rescheduleReminder, reschedule), { code: "schedule.job_invalid", message: /确认当前插件/ },
    "a new time is no confirmation: the person confirms the current plugin first");
  assert.deepEqual([getScheduleReminder(f.db, moved.id), f.clock.get(moved.jobId)], kept, "and the refusal changes nothing");
  const confirmed = (await f.person.invoke(scheduleActions.recoverReminder, { job_id: moved.jobId })).job;
  assert.deepEqual([confirmed.enabled, confirmed.reminder?.skipped, confirmed.reminder?.needs_confirmation], [false, true, false], "confirmed, it stays skipped");
  const { job } = await f.sdk.invoke(scheduleActions.rescheduleReminder, { job_id: confirmed.job_id, at: later });
  assert.deepEqual([job.enabled, job.next_due_at, job.reminder?.skipped], [true, later, false], "then it takes the new time");

  assert.deepEqual(await f.person.invoke(scheduleActions.deleteReminder, remove), { deleted: true });
  assert.deepEqual([getScheduleReminder(f.db, unwanted.id), f.clock.get(unwanted.jobId)], [null, null], "the skipped reminder and its alarm are deleted");
});

test("BL-missed-runs-never-expire confirming a skipped reminder that already counts toward its plugin's full limit deletes neither it nor any other", async t => {
  const f = await fixture(t), at = new Date(Date.now() + 86_400_000).toISOString();
  const oldest = await skippedReminder(f, "最早跳过的", "2026-01-01T00:00:00.000Z"), newer = await skippedReminder(f, "后跳过的", "2026-01-02T00:00:00.000Z");
  for (let index = 0; index < 198; index++) await f.sdk.invoke(reminderActions.add, { at, text: `还会响的 ${index}` });
  const count = () => (f.db.prepare("SELECT COUNT(*) AS n FROM schedule_plugin_reminders").get() as { n: number }).n;
  assert.equal(count(), 200, "the plugin's limit is reached");
  staleAlarm(f, oldest.jobId);
  const confirmed = (await f.person.invoke(scheduleActions.recoverReminder, { job_id: oldest.jobId })).job;
  assert.equal(confirmed.reminder?.needs_confirmation, false);
  assert.ok(getScheduleReminder(f.db, oldest.id)?.skippedAt, "the one confirmed is kept, though it is the oldest skipped: it already counted");
  assert.ok(getScheduleReminder(f.db, newer.id)?.skippedAt, "and no other was deleted to make room for it");
  assert.equal(count(), 200);
});

test("Schedule reminder recovery can be cancelled and re-reviewed after reinstall in a narrow browser", { timeout: 60_000 }, async t => {
  const ownerPlugin = scheduledOwnerPlugin();
  const b = await openGoalBrowser(t, true, seedDemoBoard, null, undefined, undefined, {}, { project: [ownerPlugin.definition] }); if (!b) return;
  const { store, origin, projectId, command, sessionId, navigate } = b;
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, b, "schedule");
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: projectId! });
  await b.localHost!.inspectActions({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref);
  // The installation as the Host's project sees and changes it (batch 109): the Home's row, its lifecycle kept by the instance running it.
  const repository = await b.localHost!.withProject(ref, runtime => pluginInstallRecords(runtime.store.db));
  const original = repository.list().find(row => row.plugin_id === ownerPlugin.id)!;
  const person = bindActionClient(b.localHost!.actionClient(ref), () => ({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS }));
  const scheduleStorage = openScheduleDatabase(b.homeDirectory!, projectId!);
  t.after(() => scheduleStorage.close());
  const scheduleDb = scheduleStorage.db, schedule = createOwnScheduleJobs(scheduleDb);
  const { id: reminderId, job } = await setBeforeReinstall(scheduleDb, ownerPlugin.actions(projectId!), person, new Date(Date.now() + 86_400_000).toISOString());
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await b.click("[data-plugin-strip] [data-plugin-id=schedule]");
  await b.surfaceReady("schedule");
  await click(`[data-schedule-row][data-schedule-job-id="${job.job_id}"]`);
  assert.equal(await evaluate("document.querySelector('[data-schedule-reminder-text]').textContent"), "复习 <今天> 的笔记");
  assert.match(await evaluate<string>("document.querySelector('[data-schedule-detail]:not([hidden]) .mw-detail-kicker').textContent"), /原笔记插件/);
  assert.doesNotMatch(await evaluate<string>("document.querySelector('[data-schedule-detail]:not([hidden])').textContent"), /plugin-builder\.reminder|对象钥匙/);
  await click("[data-schedule-reminder-recover]");
  await click("[data-schedule-recovery-form] footer [data-schedule-recovery-close]");
  assert.equal(schedule.get(job.job_id)?.enabled, false);
  await click("[data-schedule-reminder-recover]");
  repository.save({ ...original, state: "disabled" });
  await click("[data-schedule-recovery-form] [type=submit]");
  // The refusal names Schedule's own key, so the page shows Schedule's own words for it in the page's language.
  const unavailable = JSON.parse(await readFile(join(import.meta.dirname, "../plugins/native/schedule/locales/zh.json"), "utf8")).messages["schedule.error.plugin-install-first"];
  assert.equal(typeof unavailable, "string");
  await waitFor(`document.querySelector('[data-schedule-recovery-error]').textContent === ${JSON.stringify(unavailable)}`);
  assert.equal(schedule.get(job.job_id)?.enabled, false);
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.installationGeneration, "before-reinstall");
  assert.equal(await evaluate("document.querySelector('[data-schedule-recovery-dialog]').open"), true);
  await b.evaluate(`{ const original = window.fetch; window.restoreRecoveryFetch = () => window.fetch = original;
    window.fetch = (url, options) => new URL(url, location.href).pathname === location.pathname
      ? Promise.resolve(new Response('temporarily unavailable', { status: 503 })) : original(url, options); }`);
  await click("[data-schedule-recovery-refresh]");
  await waitFor("document.querySelector('[data-schedule-recovery-error]').textContent.includes('无法更新')");
  assert.equal(await evaluate("document.querySelector('[data-schedule-recovery-dialog]').open"), true);
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.installationGeneration, "before-reinstall", "a refresh failure cannot submit a new identity");
  repository.save(original);
  await b.evaluate("window.restoreRecoveryFetch()");
  await click("[data-schedule-recovery-refresh]");
  await waitFor("!document.querySelector('[data-schedule-recovery-form] [type=submit]').disabled && !document.querySelector('[data-schedule-recovery-error]').textContent");
  const rect = await evaluate<{ left: number; right: number }>("(() => { const r = document.querySelector('[data-schedule-recovery-dialog]').getBoundingClientRect(); return { left: r.left, right: r.right }; })()");
  assert.ok(rect.left >= 0 && rect.right <= 390, JSON.stringify(rect));
  const directory = join(process.cwd(), ".impeccable/qa/review"); await mkdir(directory, { recursive: true });
  const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(join(directory, "schedule-reminder-recovery.png"), Buffer.from(shot.data, "base64"));
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, sessionId);
  await waitFor("document.documentElement.dataset.resolvedTheme === 'dark'");
  await evaluate("Promise.all(document.getAnimations().filter(animation => animation instanceof CSSTransition).map(animation => animation.finished.catch(() => {})))");
  const darkShot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(join(directory, "schedule-reminder-recovery-dark.png"), Buffer.from(darkShot.data, "base64"));
  repository.save({ ...original, installation_generation: "replacement" });
  await click("[data-schedule-recovery-form] [type=submit]");
  await waitFor("!document.querySelector('[data-schedule-recovery-dialog]').open && !document.querySelector('[data-schedule-reminder-recover]')");
  assert.equal(schedule.get(job.job_id)?.enabled, true);
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.installationGeneration, "replacement");
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.link, `/projects/${projectId}/plugins/${ownerPlugin.id}`);
});

test("BL-missed-runs-never-expire a skipped reminder stays on Schedule's list marked skipped and is set for a new time from its detail", { timeout: 120_000 }, async t => {
  const ownerPlugin = scheduledOwnerPlugin();
  const b = await openGoalBrowser(t, true, seedDemoBoard, null, undefined, undefined, {}, { project: [ownerPlugin.definition] }); if (!b) return;
  const { store, origin, projectId, command, sessionId } = b;
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, b, "schedule");
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: projectId! });
  await b.localHost!.inspectActions({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref);
  const person = bindActionClient(b.localHost!.actionClient(ref), () => ({ actor_id: "web-user", project_id: projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS }));
  const scheduleStorage = openScheduleDatabase(b.homeDirectory!, projectId!);
  t.after(() => scheduleStorage.close());
  const scheduleDb = scheduleStorage.db, schedule = createOwnScheduleJobs(scheduleDb);
  const { reminderId } = await ownerPlugin.actions(projectId!).invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text: "交周报" });
  // Left as Schedule's seventh-day round leaves a missed one (tests/schedule-missed-runs.test.ts drives that round): off, marked skipped.
  const record = getScheduleReminder(scheduleDb, reminderId)!;
  await person.invoke(scheduleActions.setJobEnabled, { job_id: record.jobId, enabled: false });
  scheduleDb.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...record, skippedAt: new Date().toISOString() }), reminderId);

  const row = `[data-schedule-row][data-schedule-job-id="${record.jobId}"]`, detail = "[data-schedule-detail]:not([hidden])";
  const open = async (lang: "zh" | "en" | "ja", theme: "light" | "dark") => {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, sessionId);
    await b.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${lang}&next=${encodeURIComponent(`/projects/${projectId}/?openPlugin=schedule`)}` }, sessionId));
    await b.surfaceReady("schedule");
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
  assert.equal(schedule.get(record.jobId)?.enabled, false, "no time picked: nothing changes");
  // The box starts at now and ends a year out; a time already past that is typed in anyway is caught on the page, before anything is sent.
  assert.equal(await evaluate<boolean>(`(() => { const box = document.querySelector(${JSON.stringify(detail + " [data-schedule-reschedule-at]")});
    box.value = '2020-01-01T09:00'; return box.min > box.value && box.max > box.min; })()`), true);
  await click(`${detail} [data-schedule-reminder-reschedule]`);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-action-status]")})?.textContent.includes('already passed')`);
  assert.equal(schedule.get(record.jobId)?.enabled, false, "a past time: nothing changes");
  /** Types a time into the box anyway, asks for it, and waits for the page's own hint: nothing is sent. */
  const refused = async (value: string, hint: string) => {
    await evaluate(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reschedule-at]")}).value = ${JSON.stringify(value)}`);
    await click(`${detail} [data-schedule-reminder-reschedule]`);
    await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-action-status]")})?.textContent.includes(${JSON.stringify(hint)})`);
    assert.equal(schedule.get(record.jobId)?.enabled, false, `${value}: nothing changes`);
  };
  // Counted from now, not from a calendar year, so it stays more than a year out on every day it runs.
  const far = new Date(Date.now() + 400 * 86_400_000), pad = (n: number) => String(n).padStart(2, "0");
  const beyondAYear = `${far.getFullYear()}-${pad(far.getMonth() + 1)}-${pad(far.getDate())}T09:00`;
  await refused(beyondAYear, "within a year");
  for (const [lang, past, tooFar] of [["zh", "已经过去", "一年以内"], ["ja", "過ぎています", "1 年以内"]] as const) {
    await open(lang, "light");
    if (!await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")}))`)) {
      if (await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail)}))`)) await click("[data-schedule-collapse]");
      await waitFor(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length > 0`);
      await click(row);
      await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-reschedule]")})?.getClientRects().length > 0`);
    }
    await refused("2020-01-01T09:00", past);
    await refused(beyondAYear, tooFar);
  }
  const at = await evaluate<string>(`(() => { const d = new Date(Date.now() + 2 * 3600000); d.setSeconds(0, 0); const pad = n => String(n).padStart(2, '0');
    document.querySelector(${JSON.stringify(detail + " [data-schedule-reschedule-at]")}).value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return d.toISOString(); })()`);
  await click(`${detail} [data-schedule-reminder-reschedule]`);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-detail-status]")})?.dataset.mwState === 'ready'`);
  assert.deepEqual([schedule.get(record.jobId)?.enabled, schedule.get(record.jobId)?.next_due_at], [true, at], "the same alarm, on again at the new time");
  assert.equal(getScheduleReminder(scheduleDb, reminderId)?.skippedAt, undefined, "and no longer marked skipped");

  // Another one, skipped and no longer wanted, set by an installation that has since changed: 删除 still takes it off the list at once,
  // with no second question and no plugin check first (deleting rings nothing); 重新定时 waits for that check.
  const { reminderId: unwanted } = await ownerPlugin.actions(projectId!).invoke(reminderActions.add, { at: new Date(Date.now() + 86_400_000).toISOString(), text: "不要了" });
  const gone = getScheduleReminder(scheduleDb, unwanted)!;
  await person.invoke(scheduleActions.setJobEnabled, { job_id: gone.jobId, enabled: false });
  scheduleDb.prepare("UPDATE schedule_plugin_reminders SET record_json = ? WHERE id = ?").run(JSON.stringify({ ...gone, installationGeneration: "before-reinstall", skippedAt: new Date().toISOString() }), unwanted);
  const goneRow = `[data-schedule-row][data-schedule-job-id="${gone.jobId}"]`;
  await open("en", "light");
  if (await evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(detail)}))`)) await click("[data-schedule-collapse]");
  await waitFor(`document.querySelector(${JSON.stringify(goneRow)})?.getClientRects().length > 0`);
  await click(goneRow);
  await waitFor(`document.querySelector(${JSON.stringify(detail + " [data-schedule-reminder-delete]")})?.getClientRects().length > 0`);
  assert.deepEqual(await evaluate(`(() => { const d = document.querySelector(${JSON.stringify(detail)});
    return [Boolean(d.querySelector('[data-schedule-reminder-recover]')), Boolean(d.querySelector('[data-schedule-reminder-reschedule]'))]; })()`),
  [true, false], "it waits for the plugin check before a new time, but not before deleting");
  assert.equal(await evaluate<string>(`document.querySelector(${JSON.stringify(detail + " [data-schedule-detail-next]")}).previousElementSibling.textContent`),
    "Was due", "its time has passed, so the detail calls it the time it was due, as its row does");
  await click(`${detail} [data-schedule-reminder-delete]`);
  await waitFor(`!document.querySelector(${JSON.stringify(goneRow)})`);
  assert.deepEqual([getScheduleReminder(scheduleDb, unwanted), schedule.get(gone.jobId)], [null, null], "the skipped reminder and its alarm are deleted");
});
