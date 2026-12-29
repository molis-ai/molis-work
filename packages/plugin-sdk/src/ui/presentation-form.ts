import type { AttentionState, FormKind, OwnedPresentationObject, PresentationField, PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { type OwnedTextRef, type TextDateStyle, UI_VIEW_HUES, type UiViewHue } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceConsequence } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { PLATFORM_TEXT_OWNER } from "./text-lookup.js";
import { presentationFormFields } from "../presentation.js";
import { renderButton } from "./state-ring.js";
import { renderProgress, renderStatusMark, type MwStatusTone } from "./feedback.js";
import { type AttrValue, escapeHtml, renderAttrs } from "./html.js";
import { icon, PLUGIN_ICON_NAMES, type PluginIconName } from "./state-ring.js";
import { formatDate, formatNumber } from "./message-format.js";
import { renderMenu, renderMenuItem, renderPreviewCard } from "./feedback.js";
import { stateRingFamily, type StateRingState } from "./state-ring.js";
import { ownerFormatLocale, say } from "#ui-text";
import { tryOwnedTextRef } from "./text-lookup.js";
import { sentTextOwner } from "./text-lookup.js";
import { isRecord } from "../json-value.js";
import { localDate } from "../local-date.js";

interface PresentationControl {
  /** A key local to this rendering position, carrying no authority to execute. */
  readonly key: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly consequence?: readonly SurfaceConsequence[];
}

export interface PresentationFormValues {
  readonly locale: string | null;
  readonly ownerDisplay: { readonly name: string; readonly icon?: PluginIconName; readonly hue?: UiViewHue };
  readonly read: Pick<PresentationValueItem, "state" | "values" | "read_at"> | { readonly state: "unreadable" };
  readonly actions?: readonly PresentationControl[];
  readonly notices?: readonly { readonly reason: OwnedTextRef; readonly next?: PresentationControl }[];
  /** A row's time in a narrow column: the hour for today, else how long ago or until when it is due. The full moment stays in the element's `datetime`. */
  readonly compactTime?: boolean;
}

type ReadUnavailable = "unreadable" | "forbidden" | "deleted";
type Words = (key: string) => string;

const PRESENTATION_KEYS = {
  forbidden: "common.presentation.forbidden",
  deleted: "common.presentation.deleted",
  unreadable: "common.presentation.unreadable",
  stale: "common.presentation.stale",
  "needs-decision": "common.presentation.needs-decision",
  "needs-acceptance": "common.presentation.needs-acceptance",
  failed: "common.presentation.failed",
  partial: "common.presentation.partial",
  "held-personal": "common.presentation.held-personal",
  "held-project": "common.presentation.held-project",
  more: "common.presentation.more",
  external: "common.presentation.external",
  cost: "common.presentation.cost",
  irreversible: "common.presentation.irreversible",
} as const;

const STATE_KEYS = {
  done: "common.presentation.done",
  running: "common.presentation.running",
  answer: "common.presentation.state.answer",
  archived: "common.presentation.state.archived",
  blocked: "common.presentation.state.blocked",
  cancelled: "common.presentation.state.cancelled",
  connected: "common.presentation.state.connected",
  disabled: "common.presentation.state.disabled",
  disconnected: "common.presentation.state.disconnected",
  failed: "common.presentation.state.failed",
  idle: "common.presentation.state.idle",
  interrupted: "common.presentation.state.interrupted",
  partial: "common.presentation.state.partial",
  paused: "common.presentation.state.paused",
  read: "common.presentation.state.read",
  retrying: "common.presentation.state.retrying",
  stale: "common.presentation.state.stale",
  stopped: "common.presentation.state.stopped",
  syncing: "common.presentation.state.syncing",
  trashed: "common.presentation.state.trashed",
  unread: "common.presentation.state.unread",
  unsaved: "common.presentation.state.unsaved",
  verify: "common.presentation.state.verify",
  waiting: "common.presentation.state.waiting",
} as const;

