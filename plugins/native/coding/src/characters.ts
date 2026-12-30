import { codingErrors } from "./words.js";
import { codingAgentManifest } from "./roles.js";
import { characterRefKey, characterRoleActions, parseCharacterChoiceRef, type CharacterChoiceRef, type CharacterImportedSkillEntry, type CharacterRoleCatalog, type CharacterRoleUnavailable } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fitsRole, takesCharacters } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentChosenNow } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, type ActionExecutionContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

/** A role as a session keeps it: one of the person's originals, a member of this project or a role one of its plugins brings, resolved when the round starts. */
export type CodingRoleRef = CharacterChoiceRef;

/** A role the person may choose for a session, as the picker shows it, and whether it can be chosen now. */
export interface CodingCharacterChoice {
  ref: CodingRoleRef;
  title: string;
  /** The plugin that brings the role, by its own name; absent for the person's own roles. */
  plugin_title?: string;
  host_tools: string[] | null;
  action_tools?: import("@molis-ai/molis-work-contracts/platform/actions").ExactActionReference[] | null;
  imported_skills?: CharacterImportedSkillEntry[];
  available: boolean;
  reason?: string;
}

/** A choice the page sent: an original, a member or a plugin's role by its ids, or null for none. */
export function characterSelection(value: unknown): CodingRoleRef | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw codingErrors.invalid("Missing character choice", { key: "coding.server.character-choose" });
  const ref = parseCharacterChoiceRef(value);
  if (!ref) throw codingErrors.invalid("Invalid character reference", { key: "coding.server.character-reference" });
  return ref;
}

/** What a session keeps: the stable choice and the title it had when chosen, so the page names it without asking again. */
export interface SavedCharacter { ref: CodingRoleRef; title: string }

/**
 * The session's chosen role: undefined before any choice, null for none (the Assistant's own role). A saved value that is not a current
 * choice without a readable role reference is `unreadable`: the person chooses again; it is never swapped for another.
 */
export function savedCharacter(context: PluginStartContext, sessionId: string): SavedCharacter | "unreadable" | null | undefined {
  const stored = context.services?.storage?.get(`character:${sessionId}`);
  if (typeof stored !== "string") return undefined;
  try {
    const value = JSON.parse(stored) as Record<string, unknown>;
    if (value === null) return null;
    const ref = characterSelection(value.ref);
    return ref && typeof value.title === "string" ? { ref, title: value.title } : "unreadable";
  } catch { return "unreadable"; }
}

export function saveCharacter(context: PluginStartContext, sessionId: string, value: SavedCharacter | null): void {
  context.services!.storage!.set(`character:${sessionId}`, JSON.stringify(value));
}

export function characterSkillSelection(value: unknown): string[] {
  // R8 per-element identifier length bound only; no arbitrary skill count cap (3C #31).
  if (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id || id.length > 8192) || new Set(value).size !== value.length) throw codingErrors.invalid("Invalid character skill selection", { key: "coding.server.character-skills" });
  return [...value];
}
export function savedCharacterSkills(context: PluginStartContext, sessionId: string): string[] | undefined {
  const stored = context.services?.storage?.get(`character-skills:${sessionId}`);
  return typeof stored === "string" ? characterSkillSelection(JSON.parse(stored)) : undefined;
}

/** The person's choice of a role and of its Skills as it is kept: it reads the same until they choose again. */
export const roleAsKept = (context: PluginStartContext, sessionId: string): string =>
  JSON.stringify([`character:${sessionId}`, `character-skills:${sessionId}`].map(key => context.services?.storage?.get(key) ?? null));

/** The role the session has now, as the platform is told of it (`agent.conversation.character.set`). */
export function characterNow(context: PluginStartContext, sessionId: string): AgentChosenNow {
  const saved = savedCharacter(context, sessionId), character_skill_ids = saved ? savedCharacterSkills(context, sessionId) : undefined;
  if (saved === "unreadable") throw codingErrors.invalid("Invalid character reference", { key: "coding.server.character-reference" });
  return { character: saved?.ref ?? null, ...(character_skill_ids ? { character_skill_ids } : {}) };
}

// Merged from character-source.ts
const UNAVAILABLE_CHARACTER_REASON = {
  disabled: "coding.server.character-disabled",
  original_disabled: "coding.server.character-original-disabled",
  plugin_stopped: "coding.server.character-plugin-stopped",
  plugin_duplicate: "coding.server.character-plugin-duplicate",
} as const satisfies Record<CharacterRoleUnavailable, string>;

function unavailableCharacterError(reason: string | undefined): Error {
  const key = reason && Object.hasOwn(UNAVAILABLE_CHARACTER_REASON, reason)
    ? UNAVAILABLE_CHARACTER_REASON[reason as CharacterRoleUnavailable]
    : "coding.server.character-unavailable";
  return codingErrors.invalid("Selected character is unavailable", { key }, reason ? { reason } : undefined);
}

type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">;

