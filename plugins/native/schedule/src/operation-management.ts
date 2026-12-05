import type { ScheduleJobRecord } from '@molis-ai/molis-work-contracts/services/scheduler';
import { scheduleErrors } from './error.js';
import type { ScheduleTaskDatabase } from './tasks.js';
import { getScheduledOperation, listScheduledOperations, listScheduledOperationOccurrences, OPERATIONS_PER_INSTALLATION,
  saveScheduledOperation, saveScheduledOperationOccurrence, type ScheduledOperation, type ScheduledOperationInstallation,
  type ScheduledOperationOccurrence, type ScheduledOperationScheduler } from './operations.js';

export interface OperationRecoveryInstallation extends ScheduledOperationInstallation { publisher: string }
export interface ScheduledOperationView extends ScheduledOperation {
  job: ScheduleJobRecord | null; installation: OperationRecoveryInstallation | null;
  occurrences: ScheduledOperationOccurrence[];
}
export interface RecoverScheduledOperationInput {
  operation_id: string; decision: 'resume' | 'retry' | 'skip';
  expected_installation_id: string; expected_generation: string;
  /** For retry and skip: the due time of the unknown run the person reviewed, when the caller saw one. It names what the decision is about, not a
   * version; left out, the decision is about the run waiting for review now. */
  occurrence_due_at?: string;
}

/** Recovery is a product decision, taken on the operation as it is now; it is handed only to the installation the person was shown. */
export function createScheduledOperationManagement(options: {
  db: ScheduleTaskDatabase; schedule: ScheduledOperationScheduler;
  currentInstallation(pluginId: string): OperationRecoveryInstallation | null; now?(): Date;
  listedOperations?: readonly ScheduledOperation[];
}) {
  const { db, schedule } = options, now = options.now ?? (() => new Date());
  const view = (run: ScheduledOperation): ScheduledOperationView => {
    const job = schedule.get(run.jobId), installation = options.currentInstallation(run.pluginId);
    const occurrences = listScheduledOperationOccurrences(db, run.id);
    return { ...run, job, installation, occurrences };
  };
  return {
    list: () => (options.listedOperations ?? listScheduledOperations(db)).map(view),
    recover(input: RecoverScheduledOperationInput): ScheduledOperationView {
      return db.transaction(() => {
        const run = getScheduledOperation(db, input.operation_id);
        if (!run) throw scheduleErrors.job_not_found('这条定时操作已不存在，请刷新列表', undefined, { key: "schedule.error.operation-missing" });
        const current = view(run), target = current.installation, job = current.job;
        // Only an operation waiting for the person is recovered: a repeated or late confirmation leaves a later pause or resume as it is.
        if (run.state === 'enabled' || run.state === 'paused') return current;
        if (!job || job.plugin_id !== run.jobOwner) throw scheduleErrors.job_invalid('原提醒已不存在，历史记录已保留，请新建定时');
        if (schedule.isExecuting(job.job_id)) throw scheduleErrors.job_invalid('本次操作仍在执行，请等待结果后刷新', undefined, { key: "schedule.error.operation-running" });
        if (!target) throw scheduleErrors.job_invalid('请先安装并启用对应插件，再刷新查看当前安装', undefined, { key: "schedule.error.plugin-install-first" });
        if (target.installationId !== input.expected_installation_id || target.generation !== input.expected_generation) {
          throw scheduleErrors.job_invalid('插件安装已变更，请刷新查看并重新确认', undefined, { key: "schedule.error.plugin-changed" });
        }
        if (!target.operations.some(item => item.id === run.operationId)) throw scheduleErrors.job_invalid('当前安装没有原功能，不能恢复这条定时操作', undefined, { key: "schedule.error.operation-function-gone" });
        if (current.occurrences.some(item => item.state === 'running')) throw scheduleErrors.job_invalid('中断结果尚待核对，请稍后刷新', undefined, { key: "schedule.error.operation-checking" });
        const unknown = current.occurrences.find(item => item.state === 'unknown');
        // A late or repeated retry/skip names the run it was about; a later unknown run is a different one and is left for its own review.
        if (input.decision !== 'resume' && unknown && input.occurrence_due_at !== undefined && unknown.dueAt !== input.occurrence_due_at) return current;
        if (run.state === 'completed') throw scheduleErrors.job_invalid('这条一次性定时操作已经完成，请新建定时', undefined, { key: "schedule.error.operation-completed" });
        if (input.decision === 'resume' && unknown) throw scheduleErrors.job_invalid('结果未知，请明确选择重试或跳过本次', undefined, { key: "schedule.error.operation-choose" });
        if (input.decision !== 'resume' && !unknown) throw scheduleErrors.job_invalid('没有待核对的未知结果，请刷新列表', undefined, { key: "schedule.error.operation-nothing-to-check" });
        const count = listScheduledOperations(db).filter(item => item.id !== run.id && item.pluginId === run.pluginId && item.installationId === target.installationId
          && item.installationGeneration === target.generation && item.state !== 'completed').length;
        if (count >= OPERATIONS_PER_INSTALLATION) throw scheduleErrors.job_invalid('这个插件的定时执行已经太多了，先取消一些', undefined, { key: "schedule.error.operation-too-many" });
        if (unknown) saveScheduledOperationOccurrence(db, { ...unknown, state: input.decision === 'retry' ? 'pending' : 'skipped',
          detail: input.decision === 'retry' ? '已明确选择重试，等待下一次唤醒' : '已明确跳过本次',
          startedAt: input.decision === 'retry' ? null : unknown.startedAt, finishedAt: input.decision === 'retry' ? null : now().toISOString(),
          decisions: [...(unknown.decisions ?? []), { decision: input.decision as 'retry' | 'skip', at: now().toISOString(), previousDetail: unknown.detail }] });
        const occurrences = listScheduledOperationOccurrences(db, run.id), pending = occurrences.find(item => item.state === 'pending');
        const needsReview = occurrences.some(item => item.state === 'unknown');
        const completed = run.repeat === 'none' && occurrences.length > 0 && !pending && !needsReview;
        const next: ScheduledOperation = { ...run, installationId: target.installationId, installationGeneration: target.generation,
          state: needsReview ? 'needs_review' : completed ? 'completed' : 'enabled', detail: needsReview ? '还有结果未知的调用，请逐次核对' : completed ? '已跳过本次，不再运行' : null };
        saveScheduledOperation(db, next);
        if (needsReview || completed) schedule.setEnabled(job.job_id, false, job.plugin_id);
        else {
          let dueAt = pending?.dueAt ?? job.next_due_at;
          // Skipping must not dispatch the same due time again; keep the original interval anchor.
          if (!pending && input.decision === 'skip' && job.recurrence.kind === 'interval') {
            const due = Date.parse(dueAt), step = job.recurrence.interval_ms;
            dueAt = new Date(due + Math.max(0, Math.floor((now().getTime() - due) / step) + 1) * step).toISOString();
          }
          schedule.register({ plugin_id: job.plugin_id, capability_id: job.capability_id, object_ref: job.object_ref, title: job.title, recurrence: job.recurrence, due_at: dueAt });
        }
        return view(next);
      }).immediate();
    },
  };
}
export type ScheduledOperationManagement = ReturnType<typeof createScheduledOperationManagement>;