const platformWord = (key: string): OwnedTextRef => ({ owner: PLATFORM_TEXT_OWNER, key });
const unavailableWord: OwnedTextRef = { owner: PLATFORM_TEXT_OWNER, key: "common.text.unavailable" };
/**
 * The hues an owner's tile and band may take: the cool ones. Colour with a temperature is a state's — warm is "yours to act on"
 * (orange, yellow, brown read as the attention wash), red and pink are "blocked", green and mint are "done", cyan is "waiting on
 * someone", grey is "at rest" — so an owner never looks like a state it is not in.
 */
const OWNER_HUES = (["blue", "indigo", "purple", "slate", "steel"] as const satisfies readonly UiViewHue[])
  .filter(hue => UI_VIEW_HUES.includes(hue));
/** The same canonical plugin id picks the same hue in every install. */
export function presentationOwnerHue(pluginId: string): UiViewHue {
  let hash = 0;
  for (const char of pluginId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return OWNER_HUES[hash % OWNER_HUES.length]!;
}

const unavailableRing: Readonly<Record<ReadUnavailable, StateRingState>> = { forbidden: "blocked", deleted: "trashed", unreadable: "disconnected" };
const attentionWords: Readonly<Partial<Record<AttentionState, { word: string; tone: MwStatusTone }>>> = {
  needs_decision: { word: PRESENTATION_KEYS["needs-decision"], tone: "attention" },
  needs_acceptance: { word: PRESENTATION_KEYS["needs-acceptance"], tone: "attention" },
  failed: { word: PRESENTATION_KEYS["failed"], tone: "blocked" },
  partial: { word: PRESENTATION_KEYS["partial"], tone: "hold" },
  stale: { word: STATE_KEYS.stale, tone: "hold" },
};

function ownerTile(owner: PresentationFormValues["ownerDisplay"], labelled: boolean): string {
  const glyph = owner.icon && PLUGIN_ICON_NAMES.includes(owner.icon) ? owner.icon : "package";
  return `<span class="mw-presentation__owner"${labelled ? ` role="img" aria-label="${escapeHtml(owner.name)}"` : ' aria-hidden="true"'}>${icon(glyph)}</span>`;
}

function formStart(form: FormKind, state: PresentationFormValues["read"]["state"], hue: UiViewHue | undefined): string {
  const color = hue && UI_VIEW_HUES.includes(hue) ? hue : "gray";
  return `<div class="mw-presentation mw-presentation--${escapeHtml(form)}" data-presentation-read="${escapeHtml(state)}" style="--presentation-hue:var(--hue-${color});--presentation-soft:var(--hue-${color}-soft)">`;
}

/** What stands where something the caller may not see, that is gone or that cannot be read would be. */
export function presentationUnavailableMark(read: ReadUnavailable, locale: string | null): string {
  return renderStatusMark({ label: say.text(platformWord(PRESENTATION_KEYS[read]), { locale }), state: unavailableRing[read] });
}

function unavailable(form: FormKind, read: ReadUnavailable, values: PresentationFormValues): string {
  const owner = values.ownerDisplay;
  return `${formStart(form, read, owner.hue)}<div class="mw-presentation__unavailable">${ownerTile(owner, false)}<span>${escapeHtml(owner.name)}</span>${presentationUnavailableMark(read, values.locale)}</div></div>`;
}

function isReadTime(at: string | undefined): at is string {
  if (typeof at !== "string") return false;
  let valid = true;
  formatDate(at, "datetime", undefined, { problem: () => { valid = false; } });
  return valid;
}

function staleMark(at: string, locale: string | null): string {
  const word: OwnedTextRef = {
    ...platformWord(PRESENTATION_KEYS.stale),
    args: [{ name: "at", kind: "date", at, style: "relative" }],
  };
  return `<time class="mw-presentation__stale" datetime="${escapeHtml(at)}">${renderStatusMark({ state: "stale", tone: "hold", label: say.text(word, { locale }) })}</time>`;
}

interface DisplayContext {
  readonly locale: string | null;
  readonly word: Words;
  readonly owned: (ref: unknown) => string;
  readonly compactTime?: boolean;
}

/** Today by the reader's own calendar day. */
function isToday(at: string): boolean {
  const then = new Date(at), now = new Date();
  return then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate();
}

/** The day a thing is due, where the reader is: how far off it is counts days, so an hour late in it does not make it one more. */
function dueDay(at: string): string {
  const moment = new Date(at.includes("T") ? at : `${at}T00:00`);
  return Number.isNaN(moment.getTime()) ? at : localDate(moment);
}

function statusMark(object: OwnedPresentationObject, raw: unknown, text: DisplayContext): string {
  const mapping = typeof raw === "string" && object.status && Object.hasOwn(object.status.map, raw)
    ? object.status.map[raw]
    : undefined;
  const attention = mapping?.attention ? attentionWords[mapping.attention] : undefined;
  const ring = mapping?.ring;
  const family = ring ? stateRingFamily(ring) : undefined;
  // The owner's own word for the state first (decision 97), so it reads as on the plugin's page; the ring and the mark's tone stay.
  // A cancelled, stopped or disabled ring is drawn like a paused one, but it is not waiting to go on.
  const label = mapping?.label !== undefined ? text.owned(mapping.label) : attention ? text.word(attention.word) : family ? text.word(STATE_KEYS[ring === "cancelled" || ring === "stopped" || ring === "disabled" ? ring : family])
    : typeof raw === "string" ? raw : isRecord(raw) ? text.owned(raw) : "";
  return label ? renderStatusMark({ label, state: ring, tone: attention?.tone }) : "";
}

function scalar(value: unknown, locale: string | null): string {
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  return typeof value === "number" && Number.isFinite(value) ? formatNumber(value, locale ?? undefined) : "";
}

function fieldContent(field: PresentationField, value: unknown, label: string, text: DisplayContext): string {
  switch (field.role) {
    case "activity":
      return escapeHtml(text.owned(value));
    case "judgment":
      return isRecord(value) ? `<strong>${escapeHtml(text.owned(value.label))}</strong>${value.reason === undefined ? "" : ` <span>${escapeHtml(text.owned(value.reason))}</span>`}` : "";
    case "held_in":
      return value === "project" || value === "personal" ? escapeHtml(text.word(value === "project" ? PRESENTATION_KEYS["held-project"] : PRESENTATION_KEYS["held-personal"])) : "";
    case "progress": {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return escapeHtml(scalar(value, text.locale));
      const percent = formatNumber(value / 100, text.locale ?? undefined, "percent");
      return `<span>${escapeHtml(percent)}</span>${renderProgress({ value, label: label || percent })}`;
    }
    case "due_at":
    case "happened_at":
    case "updated_at": {
      if (typeof value !== "string") return "";
      const style: TextDateStyle = field.role === "due_at" ? text.compactTime ? "relative" : "date" : !text.compactTime || !isReadTime(value) ? "datetime" : isToday(value) ? "time" : "relative";
      return `<time${isReadTime(value) ? ` datetime="${escapeHtml(value)}"` : ""}>${escapeHtml(formatDate(style === "relative" && field.role === "due_at" ? dueDay(value) : value, style, text.locale ?? undefined))}</time>`;
    }
    case "children": {
      if (!Array.isArray(value)) return escapeHtml(scalar(value, text.locale));
      const items = value.map(item => scalar(item, text.locale)).filter(Boolean);
      return items.length ? `<ul>${items.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
    }
    case "media":
      return typeof value === "string" && value ? `${icon("file")} ${escapeHtml(value)}` : "";
    default:
      return escapeHtml(scalar(value, text.locale));
  }
}

function renderField(field: PresentationField, value: unknown, text: DisplayContext): string {
  if (value === null || value === undefined) return "";
  const label = field.label ? text.owned(field.label) : "";
  const content = fieldContent(field, value, label, text);
  return content ? `<div class="mw-presentation__field" data-presentation-role="${escapeHtml(field.role)}">${label ? `<small>${escapeHtml(label)}</small>` : ""}${content}</div>` : "";
}

function renderControl(control: PresentationControl, word: Words): string {
  const consequences = control.consequence?.map(kind => word(PRESENTATION_KEYS[kind])) ?? [];
  const button = renderButton({
    label: control.label,
    variant: control.primary ? "primary" : "secondary",
    attrs: { "data-presentation-action": control.key, "aria-description": consequences.length ? consequences.join("\n") : undefined },
  });
  const warnings = consequences.map(label => `<small class="mw-presentation__consequence">${escapeHtml(label)}</small>`).join("");
  return `<div class="mw-presentation__control">${button}${warnings}</div>`;
}

function renderControls(form: FormKind, actions: readonly PresentationControl[], word: Words): string {
  if (!actions.length) return "";
  if (form !== "row") return `<div class="mw-presentation__controls">${actions.map(control => renderControl(control, word)).join("")}</div>`;
  const primary = actions.find(action => action.primary) ?? actions[0]!;
  const more = actions.filter(action => action !== primary);
  const menu = more.length ? `<details class="mw-presentation__more"><summary aria-haspopup="menu" aria-label="${escapeHtml(word(PRESENTATION_KEYS.more))}" class="mw-btn mw-btn--ghost mw-btn--icon mw-btn--icon-only">${icon("more")}</summary>${renderMenu({
    items: more.map(control => renderMenuItem({
      label: control.label,
      description: control.consequence?.map(kind => word(PRESENTATION_KEYS[kind])).join("\n"),
      attrs: { "data-presentation-action": control.key },
    })).join(""),
  })}</details>` : "";
  return `<div class="mw-presentation__controls">${renderControl(primary, word)}${menu}</div>`;
}

/**
 * Draw one declared form from a current display projection (SSC-14). A missing form has no markup; its platform fallback belongs to the caller.
 * Blocked reads are handled before any object field or control is read. The caller owns overlay placement and any actual action binding.
 */
export function renderPresentationForm(object: OwnedPresentationObject, form: FormKind, values: PresentationFormValues): string {
  const read = values.read;
  if (read.state !== "ok" && read.state !== "stale") {
    return unavailable(form, read.state === "forbidden" || read.state === "deleted" ? read.state : "unreadable", values);
  }
  const at = read.state === "stale" ? read.read_at : undefined;
  if (read.state === "stale" && !isReadTime(at)) return unavailable(form, "unreadable", values);
  const selected = presentationFormFields(object, form);
  if (!selected) return "";

  const locale = ownerFormatLocale(object.owner, values.locale);
  const word = (key: string) => say.text(platformWord(key), { locale });
  const words = sentTextOwner(object.owner, object.owner_prefix);
  const text: DisplayContext = { locale, word, owned: ref => say.text((words && tryOwnedTextRef(ref, words)) ?? unavailableWord, { locale }), compactTime: values.compactTime && selected.form === "row" };
  const shown = read.values ?? {};
  const value = (key: string) => Object.hasOwn(shown, key) ? shown[key] : undefined;
  const fields = selected.fields.flatMap(key => object.fields.find(field => field.key === key) ?? []);
  const titleField = fields.find(field => field.role === "title");
  const title = titleField ? scalar(value(titleField.key), locale) : "";
  const isExpanded = selected.form === "card" || selected.form === "peek";
  const summaryField = isExpanded ? fields.find(field => field.role === "summary") : undefined;
  const bandTimeField = selected.form === "card"
    ? fields.find(field => (field.role === "updated_at" || field.role === "happened_at") && value(field.key) !== undefined)
    : undefined;
  const summaryValue = summaryField ? value(summaryField.key) : undefined;
  const summary = isRecord(summaryValue) ? text.owned(summaryValue) : scalar(summaryValue, locale);
  const body = fields.filter(field => field !== titleField && field !== summaryField && field !== bandTimeField && field.role !== "status")
    .map(field => renderField(field, value(field.key), text)).join("");
  const statusField = object.status?.field ?? fields.find(field => field.role === "status")?.key;
  const status = statusField ? statusMark(object, value(statusField), text) : "";
  const owner = values.ownerDisplay;
  const controls = renderControls(selected.form, values.actions ?? [], word);
  const notices = values.notices?.map(notice => `<div class="mw-presentation__notice"><p>${say(notice.reason, { locale })}</p>${notice.next ? renderControl(notice.next, word) : ""}</div>`).join("") ?? "";
  const stale = at ? staleMark(at, locale) : "";
  const start = formStart(selected.form, read.state, owner.hue);

  if (selected.form === "chip") return `${start}<span class="mw-tag mw-presentation__tag">${ownerTile(owner, true)}<strong>${escapeHtml(title)}</strong>${status}</span>${body}${stale}${controls}${notices}</div>`;
  if (selected.form === "row") return `${start}<div class="mw-item"><span>${ownerTile(owner, true)}</span><span class="mw-presentation__row-title" tabindex="0"><strong>${escapeHtml(title)}</strong></span><div class="mw-item__end">${status}${controls}</div>${body ? `<div class="mw-presentation__fields">${body}</div>` : ""}</div>${stale}${notices}</div>`;
  const bandTime = bandTimeField ? renderField(bandTimeField, value(bandTimeField.key), text) : "";
  return `${start}<header class="mw-presentation__band">${ownerTile(owner, false)}<span>${escapeHtml(owner.name)}</span>${bandTime}${status}</header>${stale}${renderPreviewCard({ title, body: summary })}<div class="mw-presentation__fields">${body}</div>${controls}${notices}</div>`;
}

/**
 * The keys of the owner's own words `renderPresentationForm` asks for when it draws this form from this read: the labels of the fields that
 * have a value, the word of the state it is in, and the sentences among the values. The Host grants a page these and no others, so a
 * branch added to the renderer that reads an owner's word belongs here too.
 */
export function presentationFormWords(object: OwnedPresentationObject, form: FormKind, read: PresentationFormValues["read"]): ReadonlySet<string> {
  const keys = new Set<string>(), words = sentTextOwner(object.owner, object.owner_prefix), selected = presentationFormFields(object, form);
  if (!words || !selected || read.state !== "ok" && !(read.state === "stale" && isReadTime(read.read_at))) return keys;
  const add = (ref: unknown) => {
    const bound = tryOwnedTextRef(ref, words);
    if (bound && "key" in bound && bound.owner === words.owner) keys.add(bound.key);
  };
  const shown = read.values ?? {}, value = (key: string) => Object.hasOwn(shown, key) ? shown[key] ?? undefined : undefined;
  const fields = selected.fields.flatMap(key => object.fields.find(field => field.key === key) ?? []);
  const status = object.status?.field ?? fields.find(field => field.role === "status")?.key;
  const raw = status === undefined ? undefined : value(status);
  if (typeof raw === "string" && object.status && Object.hasOwn(object.status.map, raw)) add(object.status.map[raw]?.label);
  else if (isRecord(raw)) add(raw);
  const expanded = selected.form === "card" || selected.form === "peek";
  for (const field of fields) {
    const current = value(field.key);
    if (current === undefined || field.role === "title" || field.role === "status") continue;
    if (field.role === "summary" && expanded) { add(current); continue; }
    // Outside these two roles a value that is a reference draws nothing, and its label with it.
    if (field.label && (field.role === "activity" || field.role === "judgment" || !isRecord(current))) add(field.label);
    if (field.role === "activity") add(current);
    if (field.role === "judgment" && isRecord(current)) { add(current.label); add(current.reason); }
  }
  return keys;
}

/** Column header row shared by plugin lists; pairs with `.mw-list-columns` in presentation styles. */
export function renderListColumns(
  labels: readonly string[],
  options: { className?: string; attrs?: Record<string, AttrValue> } = {},
): string {
  const classes = ["mw-list-columns", options.className].filter(Boolean).join(" ");
  return `<div class="${escapeHtml(classes)}"${renderAttrs(options.attrs)} aria-hidden="true">${labels.map(label => `<span>${escapeHtml(label)}</span>`).join("")}</div>`;
}
