import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { PRESENTATION_BLOCK_LOOKS, PRESENTATION_DECIMAL, PRESENTATION_FORM_KINDS, type PresentationBlockAnswer, type PresentationBlockAnswers, type PresentationBlockDeclaration, type PresentationBlockGives,
  type PresentationBlockInput, type PresentationBlockLook, type PresentationBlockSeries, type PresentationBlockValue, type FieldRole, type FormKind, type OwnedPresentationObject, type PresentationObject, type PresentationOverview,
  type PresentationOverviewDeclaration, type PresentationValueItem, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";
import { isCalendarDate } from "./local-date.js";
import { PLATFORM_TEXT_OWNER } from "./ui/text-lookup.js";
import { say } from "#ui-text";
import { tryOwnedTextRef } from "./ui/text-lookup.js";
import { sentTextOwner } from "./ui/text-lookup.js";

export { isItemPart, isPresentationBlockReader, isPresentationOverviewReader, isPresentationValuesReader, presentationCatalog, validatePresentationDeclaration, type PresentationCatalog,
  type PresentationCatalogAnswer } from "./presentation-declaration.js";
export { assertSurfaceDescription, type CheckedSurfaceDescription, type SurfaceDrop } from "./surface-description.js";

// The message names the part that is wrong and never echoes a value: a reference can carry another owner's id or a local path.
const refused = (part: string) => new ActionError("actions.input_invalid", `Invalid material reference at ${part}`, { text_key: "common.error.invalid" });

/** An object with only these keys. A key outside the contract is refused, so a reference cannot claim an owner, a project or an installation. */
function closed(value: unknown, part: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw refused(part);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) throw refused(part);
  return record;
}
function text(value: unknown, part: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) throw refused(part);
}
function positive(value: unknown, part: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw refused(part);
}
function version(value: unknown): string {
  const reference = closed(value, "pin.version", ["version_uuid"]);
  if (!isUuid(reference.version_uuid)) throw refused("pin.version.version_uuid");
  return reference.version_uuid;
}
function subject(value: unknown): MaterialRef["subject"] {
  const named = closed(value, "subject", ["kind", "id"]);
  text(named.kind, "subject.kind");
  text(named.id, "subject.id");
  if (named.kind === WORKSPACE_FILE_SUBJECT_KIND || named.kind === WORKSPACE_FOLDER_SUBJECT_KIND) {
    const file = parseWorkspaceFileSubjectId(named.id);
    // The folder id is what `projects.directories.map_source@1` names (at most 200, no control characters): a longer one could never be mapped back.
    if (!file || file.workspace_id.length > WORKSPACE_FOLDER_ID_MAX || hasControlCharacter(file.workspace_id)) throw refused("subject.id");
  }
  return { kind: named.kind, id: named.id };
}
const WORKSPACE_FOLDER_ID_MAX = 200;
const hasControlCharacter = (value: string) => [...value].some(character => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f);
/** A local file's revision: 64 hex digits are the sha256 of its bytes, the same as `knowledge.read`'s `revision`; `size:<bytes>` is its size alone, when its content cannot be read. */
const WORKSPACE_FILE_REVISION = /^(?:[0-9a-f]{64}|size:\d+)$/u;
/** A folder's revision is the sha256 of its listing (`workspaceFolderRevision`). */
const WORKSPACE_FOLDER_REVISION = /^[0-9a-f]{64}$/u;
function pin(value: unknown, named: MaterialRef["subject"]): void {
  const mode = closed(value, "pin", ["mode", "read_revision", "version"]).mode;
  if (mode === "current") {
    const revision = closed(value, "pin", ["mode", "read_revision"]).read_revision;
    text(revision, "pin.read_revision");
    if (named.kind === WORKSPACE_FILE_SUBJECT_KIND && !WORKSPACE_FILE_REVISION.test(revision)) throw refused("pin.read_revision");
    if (named.kind === WORKSPACE_FOLDER_SUBJECT_KIND && !WORKSPACE_FOLDER_REVISION.test(revision)) throw refused("pin.read_revision");
  } else if (named.kind === WORKSPACE_FOLDER_SUBJECT_KIND) {
    // A folder is read as it is now: it has no fixed version or snapshot.
    throw refused("pin.mode");
  } else if (mode === "fixed" || mode === "snapshot") {
    const uuid = version(closed(value, "pin", ["mode", "version"]).version);
    // Knowledge reads by subject. A fixed artifact must not claim a different version as the source of those bytes.
    if (mode === "fixed" && named.kind === "artifact" && named.id !== uuid) throw refused("subject.id");
  } else throw refused("pin.mode");
}
function range(value: unknown): void {
  const selected = closed(value, "range", ["anchor", "line", "length", "page"]);
  if (Object.keys(selected).length === 0) throw refused("range");
  if (selected.anchor !== undefined) text(selected.anchor, "range.anchor");
  for (const key of ["line", "length", "page"]) if (selected[key] !== undefined) positive(selected[key], `range.${key}`);
}