/** The roles a session in this project may run as, from the catalog: the project's members, or the person's originals in personal work. */
const tools = (entry: Pick<CodingCharacterChoice, "host_tools" | "action_tools" | "imported_skills">) => ({ host_tools: entry.host_tools,
  ...(entry.action_tools === undefined ? {} : { action_tools: entry.action_tools }), ...(entry.imported_skills ? { imported_skills: entry.imported_skills } : {}) });
const reason = (availability: CharacterRoleCatalog["originals"][number]["availability"]) => availability.available ? {} : { reason: availability.reason };
const members = (catalog: CharacterRoleCatalog): CodingCharacterChoice[] => catalog.members.map(entry => ({ ref: { kind: "project" as const, member_id: entry.role.current.member_id },
  title: entry.title, ...tools(entry), available: entry.availability.available, ...reason(entry.availability) }));
const originals = (catalog: CharacterRoleCatalog): CodingCharacterChoice[] => catalog.originals.map(entry => ({ ref: entry.ref, title: entry.title, ...tools(entry),
  available: entry.availability.available, ...reason(entry.availability) }));

const pluginRoles = (catalog: CharacterRoleCatalog): CodingCharacterChoice[] => catalog.plugin_roles.map(entry => ({ ref: entry.ref, title: entry.title,
  plugin_title: entry.plugin_title, ...tools(entry), available: entry.availability.available, ...reason(entry.availability) }));

/** What the picker offers: this project's members and its plugins' roles in a project, the person's originals in personal work. */
function choicesOf(catalog: CharacterRoleCatalog): CodingCharacterChoice[] {
  return [...catalog.in_project ? members(catalog) : originals(catalog), ...pluginRoles(catalog)];
}

/**
 * A role named by its stable choice, looked up by its kind: a member among this project's members, a plugin's role among its plugins', an original among the person's.
 * In a project the picker offers members only, but the person's own default still resolves to an original there (project → personal).
 */
function lookup(catalog: CharacterRoleCatalog, ref: CodingRoleRef): CodingCharacterChoice | undefined {
  const choices = ref.kind === "personal" ? originals(catalog) : ref.kind === "project" ? members(catalog) : pluginRoles(catalog);
  return choices.find(choice => characterRefKey(choice.ref) === characterRefKey(ref));
}

/**
 * The person's roles as Coding runs a round with them (role-service-design §5): read through Characters' public actions, one
 * `characters.roles.list` for the picker and the checks before a round, one `characters.roles.resolve` for a session's first round
 * with no choice of its own. Both are called through the platform; Coding opens no role record of its own and holds no Host port.
 * The Host resolves the selected role when the round starts.
 */
export function codingCharacters(context: PluginStartContext) {
  const actions = () => {
    if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { kind: "invalid", text_key: "common.error.invalid" });
    return context.services.actions;
  };
  const catalog = (control?: Control) => actions().invoke(characterRoleActions.list, {}, control);
  return {
    /** The roles the person may choose here, the defaults and the role a new session gets, in one read. */
    async catalog(control?: Control): Promise<{ choices: CodingCharacterChoice[]; catalog: CharacterRoleCatalog }> {
      const read = await catalog(control);
      return { choices: choicesOf(read), catalog: read };
    },
    /**
     * The exact action tools a round with this role would be started with, checked before a session is created: a role that cannot be
     * chosen now is refused here with Characters' reason. The Host reads the role’s current content at the start of the round.
     */
    async actionTools(ref: CodingRoleRef, control?: Control): Promise<ExactActionReference[] | null | undefined> {
      const found = lookup(await catalog(control), ref);
      if (!found) throw codingErrors.invalid("Character is not in this project", { key: "coding.server.character-not-in-project" });
      if (!found.available) throw unavailableCharacterError(found.reason);
      return found.action_tools;
    },
    /** Whether a round of Coding's own `role_id` can be carried by this role now: by the rule the platform has for a round it starts itself (`agent.conversation.character.set`). */
    async carries(ref: CodingRoleRef, role_id: string, control?: Control): Promise<boolean> {
      const { roles, conversation } = codingAgentManifest, found = lookup(await catalog(control), ref);
      return takesCharacters(role_id, conversation) && found?.available === true && fitsRole({ kind: ref.kind, host_tools: found.host_tools }, roles.find(role => role.role_id === role_id)?.host_tools ?? []);
    },
    /** The role the person chose, checked now and kept with its title; one that cannot be chosen is refused. */
    async chosen(ref: CodingRoleRef, control?: Control): Promise<{ ref: CodingRoleRef; title: string }> {
      const found = lookup(await catalog(control), ref);
      if (!found) throw codingErrors.invalid("Character is not in this project", { key: "coding.server.character-not-in-project" });
      if (!found.available) throw unavailableCharacterError(found.reason);
      return { ref: found.ref, title: found.title };
    },
    /** The role a session with no choice of its own gets now (project default, else the person's), with its title; null for the Assistant itself. */
    async effective(control?: Control): Promise<{ ref: CodingRoleRef; title: string } | null> {
      const resolved = await actions().invoke(characterRoleActions.resolve, {}, control);
      return resolved.selection.kind === "assistant" || !resolved.title ? null : { ref: resolved.selection, title: resolved.title };
    },
  };
}

export type CodingCharacters = ReturnType<typeof codingCharacters>;
