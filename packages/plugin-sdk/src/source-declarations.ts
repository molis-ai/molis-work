import { isRecord } from "./json-value.js";
import { PLUGIN_ICON_NAMES } from "./ui/icon-names.js";
import {
  FILE_CONTENT_INPUT_SCHEMA, FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_SCHEMA, FILE_CONTENT_OUTPUT_TYPE,
  FILE_ENTRIES_INPUT_SCHEMA, FILE_ENTRIES_INPUT_TYPE, FILE_ENTRIES_OUTPUT_SCHEMA, FILE_ENTRIES_OUTPUT_TYPE,
  FRAGMENT_GRANULARITIES, FRAGMENT_INTENTS, FRAGMENT_OFFERS_INPUT_SCHEMA, FRAGMENT_OFFERS_INPUT_TYPE,
  FRAGMENT_OFFERS_OUTPUT_SCHEMA, FRAGMENT_OFFERS_OUTPUT_TYPE, FRAGMENT_ROLES,
  PLACEMENT_COPY_INPUT_TYPE, PLACEMENT_COPY_INPUT_SCHEMA, PLACEMENT_COPY_OUTPUT_TYPE, PLACEMENT_MOVE_INPUT_SCHEMA,
  PLACEMENT_MOVE_INPUT_TYPE, PLACEMENT_MOVE_OUTPUT_TYPE, PLACEMENT_RESULT_SCHEMA,
  SEARCH_SURFACE_SCHEMA, SEARCH_ENTRIES_INPUT_SCHEMA, SEARCH_ENTRIES_INPUT_TYPE, SEARCH_ENTRIES_OUTPUT_SCHEMA, SEARCH_ENTRIES_OUTPUT_TYPE,
  PLACEMENT_RELATION_ROLES, isFileContentSource, isFileEntriesSource, isObjectCopier, isObjectMover, isSearchEntriesSource,
  type FileSourceKind, type FragmentOfferChoice, type PlacementRelationRole, type SearchSourceKind,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { COMPOSER_PICK_INPUT_SCHEMA, COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_SCHEMA, COMPOSER_PICK_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/platform/composer";
import { DIRECTORY_LIST_INPUT_SCHEMA, DIRECTORY_LIST_INPUT_TYPE, DIRECTORY_LIST_OUTPUT_SCHEMA, DIRECTORY_LIST_OUTPUT_TYPE, isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";

// The checks a Manifest's action declarations get for the protocols the system reads a plugin's actions through: search
// sources, the workbench directory, composer sources, fragment offers, file sources and placement. `inspectActionDeclarations` is the one caller, and each returns its
// problems, never throws. The protocol definitions (types, schemas, `define…`, `bind…`, `is…`) stay in the contracts package; the
// checks moved here from the same files (W3-03), and they are not part of the SDK's public exports.

type SchemaFits = (actual: unknown, expected: Record<string, unknown>, input: boolean) => boolean;

export function searchSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const problems: string[] = [];
  const entries = isSearchEntriesSource(action as { input_type?: string; output_type?: string });
  const mentions = [SEARCH_ENTRIES_INPUT_TYPE, SEARCH_ENTRIES_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions && action.search_source === undefined) return problems;
  const kinds = (action.search_source as { kinds?: unknown } | undefined)?.kinds;
  const subjectKinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  const kindsValid = Array.isArray(kinds) && kinds.length > 0 && kinds.every(entry => !!entry && typeof entry === "object"
    && typeof (entry as SearchSourceKind).kind === "string" && subjectKinds.includes((entry as SearchSourceKind).kind)
    && typeof (entry as SearchSourceKind).title === "string" && (entry as SearchSourceKind).title.trim().length > 0
    && typeof (entry as SearchSourceKind).surface === "string" && new RegExp(SEARCH_SURFACE_SCHEMA.pattern, "u").test((entry as SearchSourceKind).surface)
    && ((entry as SearchSourceKind).glyph === undefined || (PLUGIN_ICON_NAMES as readonly string[]).includes((entry as SearchSourceKind).glyph!)))
    && new Set(kinds.map(entry => (entry as SearchSourceKind).kind)).size === kinds.length && kinds.length === subjectKinds.length;
  const schemas = entries ? [SEARCH_ENTRIES_INPUT_SCHEMA, SEARCH_ENTRIES_OUTPUT_SCHEMA] : null;
  // The index is built as the local person; a source closed to `user` could never be indexed.
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!schemas || operation !== "query" || action.kind !== "query" || !["home", "project"].includes(String(action.scope)) || !kindsValid || !openToUser
    || !fits(action.input_schema, schemas[0] as Record<string, unknown>, true) || !fits(action.output_schema, schemas[1] as Record<string, unknown>, false)) {
    problems.push(`能力 ${key} 没有兑现搜索来源协议 v1：需要规范输入输出、查询类型、对本机用户开放与对应对象种类的打开位置（图标须取平台图标集）`);
  }
  return problems;
}

/** A plugin's rows in the workbench directory (`defineDirectoryListAction`): the person's own read, with the platform's types and schemas. */
export function directoryListDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  if (action.input_type !== DIRECTORY_LIST_INPUT_TYPE && action.output_type !== DIRECTORY_LIST_OUTPUT_TYPE) return [];
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  return isDirectoryListSource(action as { input_type?: string; output_type?: string }) && operation === "query" && action.kind === "query" && action.effect === "read" && openToUser
    && ["home", "project"].includes(String(action.scope))
    && fits(action.input_schema, DIRECTORY_LIST_INPUT_SCHEMA as unknown as Record<string, unknown>, true) && fits(action.output_schema, DIRECTORY_LIST_OUTPUT_SCHEMA as Record<string, unknown>, false)
    ? [] : [`能力 ${key} 没有兑现目录协议 v1：需要平台给的输入输出，并且是对本机用户开放的只读查询`];
}

