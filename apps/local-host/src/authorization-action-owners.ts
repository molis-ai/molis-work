import type { HostActionDirectory, HostHomeParts, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, type PermissionGrantRecord, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AuthorizationChange, AuthorizationDetail, AuthorizationEntry } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { grantClientId, grantProjectId, listClientGrants } from "./mcp-client-calls.js";
import { assistantActionPolicyView, writeAssistantActionPolicy } from "./assistant/assistant-action-policy.js";
import type { AssistantStore } from "./assistant/assistant-store.js";
import { installedProjectPlugins } from "./effective-plugin-manifests.js";
import { installedPluginEntries } from "./plugin-installation-directory.js";
import { heldInstalls } from "./plugin-holders.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surface-list.js";
import { runningPluginTextIn } from "./running-plugin-text.js";
import { declarationText, directoryWordResolver, installationText, platformSurfaceText } from "./ui-text-provider.js";

const actor = LOCAL_PERSON_ACTOR_ID;
const source = { kind: "person", actor_id: actor } as const;
const controlFor = (caller: ActionExecutionContext) => ({ beforeEffect: caller.beforeEffect,
  assertCurrent: () => { caller.signal?.throwIfAborted(); caller.assert_authority_current?.(); } });
const missing = () => new ActionError("actions.missing", "Grant not found", { text_key: "workbench.authorization.error.missing" });
const stale = (current: AuthorizationEntry) => new ActionError("actions.conflict", "Grant changed", { text_key: "workbench.authorization.error.changed", details: { current } });

function parsedArray(id: string): unknown[] {
  try { const value: unknown = JSON.parse(id); return Array.isArray(value) ? value : []; } catch { return []; }
}

/**
 * One stored grant of a client (its switch in a space, or one action it was allowed or refused), as the permission service keeps it (batch
 * 113 BLIND-14). An allow can be taken back here; a refusal is the person's own and is lifted only where it was set.
 */
export function mcpAuthorization(grant: PermissionGrantRecord, title?: string, actorName?: string): AuthorizationEntry {
  const allow = grant.effect === "allow", client = actorName ?? grantClientId(grant);
  const clientSwitch = grant.capability === capability.clientUse;
  const reason = grant.lifespan === "conversation" ? t.text("workbench.authorization.client-conversation", { conversation: grant.conversationId })
    : clientSwitch ? t.text("workbench.authorization.ongoing") : undefined;
  return { owner: "mcp-client", id: grant.grantId, expected: grant.grantId, project_id: grantProjectId(grant), title: clientSwitch ? t.text("workbench.authorization.client-space-access", { client }) : title ?? grant.capability,
    actor: client, scope: [grant.capability], mode: allow ? "automatic" : "confirm", lifetime: grant.lifespan === "conversation" ? "conversation" : "ongoing", expires_at: null,
    ...(reason ? { reason } : {}),
    status: allow ? "active" : "revoked", source, recent_use_at: null, changes: allow ? ["revoke"] : [] };
}

/** A client's grant by its id; revoking one ends the client's calls relying on it before their next write (C-09). */
export async function readMcpAuthorization(service: UnifiedPermissionService, id: string, clients: ReadonlyMap<string, string>,
  title: (grant: PermissionGrantRecord) => string | undefined, caller: ActionExecutionContext,
  change?: Extract<AuthorizationChange, { kind: "revoke" }>): Promise<AuthorizationDetail> {
  const grant = (await listClientGrants(service, caller)).find(row => row.grantId === id);
  if (!grant) throw missing();
  const current = mcpAuthorization(grant, title(grant), clients.get(grantClientId(grant)));
  if (!change) return current;
  if (change.expected !== grant.grantId || grant.effect !== "allow") throw stale(current);
  const control = controlFor(caller);
  await control.beforeEffect();
  control.assertCurrent();
  await service.revoke(caller, grant.grantId);
  return { ...current, status: "revoked", changes: [], availability: "unavailable" };
}

