import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, isSearchEntriesSource, isSubjectReader, isWorkflowQueryRole, requireSynchronous, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE,
  type ActionCallContext, type ActionReference, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_OVERVIEW_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { PluginManifest, UnattendedCoverage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { existingPartitionPluginHost, startPartitionPeer } from "./partition-plugin-hosts.js";
import { pluginDisplayName } from "./ui-text-provider.js";

// Reading the project's content with nobody there (S-unattended-work, S-43): an action that declares `reads_project` may, while work on a grant calls
// it, read what the person saw listed on the card, and nothing more than read.

type Offered = Omit<ActionView, "availability">;
export type ReadGrant = NonNullable<UnattendedCoverage["reads"]>[number];
/** What a grant says of reading the project: the actions it reads through, and who keeps to the person what they have. */
export interface ProjectReading { readonly reads: readonly ReadGrant[]; readonly apart?: UnattendedCoverage["apart"] }
export const readKey = ({ capability_id, provider_id }: ActionReference): string => `${provider_id ?? ""}\0${capability_id}`;

/**
 * Whether an action hands out what its owner keeps in a project, in one of the forms the platform knows: entries for search, an object, its state, an
 * overview, or what a content station lists and reads. Never through an account of the person's, and never paid for each time. A file in one of the
 * project's folders is none of that: it waits for the person.
 */
const isContentRead = ({ operation, action }: Pick<Offered, "operation" | "action">): boolean => operation === "query" && action.effect === "read" && action.scope === "project" && !action.account
  && action.execution?.cost !== "metered" && action.audiences.includes("workflow") && !action.subject_kinds.includes(WORKSPACE_FILE_SUBJECT_KIND) && (isSearchEntriesSource(action) || isSubjectReader(action) || action.output_type === PRESENTATION_OVERVIEW_OUTPUT_TYPE
    || action.input_type === SUBJECT_REFERENCE_TYPE && action.output_type === SUBJECT_STATE_TYPE || !!action.workflow_content && isWorkflowQueryRole(action.workflow_content.role));

/** The person's alone, and such work is not them: what its owner answers nobody else (`owner_only`), and their roles, of which it reads the one its step names (S-character-role-scope). */
const isTheirs = (providerId: string, { action }: Pick<Offered, "action">): boolean => action.owner_only === true || providerId === CHARACTER_PLUGIN_ID;

/** What there is to read in this project now: the actions as a grant names them, and one action of each provider that keeps to the person what it has. */
export function projectContent<View extends Offered>(offered: readonly View[], projectId: string): { readonly reads: ReadGrant[]; readonly apart: readonly View[] } {
  const reads: ReadGrant[] = [], apart = new Map<string, View>();
  for (const view of offered) {
    const { capability_id, provider: { provider_id, project_id }, action } = view;
    if (project_id !== projectId || !isContentRead(view)) continue;
    if (isTheirs(provider_id, view)) apart.set(provider_id, view);
    else reads.push({ action: { capability_id, provider_id }, permissions: [...action.permissions] });
  }
  return { reads, apart: [...apart.values()] };
}

const unread = () => new ActionError("actions.forbidden", "Something to read in the project was not there when this work was turned on", { text_key: "workbench.unattended.error.unread", recovery: "ask_person" });
const missing = (plugin: PluginManifest) => new ActionError("actions.unavailable", `${plugin.name}, which this work reads from, is not available`, { text_key: "workbench.unattended.error.missing-read", text_args: { plugin: pluginDisplayName(plugin, null) } });

/**
 * Keeps the plugins of a partition up that have something to read there, each of them named in the grant (S-partition-wake-scope). One more to read, or
 * one more that keeps to the person what it has, than they saw on the card stops it before anything is started: it is not left out without a word, and
 * turning the work on again takes it in. So does one that is not there, for then a search that found nothing would say nothing.
 */
export async function openForReading(home: string, partitionId: string, granted: ProjectReading, offered: () => readonly Offered[]): Promise<Pick<Reading, "reads"> & { release(): void }> {
  const named = new Map(granted.reads.map(read => [readKey(read.action), read.permissions])), host = existingPartitionPluginHost(home);
  const enabled = (await host?.enabledManifests(partitionId) ?? []).flatMap(plugin => (plugin.actions ?? []).filter(isContentRead).map(action => ({ plugin, key: readKey({ capability_id: action.capability_id, provider_id: plugin.plugin_uuid }), theirs: isTheirs(plugin.plugin_uuid, action) })));
  if (enabled.some(({ plugin, key, theirs }) => !(theirs ? granted.apart?.includes(plugin.plugin_uuid) : named.has(key)))) throw unread();
  const wanted = enabled.filter(read => !read.theirs);
  const held: ({ release(): void } | undefined)[] = [], release = () => { for (const lease of held.splice(0)) lease?.release(); };
  try {
    for (const plugin of new Set(wanted.map(read => read.plugin))) held.push(await outsidePluginAction(() => startPartitionPeer(home, partitionId, plugin.plugin_uuid)).catch(() => { throw missing(plugin); }));
    // A project the person opens just now starts them itself.
    await host?.settled(partitionId);
    const { reads } = projectContent(offered(), partitionId), there = new Set(reads.map(read => readKey(read.action))), gone = wanted.find(read => !there.has(read.key));
    if (gone) throw missing(gone.plugin);
    if (!reads.every(({ action, permissions }) => { const asked = named.get(readKey(action)); return asked && permissions.every(permission => asked.includes(permission)); })) throw unread();
    return { reads, release };
  } catch (error) { release(); throw error; }
}

/** Whether a plugin that is on in this partition declares the action, up or not: with the project closed most are asleep, and nothing of theirs is registered. */
export async function declaredHere(home: string, partitionId: string, { capability_id, provider_id }: ActionReference): Promise<boolean> {
  const enabled = await existingPartitionPluginHost(home)?.enabledManifests(partitionId) ?? [];
  return enabled.some(({ plugin_uuid, actions }) => (!provider_id || provider_id === plugin_uuid) && !!actions?.some(action => action.capability_id === capability_id));
}

interface Reading {
  /** The caller as it reached the action, and that action, which the grant lets read. */
  readonly caller: ActionCallContext;
  readonly target: ExactActionReference;
  readonly permissions: readonly string[];
  readonly reads: readonly ReadGrant[];
}

/**
 * The caller such an action is called as: itself and the reads, nothing else of the grant. Reading on the way is asked as that action is, so it ends with
 * it: taken back, stopped or called by a plugin that is gone, nothing more is read (C-09).
 */
export function readingCaller({ caller, target, permissions, reads }: Reading, beyond: () => ActionError): ActionCallContext {
  const readable = new Set(reads.map(read => readKey(read.action))), theirs = new Set(reads.flatMap(read => read.permissions)), added = new Set([...theirs].filter(permission => !permissions.includes(permission)));
  /** One of the reads; not `target` itself, which asks as it is. */
  const isRead = (reference: ActionReference | undefined): boolean => !!reference && readKey(reference) !== readKey(target) && readable.has(readKey(reference));
  const own = (required: readonly string[] | undefined) => required?.filter(permission => !added.has(permission));
  return { ...caller, kept_to_grant: caller.kept_to_grant && { ...caller.kept_to_grant, own: undefined }, reads_through: undefined,
    // S-43: reading the project's content uses no account and no role.
    account_visible: () => false, role_visible: () => false,
    allowed_actions: Object.freeze([target, ...reads.map(read => read.action)]), permissions: Object.freeze([...permissions, ...added]),
    validate_authority: async reference => { await caller.validate_authority?.(isRead(reference) ? target : reference); },
    validate_permissions: async required => { await caller.validate_permissions?.(own(required)!); },
    assert_authority_current: (reference, required) => {
      const read = isRead(reference);
      // One that reads through another is asked with what that one needs too (Inbox's entry is a message of Feed's).
      if (read && !(required ?? []).every(permission => theirs.has(permission))) throw beyond();
      requireSynchronous(caller.assert_authority_current?.(read ? target : reference, read ? undefined : reference ? required : own(required)));
    } };
}
