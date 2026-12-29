import { createHash } from "node:crypto";
import { PERSONAL_SPACE_PROJECT_ID as DESK } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictState } from "@molis-ai/molis-work-plugin-sdk";
import { withPluginSyncAuthority } from "./plugin-sync-database.js";
import { runtimeSyncKey, type LocalSyncRegistration } from "./runtime-sync-discovery.js";
import { catalogAuthorities } from "./team-project-scope.js";
import { teamPolicyDenied } from "./team-spaces.js";
import type { TeamAiAuthority } from "./team-ai.js";
import { deskFiles, deskIdentity, deskMember } from "./team-workbench-files.js";
import { deskTransport } from "./team-workbench-http.js";

export type DiscoverWorkbench = (check: () => void) => Promise<readonly LocalSyncRegistration[]>;
type Send = ReturnType<typeof deskTransport>;
const digest = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

// Team replication never submits a raw plugin journal. Each enabled owner exports
// only the saved fields it can hand over independently of the author's identity.
export async function publishWorkProducts(home: string, spaceId: string, registration: LocalSyncRegistration,
    check: () => void, send: Send) {
  const project = registration.workProduct;
  if (!project || !registration.coversProject?.(DESK)) return;
  const namespace = syncNamespace(registration.selection);
  const authorize = () => {
    check();
    if (!registration.available?.()) throw teamPolicyDenied();
  };
  const use = <T>(run: (replica: SyncReplicaAdapter) => T) => withPluginSyncAuthority({
    home, workbenchExport: true,
    context: {
      spaceId, authorize, conflictState: createSyncConflictState,
      canUploadProject(id) { authorize(); return id === DESK; },
      project(id) { authorize(); if (id !== DESK) throw teamPolicyDenied(); return { title: DESK }; },
      hasReference: () => false, hasArtifact: () => false,
    },
    assertCollection(identity) { authorize(); if (syncNamespace(identity) !== namespace) throw teamPolicyDenied(); },
  }, () => registration.withReplica(run));
  const excludeKeys: string[] = [];
  for (let count = 0; count < 100; count++) {
    authorize();
    const next = use(replica => replica.next({ excludeKeys }));
    if (!next) return;
    const { key, value, operationId, base } = next;
    if (runtimeSyncKey(key).projectId !== DESK) throw teamPolicyDenied();
    const item = "native_" + digest(namespace, key);
    const body = use(replica => {
      if (!replica.authorizeKey) throw teamPolicyDenied();
      replica.authorizeKey(key, value);
      return value === null ? null : project(key, value);
    });
    let saved = body;
    if (!saved && base > 0) {
      // A deleted entry (or one now linked to restricted sources) is removed
      // from the live list without exporting any of its newly linked content.
      const previous = await send({action: "read", item});
      authorize();
      const row = Array.isArray(previous.rows) ? previous.rows[0] : null;
      if (!row || row.item !== item || row.revision !== base) throw teamPolicyDenied();
      saved = row;
    }
    if (!saved) { excludeKeys.push(key); continue; }
    const {kind, title, content} = saved;
    if (typeof title !== "string" || typeof content !== "string") throw teamPolicyDenied();
    const result = await send({}, { action: "save", item, kind, title, content, revision: base, trashed: !body,
      operationId: digest(namespace,key,operationId) });
    authorize();
    if (!result.accepted) throw new Error("DESK_NOT_SAVED");
    use(replica => replica.acknowledge(key,operationId,base+1));
  }
}

export async function syncWorkbench(home: string, spaceId: string, authority: TeamAiAuthority,
    signal: AbortSignal, discover?: DiscoverWorkbench) {
  const catalog = catalogAuthorities.get(home);
  const status = catalog?.currentStatus?.();
  if (!catalog || !status || status.readOnly || status.teamId !== authority.teamId) return;
  const member = status.membershipId;
  const check = () => {
    signal.throwIfAborted();
    authority.assertCurrent();
    catalog.assertCurrent();
    const now = catalog.currentStatus?.();
    if (!now || now.readOnly || now.teamId !== status.teamId || now.membershipId !== member ||
        deskIdentity(now) !== deskIdentity(status) || deskMember(home) !== deskIdentity(status)) throw teamPolicyDenied();
  };
  check();
  const send = deskTransport({...authority,assertCurrent:check}, member, status.workbenchEpoch, AbortSignal.any([
    signal, authority.lease.signal, AbortSignal.timeout(30000),
  ]));
  const files = deskFiles(home,deskIdentity(status),check);
  let failed = false;
  for (const row of files.list("pending")) {
    try {
      const result = await send({}, { action:"save", ...row });
      if (!result.accepted) throw new Error("DESK_NOT_SAVED");
      files.ack(row);
    } catch { check(); failed = true; }
  }
  for (const registration of await discover?.(check) ?? []) {
    try { await publishWorkProducts(home,spaceId,registration,check,send); }
    catch { check(); failed = true; }
  }
  if (failed) throw new Error("WORK_PRODUCTS_PENDING");
}
