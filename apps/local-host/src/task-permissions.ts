import { ActionError, actionDotPathValue, actionResultSubject, type ActionExecutionContext,
  type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, permissionScopeKey, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";

/** Bind only the execution of this owner's object. A task grant never conveys a tool, path or cross-space permission. */
export function withTaskPermissions(registration: ActionProviderRegistration, project: string,
  permissions: () => UnifiedPermissionService | undefined): ActionProviderRegistration {
  const owner = registration.provider.plugin_id;
  if (!owner || !registration.definitions.some(row => row.action.task_authority)) return registration;
  const scope = { kind: "partition" as const, partitionId: project }, scopeKey = permissionScopeKey(scope);
  const capability = "task:run:" + owner;
  const denied = () => new ActionError("actions.forbidden", "这个任务的运行授权已撤销");
  return { ...registration, handlers: registration.handlers.map(handler => {
    const meta = registration.definitions.find(row => row.capability_id === handler.capability_id && row.version === handler.version)?.action;
    const rule = meta?.task_authority;
    if (!rule || !meta) return handler;
    const run = async (caller: ActionExecutionContext, input: unknown) => {
      const service = permissions();
      if (!service) throw denied();
      if (rule.mode === "create") {
        const result = await handler.handle(caller, input);
        const id = actionResultSubject(meta, input, result)?.subject.id;
        if (id && caller.audience === "user" && isDirectHuman(caller)
          && (!rule.enabled || actionDotPathValue(result, rule.enabled) === true)) {
          const label = rule.label && actionDotPathValue(result, rule.label);
          caller.signal?.throwIfAborted();
          caller.assert_authority_current?.();
          const subjectKey = rule.subject + ":" + id;
          if (rule.enabled && (await service.listGrants({ scopeKey, subjectKey })).items.some(row => row.capability === capability)) return result;
          caller.signal?.throwIfAborted();
          caller.assert_authority_current?.();
          await service.recordActionGrant(caller, { scope, capability, subjectKey, source: "task_created",
            ...(typeof label === "string" && label ? { subjectLabel: { literal: label } } : {}) });
        }
        return result;
      }
      const revoked = new AbortController();
      let bound: string | undefined, stop: (() => void) | undefined;
      const check = () => {
        caller.signal?.throwIfAborted();
        if (revoked.signal.aborted) throw denied();
      };
      const bindTaskSubject = (id: unknown) => {
        check();
        if (typeof id !== "string" || !id || (bound && id !== bound)) throw denied();
        if (bound) return;
        const subject = rule.subject === "workflow" ? { kind: "workflow" as const, workflowId: id } : { kind: "scheduled_task" as const, taskId: id };
        if (service.check({ scope, caller, subject, capability, effect: "local_write" }).verdict !== "allow") throw denied();
        bound = id;
        const subjectKey = rule.subject + ":" + id;
        stop = service.onRevoked(event => {
          if (event.scopeKey === scopeKey && event.subjectKey === subjectKey && event.capability === capability) revoked.abort(denied());
        });
      };
      try {
        if (rule.id) {
          const id = actionDotPathValue(input, rule.id);
          if (rule.allowUserStart && caller.audience === "user" && isDirectHuman(caller) && typeof id === "string" && id) {
            const subjectKey = rule.subject + ":" + id;
            const known = (await service.listGrants({ scopeKey, subjectKey })).items.some(row => row.capability === capability);
            if (!known) {
              // A local first start of a replicated definition. Bind the running call now, record only after the owner accepts it.
              check();
              caller.assert_authority_current?.();
              const result = await handler.handle(caller, input);
              check();
              caller.assert_authority_current?.();
              await service.recordActionGrant(caller, { scope, capability, subjectKey, source: "task_created" });
              return result;
            }
          }
          bindTaskSubject(id);
        }
        const signal = caller.signal ? AbortSignal.any([caller.signal, revoked.signal]) : revoked.signal;
        return await handler.handle({ ...caller, signal, bindTaskSubject,
          assert_authority_current: (...args) => { check(); caller.assert_authority_current?.(...args); },
          beforeEffect: async () => { check(); if (!bound) throw denied(); await caller.beforeEffect(); check(); },
        }, input);
      } finally { stop?.(); }
    };
    return { ...handler, execution: undefined, handle: run };
  }) };
}
