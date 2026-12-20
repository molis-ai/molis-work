import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { SchedulePluginRouteTable } from "./schedule-direct-actions.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ActionError, bindActionClient, type BoundActionClient } from '@molis-ai/molis-work-contracts/platform/actions';

import { getScheduledOperation, listScheduledOperationOccurrences, reminderActions, scheduledOperationActions,
  scheduleActions, SCHEDULE_ACTION_PERMISSIONS, createScheduleRouteHandlers, type ScheduledOperationView } from '@molis-ai/molis-work-plugin-schedule';
import { molisWorkHostProjectReference, pluginInstallRecords } from '@molis-ai/molis-work-app-local-host';
import { fireScheduleDue, openScheduleDatabase, scheduledOwnerPlugin, scheduleRuntimeFixture } from './fixtures/schedule-runtime.js';
import { openGoalBrowser } from './fixtures/goal-browser.js';

const inputFor = (view: ScheduledOperationView) => ({ operation_id: view.id, decision: 'skip' as const,
  occurrence_due_at: view.occurrences.find(item => item.state === 'unknown')!.dueAt });

async function makeUnknown(sdk: BoundActionClient,
  tick: (at: string) => Promise<unknown>) {
  const at = new Date(Date.now() + 1000).toISOString();
  const created = await sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "<本周> 笔记" } });
  await tick(at); return created.scheduleId;
}

// SCH-REC-01, SCH-REC-02: the same reviewed run can be handed to the currently running installation.
test('operation recovery is a public authorized Host/HTTP action; plugin callers, unavailable targets and other projects are refused', async t => {
  const f = await scheduleRuntimeFixture(t);
  f.execute(async () => { throw new ActionError("actions.outcome_unknown", "调用中断", { text_key: "" }); });
  const id = await makeUnknown(f.sdk, f.tick);
  const caller = { actor_id: 'owner', project_id: f.project.project_id, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const bound = bindActionClient(f.client, () => caller);
  const view = (await bound.invoke(scheduleActions.list, {})).operations.find(item => item.id === id)!;
  assert.deepEqual(view.input, { text: '<本周> 笔记' }); assert.equal(view.installation?.publisher, 'example');
  const input = inputFor(view);
  // A plugin is never offered this person-only action (batch 113 P 0a: no plugin grant gate in front of it), so it is not there for it.
  await assert.rejects(f.sdk.invoke(scheduleActions.recoverOperation, input), { code: 'actions.dependency_missing' });
  await assert.rejects(f.client.invoke({ ...caller, project_id: 'elsewhere' }, scheduleActions.recoverOperation, input), { code: 'actions.scope_mismatch' });
  await assert.rejects(f.client.invoke({ ...caller, permissions: ['schedule:read'] }, scheduleActions.recoverOperation, input), { code: 'actions.forbidden' });
  await assert.rejects(f.client.invoke({ ...caller, validate_authority() { throw new Error('revoked'); } }, scheduleActions.recoverOperation, input), /revoked/);
  const { db: mainDb } = await f.store(), db = f.scheduleDb(), installed = await f.record(), repository = pluginInstallRecords(mainDb);
  const rows = () => [db.prepare('SELECT * FROM schedule_operations WHERE id = ?').get(id),
    db.prepare('SELECT * FROM schedule_operation_occurrences WHERE operation_id = ? ORDER BY due_at').all(id),
    f.jobs().get(view.jobId)];
  const held = rows(); assert.ok(held[0]); assert.equal(view.occurrences.length, 1);
  for (const state of ['disabled', 'uninstalled'] as const) {
    repository.save({ ...installed, state });
    await assert.rejects(bound.invoke(scheduleActions.recoverOperation, input), { code: 'schedule.job_invalid', text_key: 'schedule.error.plugin-install-first' });
    assert.deepEqual(rows(), held);
  }
  repository.save(installed);
  // A retry or skip names the run it was reviewed for: one that does not match the unknown run waiting now leaves it untouched.
  const other = await bound.invoke(scheduleActions.recoverOperation, { ...input, decision: 'retry', occurrence_due_at: '2000-01-01T00:00:00.000Z' });
  assert.deepEqual([other.operation.state, other.operation.occurrences.map(item => item.state)], [view.state, view.occurrences.map(item => item.state)]);
  assert.deepEqual(rows(), held);
  // The ownership lookup has yielded to discovery. Replace the installation at the write's permission check.
  let switched = false;
  const atCommit = bindActionClient(f.client, () => ({ ...caller, validate_permissions() {
    if (!switched) { switched = true; repository.save({ ...installed, installation_generation: 'next-install' }); }
  } }));
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: atCommit }));
  const response = await routes.handle({ method: 'POST', pathname: `/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/operations/${id}/recover`, query: new URLSearchParams(), body: input });
  assert.equal(response?.status, 200);
  assert.equal((response?.body as { operation: ScheduledOperationView }).operation.state, 'completed');
  await assert.rejects(bound.invoke(scheduleActions.recoverOperation, input), { code: 'schedule.job_invalid', text_key: 'schedule.error.operation-completed' });
  assert.equal(f.calls(), 1, 'confirmation never dispatches again');
});

