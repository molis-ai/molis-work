import { createHash } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AuthorizationChange, AuthorizationDetail, AuthorizationEntry } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PermissionGrantRecord, UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { consentsChanged } from "./consent-revision.js";
import { readPluginConsents } from "@molis-ai/molis-work-plugin-runtime";
import { HomeConsentLedger, openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { homePermissionServiceNow } from "./home-side.js";
import { heldInstalls, type HeldInstall } from "./plugin-holders.js";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { directoryWordResolver, registeredInstallationText } from "./ui-text-provider.js";

// What an uninstalled plugin left behind (#2656 security review): its agreements stay with its UUID through an uninstall (decision 70), so a
// later install of the same UUID takes them over. Until now nothing listed them once the plugin was gone; here the person sees each UUID that
// is installed nowhere in the Home yet still holds an agreement, and takes all of them back at once. No store of its own: the lasting grants
// are the unified permission service's (`plugin:<uuid>` allows), the standing agreements the Home consent ledger's (read only). Revoking goes through each
// owner's own revoke, so the permission service tells `onRevoked` at once (C-09) and the ledger writes `revoked_at`.

const PREFIX = "plugin:";
const KIND_TEXT: Readonly<Record<PluginConsentRecord["kind"], string>> = {
  default_wiring: "workbench.settings-plugins.default-wiring",
  default_group: "workbench.settings-plugins.default-input-group",
  local_directory: "workbench.settings-plugins.local-folders",
};

interface LeftAgreements {
  readonly uuid: string;
  readonly title: string;
  readonly consents: readonly PluginConsentRecord[];
  readonly grants: readonly PermissionGrantRecord[];
}

const missing = () => new ActionError("actions.missing", "找不到这份授权");
const stale = (current: AuthorizationEntry) => new ActionError("actions.conflict", "授权已变化，请按当前状态重新决定", { details: { current } });

async function pluginGrants(service: UnifiedPermissionService | undefined, caller: ActionCallContext, uuid?: string): Promise<PermissionGrantRecord[]> {
  if (!service) return [];
  const found: PermissionGrantRecord[] = [];
  let cursor: string | null = null;
  do {
    const page = await service.listGrants(caller, { effect: "allow", ...(uuid ? { subjectKey: PREFIX + uuid } : {}) }, { cursor, page_size: 200 });
    found.push(...page.items.filter(grant => grant.subjectKey.startsWith(PREFIX) && !grant.capability.startsWith("delegation:")));
    cursor = page.next_cursor;
  } while (cursor);
  return found;
}

/** Every row of the Home consent ledger, read without opening the store for writing; a Home with no plugin store has none. */
function homeConsents(home: string): PluginConsentRecord[] {
  const store = openReadOnlyHomePluginStore(home);
  if (!store) return [];
  try { return readPluginConsents(store); } finally { store.close(); }
}

function pluginTitle(uuid: string, held: readonly HeldInstall[]): string {
  const last = held.filter(entry => entry.record.plugin_id === uuid && entry.manifest).at(-1);
  return last?.manifest ? pluginNameWords(last.manifest, directoryWordResolver(registeredInstallationText(last.record))).name : uuid;
}

/** Every UUID installed nowhere in the Home (and not shipped with the app) that still holds an agreement. A Home that cannot be read throws. */
async function leftAgreements(home: string, caller: ActionCallContext, only?: string): Promise<LeftAgreements[]> {
  const held = heldInstalls(home);
  const installed = new Set(held.filter(entry => entry.record.state !== "uninstalled").map(entry => entry.record.plugin_id));
  const gone = (uuid: string) => !installed.has(uuid) && !builtinPluginByManifestId(uuid) && (only === undefined || uuid === only);
  const byPlugin = new Map<string, { consents: PluginConsentRecord[]; grants: PermissionGrantRecord[] }>();
  const of = (uuid: string) => byPlugin.get(uuid) ?? byPlugin.set(uuid, { consents: [], grants: [] }).get(uuid)!;
  for (const consent of homeConsents(home)) if (consent.revoked_at === null && gone(consent.plugin_id)) of(consent.plugin_id).consents.push(consent);
  for (const grant of await pluginGrants(homePermissionServiceNow(home), caller, only)) {
    const uuid = grant.subjectKey.slice(PREFIX.length);
    if (gone(uuid)) of(uuid).grants.push(grant);
  }
  return [...byPlugin].map(([uuid, left]) => ({ uuid, title: pluginTitle(uuid, held), ...left }));
}

function entryOf(left: LeftAgreements, status: "active" | "revoked" = "active"): AuthorizationEntry {
  const ids = [...left.consents.map(row => "c:" + row.consent_id), ...left.grants.map(row => "g:" + row.grantId)].sort();
  const scope = [
    ...left.consents.map(row => `${t.text(KIND_TEXT[row.kind])} · ${row.subject}`),
    ...left.grants.map(row => `${t.text("workbench.authorization.plugin-permission")} · ${row.capability}`),
  ];
  return { owner: "uninstalled-plugin", id: left.uuid, expected: createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 32), project_id: null,
    title: left.title, actor: left.uuid, scope, mode: "automatic", lifetime: "ongoing", expires_at: null, status,
    source: { kind: "person", actor_id: LOCAL_PERSON_ACTOR_ID }, recent_use_at: null, changes: status === "active" ? ["revoke"] : [],
    reason: t.text(status === "active" ? "workbench.authorization.uninstalled-plugin-note" : "workbench.authorization.uninstalled-plugin-revoked") };
}

export async function uninstalledPluginAuthorizations(home: string, caller: ActionCallContext): Promise<AuthorizationEntry[]> {
  return (await leftAgreements(home, caller)).map(left => entryOf(left));
}

/** One uninstalled plugin's agreements; with `change`, the person takes all of them back. */
export async function uninstalledPluginAuthorization(home: string, uuid: string, caller: ActionExecutionContext,
  change?: Pick<AuthorizationChange, "expected">): Promise<AuthorizationDetail> {
  const [left] = await leftAgreements(home, caller, uuid);
  if (!left) throw missing();
  const current = entryOf(left);
  if (!change) return current;
  if (change.expected !== current.expected) throw stale(current);
  await caller.beforeEffect();
  requireSynchronous(caller.assert_authority_current?.());
  const service = homePermissionServiceNow(home);
  if (left.grants.length && !service) throw new ActionError("actions.service_unavailable", "权限服务暂时不可用");
  for (const grant of left.grants) await service!.revoke(caller, grant.grantId);
  if (left.consents.length) {
    const ledger = new HomeConsentLedger(home), at = new Date().toISOString();
    for (const consent of left.consents) ledger.revoke(consent.consent_id, at);
    consentsChanged();
  }
  return entryOf(left, "revoked");
}
