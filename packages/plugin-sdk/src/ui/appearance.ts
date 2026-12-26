import { UI_FILE_PATTERNS, type UiRoleSpec, type UiTokenValue, UI_COMPONENT_VALUES, UI_FONT_METRICS, UI_FONT_ROLE_NAMES, UI_RESOURCE_KINDS, UI_RESOURCE_LOADS, UI_ROLE_TYPES, UI_ROLE_VARIES_BY, type UiFileResult, type UiFontSchemeFile, type UiResourceRegistry, type UiSkinFile, type UiSpecFile, type TextRef, type UiDefinitionRef, type UiFileProblem, type UiFontFace, type UiFontFamily, type UiFontRole, type UiShadowLayer, type UiTokenMap } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "../json-value.js";
import { childPath, finishFile, readObject, readStrictJson, type ProblemSink } from "./file-reader.js";
import { PLUGIN_ICON_NAMES } from "./html.js";
import { textRefProblems } from "./text-lookup.js";

// What one token value may be (specs/font-and-skin-system/a-section-contract.md §3.2). Not published. A value is structure, never CSS text: anything
// that is not one of these shapes is refused here, so a selector, a function or a URL has no position to sit in.

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const inRange = (value: unknown, low: number, high: number): boolean => isNumber(value) && value >= low && value <= high;

const isRole = (value: unknown): boolean => typeof value === "string" && UI_FILE_PATTERNS.role_name.test(value);

const isColor = (value: unknown): boolean => typeof value === "string" && UI_FILE_PATTERNS.color.test(value);

const hasOnly = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every((name) => value[name] !== undefined) && Object.keys(value).every((name) => required.includes(name) || optional.includes(name));

function isRgba(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [red, green, blue, alpha] = value as unknown[];
  return [red, green, blue].every((channel) => Number.isInteger(channel) && inRange(channel, 0, 255)) && inRange(alpha, 0, 1);
}

const isRoleValue = (value: Record<string, unknown>): boolean => hasOnly(value, ["role"], ["fallback"]) && isRole(value.role) && (value.fallback === undefined || isColor(value.fallback));

function isShadowLayer(layer: unknown): boolean {
  if (!isRecord(layer) || !hasOnly(layer, ["x", "y", "blur", "color"], ["spread"])) return false;
  if (!isNumber(layer.x) || !isNumber(layer.y) || !inRange(layer.blur, 0, Number.MAX_VALUE)) return false;
  if (layer.spread !== undefined && !isNumber(layer.spread)) return false;
  if (isColor(layer.color)) return true;
  return isRecord(layer.color) && ((hasOnly(layer.color, ["rgba"]) && isRgba(layer.color.rgba)) || (hasOnly(layer.color, ["role"]) && isRole(layer.color.role)));
}

/** Each object shape by the field that names it. A plain string is a colour. */
const SHAPES: Readonly<Record<string, (value: Record<string, unknown>) => boolean>> = {
  rgba: (value) => hasOnly(value, ["rgba"]) && isRgba(value.rgba),
  role: isRoleValue,
  mix(value) {
    if (!hasOnly(value, ["mix"]) || !isRecord(value.mix) || !hasOnly(value.mix, ["role", "percent", "with"])) return false;
    return isRole(value.mix.role) && inRange(value.mix.percent, 0, 100) && value.mix.with === "transparent";
  },
  shadow: (value) => hasOnly(value, ["shadow"]) && Array.isArray(value.shadow) && value.shadow.length > 0 && value.shadow.every(isShadowLayer),
  px: (value) => hasOnly(value, ["px"]) && isNumber(value.px),
  ms: (value) => hasOnly(value, ["ms"]) && inRange(value.ms, 0, Number.MAX_VALUE),
  number: (value) => hasOnly(value, ["number"]) && isNumber(value.number),
  bezier: (value) => hasOnly(value, ["bezier"]) && Array.isArray(value.bezier) && value.bezier.length === 4 && value.bezier.every(isNumber),
  stroke(value) {
    if (!hasOnly(value, ["stroke"]) || !isRecord(value.stroke) || !hasOnly(value.stroke, ["width_px", "style", "role"])) return false;
    return inRange(value.stroke.width_px, 0, Number.MAX_VALUE) && value.stroke.style === "solid" && isRole(value.stroke.role);
  },
};

/** The shapes each type of role takes. Any role may name another with `role`. */
const SHAPES_OF_TYPE: Readonly<Record<UiRoleSpec["type"], readonly string[]>> = {
  color: ["color", "rgba", "mix", "role"],
  shadow: ["shadow", "role"],
  length: ["px", "role"],
  duration: ["ms", "role"],
  easing: ["bezier", "role"],
  stroke: ["stroke", "role"],
  number: ["number", "role"],
};

function shapeOf(value: unknown): string | null {
  if (typeof value === "string") return isColor(value) ? "color" : null;
  if (!isRecord(value)) return null;
  const shape = Object.keys(SHAPES).find((name) => value[name] !== undefined);
  return shape !== undefined && SHAPES[shape]!(value) ? shape : null;
}

/** Why this is not a value of the type, or `null` when it is one. */
export function tokenValueProblem(value: unknown, type: UiRoleSpec["type"]): string | null {
  const shape = shapeOf(value);
  if (shape === null) return `Not a valid token value; these files do not take CSS text, functions or URLs: ${JSON.stringify(value)?.slice(0, 80) ?? "empty"}`;
  return SHAPES_OF_TYPE[type].includes(shape) ? null : `A role of type ${type} does not take this kind of value`;
}

/** The roles a value reads. */
export function tokenValueRefs(value: UiTokenValue): readonly string[] {
  if (typeof value === "string") return [];
  if ("role" in value) return [value.role];
  if ("mix" in value) return [value.mix.role];
  if ("stroke" in value) return [value.stroke.role];
  if ("shadow" in value) return value.shadow.flatMap(({ color }) => (typeof color === "object" && "role" in color ? [color.role] : []));
  return [];
}

