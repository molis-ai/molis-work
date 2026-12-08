// FSS-46, the type half: compiled by tests/ui-text-files-contract.test.ts the way an author's package is, which also imports the samples
// to hold them against the current format constants. Tests are not type-checked otherwise. Each line ending with a "rejects" comment has
// to be refused with those words, and no other line may have an error. The values come from today's tokens (packages/design-system).
import {
  UI_FORMAT_VERSIONS,
  type OwnedTextRef,
  type TextArgValue,
  type UiEnvironmentSnapshot,
  type UiFileResult,
  type UiFontRole,
  type UiFontSchemeFile,
  type UiFormatTool,
  type UiLocalePack,
  type UiMessage,
  type UiResourceRow,
  type UiRoleSpec,
  type UiSayTool,
  type UiSkinFile,
  type UiSpecFile,
  type UiTextProvider,
  type UiTextTool,
  type UiTokenValue,
} from "@molis-ai/molis-work-contracts/platform/ui";
import {
  BASELINE_FONT,
  BROWSER_SNAPSHOT,
  FONT_SCHEME,
  IDENTITIES,
  LICENSE,
  LOCALE_EN,
  LOCALE_ZH,
  MINIMAL_SKIN,
  REGISTRY,
  SERVER_SNAPSHOT,
  SKIN,
  SPEC,
  SPEC_REF,
} from "./ui-files-samples.js";

export { BROWSER_SNAPSHOT, FONT_SCHEME, LOCALE_EN, LOCALE_ZH, MINIMAL_SKIN, REGISTRY, SERVER_SNAPSHOT, SKIN, SPEC };

/* ---------- the tools T4 implements, as business code and the platform call them ---------- */

export function businessCode(t: UiTextTool, format: UiFormatTool, at: string): readonly string[] {
  return [
    t("notes.main.title"),
    t("notes.main.saved", { count: 3 }),
    t.text("notes.main.rename", { title: "周报", count: 3, share: { kind: "number", number: 0.4, style: "percent" }, due: { kind: "date", at, style: "relative" } }),
    format.date(at, "datetime"),
    format.number(1200),
    format.number(1200, "compact"),
  ];
}

export function platformCode(say: UiSayTool, ref: OwnedTextRef): readonly string[] {
  return [say(ref), say(ref, { extra: [{ name: "title", kind: "text", text: "周报" }] }), say.text(ref, { locale: "en" }), say.text(ref, { locale: null })];
}

const PLURAL: UiMessage = { plural_arg: "count", forms: { other: "{count} files" } };
export const provider: UiTextProvider = {
  locale: () => null,
  noContext: () => "throw",
  ownerOfPrefix: prefix => prefix === "notes" ? "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9" : null,
  message: (_owner, key) => key === "notes.files" ? PLURAL : null,
  defaultLocale: () => "zh",
};
export const fullProvider: UiTextProvider = { ...provider, problem: problem => void problem.code };

export function afterParse(result: UiFileResult<UiSkinFile>): string {
  return result.ok ? result.value.id : result.problems.map(problem => `${problem.file} ${problem.path} ${problem.code} ${problem.reason} ${problem.fix} ${problem.line ?? ""} ${problem.column ?? ""}`).join("\n");
}

export function pluralAlwaysHasOther(message: Exclude<UiMessage, string>): string {
  return message.forms.other;
}

/* ---------- what the types refuse ---------- */

