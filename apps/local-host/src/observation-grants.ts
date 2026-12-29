import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { ObservationLayer, observationKeys } from "@molis-ai/molis-work-service-observation";
import type { PermissionChange } from "@molis-ai/molis-work-service-permissions";
import { createLazyFileSecretStore } from "@molis-ai/molis-work-storage";
import { liveObservation } from "./observation-live.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { invalidateExecutorOffers } from "./executor-offers.js";

/** Whose a lasting grant is, where a record may name it as it is: our own ids. */
const HOLDERS: Record<string, string> = { plugin: "plugin", mcp_client: "action_client", workflow: "workflow", scheduled_task: "scheduled_task", space: "space" };
/** What the person has on this computer or typed, which a record keeps as content and never in its open fields: a folder, a command, a site, an application. */
const KEPT_AS_CONTENT = [["capability", "plugin:dir:", "folder"], ["capability", "exec:", "command"], ["subjectKey", "browser:", "site"], ["subjectKey", "desktop_app:", "application"]] as const;

function grantRecord({ change, by, record }: PermissionChange) {
  const { subjectKey, capability: what, scope } = record, at = subjectKey.indexOf(":"), kind = HOLDERS[at < 0 ? subjectKey : subjectKey.slice(0, at)];
  const kept = KEPT_AS_CONTENT.find(([field, prefix]) => record[field].startsWith(prefix));
  const action = what.startsWith("action:[") ? JSON.parse(what.slice("action:".length)) as [provider_id: string, capability_id: string] : undefined;
  return { project_id: scope.kind === "partition" ? scope.partitionId : null, by, input: {
    fact: "grants.lasting", outcome: "succeeded" as const, stage: change,
    subjects: [{ kind: "grant", id: record.grantId }, ...(kind ? [{ kind, id: subjectKey.slice(at + 1) }] : []), ...(action ? [{ kind: "action", id: action[1] }] : [])],
    ...(kept ? { evidence: [{ role: kept[2], ref: { kind: "content" as const, media_type: "text/plain", text: redactSecrets(record[kept[0]].slice(kept[1].length)) } }] } : {}),
    detail: { capability: kept?.[0] === "capability" ? kept[1].slice(0, -1) : action ? "action" : what, ...(action ? { provider_id: action[0] } : {}),
      ...(record.lifespan === "conversation" ? { lifespan: record.lifespan } : {}) },
  } };
}

/**
 * Every lasting grant given or taken back, as a work record (`LocalPermissionService.onChanged`): its row is deleted or written over, so when it stood, whose it
 * was and who ended it are kept nowhere else. A process with no running Host layer writes it to the Home itself.
 */
export function recordGrantChanges(home: string, changes: readonly PermissionChange[]): void {
  invalidateExecutorOffers(home);
  const live = liveObservation(home);
  let layer: ObservationLayer | undefined;
  try {
    layer = live ? undefined : new ObservationLayer({
      home,
      env: { platformVersion: PRODUCT_VERSION, now: () => new Date(), projectClass: () => undefined },
      keys: has => observationKeys(createLazyFileSecretStore(home), has),
    });
    const sink = (live ?? layer!).sink("grants"), call_id = currentCallId();
    for (const { project_id, by, input } of changes.map(grantRecord)) {
      sink.bind({ ...(by === "person" ? { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] }
        : { kind: "background" as const, entry: "host" as const, actor_id: "host" }), project_id, ...(call_id ? { call_id } : {}) }).record(input);
    }
  } catch (error) { hostLog.warn("observation", "grant_record_failed", error); }
  finally { try { layer?.close(); } catch (error) { hostLog.warn("observation", "grant_store_close_failed", error); } }
}