// The files of the appearance (specs/font-and-skin-system/a-section-contract.md §3). Each is read the same way: bytes, strict JSON, then its structure, with
// nothing kept that is not asked for. These are the checks a shape cannot make: which roles exist, which may be written, what refers to what.

export interface UiFileOptions {
  /** Which file, for the problems. */
  readonly file?: string;
}

/** Keywords that end a whole `font-family` declaration when written bare, which is how a name without a space is written. */
const CSS_WIDE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer", "default"]);

/** A package-relative path. Each segment starts with a letter, a digit or `_`, so there is no `..`, no hidden file, no absolute path and no backslash. */
const PATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u;

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;

const SHA256 = /^[0-9a-f]{64}$/u;

const LARGEST_CODE_POINT = 0x10ffff;

const THEME_MAPS = ["light", "dark"] as const;

const TERMINAL_MAPS = ["unset", "light", "dark"] as const;

const isOneOf = <T>(value: unknown, allowed: readonly T[]): value is T => (allowed as readonly unknown[]).includes(value);

const isPositiveInteger = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0;

function checkPattern(sink: ProblemSink, path: string, value: unknown, pattern: RegExp, what: string): void {
  if (typeof value !== "string" || !pattern.test(value)) sink.add(path, "ui.file_value", `Wrong shape for ${what}: ${JSON.stringify(value)?.slice(0, 80) ?? "empty"}`, `Use only the allowed characters in ${what}; for the shape see ${String(pattern)}`);
}

function checkDefinitionRef(sink: ProblemSink, path: string, value: unknown): void {
  const ref = readObject(sink, value, path, ["id", "revision"]);
  if (ref === null) return;
  checkPattern(sink, childPath(path, "id"), ref.id, UI_FILE_PATTERNS.definition_id, "id");
  if (!isPositiveInteger(ref.revision)) sink.add(childPath(path, "revision"), "ui.file_value", "revision must be a positive integer", "Write a number such as 1 or 2");
}

function checkIdentity(sink: ProblemSink, file: Record<string, unknown>): void {
  checkPattern(sink, "$.id", file.id, UI_FILE_PATTERNS.definition_id, "id");
  if (!isPositiveInteger(file.revision)) sink.add("$.revision", "ui.file_value", "revision must be a positive integer", "Write a number such as 1 or 2");
}

function checkTextRef(sink: ProblemSink, path: string, value: unknown): void {
  for (const reason of textRefProblems(value)) sink.add(path, "ui.file_text_ref", reason, "Write key for built-in ones and literal for ones named by the user");
}

function checkFollows(sink: ProblemSink, roles: ReadonlyMap<string, { role: UiRoleSpec; path: string }>): void {
  for (const { role, path } of roles.values()) {
    if (role.follows !== undefined && !roles.has(role.follows)) sink.add(childPath(path, "follows"), "ui.spec_unknown_role", `${role.follows}, which follows points to, is not in the spec`, "Write a role that is in the spec");
    else if (role.follows !== undefined && roles.get(role.follows)!.role.varies_by !== role.varies_by) sink.add(childPath(path, "follows"), "ui.spec_follows_axis", `${role.name} and ${role.follows}, which it follows, have different numbers of parts`, "The varies_by of the two roles must be the same");
    if (role.alias_of !== undefined && !roles.has(role.alias_of)) sink.add(childPath(path, "alias_of"), "ui.spec_unknown_role", `${role.alias_of}, which alias_of points to, is not in the spec`, "Write a role that is in the spec");
    const seen = new Set([role.name]);
    for (let next = role.follows; next !== undefined; next = roles.get(next)?.role.follows) {
      if (seen.has(next)) {
        sink.add(childPath(path, "follows"), "ui.role_cycle", `follows forms a cycle: ${[...seen, next].join(" → ")}`, "Break one of the links");
        break;
      }
      seen.add(next);
    }
  }
}

function readRoles(sink: ProblemSink, groups: unknown): Map<string, { role: UiRoleSpec; path: string }> {
  const roles = new Map<string, { role: UiRoleSpec; path: string }>();
  if (!Array.isArray(groups) || groups.length === 0) {
    sink.add("$.groups", "ui.file_wrong_type", "groups must be a non-empty array", "Write it as [{ \"group\": …, \"roles\": […] }]");
    return roles;
  }
  groups.forEach((value: unknown, groupIndex) => {
    const groupPath = `$.groups[${groupIndex}]`;
    const group = readObject(sink, value, groupPath, ["group", "roles"]);
    if (group === null) return;
    checkPattern(sink, childPath(groupPath, "group"), group.group, UI_FILE_PATTERNS.role_name, "group name");
    if (!Array.isArray(group.roles)) {
      sink.add(childPath(groupPath, "roles"), "ui.file_wrong_type", "roles must be an array", "Write it as [{ \"name\": …, \"type\": …, \"varies_by\": … }]");
      return;
    }
    group.roles.forEach((entry: unknown, index) => {
      const path = `${groupPath}.roles[${index}]`;
      const role = readObject(sink, entry, path, ["name", "type", "varies_by"], ["follows", "alias_of", "locked"]);
      if (role === null) return;
      checkPattern(sink, childPath(path, "name"), role.name, UI_FILE_PATTERNS.role_name, "role name");
      if (!isOneOf(role.type, UI_ROLE_TYPES)) sink.add(childPath(path, "type"), "ui.file_value", "Unknown type", `Write one of ${UI_ROLE_TYPES.join(", ")}`);
      if (!isOneOf(role.varies_by, UI_ROLE_VARIES_BY)) sink.add(childPath(path, "varies_by"), "ui.file_value", "Unknown varies_by", `Write one of ${UI_ROLE_VARIES_BY.join(", ")}`);
      if (typeof role.name !== "string") return;
      if (roles.has(role.name)) sink.add(childPath(path, "name"), "ui.spec_repeated_role", `Role ${role.name} is written twice`, "Keep only one");
      roles.set(role.name, { role: entry as UiRoleSpec, path });
    });
  });
  return roles;
}

