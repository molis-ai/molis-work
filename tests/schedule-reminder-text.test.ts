import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";
import { assertActionInput } from '@molis-ai/molis-work-kernel';
import { createScheduleReminders, getScheduleReminder, reminderActions, SCHEDULE_PLUGIN_ID, SCHEDULE_DATABASE,
  SCHEDULE_REMINDER_WAKEUP } from '@molis-ai/molis-work-plugin-schedule';
import { wakeupInstallation } from './fixtures/scheduler-owner.js';

const at = '2026-09-28T00:00:00.000Z';
const identity = { projectId: 'p', pluginId: '3b766745-78ad-46fd-9389-7dbb99d6416f', installationId: 'installed' };
const schema = reminderActions.add.action.input_schema;
const takes = (text: string) => assert.doesNotThrow(() => assertActionInput(schema, { at, text }), 'the action schema takes it');
// The schema counts characters (Ajv counts code points). This family is 7 of them, 11 UTF-16 units, and one grapheme.

/** Schedule's real reminder service over one in-memory library with its wakeup offered, as tests/schedule-operations.test.ts builds it. */
function reminderService(t: TestContext) {
  const db = openTestSqlite(':memory:'), now = Date.parse(at);
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(SCHEDULE_DATABASE.schema);
  const wake = wakeupInstallation(SCHEDULE_PLUGIN_ID);
  wake.action(SCHEDULE_REMINDER_WAKEUP, async () => {});
  const schedule = wake.scheduler(db, { now: () => new Date(now) });
  t.after(async () => { await schedule.close(); db.close(); });
  const reminders = createScheduleReminders({ db, projectId: identity.projectId, schedule, now: () => now,
    describe: () => ({ title: '定时笔记', link: '/original-plugin', generation: 'first' }) });
  return {
    add: (text: string) => reminders.add(identity, { at, text }).reminderId,
    stored: (id: string) => getScheduleReminder(db, id)!,
    jobTitle: (id: string) => schedule.get(getScheduleReminder(db, id)!.jobId)?.title,
    count: () => (db.prepare('SELECT COUNT(*) AS n FROM schedule_plugin_reminders').get() as { n: number }).n,
  };
}

const ACCEPTED = [
  ['200 emoji', '😀'.repeat(200)],
  ['5000 提 and emoji over several lines', '提'.repeat(5000) + '\n' + '😀'.repeat(5000)],
  ['199 a and a space', 'a'.repeat(199) + ' '],
] as const;

test('RAC-1885 a reminder text is kept whole however long, and names its job whole (decision 91)', async t => {
  const service = reminderService(t);
  for (const [name, text] of ACCEPTED) await t.test(name, () => {
    takes(text);
    const id = service.add(text);
    assert.equal(service.stored(id).text, text);
    assert.equal(service.jobTitle(id), text.trim());
  });
});

test('RAC-1886 a blank reminder text is refused and nothing is kept', async t => {
  const service = reminderService(t);
  takes('   ');
  assert.throws(() => service.add('   '), { code: 'schedule.job_invalid', kind: 'invalid' });
  assert.equal(service.count(), 0);
});