export const refusedByTypes = (say: UiSayTool, format: UiFormatTool): readonly unknown[] => {
  const noNumber: TextArgValue = { kind: "number" }; // rejects: Property 'number' is missing
  const noDateStyle: TextArgValue = { kind: "date", at: "2026-11-07" }; // rejects: Property 'style' is missing
  const badDateStyle: TextArgValue = { kind: "date", at: "2026-11-07", style: "later" }; // rejects: "later"
  const textKind: TextArgValue = { kind: "text", text: "x" }; // rejects: "text"
  const unknownNumberStyle = format.number(1, "currency"); // rejects: "currency"
  const notBound = say({ key: "notes.main.title" }); // rejects: Property 'owner' is missing
  const wrongFormat: UiSkinFile = { ...SKIN, format_version: "bad" }; // rejects: Type 'string' is not assignable
  const wrongSpecFormat: UiSpecFile = { ...SPEC, format_version: "bad" }; // rejects: Type 'string' is not assignable
  const wrongLocaleFormat: UiLocalePack = { ...LOCALE_EN, format_version: "bad" }; // rejects: Type 'string' is not assignable
  const skinWithCss: UiSkinFile = { ...SKIN, css: "body {}" }; // rejects: 'css' does not exist
  const noTerminal: UiSkinFile = { format_version: UI_FORMAT_VERSIONS.skin, id: "a", revision: 1, spec: SPEC_REF, name: { literal: "a" }, recommended_font: BASELINE_FONT, light: {}, dark: {}, shared: {} }; // rejects: Property 'terminal' is missing
  const anotherAxis: UiSkinFile = { ...SKIN, terminal: { auto: {} } }; // rejects: 'auto' does not exist
  const mixedWithColor: UiTokenValue = { mix: { role: "ink", percent: 7, with: "red" } }; // rejects: "red"
  const anotherStroke: UiTokenValue = { stroke: { width_px: 2, style: "dashed", role: "focus" } }; // rejects: "dashed"
  const shortBezier: UiTokenValue = { bezier: [0.2, 1] }; // rejects: not assignable
  const number: UiTokenValue = 4; // rejects: not assignable
  const shortRgba: UiTokenValue = { rgba: [0, 0, 0] }; // rejects: not assignable
  const unknownRoleType: UiRoleSpec = { name: "a", type: "font", varies_by: "none" }; // rejects: "font"
  const scopeIsNotAField: UiRoleSpec = { name: "a", type: "color", scope: "theme" }; // rejects: 'scope' does not exist
  const unknownVariance: UiRoleSpec = { name: "a", type: "color", varies_by: "density" }; // rejects: "density"
  const missingFontRole: UiFontSchemeFile = { ...FONT_SCHEME, roles: { body: {}, control: {}, title: {}, display: {}, reading: {}, note: {} } }; // rejects: Property 'code' is missing
  const extraFontRole: UiFontSchemeFile = { ...FONT_SCHEME, roles: { ...FONT_SCHEME.roles, caption: {} } }; // rejects: 'caption' does not exist
  const fontByUrl: UiFontRole = { families: [{ url: "https://example.com/a.woff2" }] }; // rejects: 'url' does not exist
  const faceFromPath: UiFontSchemeFile = { ...FONT_SCHEME, faces: [{ family: "A", weight: 400, unicode_range: [], path: "a.woff2" }] }; // rejects: 'path' does not exist
  const pluralWithoutOther: UiMessage = { plural_arg: "count", forms: { one: "{count} file" } }; // rejects: Property 'other' is missing
  const unknownPluralForm: UiMessage = { plural_arg: "count", forms: { other: "x", plenty: "y" } }; // rejects: 'plenty' does not exist
  const nestedMessage: UiMessage = { text: "x" }; // rejects: 'text' does not exist
  const unknownKind: UiResourceRow = { id: "a", kind: "theme", owner: "o", package: "p", path: "a", load: "startup" }; // rejects: not assignable
  const unknownLoad: UiResourceRow = { id: "a", kind: "skin", owner: "o", package: "p", path: "a", load: "later" }; // rejects: not assignable
  const ownJsonWithDigest: UiResourceRow = { id: "a", kind: "skin", owner: "o", package: "p", path: "a", load: "startup", sha256: "0" }; // rejects: 'sha256' does not exist
  const fontWithoutDigest: UiResourceRow = { id: "a", kind: "font", owner: "o", package: "p", path: "a", load: "fallback", license: LICENSE }; // rejects: not assignable
  const assetWithoutLicense: UiResourceRow = { id: "a", kind: "asset", owner: "o", package: "p", path: "a", load: "tool", sha256: "0" }; // rejects: not assignable
  const rowWithBytes: UiResourceRow = { id: "a", kind: "spec", owner: "o", package: "p", path: "a", load: "startup", bytes: 1 }; // rejects: 'bytes' does not exist
  const snapshotWithTokens: UiEnvironmentSnapshot = { ...SERVER_SNAPSHOT, tokens: {} }; // rejects: 'tokens' does not exist
  const snapshotWithMessages: UiEnvironmentSnapshot = { ...SERVER_SNAPSHOT, messages: {} }; // rejects: 'messages' does not exist
  const noDevice: UiEnvironmentSnapshot = { revision: "r", ...IDENTITIES, locale: SERVER_SNAPSHOT.locale, problems: [] }; // rejects: Property 'device' is missing
  const unknownPolicy: UiEnvironmentSnapshot = { ...SERVER_SNAPSHOT, font: { ...IDENTITIES.font, policy: "auto" } }; // rejects: "auto"
  return [noNumber, noDateStyle, badDateStyle, textKind, unknownNumberStyle, notBound, wrongFormat, wrongSpecFormat, wrongLocaleFormat, skinWithCss, noTerminal, anotherAxis, mixedWithColor, anotherStroke, shortBezier, number, shortRgba, unknownRoleType, scopeIsNotAField, unknownVariance, missingFontRole, extraFontRole, fontByUrl, faceFromPath, pluralWithoutOther, unknownPluralForm, nestedMessage, unknownKind, unknownLoad, ownJsonWithDigest, fontWithoutDigest, assetWithoutLicense, rowWithBytes, snapshotWithTokens, snapshotWithMessages, noDevice, unknownPolicy];
};
