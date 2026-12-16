import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';

const codes = defineErrorCodes('host', {
  replica_scope_mismatch: 'forbidden',
  replica_key_invalid: 'invalid',
  replica_references_invalid: 'invalid',
  replica_decision_invalid: 'invalid',
  replica_input_invalid: 'invalid',
  replica_context_invalid: 'invalid',
  replica_invalid: 'invalid',
  replica_limit: 'too_large',
  replica_content_unavailable: 'unavailable',
});
export function replicaError(reason: keyof typeof codes) {
  if (reason === 'replica_content_unavailable') return codes.replica_content_unavailable("Stored replica content unavailable", { key: "workbench.project.error.sync-unreadable" });
  if (reason === 'replica_limit') return codes.replica_limit("Project replica exceeds sync limits", { key: "workbench.project.error.sync-limit" });
  if (reason === 'replica_scope_mismatch') return codes.replica_scope_mismatch("Project replica scope mismatch", { key: "common.error.forbidden" });
  return codes[reason]("Project replica validation failed", { key: "common.error.invalid" });
}