const COMPOSER_LAYERS: readonly unknown[] = ["ai", "plain"];
const COMPOSER_SOURCE_FIELDS: readonly string[] = ["title", "title_text", "layers"];
const distinctList = (value: unknown, valid: (entry: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.every(valid) && new Set(value).size === value.length;

/**
 * A source in the unified input's `+` menu (S-composer-source-call). The pick schemas are compared whole: a provider that widened its
 * input under the same type name could be handed what the composer holds (the draft, the receiver, other attachments). Whether each
 * kind is one this provider reads back is a cross-reference (`action-cross-references.ts`).
 */
export function composerSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, canonical: (value: unknown) => string): string[] {
  const declared = action.composer_source;
  const mentions = [COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_TYPE].some(type => action.input_type === type || action.output_type === type);
  if (!mentions && declared === undefined) return [];
  // The kinds it picks are the action's own `subject_kinds`: the declaration does not write them a second time.
  const picksKinds = Array.isArray(action.subject_kinds) && action.subject_kinds.length > 0;
  const shaped = isRecord(declared) && Object.keys(declared).every(field => COMPOSER_SOURCE_FIELDS.includes(field))
    && typeof declared.title === "string" && declared.title.trim().length > 0 && picksKinds
    && (declared.title_text === undefined || isRecord(declared.title_text) && typeof declared.title_text.key === "string" && Object.keys(declared.title_text).length === 1)
    && distinctList(declared.layers, layer => COMPOSER_LAYERS.includes(layer));
  // The composer lists sources as the person, and a source only reads.
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!shaped || operation !== "query" || action.kind !== "query" || action.effect !== "read" || !["home", "project"].includes(String(action.scope)) || !openToUser
    || action.input_type !== COMPOSER_PICK_INPUT_TYPE || action.output_type !== COMPOSER_PICK_OUTPUT_TYPE
    // Exact, not read for meaning (S-composer-source-call ①): a source schema one character away from the platform's (a draft field,
    // a longer query, more items) would let a source receive or return more than the composer hands over, so it is refused.
    || canonical(action.input_schema) !== canonical(COMPOSER_PICK_INPUT_SCHEMA) || canonical(action.output_schema) !== canonical(COMPOSER_PICK_OUTPUT_SCHEMA)) {
    return [`能力 ${key} 没有兑现输入框来源协议 v1：需要平台给的输入输出、对本机用户开放的只读查询，动作自己的对象种类，以及名称和所在的层（ai、plain）`];
  }
  return [];
}

const INTENT_IDS: ReadonlySet<string> = new Set(FRAGMENT_INTENTS.map(intent => intent.id));
const APPLIES: ReadonlySet<string> = new Set(["result", "replace", "insert_after", "record"]);