function readFontRoles(sink: ProblemSink, fontRoles: unknown, roles: ReadonlyMap<string, unknown>): Set<string> {
  const tokens = new Set<string>();
  if (!Array.isArray(fontRoles)) {
    sink.add("$.font_roles", "ui.file_wrong_type", "font_roles must be an array", `List ${UI_FONT_ROLE_NAMES.join(", ")}`);
    return tokens;
  }
  const named = new Set<unknown>();
  fontRoles.forEach((value: unknown, index) => {
    const path = `$.font_roles[${index}]`;
    const fontRole = readObject(sink, value, path, ["name", "tokens"]);
    if (fontRole === null) return;
    if (!isOneOf(fontRole.name, UI_FONT_ROLE_NAMES)) sink.add(childPath(path, "name"), "ui.file_value", "Unknown font role", `Write one of ${UI_FONT_ROLE_NAMES.join(", ")}`);
    if (named.has(fontRole.name)) sink.add(childPath(path, "name"), "ui.spec_repeated_role", `Font role ${String(fontRole.name)} is written twice`, "Keep only one");
    named.add(fontRole.name);
    const tokenFields = ["family", "weight", "tracking", "size", "line_height"] as const;
    const declared = readObject(sink, fontRole.tokens, childPath(path, "tokens"), [], tokenFields);
    for (const field of tokenFields) {
      if (!declared || declared[field] === undefined) continue;
      const token = declared[field];
      const tokenPath = childPath(childPath(path, "tokens"), field);
      checkPattern(sink, tokenPath, token, UI_FILE_PATTERNS.role_name, "token name");
      if (roles.has(token as string) || tokens.has(token as string)) sink.add(tokenPath, "ui.spec_repeated_role", `Token ${String(token)} is already used by another role`, "Use another name: a token has only one source");
      tokens.add(token as string);
    }
  });
  for (const name of UI_FONT_ROLE_NAMES) if (!named.has(name)) sink.add("$.font_roles", "ui.file_missing_field", `Font role ${name} is missing`, `Add ${name}`);
  return tokens;
}

function checkLocked(sink: ProblemSink, roles: ReadonlyMap<string, { role: UiRoleSpec; path: string }>, tokens: ReadonlySet<string>): void {
  for (const { role, path } of roles.values()) {
    if (role.locked === undefined || !isOneOf(role.type, UI_ROLE_TYPES)) continue;
    const lockedPath = childPath(path, "locked");
    const problem = tokenValueProblem(role.locked, role.type);
    if (problem !== null) {
      sink.add(lockedPath, "ui.file_token_value", problem, "Write it in the structure of spec section 3.2");
      continue;
    }
    for (const ref of tokenValueRefs(role.locked)) if (!roles.has(ref) && !tokens.has(ref)) sink.add(lockedPath, "ui.spec_unknown_role", `The referenced ${ref} is not in the spec`, "Write a role that is in the spec");
  }
}

function checkComponents(sink: ProblemSink, components: unknown): void {
  if (!Array.isArray(components) || !components.length) {
    sink.add("$.components", "ui.file_wrong_type", "components must be a non-empty array", "List the components the spec board actually implements");
    return;
  }
  const seen = new Set<string>();
  const { groups, uses, intents, data } = UI_COMPONENT_VALUES;
  const choices = { group: groups, use: uses, data, icon: PLUGIN_ICON_NAMES };
  components.forEach((entry: unknown, index) => {
    const path = `$.components[${index}]`;
    const row = readObject(sink, entry, path, ["kind", "catalog", "name", "description", "group", "use", "intents", "data", "icon"]);
    if (!row) return;
    const kind = childPath(path, "kind");
    checkPattern(sink, kind, row.kind, UI_FILE_PATTERNS.definition_id, "component kind");
    if (typeof row.kind === "string") {
      if (seen.has(row.kind)) sink.add(kind, "ui.spec_repeated_component", `Component ${row.kind} is written twice`, "Register each kind only once");
      seen.add(row.kind);
    }
    if (typeof row.catalog !== "string" || !row.catalog.trim() || row.catalog.length > 80) sink.add(childPath(path, "catalog"), "ui.file_value", "catalog must be a component name of 1 to 80 characters", "Write the name of the matching primitive");
    checkTextRef(sink, childPath(path, "name"), row.name);
    checkTextRef(sink, childPath(path, "description"), row.description);
    for (const [field, allowed] of Object.entries(choices)) {
      if (!isOneOf<unknown>(row[field], allowed)) sink.add(childPath(path, field), "ui.file_value", `Unknown value for ${field}`, "Use a value the shared spec allows");
    }
    if (!Array.isArray(row.intents) || row.intents.some(intent => !isOneOf(intent, intents)) || new Set(row.intents).size !== row.intents.length
      || (row.use === "part" && !row.intents.length)) {
      sink.add(childPath(path, "intents"), "ui.file_value", "intents must list distinct purposes, and an installable component has at least one", "Fill in by the purposes the component can serve");
    }
  });
}

