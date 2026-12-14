import { inputSchemaFor } from "./action-input.js";
import type { ActionDefinition } from "./actions.js";
import type { UiEnvironmentProblem } from "./ui-environment.js";
import { UI_FILE_PATTERNS, type UiDefinitionRef } from "./ui-files.js";
import { TEXT_REF_SCHEMA, type TextRef } from "./ui-text.js";

export const APPEARANCE_PROVIDER_ID = "system.appearance";
export const APPEARANCE_READ_PERMISSION = "appearance:read";
export const APPEARANCE_WRITE_PERMISSION = "appearance:write";

/** Home-wide choices. A null mono override uses the effective scheme's code role. */
export interface UiAppearanceSelection {
  readonly skin: UiDefinitionRef;
  readonly font: { readonly policy: "follow-skin" } | { readonly policy: "pinned"; readonly scheme: UiDefinitionRef };
  readonly mono: UiDefinitionRef | null;
}

export type UiAppearanceChoice =
  | { readonly kind: "selection"; readonly selection: UiAppearanceSelection }
  | { readonly kind: "restore" };

export interface UiAppearanceApplyInput { readonly choice: UiAppearanceChoice }
/** What the Home now uses; setting a value is idempotent and the last one written wins. */
export interface UiAppearanceApplied { readonly selection: UiAppearanceSelection }

export interface UiAppearanceBuiltin {
  readonly ref: UiDefinitionRef;
  readonly name: TextRef;
}
export interface UiAppearanceSkin extends UiAppearanceBuiltin { readonly recommended_font: UiDefinitionRef }

export interface UiAppearanceView {
  /** Null when none was chosen or the saved choice cannot be read; the baseline is then used. */
  readonly selection: UiAppearanceSelection | null;
  /** May fall back when a saved choice no longer resolves. This does not rewrite that choice. */
  readonly effective_selection: UiAppearanceSelection;
  readonly builtins: { readonly skins: readonly UiAppearanceSkin[]; readonly fonts: readonly UiAppearanceBuiltin[] };
  readonly problems: readonly UiEnvironmentProblem[];
}

const positiveRevision = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const ref = { type: "object", properties: {
  id: { type: "string", pattern: UI_FILE_PATTERNS.definition_id.source }, revision: positiveRevision,
}, required: ["id", "revision"] } as const;
const nullableRef = { anyOf: [ref, { type: "null" }] } as const;
const selection = { type: "object", properties: {
  skin: ref,
  font: { oneOf: [
    { type: "object", properties: { policy: { const: "follow-skin" } }, required: ["policy"] },
    { type: "object", properties: { policy: { const: "pinned" }, scheme: ref }, required: ["policy", "scheme"] },
  ] },
  mono: nullableRef,
}, required: ["skin", "font", "mono"] } as const;
const choice = { oneOf: [
  { type: "object", properties: { kind: { const: "selection" }, selection }, required: ["kind", "selection"] },
  { type: "object", properties: { kind: { const: "restore" } }, required: ["kind"] },
] } as const;
const applied = { type: "object", properties: { selection }, required: ["selection"] } as const;
const builtin = { type: "object", properties: { ref, name: TEXT_REF_SCHEMA }, required: ["ref", "name"] } as const;
const builtinSkin = { ...builtin, properties: { ...builtin.properties, recommended_font: ref }, required: [...builtin.required, "recommended_font"] } as const;
const view = { type: "object", properties: {
  selection: { anyOf: [selection, { type: "null" }] },
  effective_selection: selection,
  builtins: { type: "object", properties: {
    skins: { type: "array", items: builtinSkin }, fonts: { type: "array", items: builtin },
  }, required: ["skins", "fonts"] },
  problems: { type: "array", items: { type: "object", properties: {
    code: { type: "string" }, subject: { type: "string" }, detail: { type: "string" },
  }, required: ["code", "subject"] } },
}, required: ["selection", "effective_selection", "builtins", "problems"] } as const;

const person = { scope: "home", audiences: ["user"], subject_kinds: [] } as const;
const writes = { ...person, kind: "operation", effect: "local_write", permissions: [APPEARANCE_WRITE_PERMISSION] } as const;
const get: ActionDefinition<Record<string, never>, UiAppearanceView> = {
  capability_id: "appearance.selection.get", operation: "query",
  action: { ...person, kind: "query", effect: "read", permissions: [APPEARANCE_READ_PERMISSION],
    title: "View appearance", description: "Read the appearance of this Home and the built-in options.",
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: view },
};
const apply: ActionDefinition<UiAppearanceApplyInput, UiAppearanceApplied> = {
  capability_id: "appearance.selection.apply", operation: "command",
  action: { ...writes, title: "Apply appearance", description: "Apply the exact versions of a skin and fonts or restore the built-in appearance.",
    input_schema: inputSchemaFor<UiAppearanceApplyInput>()({ type: "object", properties: { choice }, required: ["choice"] }),
    output_schema: applied },
};

export const appearanceSelectionActions = { get, apply } as const;