/** Registration-time checks, in the style of the other declaration checks in `action-declarations.ts`. */
export function fragmentOfferDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const metadata = action as {
    readonly kind?: string; readonly scope?: string; readonly subject_kinds?: readonly string[];
    readonly input_type?: string; readonly output_type?: string; readonly input_schema?: unknown; readonly output_schema?: unknown;
    readonly fragment_offer_choices?: readonly FragmentOfferChoice[];
  };
  const problems: string[] = [];
  const declares = metadata.input_type === FRAGMENT_OFFERS_INPUT_TYPE || metadata.output_type === FRAGMENT_OFFERS_OUTPUT_TYPE || metadata.fragment_offer_choices !== undefined;
  if (!declares) return problems;
  // A platform provider (search, say) lives at home scope and serves every project; a plugin's offers are per project.
  if (operation !== "query" || metadata.kind !== "query" || (metadata.scope !== "project" && metadata.scope !== "home") || !metadata.subject_kinds?.length
    || metadata.input_type !== FRAGMENT_OFFERS_INPUT_TYPE || metadata.output_type !== FRAGMENT_OFFERS_OUTPUT_TYPE
    || !fits(metadata.input_schema, FRAGMENT_OFFERS_INPUT_SCHEMA as Record<string, unknown>, true) || !fits(metadata.output_schema, FRAGMENT_OFFERS_OUTPUT_SCHEMA as Record<string, unknown>, false)) {
    problems.push(`能力 ${key} 没有兑现片段动作协议 v1 的输入输出合同`);
  }
  const choices = metadata.fragment_offer_choices;
  const valid = (choice: FragmentOfferChoice) => typeof choice === "object" && choice !== null
    && typeof choice.offer_id === "string" && /^[a-z][a-z0-9_.-]{0,47}$/.test(choice.offer_id)
    && typeof choice.title === "string" && choice.title.trim().length > 0 && choice.title.length <= 40
    && typeof choice.hint === "string" && choice.hint.trim().length > 0 && choice.hint.length <= 160
    && INTENT_IDS.has(choice.intent) && APPLIES.has(choice.apply)
    && typeof choice.action === "object" && choice.action !== null && typeof choice.action.capability_id === "string" && choice.action.capability_id.length > 0
    && (choice.action as { provider_id?: unknown }).provider_id === undefined
    && (choice.granularities === undefined || (Array.isArray(choice.granularities) && choice.granularities.length > 0 && choice.granularities.every(item => (FRAGMENT_GRANULARITIES as readonly string[]).includes(item))))
    && (choice.roles === undefined || (Array.isArray(choice.roles) && choice.roles.length > 0 && choice.roles.every(item => (FRAGMENT_ROLES as readonly string[]).includes(item))))
    && (choice.belongs_to === undefined || (Array.isArray(choice.belongs_to) && choice.belongs_to.length > 0
      && choice.belongs_to.every(item => typeof item === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(item))));
  // No choices: the query only prepares a creation entry's input (its `prepare`), checked against the Manifest in context-declarations.ts.
  if (!Array.isArray(choices) || choices.some(choice => !valid(choice)) || new Set(choices.map(choice => choice.offer_id)).size !== choices.length) {
    problems.push(`能力 ${key} 的片段动作选项必须有唯一标识、名称、意图、说明及本提供方的目标动作版本`);
  }
  return problems;
}

export function fileSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const entries = isFileEntriesSource(action as { input_type?: string; output_type?: string });
  const content = isFileContentSource(action as { input_type?: string; output_type?: string });
  const mentions = [FILE_ENTRIES_INPUT_TYPE, FILE_ENTRIES_OUTPUT_TYPE, FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions && action.file_source === undefined) return [];
  const declared = action.file_source as { kinds?: unknown; role?: unknown } | undefined;
  const kinds = declared?.kinds;
  const subjectKinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  const kindsValid = Array.isArray(kinds) && kinds.length > 0 && kinds.every(entry => !!entry && typeof entry === "object"
    && typeof (entry as FileSourceKind).kind === "string" && subjectKinds.includes((entry as FileSourceKind).kind)
    && typeof (entry as FileSourceKind).title === "string" && (entry as FileSourceKind).title.trim().length > 0
    && typeof (entry as FileSourceKind).surface === "string" && /^(?:[a-zA-Z0-9_-]{1,64}|system\.[a-z][a-z0-9-]{0,56})$/u.test((entry as FileSourceKind).surface))
    && new Set(kinds.map(entry => (entry as FileSourceKind).kind)).size === kinds.length && kinds.length === subjectKinds.length;
  const schemas = entries ? [FILE_ENTRIES_INPUT_SCHEMA, FILE_ENTRIES_OUTPUT_SCHEMA] : content ? [FILE_CONTENT_INPUT_SCHEMA, FILE_CONTENT_OUTPUT_SCHEMA] : null;
  const role = entries ? "entries" : content ? "content" : null;
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!schemas || declared?.role !== role || operation !== "query" || action.kind !== "query" || !["home", "project"].includes(String(action.scope))
    || !kindsValid || !openToUser || !fits(action.input_schema, schemas[0] as Record<string, unknown>, true) || !fits(action.output_schema, schemas[1] as Record<string, unknown>, false)) {
    return [`能力 ${key} 没有兑现文件来源协议 v1：需要规范输入输出、查询类型、对本机用户开放、与角色一致的声明和对应文件种类的打开位置`];
  }
  return [];
}

