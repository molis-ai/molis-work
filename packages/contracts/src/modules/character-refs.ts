/** Stable references to a role. The owner resolves them in the caller's trusted scope. No schema lives here, so a page can use the helpers. */
export type PersonalCharacterRef = { kind: "personal"; character_id: string };
export type ProjectCharacterMemberRef = { kind: "project"; member_id: string };
export type ProjectCharacterRef = ProjectCharacterMemberRef & { original: PersonalCharacterRef };
/** A role a Plugin declares, used as the Plugin has it now: nothing of it is copied. The Plugin's id is its `plugin_uuid`. */
export type PluginCharacterRef = { kind: "plugin"; plugin_id: string; role_id: string };
export type CharacterRoleRef = PersonalCharacterRef | ProjectCharacterRef | PluginCharacterRef;
/** One role as a choice names it: an original, a member of this project or a Plugin's role. */
export type CharacterChoiceRef = PersonalCharacterRef | ProjectCharacterMemberRef | PluginCharacterRef;

const id = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= 200;

/** The reference a page or a stored record holds, or null when it is not exactly one: a version, a body or an owner riding along is no reference. */
export function parseCharacterChoiceRef(value: unknown): CharacterChoiceRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const ref = value as Record<string, unknown>, keys = Object.keys(ref).length;
  if (ref.kind === "personal") return keys === 2 && id(ref.character_id) ? { kind: "personal", character_id: ref.character_id } : null;
  if (ref.kind === "project") return keys === 2 && id(ref.member_id) ? { kind: "project", member_id: ref.member_id } : null;
  if (ref.kind === "plugin") return keys === 3 && id(ref.plugin_id) && id(ref.role_id) ? { kind: "plugin", plugin_id: ref.plugin_id, role_id: ref.role_id } : null;
  return null;
}

/** One key per role: `personal:<id>`, `project:<id>` or `plugin:<plugin id>/<role id>`. */
export const characterRefKey = (ref: CharacterRoleRef | CharacterChoiceRef): string => ref.kind === "personal" ? `personal:${ref.character_id}`
  : ref.kind === "project" ? `project:${ref.member_id}` : `plugin:${ref.plugin_id}/${ref.role_id}`;

/** Whose content and memories a role has: its original, or for a Plugin's role the role itself. */
export const characterIdOf = (ref: CharacterRoleRef): string => ref.kind === "personal" ? ref.character_id
  : ref.kind === "project" ? ref.original.character_id : characterRefKey(ref);

/** The choice a task keeps for a role: a member without the original it follows. */
export function stableRefOf(ref: PersonalCharacterRef | ProjectCharacterRef): PersonalCharacterRef | ProjectCharacterMemberRef;
export function stableRefOf(ref: CharacterRoleRef): CharacterChoiceRef;
export function stableRefOf(ref: CharacterRoleRef): CharacterChoiceRef {
  return ref.kind === "project" ? { kind: "project", member_id: ref.member_id } : ref;
}