/** `resources/ui-spec.json`: every role, its type and what may vary. */
export function parseUiSpecFile(source: string, options: UiFileOptions = {}): UiFileResult<UiSpecFile> {
  const read = readStrictJson(source, options.file ?? "ui-spec.json", undefined);
  if (!read.ok) return read;
  const { sink, value } = read;
  const spec = readObject(sink, value, "$", ["id", "revision", "baseline_skin", "baseline_font", "groups", "font_roles", "components"], ["format_version"]);
  if (spec === null) return finishFile(sink, value);
  checkIdentity(sink, spec);
  checkDefinitionRef(sink, "$.baseline_skin", spec.baseline_skin);
  checkDefinitionRef(sink, "$.baseline_font", spec.baseline_font);
  const roles = readRoles(sink, spec.groups);
  const tokens = readFontRoles(sink, spec.font_roles, roles);
  checkComponents(sink, spec.components);
  checkFollows(sink, roles);
  checkLocked(sink, roles, tokens);
  return finishFile(sink, value);
}

function checkSkinRole(sink: ProblemSink, path: string, name: string, value: unknown, where: UiRoleSpec["varies_by"], roles: ReadonlyMap<string, UiRoleSpec>, tokens: ReadonlySet<string>, isBaseline: boolean): void {
  checkPattern(sink, path, name, UI_FILE_PATTERNS.role_name, "role name");
  const role = roles.get(name);
  if (role === undefined) {
    sink.add(path, "ui.skin_unknown_role", `The spec has no role ${name.slice(0, 60)}`, "Write only roles that are in the spec; a skin cannot add tokens");
    return;
  }
  if (role.locked !== undefined) sink.add(path, "ui.skin_locked_role", `${name} cannot be customized: a skin cannot change the minimums for touch and focus`, "Delete this line");
  if (role.alias_of !== undefined && !isBaseline) sink.add(path, "ui.skin_alias_role", `${name} is bound to ${role.alias_of} in a later style layer, so writing it has no effect`, `Delete this line and change ${role.alias_of}`);
  if (role.varies_by !== where) sink.add(path, "ui.skin_wrong_axis", `${name} has varies_by ${role.varies_by} and does not belong here`, role.varies_by === "theme" ? "Write it in light and dark" : role.varies_by === "none" ? "Write it in shared" : "Write it in terminal");
  const problem = tokenValueProblem(value, role.type);
  if (problem !== null) {
    sink.add(path, "ui.file_token_value", problem, "Write it in the structure of spec section 3.2");
    return;
  }
  for (const ref of tokenValueRefs(value as Parameters<typeof tokenValueRefs>[0])) if (!roles.has(ref) && !tokens.has(ref)) sink.add(path, "ui.skin_unknown_role", `The referenced ${ref} is not in the spec`, "Write a role that is in the spec");
}

const specRoles = (spec: UiSpecFile): ReadonlyMap<string, UiRoleSpec> => new Map(spec.groups.flatMap((group) => group.roles.map((role) => [role.name, role] as const)));

const specFontTokens = (spec: UiSpecFile): ReadonlySet<string> => new Set(spec.font_roles.flatMap((role) => Object.values(role.tokens)));

/**
 * A skin. It is read against the one spec it names, because a role a skin may not write is the spec's to say: a `locked` role, or an `alias_of` role outside
 * the baseline, where the value would silently do nothing.
 */
export function parseSkinFile(source: string, spec: UiSpecFile, options: UiFileOptions = {}): UiFileResult<UiSkinFile> {
  const read = readStrictJson(source, options.file ?? "skin.json", undefined);
  if (!read.ok) return read;
  const { sink, value } = read;
  const skin = readObject(sink, value, "$", ["id", "revision", "spec", "name", "recommended_font", "light", "dark", "shared", "terminal"], ["format_version"]);
  if (skin === null) return finishFile(sink, value);
  checkIdentity(sink, skin);
  checkDefinitionRef(sink, "$.spec", skin.spec);
  checkDefinitionRef(sink, "$.recommended_font", skin.recommended_font);
  checkTextRef(sink, "$.name", skin.name);
  const named = isRecord(skin.spec) ? skin.spec : {};
  if (named.id !== spec.id || named.revision !== spec.revision) sink.add("$.spec", "ui.skin_spec_mismatch", `This skin is written for ${String(named.id)} revision ${String(named.revision)}, but the current spec is ${spec.id} revision ${spec.revision}`, "Update it to the current spec, then change spec");
  const isBaseline = skin.id === spec.baseline_skin.id && skin.revision === spec.baseline_skin.revision;
  const roles = specRoles(spec);
  const tokens = specFontTokens(spec);
  const checkMap = (path: string, map: unknown, where: UiRoleSpec["varies_by"]) => {
    for (const [name, token] of Object.entries(readObject(sink, map, path, [], Object.keys(isRecord(map) ? map : {})) ?? {})) checkSkinRole(sink, childPath(path, name), name, token, where, roles, tokens, isBaseline);
  };
  for (const theme of THEME_MAPS) checkMap(`$.${theme}`, skin[theme], "theme");
  checkMap("$.shared", skin.shared, "none");
  const terminal = readObject(sink, skin.terminal, "$.terminal", [], TERMINAL_MAPS);
  for (const name of TERMINAL_MAPS) if (terminal?.[name] !== undefined) checkMap(`$.terminal.${name}`, terminal[name], "terminal");
  return finishFile(sink, value);
}

function checkFontName(sink: ProblemSink, path: string, value: unknown): void {
  checkPattern(sink, path, value, UI_FILE_PATTERNS.font_name, "font name");
  if (typeof value === "string" && CSS_WIDE_KEYWORDS.has(value.toLowerCase())) sink.add(path, "ui.font_keyword", `${value} is a CSS keyword, not a font name: writing it would invalidate the whole font-family`, "Write a real font name");
}

