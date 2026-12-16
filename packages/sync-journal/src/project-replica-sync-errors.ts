import { ActionError, defineErrorCodes, type ActionErrorText } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';

const errors = defineErrorCodes('sync_journal', SYNC_ERROR_KINDS);
const shared = {
  invalid: 'common.error.invalid',
  forbidden: 'common.error.forbidden',
  conflict: 'common.error.conflict',
  too_large: 'common.error.too-large',
  unavailable: 'common.error.unavailable',
} as const satisfies Record<(typeof SYNC_ERROR_KINDS)[keyof typeof SYNC_ERROR_KINDS], string>;

const journalKeys: Readonly<Record<string, string>> = {
  'sync.asset_unavailable': 'workbench.sync-error.asset-unavailable',
  'sync.comparison_changed': 'workbench.sync-error.comparison-changed',
  'sync.conflict_version_changed': 'workbench.sync-error.conflict-version-changed',
  'sync.copy_space_changed': 'workbench.sync-error.copy-space-changed',
  'sync.copy_target_changed': 'workbench.sync-error.copy-target-changed',
  'sync.copy_target_history': 'workbench.sync-error.copy-target-history',
  'sync.copy_target_personal': 'workbench.sync-error.copy-target-personal',
  'sync.deletion_snapshot_too_large': 'workbench.sync-error.deletion-snapshot-too-large',
  'sync.dependency_pending': 'workbench.sync-error.dependency-pending',
  'sync.project_copy_unsupported': 'workbench.sync-error.project-copy-unsupported',
  'sync.publication_pending': 'workbench.sync-error.publication-pending',
  'sync.recovery_choice_invalid': 'workbench.sync-error.recovery-choice-invalid',
  'sync.recovery_pending_changes': 'workbench.sync-error.recovery-pending-changes',
  'sync.remote_rollback': 'workbench.sync-error.remote-rollback',
  'sync.state_changed': 'workbench.sync-error.state-changed',
};

export function syncError(kind: SyncFailureReason, reason: string, details?: Readonly<Record<string, unknown>>, text?: ActionErrorText): ActionError {
  const code = `sync_${kind}` as const;
  const key = Object.hasOwn(journalKeys, reason) ? journalKeys[reason]! : shared[SYNC_ERROR_KINDS[code]];
  return errors[code]('Sync journal operation refused: ' + reason, text ?? { key },
    { ...details, reason, sync_waiting: syncWaitsForDependencies(kind) });
}

export { syncFailureCode } from "@molis-ai/molis-work-plugin-sdk";

const actionKeys = {
  'sync.config_content_invalid': 'workbench.sync-error.config-content-invalid',
  'sync.config_space_mismatch': 'workbench.sync-error.config-space-mismatch',
  'sync.config_too_large': 'workbench.sync-error.config-too-large',
  'sync.declaration_outside_plugin': 'common.error.invalid',
  'sync.installation_changed': 'workbench.sync-error.installation-changed',
  'sync.installation_revoked': 'workbench.sync-error.installation-revoked',
  'sync.instance_replaced': 'workbench.sync-error.instance-replaced',
  'sync.key_check_missing': 'common.error.forbidden',
  'sync.read_permission_changed': 'workbench.sync-error.read-permission-changed',
  'sync.reference_id_invalid': 'common.error.invalid',
  'sync.reference_result_invalid': 'common.error.invalid',
  'sync.sections_outside_plugin': 'common.error.invalid',
  'sync.tracking_outside_plugin': 'common.error.invalid',
} as const;

export function syncActionError(code: string, reason: keyof typeof actionKeys): ActionError {
  return new ActionError(code, 'Sync validation failed: ' + reason, { details: { reason }, text_key: actionKeys[reason] });
}