/**
 * Whether this is a `MaterialRef`, for the platform when a reference enters a conversation or a task and for a plugin handed one by
 * someone else. Stricter than `MATERIAL_REF_SCHEMA`: a workspace file's id has to name a path inside its folder, and its current pin has to carry a file revision. A reference that passes
 * is well formed, nothing more: whether the caller may read it is decided when it is read. A folder of the project's folders
 * (`WORKSPACE_FOLDER_SUBJECT_KIND`) is named as a file is, only ever `current`, pinned to the sha256 of its listing, and never by a range.
 */
export function assertMaterialRef(value: unknown): asserts value is MaterialRef {
  const ref = closed(value, "reference", ["subject", "pin", "range"]);
  const named = subject(ref.subject);
  pin(ref.pin, named);
  // A folder is read whole, as its listing: there is no part of it to name.
  if (ref.range !== undefined && named.kind === WORKSPACE_FOLDER_SUBJECT_KIND) throw refused("range");
  if (ref.range !== undefined) range(ref.range);
}

/**
 * The form an object is drawn in where `form` is asked for, and the fields to ask its owner's values action for: what the composition
 * service and a page drawing one form on its own (MLN-23) both use. A form the object does not declare steps down to the next simpler one
 * it does (IUI-03); null when none is left, and the platform draws its fallback of icon, name, owner and 「打开」 (IUI-02). The status
 * field comes with every form, because every form shows the state and its attention mark.
 */
export function presentationFormFields(object: PresentationObject, form: FormKind): { readonly form: FormKind; readonly fields: readonly string[] } | null {
  for (const kind of PRESENTATION_FORM_KINDS.slice(0, PRESENTATION_FORM_KINDS.indexOf(form) + 1).reverse()) {
    const declared = object.forms[kind];
    if (declared) return { form: kind, fields: [...new Set([...declared.fields, ...(object.status ? [object.status.field] : [])])] };
  }
  return null;
}

const subjectKey = (subject: { readonly kind: string; readonly id: string }) => JSON.stringify([subject.kind, subject.id]);

/**
 * What is wrong with an owner's answer to a values call, beyond its schema: an object not asked for or answered twice, a field not asked for,
 * values on an object the caller may not read or that is gone, and a `stale` item without `read_at` (SSC-13), which a page would then show
 * as current. `bindPresentationValuesHandler` already trims what an owner gives; the composition service and a page reading values run this
 * on every answer, from any owner alike, and show an item with a problem as unreadable. Each problem names the item by its position only.
 * An object asked for and not answered is no problem here, as there is no item to name: the page shows a missing object as unreadable too.
 */
export function presentationValuesProblems(input: PresentationValuesInput, values: PresentationValues): string[] {
  const asked = new Set(input.subjects.map(subjectKey));
  const fields = new Set(input.fields);
  const answered = new Set<string>();
  return values.items.flatMap((item, index) => {
    const at = `items[${index}]`;
    const key = subjectKey(item.subject);
    const problems: string[] = !asked.has(key) ? [`${at} is not an object that was asked about`] : answered.has(key) ? [`${at} answers the same object twice`] : [];
    answered.add(key);
    if ((item.state === "forbidden" || item.state === "deleted") && (item.values !== undefined || item.read_at !== undefined)) problems.push(`${at} is ${item.state}, so it can only give the state`);
    if (Object.keys(item.values ?? {}).some(field => !fields.has(field))) problems.push(`${at} gives fields that were not asked for`);
    if (item.state === "stale" && item.read_at === undefined) problems.push(`${at} is stale, so it needs read_at`);
    return problems;
  });
}