function checkFontRole(sink: ProblemSink, path: string, value: unknown, faces: ReadonlySet<unknown>): void {
  const role = readObject(sink, value, path, [], ["families", "weight", "tracking_em", "size_px", "line_height"]);
  if (role === null) return;
  if (role.weight !== undefined && !(Number.isInteger(role.weight) && (role.weight as number) >= 1 && (role.weight as number) <= 1000)) sink.add(childPath(path, "weight"), "ui.file_value", "weight must be an integer from 1 to 1000", "Write a number such as 400 or 500");
  if (role.tracking_em !== undefined && !(typeof role.tracking_em === "number" && Math.abs(role.tracking_em) <= 1)) sink.add(childPath(path, "tracking_em"), "ui.file_value", "tracking_em must be a number from -1 to 1", "Write a number such as -0.011");
  for (const [field, [min, max]] of Object.entries(UI_FONT_METRICS)) {
    const metric = role[field];
    if (metric !== undefined && !(typeof metric === "number" && metric >= min && metric <= max)) {
      sink.add(childPath(path, field), "ui.file_value", `${field} must be a number from ${min} to ${max}`, `Enter a number between ${min} and ${max}`);
    }
  }
  if (role.families === undefined) return;
  if (!Array.isArray(role.families) || role.families.length === 0) {
    sink.add(childPath(path, "families"), "ui.file_wrong_type", "families must be a non-empty array", "Write it as [{ \"system\": … }, { \"face\": … }]");
    return;
  }
  role.families.forEach((entry: unknown, index) => {
    const entryPath = `${path}.families[${index}]`;
    const family = readObject(sink, entry, entryPath, [], ["system", "face"]);
    if (family === null) return;
    if ((family.system === undefined) === (family.face === undefined)) sink.add(entryPath, "ui.file_value", "Only one of system and face can be written", "Write system for a system font and face for a font the scheme ships");
    if (family.system !== undefined) checkFontName(sink, childPath(entryPath, "system"), family.system);
    if (family.face === undefined) return;
    checkFontName(sink, childPath(entryPath, "face"), family.face);
    if (!faces.has(family.face)) sink.add(childPath(entryPath, "face"), "ui.font_unknown_face", `faces has no ${String(family.face).slice(0, 60)}`, "Add it to faces, or write system");
  });
}

function checkUnicodeRange(sink: ProblemSink, path: string, entry: unknown): void {
  checkPattern(sink, path, entry, UI_FILE_PATTERNS.unicode_range, "unicode_range");
  if (typeof entry !== "string") return;
  const [start, end = start] = entry.slice(2).split("-").map((digits) => Number.parseInt(digits, 16));
  if (start! > LARGEST_CODE_POINT || end! > LARGEST_CODE_POINT || start! > end!) sink.add(path, "ui.file_value", `${entry} is not a valid code point range`, "Code points do not exceed U+10FFFF, and ranges go from low to high");
}

function checkFontFace(sink: ProblemSink, path: string, value: unknown): void {
  const face = readObject(sink, value, path, ["family", "weight", "unicode_range", "resource"]);
  if (face === null) return;
  checkFontName(sink, childPath(path, "family"), face.family);
  const weight = Array.isArray(face.weight) && face.weight.length === 2 && (face.weight[0] as number) <= (face.weight[1] as number) ? face.weight : [face.weight];
  if (!weight.every((one: unknown) => Number.isInteger(one) && (one as number) >= 1 && (one as number) <= 1000)) sink.add(childPath(path, "weight"), "ui.file_value", "weight must be an integer from 1 to 1000, or two integers from low to high", "Write 400 or [100, 900]");
  checkPattern(sink, childPath(path, "resource"), face.resource, UI_FILE_PATTERNS.resource_id, "resource id");
  if (!Array.isArray(face.unicode_range) || face.unicode_range.length === 0) sink.add(childPath(path, "unicode_range"), "ui.file_wrong_type", "unicode_range must be a non-empty array", "Write a range such as [\"U+0000-00FF\"]");
  else face.unicode_range.forEach((entry: unknown, index) => checkUnicodeRange(sink, `${path}.unicode_range[${index}]`, entry));
}

/** A font scheme: the families, weights and tracking of each role, and the faces it brings. */
export function parseFontScheme(source: string, options: UiFileOptions = {}): UiFileResult<UiFontSchemeFile> {
  const read = readStrictJson(source, options.file ?? "font-scheme.json", undefined);
  if (!read.ok) return read;
  const { sink, value } = read;
  const scheme = readObject(sink, value, "$", ["id", "revision", "name", "roles", "faces"], ["format_version"]);
  if (scheme === null) return finishFile(sink, value);
  checkIdentity(sink, scheme);
  checkTextRef(sink, "$.name", scheme.name);
  const faces = Array.isArray(scheme.faces) ? scheme.faces : [];
  if (!Array.isArray(scheme.faces)) sink.add("$.faces", "ui.file_wrong_type", "faces must be an array", "Write [] if no font is shipped");
  faces.forEach((face: unknown, index) => checkFontFace(sink, `$.faces[${index}]`, face));
  const declared = new Set(faces.map((face: unknown) => (isRecord(face) ? face.family : undefined)));
  const roles = readObject(sink, scheme.roles, "$.roles", UI_FONT_ROLE_NAMES);
  for (const name of UI_FONT_ROLE_NAMES) if (roles?.[name] !== undefined) checkFontRole(sink, `$.roles.${name}`, roles[name], declared);
  return finishFile(sink, value);
}

function checkPackagePath(sink: ProblemSink, path: string, value: unknown): void {
  if (typeof value !== "string" || !value.split("/").every((segment) => PATH_SEGMENT.test(segment))) sink.add(path, "ui.registry_path", `Path ${JSON.stringify(value)?.slice(0, 80) ?? "empty"} is not a relative path inside the package`, "Write a path such as fonts/a.woff2, not starting with /, without .. or backslashes");
}

