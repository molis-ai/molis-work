import { type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "./json-value.js";

// The shape of a Manifest's `read_groups` (specs/proactive-assistant/schedule-task-reads.md §3.2): the switches a person sees when
// letting another plugin's background task read this plugin's data. A group may hold only what such a task can be given: the
// plugin's own actions, offered to agents, that only read (a query whose effect is `read`, the same test as the Home's aggregates).
// Which groups a task may read is the Host's to decide while it runs; `parsePluginManifest` is the one caller.

const GROUP_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const FIELDS = new Set(["group_id", "title", "title_text", "description", "description_text", "actions"]);

export function readGroupDeclarationProblems(groups: unknown, actions: readonly ActionDefinition[] | undefined): string[] {
  if (groups === undefined) return [];
  if (!Array.isArray(groups) || groups.length === 0) return ["read_groups must declare at least one group; omit it otherwise"];
  const declared = new Map<string, ActionDefinition[]>();
  // A malformed action is the action checks' to report (they run in the same pass); here it is simply not one a group can name.
  const entries: readonly unknown[] = Array.isArray(actions) ? actions : [];
  for (const action of entries) if (namedAction(action)) declared.set(action.capability_id, [...declared.get(action.capability_id) ?? [], action]);
  const problems: string[] = [], ids = new Set<string>(), grouped = new Set<string>();
  for (const [index, group] of groups.entries()) {
    if (!isRecord(group)) { problems.push("Each entry in read_groups must be an object"); continue; }
    const extra = Object.keys(group).filter(field => !FIELDS.has(field));
    if (extra.length > 0) problems.push(`Unknown fields in read_groups: ${extra.join(", ")}`);
    const valid = typeof group.group_id === "string" && GROUP_ID.test(group.group_id);
    // The later messages name the group; one without a usable id is named by its place in the list.
    const name = valid ? String(group.group_id) : `group #${index + 1}`;
    if (!valid) problems.push("read_groups group_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)");
    else if (ids.has(name)) problems.push(`Duplicate read_groups group_id: ${name}`);
    else ids.add(name);
    if (!words(group.title, 80)) problems.push(`Read group ${name} requires a title (at most 80 chars)`);
    if (!words(group.description, 200)) problems.push(`Read group ${name} requires a description (at most 200 chars)`);
    problems.push(...memberProblems(name, group.actions, declared, grouped));
  }
  return problems;
}

/** Each member is one of this Manifest's own actions that a task can be given, and in no other group. */
function memberProblems(group: string, members: unknown, declared: ReadonlyMap<string, readonly ActionDefinition[]>, grouped: Set<string>): string[] {
  if (!Array.isArray(members) || members.length === 0) return [`Read group ${group} must list at least one action`];
  const problems: string[] = [], listed = new Set<string>();
  for (const member of members) {
    if (typeof member !== "string" || !declared.has(member)) { problems.push(`Read group ${group} may only list actions declared by this plugin: ${String(member)}`); continue; }
    if (listed.has(member)) { problems.push(`Read group ${group} lists action ${member} more than once`); continue; }
    listed.add(member);
    if (grouped.has(member)) { problems.push(`Action ${member} may only belong to one read group`); continue; }
    grouped.add(member);
    for (const action of declared.get(member) ?? []) {
      const metadata = isRecord(action.action) ? action.action : undefined;
      if (!Array.isArray(metadata?.audiences) || !metadata.audiences.includes("agent")) problems.push(`Action ${member} in read group ${group} must include the agent audience`);
      if (action.operation !== "query" || !metadata || metadata.effect !== "read") problems.push(`Read group ${group} may only contain read-only queries; ${member} is not`);
    }
  }
  return problems;
}

/** Enough of an action to be named by a group; whether the rest of it is well formed is for the action checks. */
function namedAction(value: unknown): value is ActionDefinition {
  return isRecord(value) && typeof value.capability_id === "string";
}

function words(value: unknown, max: number): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
