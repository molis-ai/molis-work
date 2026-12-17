import { characterRoleActions, type CharacterRoleCatalog, type CharacterRoleUnavailable } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, type ActionExecutionContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CodingCharacterChoice, CodingRoleRef } from "./characters.js";
import { codingErrors } from "./words.js";

const UNAVAILABLE_CHARACTER_REASON = {
  disabled: "coding.server.character-disabled",
  original_disabled: "coding.server.character-original-disabled",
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

/** What the picker offers: this project's members in a project, the person's originals in personal work. */
function choicesOf(catalog: CharacterRoleCatalog): CodingCharacterChoice[] {
  return catalog.in_project ? members(catalog) : originals(catalog);
}

/**
 * A role named by its stable choice, looked up by its kind: a member among this project's members, an original among the person's.
 * In a project the picker offers members only, but the person's own default still resolves to an original there (project → personal).
 */
function lookup(catalog: CharacterRoleCatalog, ref: CodingRoleRef): CodingCharacterChoice | undefined {
  return (ref.kind === "personal" ? originals(catalog) : members(catalog)).find(choice => same(choice.ref, ref));
}

const same = (a: CodingRoleRef, b: CodingRoleRef) => a.kind === "personal" ? b.kind === "personal" && a.character_id === b.character_id : b.kind === "project" && a.member_id === b.member_id;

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