export async function authorizationOwnerTitles(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, project?: LocalHostProjectReference,
  otherScopes?: { home: string; projects: ReadonlySet<string> }): Promise<ReadonlyMap<string, string>> {
  const home = otherScopes?.home ?? host.shelf?.homeDirectory;
  const names = new Map<string, string>();
  for (const { provider } of host.inspectActionMetadata({ actor_id: actor, project_id: project?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, project)) {
    for (const id of [provider.provider_id, provider.plugin_id, provider.plugin_install_id]) if (id && provider.title) names.set(id, provider.title);
  }
  // The platform's parts by their own words; every plugin, preinstalled or installed, by its installation's package's (`declarationText`).
  for (const { manifest } of HOST_SURFACE_REGISTRATIONS) {
    names.set(manifest.plugin_uuid, pluginNameWords(manifest, directoryWordResolver(platformSurfaceText(manifest))).name);
  }
  for (const installed of installedProjectPlugins(home)) {
    if (!installed.manifest) continue;
    const title = pluginNameWords(installed.manifest, directoryWordResolver(declarationText(installed, home))).name;
    names.set(installed.plugin_id, title);
    if (installed.record) names.set(installed.record.install_id, title);
  }
  const shelf = host.shelf;
  for (const record of shelf?.records() ?? []) {
    const manifest = shelf?.manifestOf(record.plugin_id);
    const title = manifest ? pluginNameWords(manifest, directoryWordResolver(platformSurfaceText(manifest))).name : record.plugin_id;
    names.set(record.install_id, title); names.set(record.plugin_id, title);
  }
  // The selected project's installations take their words from the release running there, as the composer's sources and the plugin
  // directory do: one run with `molis-work plugin dev` has its own language files, not those of the package installed under its UUID.
  const selected = project ? await host.withProject(project, async runtime => {
    const running = runningPluginTextIn({ store: runtime.store, localHost: host, projectId: project.project_id });
    return Promise.all(installedPluginEntries(runtime.store.db).map(async entry =>
      ({ ...entry, reader: (await running({ plugin_id: entry.record.plugin_id, install_id: entry.record.install_id }))?.reader })));
  }).catch(() => []) : [];
  const other = otherScopes && otherScopes.projects.size > 0 ? heldInstalls(otherScopes.home, undefined, { home: false, projects: otherScopes.projects }) : [];
  for (const entry of [...selected, ...other]) {
    const { record, manifest } = entry, reader = ("reader" in entry ? entry.reader : undefined) ?? installationText(record, home);
    const title = manifest ? pluginNameWords(manifest, directoryWordResolver(reader)).name : record.plugin_id;
    names.set(record.install_id, title); names.set(record.plugin_id, title);
  }
  names.set(ASSISTANT_PLUGIN_ID, t.text("workbench.settings-renderer.assistant"));
  return names;
}

type Policy = NonNullable<Awaited<ReturnType<typeof assistantActionPolicyView>>>;
export function assistantPolicyEntry(key: string, policy: Pick<Policy, "enabled" | "confirm_always" | "expected">, view?: Policy, meta?: { title: string; provider: string }): AuthorizationDetail {
  const enabled = policy.enabled, confirm = policy.confirm_always;
  return { owner: "assistant-policy", id: key, expected: policy.expected, project_id: null, title: view?.title ?? meta?.title ?? String(parsedArray(key)[0] ?? ""),
    actor: t.text("workbench.settings-renderer.assistant"), scope: [view?.provider ?? meta?.provider ?? String(parsedArray(key)[1] ?? "")], mode: "confirm", lifetime: "ongoing", expires_at: null,
    status: enabled ? "restricted" : "revoked", source, recent_use_at: null, changes: enabled ? ["disable", ...view?.reversible && !confirm ? ["confirm" as const] : []] : [],
    ...(view ? { action: { capability_id: view.capability_id, provider_id: view.provider_id } } : {}) };
}

export async function readAssistantPolicy(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, owner: AssistantStore, reference: LocalHostProjectReference, id: string,
  caller: ActionExecutionContext, change?: Extract<AuthorizationChange, { owner: "assistant-policy" }>): Promise<AuthorizationDetail> {
  const [capability_id, provider_id] = parsedArray(id);
  if (typeof capability_id !== "string" || typeof provider_id !== "string") throw missing();
  const action: ExactActionReference = { capability_id, provider_id };
  const row = await assistantActionPolicyView(host, owner, reference, action);
  if (!row) {
    const policy = owner.policies.read(actor).forAction(id);
    if (!change && (!policy.enabled || policy.confirm_always)) return { ...assistantPolicyEntry(id, policy), availability: "unavailable", changes: [] };
    throw missing();
  }
  const current = assistantPolicyEntry(id, row, row);
  if (!change) return { ...current, availability: row.enabled ? "available" : "unavailable" };
  if (change.expected !== row.expected || !current.changes.includes(change.kind)) throw stale(current);
  const saved = await writeAssistantActionPolicy(owner, row, { expected: change.expected,
    ...(change.kind === "disable" ? { enabled: false } : { confirm_always: true }) }, controlFor(caller));
  return assistantPolicyEntry(id, saved, row);
}