function checkResourceRow(sink: ProblemSink, path: string, value: unknown, ids: Set<unknown>): void {
  const binary = isRecord(value) && (value.kind === "font" || value.kind === "asset");
  const row = readObject(sink, value, path, ["id", "owner", "package", "path", "load", "kind", ...(binary ? ["sha256", "license"] : [])], ["route"]);
  if (row === null) return;
  checkPattern(sink, childPath(path, "id"), row.id, UI_FILE_PATTERNS.resource_id, "resource id");
  if (ids.has(row.id)) sink.add(childPath(path, "id"), "ui.registry_repeated_id", `Resource ${String(row.id)} is registered twice`, "Keep only one row");
  ids.add(row.id);
  if (!isOneOf(row.kind, UI_RESOURCE_KINDS)) sink.add(childPath(path, "kind"), "ui.file_value", "Unknown kind: this table only takes files that ship with the product and have a path inside a package", `Write one of ${UI_RESOURCE_KINDS.join(", ")}`);
  if (!isOneOf(row.load, UI_RESOURCE_LOADS)) sink.add(childPath(path, "load"), "ui.file_value", "Unknown load", `Write one of ${UI_RESOURCE_LOADS.join(", ")}`);
  if (typeof row.owner !== "string" || row.owner === "") sink.add(childPath(path, "owner"), "ui.file_value", `owner must be a non-empty string`, "Write the owner's name");
  checkPattern(sink, childPath(path, "package"), row.package, PACKAGE_NAME, "package name");
  checkPackagePath(sink, childPath(path, "path"), row.path);
  if (row.route !== undefined) checkPattern(sink, childPath(path, "route"), row.route, UI_FILE_PATTERNS.route, "route");
  if (!binary) return;
  checkPattern(sink, childPath(path, "sha256"), row.sha256, SHA256, "sha256");
  const license = readObject(sink, row.license, childPath(path, "license"), ["spdx", "source"], ["notice_path"]);
  if (license === null) return;
  for (const name of ["spdx", "source"]) if (license[name] !== undefined && (typeof license[name] !== "string" || license[name] === "")) sink.add(childPath(childPath(path, "license"), name), "ui.file_value", `${name} must be a non-empty string`, "State the license and source clearly");
  if (license.notice_path !== undefined) checkPackagePath(sink, childPath(childPath(path, "license"), "notice_path"), license.notice_path);
}

/** `resources/registry.json`: what ships with the product, and where it is in its package. */
export function parseResourceRegistry(source: string, options: UiFileOptions = {}): UiFileResult<UiResourceRegistry> {
  const read = readStrictJson(source, options.file ?? "registry.json", undefined);
  if (!read.ok) return read;
  const { sink, value } = read;
  const registry = readObject(sink, value, "$", ["resources"], ["format_version"]);
  if (registry === null) return finishFile(sink, value);
  if (registry.resources !== undefined && !Array.isArray(registry.resources)) sink.add("$.resources", "ui.file_wrong_type", "resources must be an array", "One resource per row");
  const ids = new Set<unknown>();
  (Array.isArray(registry.resources) ? registry.resources : []).forEach((row: unknown, index) => checkResourceRow(sink, `$.resources[${index}]`, row, ids));
  return finishFile(sink, value);
}

// From parsed files to what is on show (specs/font-and-skin-system/a-section-contract.md §3.2, §4.2). A value of a role: the skin's own, then the
// resolved value of the role it `follows`, then the baseline's; a `locked` role is the spec's whatever a skin says. Written back as the CSS text it replaced.

/** The axes of a skin. `terminal_*` are the two themes of a terminal; `unset` is `:root` with none chosen. */
type Axis = "light" | "dark" | "shared" | "unset" | "terminal_light" | "terminal_dark";

type TerminalAxis = "unset" | "light" | "dark";

const AXES_OF: Readonly<Record<UiRoleSpec["varies_by"], readonly Axis[]>> = { theme: ["light", "dark"], none: ["shared"], terminal: ["unset", "terminal_light", "terminal_dark"] };

export interface UiResolvedRole { readonly name: string; readonly group: string; readonly varies_by: UiRoleSpec["varies_by"] }

/** Every role with a value, on the axes it has. */
export interface UiResolvedSkin {
  readonly ref: UiDefinitionRef;
  readonly spec: UiDefinitionRef;
  readonly name: TextRef;
  readonly recommended_font: UiDefinitionRef;
  /** The spec's output order. */
  readonly roles: readonly UiResolvedRole[];
  readonly light: UiTokenMap;
  readonly dark: UiTokenMap;
  readonly shared: UiTokenMap;
  readonly terminal: Readonly<Record<TerminalAxis, UiTokenMap>>;
}

type AxisValues = Readonly<Record<Axis, UiTokenMap>>;

const ref = ({ id, revision }: UiDefinitionRef): UiDefinitionRef => ({ id, revision });

const sameRef = (one: UiDefinitionRef, other: UiDefinitionRef): boolean => one.id === other.id && one.revision === other.revision;

function mapOf(skin: UiSkinFile, axis: Axis): UiTokenMap | undefined {
  if (axis === "unset") return skin.terminal.unset;
  if (axis === "terminal_light") return skin.terminal.light;
  if (axis === "terminal_dark") return skin.terminal.dark;
  return skin[axis];
}

const own = (map: UiTokenMap | undefined, name: string): UiTokenValue | undefined => (map !== undefined && Object.hasOwn(map, name) ? map[name] : undefined);

function fillAxes(spec: UiSpecFile, skin: UiSkinFile, baseline: AxisValues | null, problems: UiFileProblem[]): AxisValues {
  const roles = new Map(spec.groups.flatMap((group) => group.roles.map((role) => [role.name, role] as const)));
  const valueOf = (role: UiRoleSpec, axis: Axis): UiTokenValue | undefined => {
    if (role.locked !== undefined) return role.locked;
    const written = own(mapOf(skin, axis), role.name);
    if (written !== undefined) return written;
    const followed = role.follows === undefined ? undefined : roles.get(role.follows);
    return followed !== undefined ? valueOf(followed, axis) : own(baseline?.[axis], role.name);
  };
  const values: Record<Axis, Record<string, UiTokenValue>> = { light: {}, dark: {}, shared: {}, unset: {}, terminal_light: {}, terminal_dark: {} };
  for (const role of roles.values()) {
    for (const axis of AXES_OF[role.varies_by]) {
      const value = valueOf(role, axis);
      if (value !== undefined) values[axis][role.name] = value;
      else if (baseline === null) problems.push({ file: `${skin.id}.json`, path: `$.${axis}.${role.name}`, code: "ui.skin_role_missing", reason: `The baseline skin gives no value for ${role.name}`, fix: "A baseline skin must give every role in the spec" });
    }
  }
  return values;
}