/**
 * SSC-18's runtime half: the `start` an overview action returns only picks among its declaration's `start`, each once. The composition
 * service runs it on every overview it reads and an author runs it in its tests; the output's shape is the action's schema's to check.
 */
export function presentationOverviewProblems(declaration: PresentationOverviewDeclaration, overview: PresentationOverview): string[] {
  const offered = new Set((declaration.start ?? []).map(entry => `${entry.capability_id}`));
  const seen = new Set<string>();
  const starts = overview.start.flatMap((entry, index) => {
    const key = `${entry.capability_id}`;
    const problem = !offered.has(key) ? `start[${index}] ${key} is not in the declared overview.start` : seen.has(key) ? `start[${index}] ${key} is repeated` : null;
    seen.add(key);
    return problem ? [problem] : [];
  });
  return [...(overview.revision === "" ? ["revision is empty: leave it out when there is none"] : []), ...starts, ...presentationOutlineProblems(overview.outline)];
}

/** An outline reads top to bottom: no child before its parent, no object twice, no count past its total. */
function presentationOutlineProblems(outline: PresentationOverview["outline"]): string[] {
  const seen = new Set<string>();
  return (outline?.nodes ?? []).flatMap((node, index) => {
    const key = JSON.stringify([node.subject.kind, node.subject.id]);
    const problem = index === 0 && node.depth === 1 ? `outline.nodes[0] is a child item with no parent before it` : seen.has(key) ? `outline.nodes[${index}] is repeated`
      : node.progress && node.progress.done > node.progress.total ? `outline.nodes[${index}] has a done count larger than its total` : null;
    seen.add(key);
    return problem ? [problem] : [];
  });
}

/** What a word the owner cannot have written shows as: the platform's own, never the key (a-section §2.3). */
const UNAVAILABLE: OwnedTextRef = { owner: PLATFORM_TEXT_OWNER, key: "common.text.unavailable" };
/** The mark on values the owner could not read now, so they are never read as current (IUI-10). The key is the workbench's. */
const staleMark = (at: string): OwnedTextRef =>
  ({ owner: PLATFORM_TEXT_OWNER, key: "common.presentation.stale", args: [{ name: "at", kind: "date", at, style: "relative" }], fallback: "Values below were read earlier" });

function valueText(role: FieldRole, value: unknown, words: (ref: unknown) => string, locale: string | null): string | null {
  if (role === "activity") return value === undefined || value === null ? null : words(value);
  if (role === "judgment") {
    if (!isRecord(value)) return null;
    const reason = value.reason === undefined ? "" : say.text({ owner: PLATFORM_TEXT_OWNER, key: "common.punctuation.in-parens",
      args: [{ name: "value", kind: "text", text: words(value.reason) }] }, { locale });
    return words(value.label) + reason;
  }
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : null;
}

/**
 * The text form of one object for an external Agent, a terminal or a notification (IUI §4.5): one line per key of its `text.lines`, written
 * `label：value` from the same values the drawn forms read, after a line saying when they were read if the owner gave them `stale`. A word
 * in the values (`activity`, `judgment`) or the owner's word for a state (`status.map.<state>.label`) is bound to the object's owner
 * without throwing, so one under another owner's prefix or of a wrong shape shows as unavailable (a-section §2.3); a field with no value
 * is left out. `locale: null` asks for the owner's default language (a-section §5.2). A `forbidden` or `deleted` object has no text: what
 * to say instead is the caller's. Plain text, unescaped: never interpolate it into HTML.
 */
