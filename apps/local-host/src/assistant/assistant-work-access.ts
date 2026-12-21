import type { ServerResponse } from "node:http";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { onHomePermissionRevoked } from "../permission-host.js";
import { localPersonCaller } from "../local-web-actions.js";
import { responseAbortSignal } from "../web-entry-actions.js";
import { webSurfaceSession } from "@molis-ai/molis-work-host-base";
import { assistantErrors, originalDecisionRequired } from "./assistant-errors.js";
import { assistantFailure } from "./assistant-error.js";
import { ASSISTANT_LINE_ACTIONS } from "./assistant-line-actions.js";
import { workReference } from "./assistant-service-shared.js";
import type { AssistantHttpPorts } from "./assistant-http.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

type WorkAccess = "read" | "write" | "decision";
const unavailable = () => assistantFailure(assistantErrors.scope(
  "The original conversation is no longer accessible.", { key: "workbench.assistant-stream.closed" },
));

/** Transport authority comes from the page; the actor and the partition come from
 * the stored work. No session, run or task id supplied by the browser is trusted. */
function partitionReader(ports: AssistantHttpPorts, reference: LocalHostProjectReference, actorId: string) {
  const projectId = reference.project_id;
  const caller = localPersonCaller(reference, []);
  const permissions = ports.localHost.permissions?.service;
  const scope = { kind: "partition", partitionId: projectId } as const;
  if (!permissions) throw unavailable();
  const readable = () => {
    if (ports.localHost.permissions?.service !== permissions
      || caller.actor_id !== actorId || !ports.localHost.overviewReadable(caller, [projectId]).includes(projectId)) return false;
    const access = permissions.check({ scope, caller, subject: { kind: "human" }, effect: "read",
      capability: capability.action(ASSISTANT_LINE_ACTIONS.events.capability_id) });
    return access.verdict === "allow";
  };
  return { readable, subscribe(revoke: () => void) {
    // The Home channel excludes executor lifetime transitions. The delegation
    // owner handles those without revoking the person's view of the work.
    return onHomePermissionRevoked(ports.homeDirectory, event => {
      // clientUse gates an outside caller entering the space (C-09). This
      // human reader and its material providers never use that caller's grant.
      if (event.capability === capability.clientUse) return;
      // A revoked provider may have supplied an excerpt or a label on the page.
      // Drop the projection rather than continuing from its old object page.
      if (event.scopeKey === "home" || event.scopeKey === permissionScopeKey(scope)) revoke();
    });
  } };
}

export function assistantReadAccess(ports: AssistantHttpPorts, work: StoredWork, projectId: string, assertPage: () => void, mode: WorkAccess = "read") {
  const reference = workReference(work);
  // A decision from a different project is refused before opening the card.
  // Neither the existence of a particular suggestion nor its contents are needed.
  if (reference.project_id !== projectId) throw mode === "decision" ? assistantFailure(originalDecisionRequired()) : unavailable();
  return checkedAccess(partitionReader(ports, reference, work.actor_id), assertPage);
}

function checkedAccess(access: ReturnType<typeof partitionReader>, assertPage: () => void) {
  const check = () => {
    assertPage();
    if (!access.readable()) throw unavailable();
  };
  check();
  return { check, subscribe: access.subscribe };
}

/** Work listing is Home-wide. Only ask for the person's own partitions, once per
 * partition for each pass, before preparing rows and before returning them. */
export function readableWorkPartitions(ports: AssistantHttpPorts, rows: readonly StoredWork[]) {
  const checked = new Set<string>(), visible = new Set<string>();
  for (const work of rows) {
    const project = work.scope.project_id;
    if (checked.has(project)) continue;
    checked.add(project);
    if (partitionReader(ports, workReference(work), work.actor_id).readable()) visible.add(project);
  }
  return visible;
}

/** The same page and permission lifetime covers a read in flight and any command it enabled.
 * A later grant never revives a request that already lost its authority. The action gateway
 * still owns the effect and the Run owner still verifies the attempt. */
export async function withAssistantWork<T>(
  response: ServerResponse, ports: AssistantHttpPorts, store: AssistantStore, workId: string,
  projectId: string | undefined, assertPage: () => void, lifetime: AbortSignal,
  mode: WorkAccess, use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>,
) {
  assertPage();
  const work = store.get(LOCAL_PERSON_ACTOR_ID, workId);
  // A person can open a work from the Home-wide list before its project is known.
  // The unbound snapshot and receipt use the stored work to choose the partition.
  const access = assistantReadAccess(ports, work, projectId ?? work.scope.project_id, assertPage, mode);
  // A write can create a session, change executor or archive the work itself.
  // Its owner checks those transitions. A read cannot change them.
  return withinAccess(response, access, lifetime, use, revoke => store.onChange((id, reason) => {
    if (id !== workId) return;
    if (reason === "removed") return revoke();
    if (mode === "read" && reason !== "draft") {
      const current = store.get(work.actor_id, id);
      if (current.session_id !== work.session_id || current.archived !== work.archived || current.executor.kind !== work.executor.kind) revoke();
    }
  }));
}

/** The page can request material suggestions before a Work exists. */
export function withAssistantPageRead<T>(
  response: ServerResponse, ports: AssistantHttpPorts, project: LocalHostProjectReference,
  assertPage: () => void, lifetime: AbortSignal, use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>,
) {
  const access = checkedAccess(partitionReader(ports, project, LOCAL_PERSON_ACTOR_ID), assertPage);
  return withinAccess(response, access, lifetime, use);
}

async function withinAccess<T>(
  response: ServerResponse, access: ReturnType<typeof checkedAccess>, lifetime: AbortSignal,
  use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>, watch?: (revoke: () => void) => () => void,
) {
  const revoked = new AbortController(), session = webSurfaceSession();
  const signal = AbortSignal.any([responseAbortSignal(response), revoked.signal, lifetime, ...(session ? [session] : [])]);
  const revoke = () => revoked.abort();
  const off = access.subscribe(revoke);
  const stop = watch?.(revoke);
  // Keep the first cause for this call only. A compensating write must
  // still recheck access for itself after a transient failure.
  let interrupted: unknown;
  const assertCurrent = () => {
    if (signal.aborted) throw unavailable();
    try { access.check(); }
    catch (error) { interrupted ??= error; throw error; }
  };
  let result: T;
  try { result = await use({ signal, assertCurrent }); }
  catch (error) {
    // A refusal can carry a work or draft too. Keep only a static recovery
    // instruction wrapping this very check when it interrupted a partial write.
    if (!signal.aborted && interrupted instanceof ActionError && error instanceof ActionError
      && error.cause === interrupted && error.code === interrupted.code && error.recovery === "check_result"
      && error.text_key && !error.text_args && !error.details) {
      throw new ActionError(interrupted.code, interrupted.message, { text_key: error.text_key, recovery: error.recovery });
    }
    assertCurrent();
    throw error;
  } finally { stop?.(); off(); }
  assertCurrent();
  return result;
}