/** A cycle can span two files: this skin's `a` reads `b`, and the `b` it left out reads `a` in the baseline. So it is looked for here, on the values in force. */
function cycleProblems(skin: UiSkinFile, values: AxisValues, problems: UiFileProblem[]): void {
  const reported = new Set<string>();
  for (const theme of ["light", "dark"] as const) for (const terminal of ["unset", "terminal_light", "terminal_dark"] as const) {
    const inForce: UiTokenMap = { ...values.shared, ...values[theme], ...values[terminal] };
    const done = new Set<string>();
    const visit = (name: string, trail: readonly string[]): void => {
      if (trail.includes(name)) {
        const cycle = [...trail.slice(trail.indexOf(name)), name].join(" → ");
        if (!reported.has(name)) problems.push({ file: `${skin.id}.json`, path: `$.${theme}.${name}`, code: "ui.role_cycle", reason: `References form a cycle: ${cycle}`, fix: "Break one of the links" });
        reported.add(name);
        return;
      }
      if (done.has(name)) return;
      const value = own(inForce, name);
      for (const next of value === undefined ? [] : tokenValueRefs(value)) visit(next, [...trail, name]);
      done.add(name);
    };
    for (const name of Object.keys(inForce)) visit(name, []);
  }
}

/** The whole value of a skin, or of the baseline when `skin` is left out. A cycle, or a baseline that does not write every role, is a problem here. */
export function resolveSkin(spec: UiSpecFile, baseline: UiSkinFile, skin?: UiSkinFile): UiFileResult<UiResolvedSkin> {
  const problems: UiFileProblem[] = [];
  if (!sameRef(baseline, spec.baseline_skin)) problems.push({ file: `${baseline.id}.json`, path: "$.id", code: "ui.skin_not_baseline", reason: `The baseline skin of the spec is ${spec.baseline_skin.id} revision ${spec.baseline_skin.revision}`, fix: "Pass that one in" });
  const base = fillAxes(spec, baseline, null, problems);
  const chosen = skin ?? baseline;
  const values = skin === undefined ? base : fillAxes(spec, skin, base, problems);
  cycleProblems(chosen, values, problems);
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    value: {
      ref: ref(chosen),
      spec: ref(chosen.spec),
      name: chosen.name,
      recommended_font: ref(chosen.recommended_font),
      roles: spec.groups.flatMap(({ group, roles }) => roles.map(({ name, varies_by }) => ({ name, group, varies_by }))),
      light: values.light,
      dark: values.dark,
      shared: values.shared,
      terminal: { unset: values.unset, light: values.terminal_light, dark: values.terminal_dark },
    },
  };
}

/** No leading zero, the way these files' values are written today: `.05`, `-.011`. */
const cssNumber = (value: number): string => String(value).replace(/^(-?)0\./u, "$1.");

const cssLength = (value: number): string => (value === 0 ? "0" : `${cssNumber(value)}px`);

const cssVar = (role: string): string => `var(--${role})`;

const cssRgba = ([red, green, blue, alpha]: readonly [number, number, number, number]): string => `rgba(${red}, ${green}, ${blue}, ${cssNumber(alpha)})`;

function cssShadowLayer({ x, y, blur, spread, color }: UiShadowLayer): string {
  const paint = typeof color === "string" ? color : "rgba" in color ? cssRgba(color.rgba) : cssVar(color.role);
  return [cssLength(x), cssLength(y), cssLength(blur), ...(spread === undefined ? [] : [cssLength(spread)]), paint].join(" ");
}

/** The CSS text of a value. A hex colour keeps its letter case, so a file writes back what it replaced. */
function cssValue(value: UiTokenValue): string {
  if (typeof value === "string") return value;
  if ("rgba" in value) return cssRgba(value.rgba);
  if ("role" in value) return value.fallback === undefined ? cssVar(value.role) : `var(--${value.role}, ${value.fallback})`;
  if ("mix" in value) return `color-mix(in srgb, ${cssVar(value.mix.role)} ${cssNumber(value.mix.percent)}%, ${value.mix.with})`;
  if ("shadow" in value) return value.shadow.map(cssShadowLayer).join(", ");
  if ("px" in value) return cssLength(value.px);
  // A time keeps its unit even at 0: a bare 0 is not a valid time in CSS.
  if ("ms" in value) return `${cssNumber(value.ms)}ms`;
  if ("number" in value) return cssNumber(value.number);
  if ("bezier" in value) return `cubic-bezier(${value.bezier.map(cssNumber).join(", ")})`;
  return `${cssLength(value.stroke.width_px)} ${value.stroke.style} ${cssVar(value.stroke.role)}`;
}

export interface SkinTokenSelection {
  /** Which theme's values to write. Left out, roles that vary by theme are not written. */
  readonly theme?: "light" | "dark";
  /** Which terminal values to write. Left out, the terminal's roles are not written. */
  readonly terminal?: TerminalAxis;
  /** Only these groups of the spec. */
  readonly groups?: readonly string[];
  /** Only these roles, in this order. */
  readonly names?: readonly string[];
}