export function presentationText(object: OwnedPresentationObject, item: PresentationValueItem, locale: string | null): string {
  if (item.state === "forbidden" || item.state === "deleted") return "";
  const owner = sentTextOwner(object.owner, object.owner_prefix);
  const words = (ref: unknown) => say.text((isRecord(ref) && owner !== null ? tryOwnedTextRef(ref as TextRef, owner) : null) ?? UNAVAILABLE, { locale });
  const lines = (object.text?.lines ?? []).flatMap(key => {
    const field = object.fields.find(entry => entry.key === key), value = item.values?.[key];
    // A state the owner gave its own word for reads as that word, as on the drawn forms (`status.map.<state>.label`).
    const named = field?.role === "status" && typeof value === "string" && object.status && Object.hasOwn(object.status.map, value)
      ? object.status.map[value]?.label : undefined;
    const shown = field ? named !== undefined ? words(named) : valueText(field.role, value, words, locale) : null;
    if (!field || shown === null) return [];
    return [field.label ? words(field.label) + say.text({ owner: PLATFORM_TEXT_OWNER, key: "common.punctuation.label-separator" }, { locale }) + shown : shown];
  });
  return [...(item.state === "stale" && item.read_at ? [say.text(staleMark(item.read_at), { locale })] : []), ...lines].join("\n");
}

/**
 * The looks an answer can honestly be drawn in, in the platform's order. A look the data does not carry is not offered: no progress
 * without what the figure is out of, no line without days, no shares unless the owner gave the whole the points are parts of.
 */
export function presentationBlockLooks<G extends PresentationBlockGives>(gives: G, answer: PresentationBlockAnswers[G]): PresentationBlockLook[] {
  const able = gives === "value" ? valueLooks(answer as PresentationBlockValue) : gives === "series" ? seriesLooks(answer as PresentationBlockSeries) : { wall: true, single: true };
  return PRESENTATION_BLOCK_LOOKS[gives].filter(look => (able as Partial<Record<PresentationBlockLook, boolean>>)[look]);
}

const valueLooks = ({ value, max }: PresentationBlockValue) => ({ figure: true, progress: typeof value === "number" && max !== undefined && value >= 0 });

function seriesLooks({ points, total }: PresentationBlockSeries) {
  const known = points.flatMap(point => point.value === null ? [] : [point.value]), positive = known.length > 0 && known.every(value => value >= 0);
  const dated = points.length > 0 && points.every(point => point.at !== undefined);
  const sum = known.reduce((left, right) => left + right, 0);
  // Adding decimals in binary leaves a trace of an error, which is not the parts exceeding the whole.
  return { columns: positive, trend: dated && known.length > 1, total: total !== undefined, list: true,
    share: positive && !dated && known.length === points.length && total !== undefined && total > 0 && sum <= total * (1 + 1e-9) };
}

