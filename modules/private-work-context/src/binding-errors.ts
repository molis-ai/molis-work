import { WORK_CONTEXT_PERSON_RELATION_KEPT_CODE, type MolisWorkRuntimeContextUnbindResult } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const bindingErrors = defineErrorCodes("work.context", {
  actor_required: "invalid",
  suggestion_not_available: "invalid",
  workspace_required: "invalid",
  idempotency_conflict: "invalid",
  stable_identity_required: "invalid",
  idempotency_key_required: "invalid",
  /** The entry exists but its stored project relation is gone or points elsewhere: our data is broken, not the caller's input (T-057). */
  project_relation_missing: "internal",
  person_relation_kept: "invalid",
  /** The personal space is never a folder's default project; an outside client binds it for its one session only (S-mcp-personal-binding). */
  personal_session_only: "invalid",
});

/** Not thrown: nothing failed, the tool is told why nothing was unlinked and what to pass on to the person. */
export function personRelationKept(): NonNullable<MolisWorkRuntimeContextUnbindResult["kept"]> {
  const { message } = bindingErrors.person_relation_kept("这个目录关系是用户本人建的，工具解除不了；请告诉用户到项目设置里解除");
  return { code: WORK_CONTEXT_PERSON_RELATION_KEPT_CODE, message };
}
