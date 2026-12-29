import { LOCALE_TAG, type UiFileResult, type UiLocalePack, type UiMessage, type TextRef, type UiFrameLanguage, type UiLanguageCatalog, type UiLanguageDescriptor, type UiFileProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { assertTextOwner, keyBelongsTo, keyOwnerProblem, PLATFORM_TEXT_OWNER, SHARED_OWNER, STABLE_KEY, type TextOwner, localeChain, tryOwnedTextRef, pluginTextOwner } from "./text-lookup.js";
import { childPath, finishFile, readObject, readStrictJson, type ProblemSink } from "./file-reader.js";
import { isRecord } from "../json-value.js";
import { projectDeletionLine } from "../database-declarations.js";
import { type MemoryCardDeclaration, type PluginManifest, declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration, PluginConnectionWord } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

// A language file (specs/font-and-skin-system/a-section-contract.md §3.5, §5). `parseLocalePack` reads one file; `inspectLocaleSet` compares the
// languages of one owner. An author's tool and the platform call the same two functions, so they see the same result.

const PLURAL_FORMS = new Set(["zero", "one", "two", "few", "many", "other"]);

const ARG_NAME = /^[A-Za-z_]\w*$/u;

const BRACED = /\{([^{}]*)\}/gu;

// C-05: reject tag openers in code-package copy. Renderers still escape the entire resolved string.
const MARKUP = /<(?:\/?[a-z][\w:.-]*(?=[\s/>])|[!?])/i;

const MARKUP_FIX = "Describe it in plain text; markup examples can be passed in as string arguments";

const MARKUP_REASON = "Interface text cannot contain HTML markup";

export interface LocalePackOptions {
  /**
   * Whose words the file is meant to hold, from the trusted catalog (`pluginTextOwner(manifest)`, `platformTextOwner(name)`): the file's own
   * `owner` has to be this owner, and its keys start with this owner's prefix. Never read from the file.
   */
  readonly owner: TextOwner;
  /** Which file, for the problems. */
  readonly file?: string;
  /**
   * Content-pack prose can include literal tag examples. Only a manifest without code entrypoints permits this.
   */
  readonly contentPack?: boolean;
}

function textProblems(sink: ProblemSink, path: string, text: unknown, contentPack: boolean): void {
  if (typeof text !== "string" || text === "") {
    sink.add(path, "ui.locale_text", `Text must be a non-empty string`, "Change it to a non-empty sentence");
    return;
  }
  for (const [, inner] of text.matchAll(BRACED)) {
    if (inner!.includes("|")) sink.add(path, "ui.locale_old_plural", `{${inner}} is the old singular/plural syntax, which locale files do not accept`, `Write it as { "plural_arg": "<argument name>", "forms": { "one": "…", "other": "…" } }, with a whole sentence in each form`);
    else if (!ARG_NAME.test(inner!)) sink.add(path, "ui.locale_placeholder", `Placeholder {${inner}} is not valid`, "Argument names use English letters, digits and underscores, starting with a letter or underscore");
  }
  if (!contentPack && MARKUP.test(text)) sink.add(path, "ui.locale_markup", MARKUP_REASON, MARKUP_FIX);
}

function messageProblems(sink: ProblemSink, path: string, message: unknown, contentPack: boolean): void {
  if (!isRecord(message)) {
    textProblems(sink, path, message, contentPack);
    return;
  }
  const plural = readObject(sink, message, path, ["plural_arg", "forms"]);
  if (plural === null) return;
  if (typeof plural.plural_arg !== "string" || !ARG_NAME.test(plural.plural_arg)) sink.add(childPath(path, "plural_arg"), "ui.locale_placeholder", "plural_arg must be an argument name", "Write which number chooses the form of this sentence, such as count");
  const forms = readObject(sink, plural.forms, childPath(path, "forms"), ["other"], [...PLURAL_FORMS].filter((form) => form !== "other"));
  for (const [form, text] of Object.entries(forms ?? {})) if (PLURAL_FORMS.has(form)) textProblems(sink, childPath(childPath(path, "forms"), form), text, contentPack);
}

function keyProblems(sink: ProblemSink, path: string, key: string, words: TextOwner): void {
  const name = words.prefix;
  if (!STABLE_KEY.test(key)) {
    sink.add(path, "ui.locale_key", `A key has the shape <owner>.<area>.<name> (lowercase, 2-5 segments)`, "Change it to this shape");
    return;
  }
  const prefix = key.split(".")[0];
  if (!keyBelongsTo(key, words)) sink.add(path, "ui.locale_key_owner", `The key must start with the owner's name ${name}`, prefix === SHARED_OWNER ? `Words under ${SHARED_OWNER} belong to ${PLATFORM_TEXT_OWNER}; use them directly and do not write your own` : `Change it to ${name}.…`);
}

function packFieldProblems(sink: ProblemSink, pack: Record<string, unknown>, owner: TextOwner): void {
  if (typeof pack.owner !== "string" || pack.owner === "") sink.add("$.owner", "ui.locale_owner", `owner must be a non-empty string`, "Write plugin_uuid; a platform owner writes its name");
  else if (pack.owner !== owner.owner) sink.add("$.owner", "ui.locale_owner", `owner is ${pack.owner.slice(0, 80)}, but this file should belong to ${owner.owner}`, `Change owner to ${owner.owner}`);
  else {
    const problem = keyOwnerProblem(owner);
    if (problem !== null) sink.add("$.owner", "ui.locale_owner", problem, "After changing it, change the first segment of the keys too");
  }
  if (typeof pack.locale !== "string" || !LOCALE_TAG.test(pack.locale)) sink.add("$.locale", "ui.locale_tag", "locale is not a language tag", "Write a tag such as zh, en, zh-Hant or pt-BR");
  if (pack.direction !== undefined && pack.direction !== "ltr" && pack.direction !== "rtl") sink.add("$.direction", "ui.locale_direction", "direction can only be ltr or rtl", "Change it to one of them; left to right can be left out");
  if (pack.revision !== undefined && (!Number.isSafeInteger(pack.revision) || (pack.revision as number) < 1)) sink.add("$.revision", "ui.locale_revision", "revision must be a positive integer", "Files shipped in a package do not write it");
}

/** One language file of `options.owner`. `pack.owner` is what the file says of itself: it is held to the owner from the trusted catalog, and grants nothing. */
export function parseLocalePack(source: string, options: LocalePackOptions): UiFileResult<UiLocalePack> {
  // Whose words these are comes from the caller, never from the file; an author without type checks learns that here, not from a property of undefined.
  assertTextOwner(options?.owner, "parseLocalePack options.owner");
  const read = readStrictJson(source, options.file ?? "locale.json", undefined);
  if (!read.ok) return read;
  const { sink, value } = read;
  const pack = readObject(sink, value, "$", ["owner", "locale", "messages"], ["format_version", "direction", "revision"]);
  if (pack === null) return finishFile(sink, value);
  packFieldProblems(sink, pack, options.owner);
  if (pack.messages !== undefined && !isRecord(pack.messages)) sink.add("$.messages", "ui.file_wrong_type", "messages must be an object", "Write it as { \"<key>\": \"<text>\" }");
  for (const [key, message] of isRecord(pack.messages) ? Object.entries(pack.messages) : []) {
    const path = childPath("$.messages", key);
    keyProblems(sink, path, key, options.owner);
    messageProblems(sink, path, message, options.contentPack === true);
  }
  return finishFile(sink, value);
}

const textsOf = (message: UiMessage): readonly string[] => (typeof message === "string" ? [message] : Object.values(message.forms));

/** Every argument a message reads. */
export function localeMessageArguments(message: UiMessage): readonly string[] {
  const names = textsOf(message).flatMap((text) => [...text.matchAll(BRACED)].map(([, name]) => name!));
  return [...new Set(typeof message === "string" ? names : [message.plural_arg, ...names])].sort();
}

export interface LocaleSetProblem {
  readonly file: string;
  readonly code: string;
  readonly locale: string;
  readonly key: string | null;
  readonly reason: string;
  readonly fix: string;
  /** The platform refuses the set. A language short of a key is coverage, not a fault: that language shows the default's word. */
  readonly blocking: boolean;
}

export interface LocaleSetOptions {
  /** The owner's default language, the one every other language is compared with. */
  readonly default: string;
  /** As in `parseLocalePack`, and only for a content pack. */
  readonly contentPack?: boolean;
  /** Where the files are, for the problems. Left out, `locales`. */
  readonly directory?: string;
}

function messageSetProblems(message: UiMessage, locale: string, contentPack: boolean): ReadonlyArray<Pick<LocaleSetProblem, "code" | "reason" | "fix" | "blocking">> {
  const problems: Array<Pick<LocaleSetProblem, "code" | "reason" | "fix" | "blocking">> = [];
  if (!contentPack && textsOf(message).some(text => MARKUP.test(text))) problems.push({ code: "ui.locale_markup", reason: MARKUP_REASON, fix: MARKUP_FIX, blocking: true });
  if (typeof message === "string") return problems;
  const missing = new Intl.PluralRules(locale).resolvedOptions().pluralCategories.filter((form) => message.forms[form] === undefined);
  if (missing.length > 0) problems.push({ code: "ui.locale_plural_forms", reason: `${locale} is still missing the forms ${missing.join(", ")}; other is used for the missing ones`, fix: "Add these forms", blocking: false });
  const hidden = Object.entries(message.forms).filter(([, text]) => !text.includes(`{${message.plural_arg}}`)).map(([form]) => form);
  if (hidden.length > 0) problems.push({ code: "ui.hidden_number", reason: `The forms ${hidden.join(", ")} do not include {${message.plural_arg}}, so the reader does not see the number`, fix: `Include {${message.plural_arg}} in every form`, blocking: false });
  return problems;
}

/**
 * The languages of one owner against each other: a key short in another language, a key only another language has (so the default is short of it), arguments that
 * differ, plural forms the language needs, a plural that hides its number, markup characters. The default short of a key, differing arguments and
 * markup characters are `blocking`.
 */
export function inspectLocaleSet(packs: readonly UiLocalePack[], options: LocaleSetOptions): readonly LocaleSetProblem[] {
  const file = (locale: string) => `${options.directory ?? "locales"}/${locale}.json`;
  const problems: LocaleSetProblem[] = [];
  const base = packs.find((pack) => pack.locale === options.default);
  if (base === undefined) problems.push({ file: file(options.default), code: "ui.locale_default_missing", locale: options.default, key: null, reason: `There is no locale file for the default language ${options.default}`, fix: `Add ${file(options.default)}`, blocking: true });
  for (const pack of packs) {
    const add = (key: string | null, problem: Pick<LocaleSetProblem, "code" | "reason" | "fix" | "blocking">) => problems.push({ file: file(pack.locale), locale: pack.locale, key, ...problem });
    if (base !== undefined && pack.owner !== base.owner) add(null, { code: "ui.locale_owner", reason: `owner is ${pack.owner}, but the default language file says ${base.owner}`, fix: "Locale files of one owner must have the same owner", blocking: true });
    for (const [key, message] of Object.entries(pack.messages)) {
      for (const problem of messageSetProblems(message, pack.locale, options.contentPack === true)) add(key, problem);
      if (base === undefined || pack === base) continue;
      const original = Object.hasOwn(base.messages, key) ? base.messages[key] : undefined;
      if (original === undefined) add(key, { code: "ui.locale_extra_key", reason: `The default language ${base.locale} does not have this key`, fix: `Add it to ${file(base.locale)}, or delete this line`, blocking: true });
      // Either side can be the mistake, so the reason names both files and which is the default; the problem sits on the other language's file.
      else if (localeMessageArguments(original).join() !== localeMessageArguments(message).join()) add(key, { code: "ui.locale_args", reason: `Arguments differ from the default language: ${file(pack.locale)} uses ${localeMessageArguments(message).join(", ") || "no arguments"}, while ${file(base.locale)} of the default language ${base.locale} uses ${localeMessageArguments(original).join(", ") || "no arguments"}`, fix: `Write the same arguments in both files by changing the wrong side; argument names passed to t in code follow the default language ${file(base.locale)}`, blocking: true });
    }
    if (base === undefined || pack === base) continue;
    for (const key of Object.keys(base.messages)) {
      if (!Object.hasOwn(pack.messages, key)) add(key, { code: "ui.locale_missing_key", reason: `${pack.locale} does not have this key yet, so the default language text is shown`, fix: "Add the translation", blocking: false });
    }
  }
  return problems;
}

/** R8: HTTP Accept-Language weights (RFC 9110). A zero weight excludes the tag. */
export function preferredHttpLanguages(header: string | null | undefined): string[] {
  return (header ?? "").split(",").flatMap(part => {
    const [tag, weight] = part.trim().toLowerCase().split(";");
    const q = weight === undefined ? 1 : Number(weight.trim().replace(/^q=/u, ""));
    return tag && q > 0 && q <= 1 ? [{ tag, q }] : [];
  }).sort((a, b) => b.q - a.q).map(({ tag }) => tag);
}

/**
 * The first answer `pick` gives for the requested tags in order, each tried as itself and then its bases inside its own language
 * (zh-Hans-CN, zh-Hans, zh). `pick` sees each tag in lower case: language tags compare without case (BCP 47 §2.1.1), so `zh-cn` is `zh-CN`.
 */
export function firstLocaleMatch<T>(requested: readonly (string | null | undefined)[], pick: (tag: string) => T | undefined): T | undefined {
  for (const value of requested) {
    const tag = value?.trim().toLowerCase();
    if (!tag) continue;
    for (const candidate of localeChain(tag)) {
      const found = pick(candidate);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Which of the available languages answers a request: the tag, then its base inside its own language (zh-CN to zh), then `fallback`.
 * Case does not matter; the answer is spelled as `available` spells it.
 */
export function matchLocale<T extends string, F = T>(requested: string | null | undefined, available: readonly T[], fallback: F): T | F {
  return firstLocaleMatch([requested], tag => available.find(item => item.toLowerCase() === tag)) ?? fallback;
}

type NameFields = Pick<PluginManifest, "plugin_uuid" | "name_text" | "summary_text" | "connection_services" | "integrations" | "databases"> & {
  readonly permissions?: PluginManifest["permissions"];
  readonly connections?: PluginManifest["connections"];
  readonly read_groups?: PluginManifest["read_groups"];
  readonly notifications?: PluginManifest["notifications"];
  readonly memory?: PluginManifest["memory"];
  readonly prompts?: PluginManifest["prompts"];
  readonly actions?: PluginManifest["actions"];
  readonly judgment_uses?: PluginManifest["judgment_uses"];
  readonly overview_projection?: PluginManifest["overview_projection"];
};

export type DirectoryWordManifest = NameFields & {
  readonly ui?: Pick<PluginManifest["ui"], "locales" | "views">;
  readonly artifacts?: Pick<PluginManifest["artifacts"], "produces">;
};

const fields = (manifest: DirectoryWordManifest) => [
  ["name_text", manifest.name_text],
  ["summary_text", manifest.summary_text],
  ...(manifest.ui?.views ?? []).flatMap(view => {
    const place = "view " + view.view_id + " ";
    const toolbarRefs = (Array.isArray(view.toolbar_actions) ? view.toolbar_actions : []).flatMap((item, index) =>
      item && typeof item === "object" && typeof item.label_text === "object" && item.label_text !== null
        ? [[`${place}toolbar_actions[${index}].label_text`, item.label_text as TextRef] as const]
        : [],
    );
    return [
      [place + "title_text", view.title_text],
      ...toolbarRefs,
    ] as const;
  }),
  ...(manifest.actions ?? []).flatMap(({ action, capability_id }) => {
    const intake = action.intake as { title_text?: TextRef; verb_text?: TextRef; start?: { title_text?: TextRef; hint_text?: TextRef }; needs?: readonly { field: string; title_text?: TextRef; blank_text?: TextRef }[]; accepts?: readonly { kind: string; hint_text?: TextRef }[] } | undefined;
    const attach = action.attach as { verb_text?: TextRef } | undefined;
    const place = "action " + capability_id + " intake.";
    return [
      ...(intake ? [[place + "title_text", intake.title_text], [place + "verb_text", intake.verb_text], [place + "start.title_text", intake.start?.title_text], [place + "start.hint_text", intake.start?.hint_text],
        ...(intake.accepts ?? []).map(material => [place + "accepts." + material.kind + ".hint_text", material.hint_text] as const),
        ...(intake.needs ?? []).flatMap(need => [[place + "needs." + need.field + ".title_text", need.title_text], [place + "needs." + need.field + ".blank_text", need.blank_text]] as const)] as const : []),
      ...(attach ? [["action " + capability_id + " attach.verb_text", attach.verb_text]] as const : []),
    ];
  }),
  ...(manifest.actions ?? []).flatMap(({ action, capability_id }) => action.workflow_content?.title_text === undefined ? []
    : [["动作 " + capability_id + " 的 workflow_content.title_text", action.workflow_content.title_text] as const]),
  ...(manifest.actions ?? []).flatMap(({ action, capability_id }) => action.composer_source?.title_text === undefined ? []
    : [["action " + capability_id + " composer_source.title_text", action.composer_source.title_text] as const]),
] satisfies ReadonlyArray<readonly [string, TextRef | undefined]>;

const memoryGuideTexts = (place: string, guide: Pick<MemoryCardDeclaration, "name_text" | "keeps_text" | "open_when_text">) =>
  (["name_text", "keeps_text", "open_when_text"] as const).flatMap(field => guide[field] === undefined ? [] : [[`${place} 的 ${field}`, guide[field]] as const]);

const localizedDeclarationFields = (manifest: DirectoryWordManifest) => [
  ...(manifest.permissions ?? []).flatMap(({ permission, reason_text }) =>
    reason_text === undefined ? [] : [[`permission ${permission} reason_text`, reason_text] as const]),
  ...(manifest.connections?.slots ?? []).flatMap(slot => slot.reason_text === undefined ? [] : [[`connection slot ${slot.slot_id ?? slot.service_kind} reason_text`, slot.reason_text] as const]),
  ...(manifest.read_groups ?? []).flatMap(({ group_id, title_text, description_text }) => [
    ...(title_text === undefined ? [] : [[`read group ${group_id} title_text`, title_text] as const]),
    ...(description_text === undefined ? [] : [[`read group ${group_id} description_text`, description_text] as const]),
  ]),
  ...(manifest.notifications?.channels ?? []).flatMap(({ channel_id, name_text, description_text }) => [
    ...(name_text === undefined ? [] : [[`notification channel ${channel_id} name_text`, name_text] as const]),
    ...(description_text === undefined ? [] : [[`notification channel ${channel_id} description_text`, description_text] as const]),
  ]),
  ...(manifest.memory?.categories ?? []).flatMap(({ cards, ...category }) => [
    ...memoryGuideTexts(`记忆分类 ${category.category_id}`, category),
    ...(cards ?? []).flatMap(card => memoryGuideTexts(`记忆卡片 ${category.category_id}/${card.card_id}`, card)),
  ]),
  ...(manifest.memory?.reads ?? []).flatMap(({ provider_id, category_id, reason_text }) =>
    reason_text === undefined ? [] : [[`要读的记忆分类 ${provider_id}/${category_id} 的 reason_text`, reason_text] as const]),
  ...(manifest.prompts ?? []).flatMap(({ prompt_id, memory_cards }) => (memory_cards ?? []).flatMap(({ card_id, reason_text }) =>
    reason_text === undefined ? [] : [[`提示词 ${prompt_id} 参考的卡片 ${card_id} 的 reason_text`, reason_text] as const])),
  ...(manifest.judgment_uses ?? []).flatMap(({ use_id, title_text, trigger_text, description_text, options, default_rule }) => [
    ...(title_text === undefined ? [] : [[`judgment use ${use_id} title_text`, title_text] as const]),
    ...(trigger_text === undefined ? [] : [[`judgment use ${use_id} trigger_text`, trigger_text] as const]),
    ...(description_text === undefined ? [] : [[`judgment use ${use_id} description_text`, description_text] as const]),
    ...(options ?? []).flatMap(option => option.title_text === undefined ? [] : [[`judgment use ${use_id} ${option.key}.title_text`, option.title_text] as const]),
    ...(default_rule?.name_text === undefined ? [] : [[`judgment use ${use_id} default_rule.name_text`, default_rule.name_text] as const]),
    ...(default_rule?.description_text === undefined ? [] : [[`judgment use ${use_id} default_rule.description_text`, default_rule.description_text] as const]),
  ]),
  ...(manifest.actions ?? []).flatMap(({ capability_id, action }) => [
    ...(action.title_text === undefined ? [] : [[`action ${capability_id} title_text`, action.title_text] as const]),
    ...(action.description_text === undefined ? [] : [[`action ${capability_id} description_text`, action.description_text] as const]),
    ...(action.press_text === undefined ? [] : [[`action ${capability_id} press_text`, action.press_text] as const]),
    ...(action.search_source?.kinds ?? []).flatMap(({ kind, title_text }) => title_text === undefined ? [] : [[`action ${capability_id} search_source ${kind}.title_text`, title_text] as const]),
    ...(action.fragment_offer_choices ?? []).flatMap(choice => [
      [`action ${capability_id} ${choice.offer_id}.title_text`, choice.title_text] as const,
      [`action ${capability_id} ${choice.offer_id}.hint_text`, choice.hint_text] as const,
    ]),
  ]),
  ...(typeof manifest.overview_projection === "object" && manifest.overview_projection !== null && manifest.overview_projection.title_text !== undefined
    ? [["overview_projection.title_text", manifest.overview_projection.title_text] as const] : []),
] satisfies ReadonlyArray<readonly [string, TextRef | undefined]>;

const deletionField = "databases.partition.deletion.label";

function deletionRef(manifest: DirectoryWordManifest): TextRef | undefined {
  const label = manifest.databases?.partition?.deletion?.label;
  return typeof label === "object" ? label : undefined;
}

const oneLine = (value: string) => value.trim() !== "" && value === value.trim()
  && !/[\u0000-\u001f\u007f]/u.test(value);

/** Static-line TextRef check for the Manifest's localized declaration fields. */
export function staticDirectoryTextRefProblem(field: string, input: unknown, owner: TextOwner, hasLocales: boolean): string | null {
  const ref = tryOwnedTextRef(input, owner);
  // Without ui.locales there is no text prefix, so no key can be the plugin's own yet: name the missing declaration.
  const key = typeof input === "object" && input !== null && "key" in input ? (input as { key: unknown }).key : undefined;
  if (!ref && !hasLocales && typeof key === "string" && !key.startsWith("common.")) return `${field} refers to this plugin's words, so ui.locales must be declared`;
  if (!ref) return `${field} must be a key of this plugin, a shared key or literal text`;
  if ("literal" in ref) return oneLine(ref.literal) ? null : `${field} must be one line`;
  if (ref.args !== undefined || ref.fallback !== undefined) return `${field} takes no arguments or separate fallback text`;
  if (!ref.key.startsWith("common.") && !hasLocales) return `${field} refers to this plugin's words, so ui.locales must be declared`;
  return null;
}

const artifactTitleFields = (manifest: DirectoryWordManifest) => (manifest.artifacts?.produces ?? []).flatMap((type, index) =>
  type.title_text === undefined ? [] : [{ field: `artifacts.produces[${index}].title_text`, input: type.title_text }]);

function artifactTitleProblems(manifest: PluginManifest, owner: TextOwner): string[] {
  return artifactTitleFields(manifest).flatMap(({ field, input }) => {
    const ref = tryOwnedTextRef(input, owner);
    return ref && "key" in ref && !ref.key.startsWith("common.") && Object.hasOwn(input, "key") && Object.keys(input).length === 1 && manifest.ui.locales
      ? [] : [`${field} can only be a { key } without arguments that this plugin declares in ui.locales`];
  });
}

export function directoryWordProblems(manifest: PluginManifest): string[] {
  const owner = pluginTextOwner(manifest);
  const problems = artifactTitleProblems(manifest, owner);
  if (manifest.summary_text !== undefined && manifest.summary === undefined) problems.push("summary_text must be given together with the literal summary");
  const hasLocales = Boolean(manifest.ui.locales);
  for (const [field, input] of [...fields(manifest), ...localizedDeclarationFields(manifest)]) {
    if (input === undefined) continue;
    const problem = staticDirectoryTextRefProblem(field, input, owner, hasLocales);
    if (problem !== null) problems.push(problem);
  }
  const deletion = deletionRef(manifest);
  if (deletion && "key" in deletion && (!tryOwnedTextRef(deletion, owner) || deletion.key.startsWith("common.") || !manifest.ui.locales)) {
    problems.push(`${deletionField} must refer to a word without arguments that this plugin declares in ui.locales`);
  }
  return problems;
}

/** Directory labels are fixed lines: they have no values to format, even when a pack supplied a valid plural. */
export function staticUiMessage(value: UiMessage | undefined): string | null {
  return typeof value === "string" && localeMessageArguments(value).length === 0 ? value : null;
}

function artifactTitlePackProblems(manifest: DirectoryWordManifest, pack: UiLocalePack, file: string): LocaleSetProblem[] {
  if (pack.owner !== manifest.plugin_uuid) return [];
  return artifactTitleFields(manifest).flatMap(({ field, input: { key } }) => {
    const present = Object.hasOwn(pack.messages, key);
    if (!present && pack.locale !== manifest.ui?.locales?.default) return [];
    const value = staticUiMessage(present ? pack.messages[key] : undefined);
    return value !== null && oneLine(value) ? [] : [{
      file, locale: pack.locale, key, code: "ui.locale_directory_word",
      reason: `${field} needs a one-line short sentence without arguments, and the default language cannot lack it`,
      fix: "Declare this short sentence in the default language file, without arguments or plurals", blocking: true,
    }];
  });
}

export function directoryPackProblems(manifest: DirectoryWordManifest, pack: UiLocalePack, file: string, sharedDefault?: string): readonly LocaleSetProblem[] {
  const ordinary = fields(manifest).flatMap(([field, ref]) => {
    if (ref === undefined || !("key" in ref)) return [];
    const shared = ref.key.startsWith("common.");
    if (shared ? sharedDefault === undefined : pack.owner !== manifest.plugin_uuid) return [];
    const present = Object.hasOwn(pack.messages, ref.key);
    if (!present && pack.locale !== (shared ? sharedDefault : manifest.ui?.locales?.default)) return [];
    const value = staticUiMessage(present ? pack.messages[ref.key] : undefined);
    return value !== null && oneLine(value) ? [] : [{
      file, locale: pack.locale, key: ref.key, code: "ui.locale_directory_word",
      reason: `${field} needs a one-line short sentence without arguments, and the default language cannot lack it`,
      fix: "Declare this short sentence in the default language file, without arguments or plurals", blocking: true,
    }];
  });
  const declared = localizedDeclarationFields(manifest).flatMap(([field, ref]) => {
    if (ref === undefined || !("key" in ref)) return [];
    const shared = ref.key.startsWith("common.");
    if (shared ? sharedDefault === undefined : pack.owner !== manifest.plugin_uuid) return [];
    const present = Object.hasOwn(pack.messages, ref.key);
    if (!present && pack.locale !== (shared ? sharedDefault : manifest.ui?.locales?.default)) return [];
    const value = staticUiMessage(present ? pack.messages[ref.key] : undefined);
    return value !== null && oneLine(value) ? [] : [{
      file, locale: pack.locale, key: ref.key, code: "ui.locale_directory_word",
      reason: `${field} needs a one-line short sentence without arguments, and the default language cannot lack it`,
      fix: "Declare this short sentence in the default language file, without arguments or plurals", blocking: true,
    }];
  });
  const documents = (manifest.integrations ?? []).flatMap(item => [
    item.title, ...item.setup?.fields.map(field => field.label) ?? [],
    ...item.setup?.presets?.flatMap(preset => [preset.label, preset.group, ...preset.limitations ?? []]) ?? [],
  ].map(ref => ["integration " + item.integration_id, ref] as const));
  const connector = [...(manifest.connection_services ?? []).flatMap(connectionFields), ...documents].flatMap(([field, ref]) => {
    if (!ref || typeof ref !== "object" || !("key" in ref)) return [];
    const shared = ref.key.startsWith("common.");
    if (shared ? sharedDefault === undefined : pack.owner !== manifest.plugin_uuid) return [];
    const own = Object.hasOwn(pack.messages, ref.key);
    if (!own && pack.locale !== (shared ? sharedDefault : manifest.ui?.locales?.default)) return [];
    if (own && staticUiMessage(pack.messages[ref.key]) !== null) return [];
    return [{ file, locale: pack.locale, key: ref.key, code: "ui.locale_connector_word",
      reason: `${field} needs a short sentence of this plugin without arguments, and the default language cannot lack it`, fix: "Declare this short sentence in the default language file, without arguments or plurals", blocking: true }];
  });
  const words = [...ordinary, ...declared, ...connector, ...artifactTitlePackProblems(manifest, pack, file)];
  const label = deletionRef(manifest);
  if (label && "key" in label && pack.owner === manifest.plugin_uuid) {
    const present = Object.hasOwn(pack.messages, label.key), message = staticUiMessage(pack.messages[label.key]);
    if ((present || pack.locale === manifest.ui?.locales?.default) && (message === null || !projectDeletionLine(message))) {
      return [...words, { file, locale: pack.locale, key: label.key, code: "ui.locale_directory_word",
        reason: `${deletionField} needs a one-line short sentence without arguments, and the default language cannot lack it`,
        fix: "Declare this short sentence in the default language file, without arguments or plurals", blocking: true }];
    }
  }
  return words;
}

function connectionFields(service: PluginConnectionServiceDeclaration): readonly (readonly [string, PluginConnectionWord | undefined])[] {
  const at = `connection service ${service.service_id} `;
  return [
    [at + "title", service.title], [at + "summary", service.summary], [at + "auth_help", service.auth_help],
    [at + "outbound_note", service.outbound_note], ...service.capabilities.map(item => [at + "capability label", item.label] as const),
    ...(service.setup_links ?? []).map(link => [at + "link label", link.label] as const),
    ...(service.guides ?? []).flatMap(guide => [[at + "guide note", guide.note] as const, [at + "connected note", guide.connected_note] as const,
      ...guide.links.map(link => [at + "guide link", link.label] as const)]),
    ...service.auth.methods.flatMap(method => method.kind === "token"
      ? [[at + "token label", method.label] as const, [at + "token placeholder", method.placeholder] as const]
      : method.kind === "oauth" ? [[at + "oauth note", method.note] as const, ...(method.settings ?? []).flatMap(setting =>
        [[at + setting.key + " label", setting.label] as const, [at + setting.key + " placeholder", setting.placeholder] as const])] : []),
    [at + "card purpose", service.card?.purpose], [at + "card provider", service.card?.provider], [at + "card client note", service.card?.client_note],
    ...(service.card?.credential?.fields ?? []).map(field => [at + "credential label", field.label] as const),
  ];
}

const safeLabel = (value: unknown): boolean => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 80 && !/[<>&"'\p{C}]/u.test(value);

const language = (value: unknown): value is string => typeof value === "string" && LOCALE_TAG.test(value);

const supportedIntl = (value: unknown): boolean => {
  if (!language(value)) return false;
  try { return Intl.DateTimeFormat.supportedLocalesOf([value]).length === 1; } catch { return false; }
};

/** A platform catalog of selectable languages. A plugin's own language files do not add platform languages. */
export function parseUiLanguageCatalog(source: string, file = "languages.json"): UiFileResult<UiLanguageCatalog> {
  const read = readStrictJson(source, file, undefined);
  if (!read.ok) return read;
  const { value, sink } = read, catalog = readObject(sink, value, "$", ["default", "languages"], ["format_version"]);
  if (!catalog) return finishFile(sink, value);
  const tags = new Set<string>(), html = new Set<string>();
  if (!Array.isArray(catalog.languages) || !catalog.languages.length) sink.add("$.languages", "ui.language_list", "The language list must be a non-empty array", "Register at least the default language");
  for (const [index, raw] of (Array.isArray(catalog.languages) ? catalog.languages : []).entries()) {
    const path = "$.languages[" + index + "]", row = readObject(sink, raw, path, ["tag", "html_lang", "intl", "direction", "name"]);
    if (!row) continue;
    if (!language(row.tag) || tags.has(row.tag)) sink.add(childPath(path, "tag"), "ui.language_tag", "Language tag is invalid or repeated", "Write a unique BCP 47 language tag");
    else tags.add(row.tag);
    if (!language(row.html_lang) || html.has(row.html_lang)) sink.add(childPath(path, "html_lang"), "ui.language_tag", "HTML language is invalid or repeated", "Write a unique BCP 47 language tag");
    else html.add(row.html_lang);
    if (!supportedIntl(row.intl)) sink.add(childPath(path, "intl"), "ui.language_intl", "Intl does not support this language tag", "Write a language tag usable for dates and numbers");
    if (row.direction !== "ltr" && row.direction !== "rtl") sink.add(childPath(path, "direction"), "ui.language_direction", "Invalid text direction", "Write ltr or rtl");
    if (!safeLabel(row.name)) sink.add(childPath(path, "name"), "ui.language_name", "A language name cannot be empty, too long or contain markup", "Write the language's own readable name");
  }
  if (!language(catalog.default) || !tags.has(catalog.default)) sink.add("$.default", "ui.language_default", "The default language is not in the list", "Choose a tag from languages");
  const checked = finishFile<UiLanguageCatalog>(sink, value);
  if (!checked.ok) return checked;
  return { ok: true, value: Object.freeze({ ...checked.value, languages: Object.freeze(checked.value.languages.map(row => Object.freeze(row))) }) };
}

/** Match the system's language list in priority order, keeping exact region/script preferences before the base. */
export function preferredUiLanguage(catalog: UiLanguageCatalog, requested: readonly string[]): UiLanguageDescriptor | undefined {
  return firstLocaleMatch(requested, key => catalog.languages.find(item => item.tag.toLowerCase() === key)
    ?? catalog.languages.find(item => item.html_lang.toLowerCase() === key || item.intl.toLowerCase() === key));
}

/** A projection from a checked catalog, or the exact closed shape expected on the frame channel. */
export function frameUiLanguage({ tag, html_lang, intl, direction }: UiLanguageDescriptor): UiFrameLanguage {
  return { tag, html_lang, intl, direction };
}

export function isFrameUiLanguage(value: unknown): value is UiFrameLanguage {
  return isRecord(value) && Object.keys(value).length === 4 && language(value.tag) && language(value.html_lang) && supportedIntl(value.intl)
    && (value.direction === "ltr" || value.direction === "rtl");
}

// A plugin's language files, one set of rules whoever supplies the bytes (specs/font-and-skin-system/a-section-contract.md §6.2): a package's files, a project
// directory in development. A plugin's code cannot read them itself: a plugin is a module that does not read its own package, so
// the platform does. `read` answers a package path's text, or `null` when there is no such file.

/** What these rules read of a Manifest: an installed one or a package's, which have different shapes around these fields. */
export interface PluginLocaleManifest extends DirectoryWordManifest {
  readonly entrypoints?: readonly unknown[];
}

/** Reads a file of the plugin. `null` when it is not there. */
export type PluginLocaleRead = (path: string) => string | null;

/** A language's file is at a path the language gives, so adding one writes no path. */
export const pluginLocaleFilePath = (locale: string): string => `locales/${locale}.json`;

/** The files a Manifest's `ui.locales` declares. Its tags were shape-checked by the Manifest's parser, which is what keeps them inside the package. */
export function pluginLocaleFilePaths(manifest: Pick<PluginLocaleManifest, "ui">): readonly string[] {
  return (manifest.ui?.locales?.available ?? []).map(pluginLocaleFilePath);
}

const fileProblem = ({ file, path, code, reason, fix, line, column }: UiFileProblem, locale: string): LocaleSetProblem => ({
  file, locale, code, fix, key: null, blocking: true,
  reason: `${path}${line === undefined ? "" : ` (line ${line}, column ${column})`}: ${reason}`,
});

/** One language's file, with everything a single file can be wrong about: not there, not a language pack, or saying it is someone else's or another language's. */
function readLocaleFile(manifest: PluginLocaleManifest, owner: TextOwner, locale: string, read: PluginLocaleRead): { readonly pack: UiLocalePack | null; readonly problems: readonly LocaleSetProblem[] } {
  const file = pluginLocaleFilePath(locale);
  const blocked = (code: string, reason: string, fix: string): LocaleSetProblem => ({ file, code, locale, key: null, reason, fix, blocking: true });
  const source = read(file);
  if (source === null) return { pack: null, problems: [blocked("ui.locale_file_missing", `The Manifest declares ${locale}, but the package has no ${file}`, `Add ${file}, or remove ${locale} from ui.locales.available`)] };
  const parsed = parseLocalePack(source, { owner, file, contentPack: declaresOnly(manifest) });
  if (!parsed.ok) return { pack: null, problems: parsed.problems.map((problem) => fileProblem(problem, locale)) };
  const problems = [
    ...(parsed.value.locale === locale ? [] : [blocked("ui.locale_file_mismatch", `The file name says ${locale}, but locale in the file says ${parsed.value.locale}`, `Change locale to ${locale}`)]),
    ...directoryPackProblems(manifest, parsed.value, file),
  ];
  return { pack: problems.length > 0 ? null : parsed.value, problems };
}

/**
 * Install, `validate` and `pack`: every declared language, read once. The ones with `blocking` refuse the package; the others (a language short of a word) are worth telling the
 * author and nothing more. A Manifest without `ui.locales` has nothing to read.
 */
export function inspectPluginLocales(manifest: PluginLocaleManifest, read: PluginLocaleRead): readonly LocaleSetProblem[] {
  const declared = manifest.ui?.locales;
  if (declared === undefined) return [];
  const owner = pluginTextOwner(manifest);
  const files = declared.available.map((locale) => readLocaleFile(manifest, owner, locale, read));
  if (files.some(({ problems }) => problems.length > 0)) return files.flatMap(({ problems }) => problems);
  return inspectLocaleSet(files.flatMap(({ pack }) => pack ?? []), { default: declared.default, contentPack: declaresOnly(manifest) });
}

/** `inspectPluginLocales` as a refusal: identifies each file and problem. Answers what is left to tell, which does not stop anything. */
export function assertPluginLocales(manifest: PluginLocaleManifest, read: PluginLocaleRead): readonly LocaleSetProblem[] {
  const problems = inspectPluginLocales(manifest, read);
  refuseLocaleProblems(problems);
  return problems;
}

/** Refuses the package over the `blocking` problems, naming each file, key and problem code; the one wording of that refusal for `validate`, `pack` (through `assertPluginLocales`) and `dev`. */
export function refuseLocaleProblems(problems: readonly LocaleSetProblem[]): void {
  const blocking = problems.filter((problem) => problem.blocking);
  if (blocking.length > 0) throw pluginErrors.package_invalid(`Invalid plugin locales: ${blocking.map(({ file, key, code }) => `${file}${key === null ? "" : " " + key} (${code})`).join(", ")}`, { key: "common.error.invalid" });
}

/** The running side of a plugin's languages. A word's language may never be asked for, so its file is not read until it is. */
export interface PluginLocaleReader {
  /** The owner of the words: the plugin_uuid, from the Manifest and never from a file. */
  readonly owner: string;
  /** The owner with its key prefix (`pluginTextOwner(manifest)`): what a reader of these words binds and finds keys by. */
  readonly textOwner: TextOwner;
  readonly default: string;
  readonly available: readonly string[];
  /** The language's pack, read and parsed the first time it is asked for. `null` when it is not declared or its file cannot be used: reading words never throws over a bad file. */
  pack(locale: string): UiLocalePack | null;
  /** What was wrong with the files read so far. */
  problems(): readonly LocaleSetProblem[];
}

/**
 * The same rules as `inspectPluginLocales`, one language at a time. `platformOwner` is for a platform owner's own directory (`platformTextOwner`),
 * which has no Manifest: its words are read by the same rules under its own name. A language another read answered stays in memory, a language
 * nobody asks for costs nothing.
 */
export function pluginLocaleReader(manifest: PluginLocaleManifest, read: PluginLocaleRead, platformOwner?: TextOwner): PluginLocaleReader | null {
  const declared = manifest.ui?.locales;
  if (declared === undefined) return null;
  // Each file is checked against the Manifest's own prefix (`pluginTextOwner`), which the reader carries: whoever reads these words finds the
  // prefix here, not in a table, so a package being previewed cannot rename another plugin's words (S-84).
  const owner = platformOwner ?? pluginTextOwner(manifest);
  const loaded = new Map<string, UiLocalePack | null>();
  const found: LocaleSetProblem[] = [];
  return {
    owner: owner.owner,
    textOwner: owner,
    default: declared.default,
    available: declared.available,
    pack(locale) {
      if (loaded.has(locale)) return loaded.get(locale)!;
      if (!declared.available.includes(locale)) return null;
      const { pack, problems } = readLocaleFile(manifest, owner, locale, read);
      found.push(...problems);
      loaded.set(locale, pack);
      return pack;
    },
    problems: () => [...found],
  };
}