export function placementDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const mover = isObjectMover(action as { input_type?: string; output_type?: string });
  const copier = isObjectCopier(action as { input_type?: string; output_type?: string });
  const mentions = [PLACEMENT_MOVE_INPUT_TYPE, PLACEMENT_MOVE_OUTPUT_TYPE, PLACEMENT_COPY_INPUT_TYPE, PLACEMENT_COPY_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions) return [];
  const schema = mover ? PLACEMENT_MOVE_INPUT_SCHEMA : copier ? PLACEMENT_COPY_INPUT_SCHEMA : null;
  const audiences = Array.isArray(action.audiences) ? action.audiences as unknown[] : [];
  const kinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  // Placed objects live in partitions only (the personal space is the "personal" partition), so both carry parts are project-scoped.
  const scoped = action.scope === "project";
  if (!schema || operation !== "command" || action.kind !== "operation" || !scoped || kinds.length === 0
    || audiences.length !== 1 || audiences[0] !== "user"
    || !fits(action.input_schema, schema as Record<string, unknown>, true) || !fits(action.output_schema, PLACEMENT_RESULT_SCHEMA as Record<string, unknown>, false)) {
    return [`能力 ${key} 没有兑现放置协议 v1：需要规范输入输出、项目作用域、只对本机用户开放的操作，以及对象种类`];
  }
  return [];
}

// ---- the relations placement keeps for the person (PG-032) -------------------------------------------------------------------

const RELATION_NAME = /^[a-z][a-z0-9_]{1,30}$/;
/** What each part of a relation does to the world: reading parts are queries, the others commands. */
const RELATION_OPERATION: Record<PlacementRelationRole, "query" | "command"> = { list: "query", candidates: "query", bind: "command", release: "command", create: "command" };
const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0 && value.length <= 120;

export function placementRelationProblems(key: string, action: Record<string, unknown>, operation: unknown): string[] {
  const declared = action.placement_relation;
  if (declared === undefined) return [];
  const role = isRecord(declared) ? declared.role : undefined;
  const known = (PLACEMENT_RELATION_ROLES as readonly unknown[]).includes(role);
  const target = isRecord(declared) ? declared.target : undefined;
  const nounText = isRecord(target) ? target.noun_text : undefined;
  const targetOk = role === "list" ? isRecord(target) && hasText(target.kind) && hasText(target.noun)
    && (nounText === undefined || (isRecord(nounText) && typeof nounText.key === "string" && nounText.key.length > 0 && nounText.key.length <= 200))
    && (target.open_view === undefined || (typeof target.open_view === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(target.open_view)))
    && Object.keys(target).every(field => ["kind", "noun", "noun_text", "open_view"].includes(field)) : target === undefined;
  const audiences = Array.isArray(action.audiences) ? action.audiences as unknown[] : [];
  if (!isRecord(declared) || !RELATION_NAME.test(String(declared.relation)) || !known || !targetOk
    || Object.keys(declared).some(field => !["relation", "role", "target"].includes(field))
    || operation !== RELATION_OPERATION[role as PlacementRelationRole] || action.scope !== "project" || !audiences.includes("user")) {
    return [`能力 ${key} 的放置关联声明无效：需要小写的关联名、角色（${PLACEMENT_RELATION_ROLES.join("、")}）、项目范围、对本机用户开放、与角色一致的查询/命令；只有 list 角色写 target（对方的对象种类和显示名词）`];
  }
  return [];
}

/** Across one Manifest: a relation's part is played by one action, and every relation has its `list` part, which names what the other end is. */
export function placementRelationListProblems(definitions: readonly unknown[]): string[] {
  const parts = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const definition of definitions) {
    const action = isRecord(definition) && isRecord(definition.action) ? definition.action : undefined;
    const declared = action?.placement_relation;
    if (!isRecord(declared) || !RELATION_NAME.test(String(declared.relation)) || !(PLACEMENT_RELATION_ROLES as readonly unknown[]).includes(declared.role)) continue;
    const roles = parts.get(String(declared.relation)) ?? new Set<string>();
    if (roles.has(String(declared.role))) problems.push(`放置关联 ${String(declared.relation)} 的 ${String(declared.role)} 角色被两个能力声明`);
    roles.add(String(declared.role));
    parts.set(String(declared.relation), roles);
  }
  for (const [relation, roles] of parts) if (!roles.has("list")) problems.push(`放置关联 ${relation} 缺少 list 角色：它写明对方是什么对象`);
  return problems;
}
