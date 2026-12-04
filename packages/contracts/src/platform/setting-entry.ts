import type { JsonSchema } from "./json.js";
import type { TextRef } from "./ui-text.js";

/** One setting as its owner declares it; reading and writing it is `platform/settings`. */
export const SETTINGS_LAYERS = ["project", "personal"] as const;
export const SETTINGS_CONSEQUENCES = ["reach", "cost", "external", "schedule"] as const;
export type SettingLayer = (typeof SETTINGS_LAYERS)[number];
export type SettingConsequence = (typeof SETTINGS_CONSEQUENCES)[number];

export interface SettingEntryDeclaration {
  /** A stable name. The declaring installation or system provider owns it. */
  key: string;
  title: TextRef;
  summary?: TextRef;
  layers: SettingLayer[];
  schema: JsonSchema;
  consequence?: SettingConsequence[];
  device_only?: true;
}