test('Schedule appends a scheduled operation after a full page of reminders and can pause it', { timeout: 120_000 }, async t => {
  const owner = scheduledOwnerPlugin();
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {}, { project: [owner.definition] }); if (!b) return;
  const projectId = b.projectId!, plugin = builtinPluginUuid("schedule");
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  await b.localHost!.inspectActions({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref);
  const sdk = owner.actions(projectId), at = new Date(Date.now() + 86_400_000).toISOString();
  for (let n = 1; n <= 50; n++) await sdk.invoke(reminderActions.add, { at, text: "Reminder " + n });
  const { scheduleId } = await sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "Weekly notes" } });
  const child = await pluginFrameBrowser(t, b, plugin);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${projectId}/?openPlugin=${plugin}` }, b.sessionId));
  await b.surfaceReady(plugin);
  const row = `[data-schedule-row][data-schedule-job-id="operation:${scheduleId}"]`;
  const detail = `[data-schedule-detail="operation:${scheduleId}"]`;
  await child.waitFor("document.querySelectorAll('[data-schedule-alarms] [data-schedule-row]').length === 50");
  assert.equal(await child.evaluate(`document.querySelector('${row}') === null`), true);
  await child.click("[data-schedule-more]");
  await child.waitFor("!document.querySelector('[data-schedule-more]')");
  assert.equal(await child.evaluate(`document.querySelectorAll('[data-schedule-alarms] ${row}').length`), 1);
  await child.click(row);
  await child.waitFor(`document.querySelector('${detail}')?.checkVisibility()`);
  assert.deepEqual(await child.evaluate(`JSON.parse(document.querySelector('${detail} [data-schedule-operation-input]').textContent)`), { text: "Weekly notes" });
  await child.click(`${detail} [data-schedule-enabled-action="false"]`);
  await child.waitFor(`document.querySelector('${detail} [data-schedule-enabled-action="true"]')?.checkVisibility()`);
  assert.equal(await child.evaluate(`document.querySelectorAll('${row}').length`), 1);
});

test('narrow Schedule UI reviews unknown outcomes, cancels safely and skips the reviewed run on the installation current at submit', { timeout: 60_000 }, async t => {
  const owner = scheduledOwnerPlugin(); owner.execute(async () => { throw new ActionError("actions.outcome_unknown", "调用中断", { text_key: "" }); });
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {}, { project: [owner.definition] }); if (!b) return;
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("schedule"));
  const projectId = b.projectId!;
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  const store = await b.localHost!.withProject(ref, runtime => runtime.store);
  await b.localHost!.inspectActions({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, ref);
  const scheduleStorage = openScheduleDatabase(b.homeDirectory!, projectId);
  t.after(() => scheduleStorage.close());
  const scheduleDb = scheduleStorage.db;
  const original = pluginInstallRecords(store.db).list().find(row => row.plugin_id === owner.id)!;
  const id = await makeUnknown(owner.actions(projectId), at => fireScheduleDue(b.homeDirectory!, projectId, new Date(Date.parse(at) + 1000)));
  await b.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, b.sessionId);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${projectId}/` }, b.sessionId));
  await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("schedule")}"]`);
  await b.surfaceReady(builtinPluginUuid("schedule"));
  await child.click(`[data-schedule-row][data-schedule-job-id="operation:${id}"]`);
  assert.match(await child.evaluate<string>("document.querySelector('[data-schedule-detail]:not([hidden])').textContent"), /结果待核对/);
  await child.click('[data-schedule-operation-decision=retry]');
  assert.match(await child.evaluate<string>("document.querySelector('[data-operation-review-warning]').textContent"), /可能重复/);
  await child.click('[data-schedule-operation-form] footer [data-schedule-operation-close]');
  assert.equal(getScheduledOperation(scheduleDb, id)?.state, 'needs_review');
  await child.click('[data-schedule-operation-decision=skip]');
  pluginInstallRecords(store.db).save({ ...original, state: 'disabled' });
  await child.click('[data-schedule-operation-form] [type=submit]');
  // The refusal names Schedule's own key, so the page shows Schedule's own words for it in the page's language.
  const words = JSON.parse(await readFile(join(import.meta.dirname, '../plugins/native/schedule/locales/zh.json'), 'utf8')).messages;
  const unavailable = words['schedule.error.plugin-install-first'];
  assert.equal(typeof unavailable, 'string');
  await child.waitFor(`document.querySelector('[data-operation-review-error]').firstChild?.textContent.trim() === ${JSON.stringify(unavailable)}`);
  assert.equal(getScheduledOperation(scheduleDb, id)?.state, 'needs_review');
  const stagePath = `/projects/${projectId}/api/stage/${builtinPluginUuid("schedule")}`;
  const refreshWords = words['schedule.error.refresh'];
  await b.evaluate(`{ const original = window.fetch; window.restoreOperationFetch = () => window.fetch = original;
    window.fetch = (url, options) => new URL(url, location.href).pathname === ${JSON.stringify(stagePath)} ? Promise.resolve(new Response('unavailable', { status: 503 })) : original(url, options); }`);
  await child.click('[data-operation-review-refresh]');
  await child.waitFor(`document.querySelector('[data-operation-review-error]').textContent.includes(${JSON.stringify(refreshWords)})`);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-operation-dialog]').open"), true);
  await b.evaluate('window.restoreOperationFetch()');
  await b.evaluate(`{ const original = window.fetch; window.restoreOperationFetch = () => window.fetch = original;
    window.fetch = (url, options) => new URL(url, location.href).pathname === ${JSON.stringify(stagePath)}
      ? Promise.resolve(Response.json({ code: "actions.unavailable", error: ${JSON.stringify(refreshWords)}, message: "developer detail", call_id: "operation-read-42", recovery: "retry" }, { status: 503 }))
      : original(url, options); }`);
  await child.click('[data-operation-review-refresh]');
  await child.waitFor("document.querySelector('[data-operation-review-error] [data-molis-call-id]')");
  assert.equal(await child.evaluate("document.querySelector('[data-operation-review-error]').firstChild.textContent.trim()"), refreshWords);
  assert.equal(await child.evaluate("document.querySelector('[data-operation-review-error] [data-molis-call-id]').dataset.molisCallId"), "operation-read-42");
  assert.equal(await child.evaluate("document.querySelectorAll('[data-operation-review-error] [data-molis-failure-step=retry]').length"), 1);
  assert.equal(await child.evaluate("document.querySelector('[data-operation-review-refresh]').hidden"), true);
  assert.equal(await child.evaluate("document.querySelector('[data-schedule-operation-dialog]').open"), true);
  pluginInstallRecords(store.db).save(original);
  await b.evaluate('window.restoreOperationFetch()');
  await child.click('[data-operation-review-error] [data-molis-failure-step=retry]');
  await child.waitFor("!document.querySelector('[data-schedule-operation-form] [type=submit]').disabled && !document.querySelector('[data-operation-review-error]').textContent");
  const rect = await child.evaluate<{ left: number; right: number }>("(() => { const r = document.querySelector('[data-schedule-operation-dialog]').getBoundingClientRect(); return { left: r.left, right: r.right }; })()");
  assert.ok(rect.left >= 0 && rect.right <= 390, JSON.stringify(rect));
  const directory = join(process.cwd(), '.impeccable/qa/review'); await mkdir(directory, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await b.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, b.sessionId);
    await child.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    await child.evaluate('Promise.all(document.getAnimations().filter(animation => animation instanceof CSSTransition).map(animation => animation.finished.catch(() => {})))');
    const shot = await b.command<{ data: string }>('Page.captureScreenshot', { format: 'png' }, b.sessionId);
    await writeFile(join(directory, `schedule-operation-recovery-${theme}.png`), Buffer.from(shot.data, 'base64'));
  }
  pluginInstallRecords(store.db).save({ ...original, installation_generation: 'replacement' });
  await child.click('[data-schedule-operation-form] [type=submit]');
  await child.waitFor("!document.querySelector('[data-schedule-operation-dialog]').open && !document.querySelector('[data-schedule-operation-decision]')");
  assert.equal(getScheduledOperation(scheduleDb, id)?.state, 'completed');
  assert.equal(listScheduledOperationOccurrences(scheduleDb, id)[0]?.state, 'skipped');
});