/** A path a browser resolves under the prefix it is joined to: one leading slash, no backslash (read as a slash), no query and no dot segment. */
const OWN_PATH = /^\/(?!\/)[^\\\s?#]+$/u;
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/iu;

const isFigure = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isName = (value: unknown): value is string => typeof value === "string" && value !== "";
const isWord = (value: unknown) => isRecord(value) && (typeof value.literal === "string" || isName(value.key));
const isSubject = (value: unknown) => isRecord(value) && typeof value.kind === "string" && value.kind !== "" && typeof value.id === "string" && value.id !== "";
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const isMoment = (value: unknown) => typeof value === "string" && MOMENT.test(value) && Number.isFinite(Date.parse(value));
const optional = (value: unknown, holds: (value: unknown) => boolean) => value === undefined || holds(value);
const isNamedFigure = (value: unknown) => isRecord(value) && isFigure(value.value) && isWord(value.label);

// L5 safety bounds (R8): cap untrusted plugin block payloads before host rendering and DOM allocation.
const PRESENTATION_BLOCK_MAX_CHOICES = 200;
const PRESENTATION_BLOCK_MAX_POINTS = 500;
const PRESENTATION_BLOCK_MAX_ITEMS = 100;
const PRESENTATION_DECIMAL_MAX_LENGTH = 100;

/**
 * The parts of an answer that are not what the block says it gives. The gateway hands an owner's answer over even where it does not fit its
 * schema (decision 70, D-34), so whoever reads a block for a page checks the shape itself before drawing or counting anything in it.
 */
function blockShapeProblems(gives: PresentationBlockGives, answer: unknown): string[] {
  if (!isRecord(answer)) return ["the answer must be an object"];
  const wrong = (at: string, holds: boolean) => holds ? [] : [`${at} is missing or has the wrong type`];
  const list = (at: string, value: unknown, max: number, each: (item: unknown) => boolean) =>
    !Array.isArray(value) ? wrong(at, false)
      : value.length > max ? [`${at} exceeds the maximum of ${max} entries`]
        : value.flatMap((item, index) => wrong(`${at}[${index}]`, each(item)));
  const { choices, choice, rest } = answer;
  const base = [...wrong("as_of", isMoment(answer.as_of)), ...wrong("choice", optional(choice, isName)),
    ...(choices === undefined ? [] : [...wrong("choices", Array.isArray(choices) && choices.length > 1), ...list("choices", choices, PRESENTATION_BLOCK_MAX_CHOICES, item => isRecord(item) && isName(item.id) && isWord(item.label))]),
    ...wrong("rest", optional(rest, value => Number.isSafeInteger(value) && Number(value) > 0)), ...wrong("unit", optional(answer.unit, isWord))];
  if (gives === "value") {
    const { value, max, previous } = answer;
    const exact = isRecord(value) && Object.keys(value).length === 1 && typeof value.decimal === "string"
      && value.decimal.length <= PRESENTATION_DECIMAL_MAX_LENGTH && PRESENTATION_DECIMAL.test(value.decimal);
    return [...base, ...wrong("value", value === null || isFigure(value) || exact),
      ...wrong("max", optional(max, limit => !exact && isFigure(limit) && limit > 0)), ...wrong("previous", optional(previous, prior => !exact && isNamedFigure(prior) && optional((prior as Record<string, unknown>).better, better => better === "up" || better === "down")))];
  }
  if (gives === "series") return [...base, ...wrong("total", optional(answer.total, value => isFigure(value) && value >= 0)), ...wrong("reference", optional(answer.reference, isNamedFigure)),
    ...list("points", answer.points, PRESENTATION_BLOCK_MAX_POINTS, item => isRecord(item) && isWord(item.name) && (item.value === null || isFigure(item.value))
      && optional(item.at, value => typeof value === "string" && isCalendarDate(value)) && optional(item.subject, isSubject))];
  return [...base, ...list("items", answer.items, PRESENTATION_BLOCK_MAX_ITEMS, item => isRecord(item) && typeof item.path === "string" && isWord(item.alt) && optional(item.subject, isSubject))];
}

/**
 * What is wrong with an owner's answer to a block read: a part that is not of the type the block gives, an answer for a variant that was not asked for or that it does
 * not list, a choice listed twice, days on some points only or out of order, and a picture path that leaves the plugin's own routes. The
 * composition service shows an answer with a problem as unreadable; an author runs it in its tests.
 */
export function presentationBlockProblems(declaration: Pick<PresentationBlockDeclaration, "gives">, input: PresentationBlockInput, answer: PresentationBlockAnswer): string[] {
  const shape = blockShapeProblems(declaration.gives, answer);
  if (shape.length) return shape;
  const problems: string[] = [], ids = answer.choices?.map(choice => choice.id) ?? [];
  if (new Set(ids).size !== ids.length) problems.push("choices lists the same id twice");
  if (answer.choices && (answer.choice === undefined || !ids.includes(answer.choice))) problems.push("choice must be one of choices");
  if (input.choice !== undefined && answer.choice !== undefined && answer.choice !== input.choice) problems.push("choice is not the one that was asked for");
  if (declaration.gives === "series") {
    const days = (answer as PresentationBlockSeries).points.map(point => point.at);
    if (days.some(day => day !== undefined) && days.some(day => day === undefined)) problems.push("points must all have a day or none");
    else if (days.some((day, index) => index > 0 && day! < days[index - 1]!)) problems.push("points must run from the earliest day to the latest");
  }
  if (declaration.gives === "media") {
    (answer as PresentationBlockAnswers["media"]).items.forEach((item, index) => {
      if (!OWN_PATH.test(item.path) || DOT_SEGMENT.test(item.path)) problems.push(`items[${index}].path must be a path under this plugin's own routes`);
    });
  }
  return problems;
}