/** `--name: value;` per role, one space between them. */
export function skinTokenDeclarations(skin: UiResolvedSkin, select: SkinTokenSelection = {}): string {
  const byName = new Map(skin.roles.map((role) => [role.name, role]));
  const roles = select.names === undefined ? skin.roles : select.names.flatMap((name) => byName.get(name) ?? []);
  return roles.flatMap((role) => {
    if (select.groups !== undefined && !select.groups.includes(role.group)) return [];
    const map = role.varies_by === "none" ? skin.shared : role.varies_by === "theme" ? (select.theme === undefined ? undefined : skin[select.theme]) : select.terminal === undefined ? undefined : skin.terminal[select.terminal];
    const value = own(map, role.name);
    return value === undefined ? [] : [`--${role.name}: ${cssValue(value)};`];
  }).join(" ");
}

export interface UiResolvedFont {
  readonly ref: UiDefinitionRef;
  readonly name: TextRef;
  /** Token name to its CSS text, in the spec's order. */
  readonly tokens: Readonly<Record<string, string>>;
  /** The faces the families in force name. */
  readonly faces: readonly UiFontFace[];
}

/** A name is quoted when it has a space. A `face` always is: left bare, a face called `serif` would be the generic family and not the file. */
function cssFamily(family: UiFontFamily): string {
  if ("face" in family) return `"${family.face}"`;
  return family.system.includes(" ") ? `"${family.system}"` : family.system;
}

/** The token values of a font scheme. A role's field a scheme leaves out comes from the baseline, the one level the skins have too. */
export function resolveFontScheme(spec: UiSpecFile, baseline: UiFontSchemeFile, scheme?: UiFontSchemeFile): UiFileResult<UiResolvedFont> {
  const chosen = scheme ?? baseline;
  const problems: UiFileProblem[] = [];
  if (baseline.id !== spec.baseline_font.id || baseline.revision !== spec.baseline_font.revision) problems.push({ file: `${baseline.id}.json`, path: "$.id", code: "ui.font_not_baseline", reason: `The baseline font of the spec is ${spec.baseline_font.id} revision ${spec.baseline_font.revision}`, fix: "Pass that one in" });
  const tokens: Record<string, string> = {};
  const used = new Set<string>();
  const bodyFamily = spec.font_roles.find(role => role.name === "body")?.tokens.family;
  const write = (token: string | undefined, value: string | undefined, role: string, field: keyof UiFontRole) => {
    if (token === undefined) return;
    if (value !== undefined) tokens[token] = value;
    else problems.push({ file: `${baseline.id}.json`, path: `$.roles.${role}.${field}`, code: "ui.font_role_missing", reason: `The baseline font gives no ${field} for ${role}`, fix: "A baseline font must give every value the spec requires" });
  };
  for (const { name, tokens: names } of spec.font_roles) {
    const role: UiFontRole = { ...baseline.roles[name], ...chosen.roles[name] };
    for (const family of role.families ?? []) if ("face" in family) used.add(family.face);
    // Proportional roles that do not specify their own family inherit the scheme's body family.
    const sharedFamily = name !== "body" && name !== "code" && bodyFamily ? cssVar(bodyFamily) : undefined;
    write(names.family, role.families?.map(cssFamily).join(", ") ?? sharedFamily, name, "families");
    write(names.weight, role.weight === undefined ? undefined : String(role.weight), name, "weight");
    write(names.tracking, role.tracking_em === undefined ? undefined : role.tracking_em === 0 ? "0" : `${cssNumber(role.tracking_em)}em`, name, "tracking_em");
    write(names.size, role.size_px === undefined ? undefined : cssLength(role.size_px), name, "size_px");
    write(names.line_height, role.line_height === undefined ? undefined : cssNumber(role.line_height), name, "line_height");
  }
  if (problems.length > 0) return { ok: false, problems };
  const faces = [...chosen.faces, ...(scheme === undefined ? [] : baseline.faces)].filter((face, index, all) => used.has(face.family) && all.findIndex((other) => other.family === face.family && other.resource === face.resource) === index);
  return { ok: true, value: { ref: ref(chosen), name: chosen.name, tokens, faces } };
}

/** `--name: value;` per token, one space between them. `names` picks and orders them. */
export function fontTokenDeclarations(font: UiResolvedFont, names: readonly string[] = Object.keys(font.tokens)): string {
  return names.flatMap((name) => (Object.hasOwn(font.tokens, name) ? [`--${name}: ${font.tokens[name]};`] : [])).join(" ");
}

const FONT_FORMATS: Readonly<Record<string, string>> = { woff2: "woff2", woff: "woff", ttf: "truetype", otf: "opentype" };

/** The `@font-face` rules of the faces in force. A face's file is a row of the registry, and its `src` that row's `route`: a scheme never holds a path. */
export function fontFaceRules(font: UiResolvedFont, registry: UiResourceRegistry): UiFileResult<string> {
  const problems: UiFileProblem[] = [];
  const rules = font.faces.flatMap((face) => {
    const row = registry.resources.find((candidate) => candidate.id === face.resource);
    if (row === undefined || row.kind !== "font" || row.route === undefined) {
      problems.push({ file: `${font.ref.id}.json`, path: "$.faces", code: "ui.font_resource_unknown", reason: `Resource ${face.resource} of font ${face.family} is not a font with a route in the registry`, fix: "Add this row to the registry, or change resource" });
      return [];
    }
    const format = FONT_FORMATS[row.route.slice(row.route.lastIndexOf(".") + 1)];
    const weight = typeof face.weight === "number" ? String(face.weight) : face.weight.join(" ");
    return [[
      "  @font-face {",
      `    font-family: "${face.family}";`,
      "    font-style: normal;",
      "    font-display: swap;",
      `    font-weight: ${weight};`,
      `    src: url("${row.route}")${format === undefined ? "" : ` format("${format}")`};`,
      `    unicode-range: ${face.unicode_range.join(", ")};`,
      "  }",
    ].join("\n")];
  });
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: rules.join("\n") };
}
