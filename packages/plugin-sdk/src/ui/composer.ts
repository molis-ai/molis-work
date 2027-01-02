import { decodeLinkComponent } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerControl } from "../page-globals.js";
import { renderButton, icon, type StateRingState, renderStateRing } from "./state-ring.js";
import { renderStatusMark, type MwStatusTone } from "./feedback.js";
import { renderSelect } from "./field.js";
import { type AttrValue, escapeHtml, renderAttrs, cx } from "./html.js";
import { t as uiText, uiTextOrFallback } from "#ui-text";

/**
 * The unified input's first screen (specs/unified-input-voice/implementation-plan.md §3.1, slice K0c, UIC-13): the composer's
 * shell as a string, drawn in the page's first HTML so nothing jumps when the page's composer client (`molisComposer`, K2)
 * takes it over. The structure and class names are the board's `#composer` specimen (§3.6, "K1 定下的类名与结构"); the board
 * draws its specimens with this function, and the client draws its changes with it too, so none of the three can drift.
 *
 * What it does not draw is the client's: the attachment strip, the restored-draft line and the ▾ menu's items are put in by
 * the client as they happen (the ▾ menu's container is here, empty and hidden). Every word is the caller's, already in the
 * page's language; every word and the text are escaped here.
 */

/** The status line: a mark and its caption, the words, and at most one action. */
export interface MwComposerStatus {
  caption: string;
  text: string;
  /** A compact action after the words ("重试", "查看"). A settings link can unblock the send. */
  action?: string;
  /** Its hook (`data-composer-status-action="<actionId>"`), so the page or the client knows which action was pressed. */
  actionId?: string;
  /** A same-origin path the action opens instead (the model settings, the service connections); a link rather than a button. */
  href?: string;
  /** The diagnostic ID of the failure the line tells of, to copy. */
  callId?: string;
  /** Default: the state's own (sending and running in progress, failed blocked, unknown attention, unavailable on hold). */
  tone?: MwStatusTone;
  ring?: StateRingState;
  /** Copyable Host diagnostic ID when a send failed with a recorded call or diagnostic ID. */
  callId?: string | null;
}

/**
 * The editor layer's words, both kinds: one set for the first screen and the client (`molisComposer` takes the same object), so
 * a page writes them once. `{name}` and the like are filled by whoever draws them (`fillMessage`). The first screen draws the
 * first five; the rest are what the client says as things happen.
 */
export interface MwComposerLabels {
  /** The text area's accessible name: "发给 助理 的话", "评论". */
  input: string;
  /** The send button's name, and its tooltip with the key: "发送", "发送（↵）". */
  send: string;
  sendTitle: string;
  /** The ＋ button: "添加文件与资料". */
  add: string;
  /** Scene controls folded away on a narrow box: "更多". */
  more: string;
  /** The ＋ menu: files from this machine, and its line ("文件与图片", "从这台电脑选，或直接拖进输入框"); a drag it does not take ("这里只收文件"). */
  files: string;
  filesHint: string;
  dropRefused: string;
  /** The page's own `/` commands' group: "命令". */
  commands: string;
  /** The same commands' group in ＋, where they add to the next send ("下一轮带上"); without it, `commands`. */
  adding?: string;
  /** A source being searched, one that found nothing, one that cannot be used now ("{name} 现在用不了"). */
  searching: string;
  nothing: string;
  unavailable: string;
  /** An attachment strip row: "读取中" (after the row's own name), "移除 {name}", and the name of its 重试 (shown as `retry`): "重试 {name}". */
  reading: string;
  remove: string;
  retryFile: string;
  /** A source card on each attachment name. Supply its close button and optional
   * picture action and ordinal ("Attachment {n}") to enable inline inspection. */
  previewClose?: string;
  previewOpen?: string;
  previewPosition?: string;
  /** Send stops while a row of the strip cannot go: "移除附不上的那一项再发". */
  blocked: string;
  /** The restored draft's line ("已恢复上次没发出的草稿 · {time}") and its button ("清空草稿"). */
  restored: string;
  clear: string;
  /** The draft could not be kept on this machine: "草稿没能保存在本机；字还在，照常能发". */
  unsaved: string;
  /** The status line's captions and words for what the client itself does. */
  notice: string;
  sending: string;
  sendingText: string;
  failed: string;
  retry: string;
  unknown: string;
  unknownText: string;
  check: string;
  notSent: string;
}

/** The words of one delivery (`AgentSteerMode`, keyed by mode, never by its words): GLOSSARY's 补充, 打断并改向, 下一轮再做. */
export interface MwComposerDeliveryWords {
  name: string;
  /** The name with its key, if it has one ("补充（↵）"). */
  title: string;
  /** What choosing it does, under its name in the ▾ menu. */
  description: string;
}

/** The AI layer's words besides (`kind: "ai"`): the receiver row and, while a turn runs, stop and the delivery split button. */
export interface MwComposerAiLabels extends MwComposerLabels {
  /** Before the receiver's name: "发给：". */
  to: string;
  /** Stop and its tooltip ("停止", "停止这一轮"). */
  stop: string;
  stopTitle: string;
  /** The ▾ that opens the delivery menu ("选择送达方式"), and the group's name ("送达方式"). */
  delivery: string;
  deliveryGroup: string;
  /** The running send is `modes["next-boundary"]`; a mode the receiver does not say it takes is `unsupported`. */
  modes: Readonly<Record<AgentSteerMode, MwComposerDeliveryWords>>;
  unsupported: string;
  /** What the receipt says of the send: it waits for the next turn ("这一轮刚结束，留到下一轮"), or it had gone already. */
  queued: string;
  replayed: string;
}

/**
 * `kind: "plain"` is the editor layer only; `"ai"` adds the receiver row (when there is a receiver) and, while running, stop
 * and the delivery split button (§3.1). `state` is `.mw-composer[data-state]`; `disabled` takes its place and writes its
 * reason in the status line, so an unavailable composer always says why. `attrs` go on the root (the mount page's id or hooks).
 */
export type MwComposerOptions = {
  placeholder?: string;
  /** The text already written (a draft the page holds when it draws). */
  text?: string;
  status?: MwComposerStatus;
  disabled?: { caption: string; reason: string };
  /** False when the page has nothing for ＋ (no attachments, sources or commands): the button is not drawn. */
  add?: boolean;
  /** An @ picker can exist without a + button. */
  mentions?: boolean;
  /** Scene controls, the same ones the client is given, drawn in the bottom bar from the first paint. */
  controls?: readonly ComposerControl[];
  attrs?: Record<string, AttrValue>;
} & (
  | { kind: "plain"; labels: MwComposerLabels; state?: "sending" | "failed" | "unknown" }
  | { kind: "ai"; labels: MwComposerAiLabels; delivery?: AgentSteerMode; receiver?: MwComposerReceiver; state?: "sending" | "running" | "failed" | "unknown";
      /** The target still runs while a supplement failed; request feedback does not turn that Run idle. */
      running?: boolean;
      /** A receiver without a stop action keeps its delivery control even when the editor is empty. */
      canStop?: boolean;
      /** The target also takes 下一轮再做 while no turn runs (a work that has run before): the split button and its menu are drawn idle too. */
      idleDelivery?: boolean;
      /** Pause as the target words it now (暂停, 继续…), drawn beside stop while a turn runs; `busy` while the change is on its way. */
      pause?: { label: string; title: string; busy?: boolean } }
);

/** Who an AI composer sends to: its name, the glyph of what it is (a Coding session, the Assistant), whether the name opens it, and its reset (×). */
export interface MwComposerReceiver { label: string; icon?: Parameters<typeof icon>[0]; open?: boolean; resetLabel?: string }

type ShellState = "sending" | "running" | "failed" | "unknown" | "disabled";

const STATE_LOOK: Record<ShellState, { tone: MwStatusTone; ring: StateRingState }> = {
  sending: { tone: "progress", ring: "starting" },
  running: { tone: "progress", ring: "running" },
  failed: { tone: "blocked", ring: "failed" },
  unknown: { tone: "attention", ring: "verify" },
  disabled: { tone: "hold", ring: "unavailable" },
};

/** Who it goes to, as a tag in the bottom bar beside ＋ (user 2026-11-10, one input): "发给：" is its spoken name, not drawn. */
function receiverTag(labels: MwComposerAiLabels, receiver: MwComposerReceiver): string {
  const reset = receiver.resetLabel
    ? `<button type="button" data-tag-remove aria-label="${escapeHtml(receiver.resetLabel)}" title="${escapeHtml(receiver.resetLabel)}">${icon("x")}</button>`
    : "";
  const name = escapeHtml(receiver.label);
  const target = receiver.open ? `<button type="button" data-composer-receiver>${name}</button>` : `<span>${name}</span>`;
  return `<div class="mw-composer__to"><span class="mw-composer__to-label">${escapeHtml(labels.to)}</span><span class="mw-tag">${receiver.icon ? icon(receiver.icon) : ""}${target}${reset}</span></div>`;
}

/** As the shared failure view draws it: the page's copy handler knows it by `data-molis-call-id`. */
function callIdButton(callId: string): string {
  const id = callId.slice(0, 8);
  return renderButton({
    label: uiTextOrFallback(id, () => uiText.text("common.request-client.diagnostic-id-id", { id })),
    variant: "link",
    size: "sm",
    attrs: {
      "data-molis-call-id": callId,
      "aria-label": uiTextOrFallback(id, () => uiText.text("common.request-client.copy-diagnostic-id-id", { id })),
    },
  });
}

function statusRow(status: MwComposerStatus | undefined, state: ShellState | undefined): string {
  if (!status) return "";
  const look = state ? STATE_LOOK[state] : undefined;
  const ring = status.ring ?? look?.ring;
  return `<div class="mw-composer__status" role="status">${renderStatusMark({ label: status.caption, tone: status.tone ?? look?.tone ?? "quiet", ...(ring ? { state: ring } : {}) })}<span>${escapeHtml(status.text)}</span>${
    status.action ? renderButton({ label: status.action, variant: status.actionId === "settings" && status.href ? "primary" : "link", ...(status.href ? { href: status.href } : {}),
      attrs: { "data-composer-status-action": status.actionId ?? "" } }) : ""}${status.callId ? callIdButton(status.callId) : ""}</div>`;
}

/** A scene control, drawn with the board's own: a small select, a pressed-or-not button, or a plain one; held while the page holds it. */
function control(item: ComposerControl, shellDisabled: boolean): string {
  const hook = { "data-composer-control": item.id }, disabled = shellDisabled || item.disabled === true;
  if (item.kind === "select") {
    const options = item.options.map((option) => `<option value="${escapeHtml(option.value)}"${option.value === item.value ? " selected" : ""}${option.disabled ? " disabled" : ""}>${escapeHtml(option.label)}</option>`).join("");
    return renderSelect({ disabled, optionsHtml: options, attrs: { ...hook, "aria-label": item.label, title: item.label } });
  }
  const title = item.kind === "button" && item.title ? { title: item.title } : {};
  return renderButton({ label: item.label, variant: "ghost", size: "sm", disabled, ...(item.icon ? { icon: item.icon } : {}),
    attrs: { ...hook, ...title, ...(item.kind === "toggle" ? { "aria-pressed": item.on ? "true" : "false" } : {}) } });
}

/** ＋ first, then the controls; on a narrow box they fold behind "更多" (the client opens it; the rules are the page sheets'). */
function startGroup(options: MwComposerOptions, disabled: boolean): string {
  const mentionMenu = options.mentions ? '<div class="mw-compose__anchor"><div class="mw-compose__menu" data-compose-menu hidden></div></div>' : "";
  const add = options.add === false ? mentionMenu : `<div class="mw-compose__anchor">${renderButton({
    label: options.labels.add, variant: "ghost", size: "icon", icon: "plus", iconOnly: true, disabled,
    attrs: { title: options.labels.add, "data-composer-add": "", "aria-haspopup": "menu", "aria-expanded": "false" } })}<div class="mw-compose__menu" data-compose-menu hidden></div></div>`;
  const controls = options.controls?.length ? `<div class="mw-composer__more">${renderButton({
    label: options.labels.more, variant: "ghost", size: "icon", icon: "more", iconOnly: true, disabled,
    attrs: { title: options.labels.more, "data-composer-more": "", "aria-expanded": "false" } })}</div><div class="mw-composer__controls" data-composer-controls>${
    options.controls.map((item) => control(item, disabled)).join("")}</div>` : "";
  const to = options.kind === "ai" && options.receiver ? receiverTag(options.labels, options.receiver) : "";
  return `<div class="mw-composer__start">${add}${to}${controls}</div>`;
}

/** Send, or the split button: 补充 and the ▾ whose menu the client fills when it opens. While a turn runs, or while the target takes
 *  next-turn delivery without one (idleDelivery, 2026-11-09 audit fix), the split button stands in the send's place. */
function sendControl(options: MwComposerOptions, state: ShellState | undefined, empty: boolean): string {
  const busy = state === "sending" || state === "unknown" || state === "disabled";
  const idle = state !== "running" && !(options.kind === "ai" && options.running);
  if (options.kind === "ai" && (!idle || options.idleDelivery || options.delivery && options.delivery !== "next-boundary")) {
    const { labels } = options;
    const toggle = renderButton({
      label: labels.delivery, disabled: busy, variant: "primary", size: "icon", icon: "chevron-down", iconOnly: true,
      attrs: { title: labels.delivery, "data-compose-menu-toggle": "", "aria-expanded": "false", "aria-haspopup": "menu" },
    });
    const choice = options.delivery ?? "next-boundary";
    // Idle, the ordinary choice is the plain Send (a new turn), not a supplement of one that is not running.
    const supplement = idle && choice === "next-boundary" ? { name: labels.send, title: labels.sendTitle } : labels.modes[choice];
    const explicit = choice !== "next-boundary";
    return `<div class="mw-btn-group" role="group" aria-label="${escapeHtml(labels.deliveryGroup)}">${
      renderButton({ label: supplement.name, variant: "primary", size: "sm", disabled: empty || busy,
        ...(explicit ? { icon: "send" } : {}), attrs: { title: supplement.title, "data-composer-send": "", "data-composer-mode": explicit ? choice : undefined } })
    }<div class="mw-compose__anchor">${toggle}<div class="mw-compose__menu" data-compose-menu hidden></div></div></div>`;
  }
  return renderButton({ label: options.labels.send, variant: "primary", size: "icon", icon: "send", iconOnly: true, loading: state === "sending", disabled: empty || busy, attrs: { title: options.labels.sendTitle, "data-composer-send": "" } });
}

/**
 * Pause (where the target takes it), stop and send at the end, while a turn runs; with nothing written then, stop stands in send's
 * place (user 2026-12-17: the input keeps its one row while a turn runs). The microphone is first, before them, in every input that talks to an AI (120-2): the platform's
 * own control in the platform's words, so no page asks for it or words it.
 */
function endGroup(options: MwComposerOptions, state: ShellState | undefined): string {
  const speak = uiTextOrFallback("Voice input", () => uiText.text("common.voice.input"));
  const mic = options.kind === "ai" ? renderButton({ label: speak, variant: "ghost", size: "icon", icon: "mic", iconOnly: true, disabled: state === "disabled",
    attrs: { title: speak, "data-composer-voice": "" } }) : "";
  // A supplement's receipt does not change the target run or the position of Stop.
  const running = options.kind === "ai" && (state === "running" || options.running) && state !== "disabled";
  const pause = running && options.pause ? renderButton({ label: options.pause.label, variant: "ghost", size: "sm", disabled: options.pause.busy === true,
    attrs: { title: options.pause.title, "data-composer-pause": "" } }) : "";
  const stop = running && options.canStop !== false ? renderButton({ label: options.labels.stop, variant: "danger-outline", size: "sm", attrs: { title: options.labels.stopTitle, "data-composer-stop": "" } }) : "";
  const empty = !options.text?.trim(), chosen = options.kind === "ai" && options.delivery && options.delivery !== "next-boundary";
  // A delivery chosen for the next words stays in sight, as the split button that says it.
  return `<div class="mw-composer__end">${mic}${pause}${stop}${stop && empty && !chosen ? "" : sendControl(options, state, empty)}</div>`;
}

/**
 * The composer's first screen: the text, the status and the bottom bar (＋, who it goes to — AI only —, the scene controls, send). `data-rest` marks it at rest
 * (nothing written, no status, no state but a turn running with the ordinary delivery): on a phone or in a short window the page sheet lays it out as one row (＋, who it goes
 * to, the input, send) until something is written, attached or said; the client keeps the mark as that changes.
 */
export function renderComposer(options: MwComposerOptions): string {
  const state: ShellState | undefined = options.disabled ? "disabled" : options.state;
  const disabled = state === "disabled";
  const status = options.disabled ? { caption: options.disabled.caption, text: options.disabled.reason } : options.status;
  const textarea = `<textarea class="mw-composer__input" data-fit rows="1" aria-label="${escapeHtml(options.labels.input)}"${
    options.placeholder ? ` placeholder="${escapeHtml(options.placeholder)}"` : ""}${disabled ? " disabled" : ""}>${escapeHtml(options.text ?? "")}</textarea>`;
  const rest = !options.text?.trim() && !status && (!state || state === "running" && !(options.kind === "ai" && options.delivery && options.delivery !== "next-boundary"));
  return `<div class="mw-composer" data-slot="composer"${state ? ` data-state="${state}"` : ""}${rest ? " data-rest" : ""}${renderAttrs(options.attrs)}><div class="mw-composer__box"><div class="mw-composer__text">${textarea}</div>${statusRow(status, state)}<div class="mw-composer__foot">${startGroup(options, disabled)}${endGroup(options, state)}</div></div></div>`;
}

/** Fills a label's `{name}` and the like (the page's own filler: the SDK's `formatMessage`). */
export type ComposerFill = (text: string, values: Readonly<Record<string, string>>) => string;

/**
 * One row of the attachment strip: `key` names it while it lives (the row is redrawn in its own element); `retry` offers 重试 on a
 * failed row; `thumb` is a read picture's own preview (an object or data URL), in place of the file mark. In the picture layout a
 * row also says its size and state in `meta` (「240 KB · 已存一份」), and `open` names the button its preview becomes.
 */
export interface ComposerStripItem {
  readonly key: string; readonly title: string; readonly state: "reading" | "attached" | "failed"; readonly reason?: string; readonly from?: string;
  readonly retry?: boolean; readonly thumb?: string; readonly meta?: string; readonly open?: string;
}

/**
 * The attachment strip (the board's upload rows): being read (`aria-busy`), read (with where a pick came from, or a picture's
 * preview) or refused with its reason, 重试 when trying again may help, and a remove (VUX-18). `pictures` lays it out as one row
 * of previews that scrolls sideways (Coding A3, docs/design/coding-daily-basics scheme A) and then needs its own `label`: each preview opens the picture
 * (`data-composer-open="<key>"`), and a refusal wraps to a second line rather than being cut.
 */
export function renderComposerStrip(labels: MwComposerLabels, items: readonly ComposerStripItem[], fill: ComposerFill, options: { readonly pictures?: false; readonly label?: string } | { readonly pictures: true; readonly label: string } = {}): string {
  if (!items.length) return "";
  return `<ul class="${cx("mw-uploads mw-composer__files", options.pictures && "is-pictures")}"${options.label ? ` aria-label="${escapeHtml(options.label)}"` : ""}>${items.map((item) => {
    const note = item.state === "reading" ? `<small>${escapeHtml(fill(labels.reading, { name: item.title }))}</small>`
      : item.state === "failed" ? `<small class="is-failed">${escapeHtml(item.reason ?? "")}</small>` : item.meta ?? item.from ? `<small>${escapeHtml((item.meta ?? item.from)!)}</small>` : "";
    const remove = fill(labels.remove, { name: item.title }), again = fill(labels.retryFile, { name: item.title });
    const picture = item.thumb ? `<img class="mw-composer__thumb" src="${escapeHtml(item.thumb)}" alt="">` : icon(item.from ? "package" : "file");
    // The preview opens from inside its frame: a picture, not a peer of the row's remove and 重试.
    const mark = `<span class="mw-mark">${item.thumb && item.open
      ? `<button type="button" class="mw-composer__open" aria-label="${escapeHtml(item.open)}" data-composer-open="${escapeHtml(item.key)}">${picture}</button>` : picture}</span>`;
    const name = labels.previewClose
      ? `<button type="button" class="mw-composer__name" data-mw-source="" aria-haspopup="dialog">${escapeHtml(item.title)}</button>`
      : `<span class="mw-composer__name" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>`;
    const retry = item.state === "failed" && item.retry
      ? renderButton({ label: labels.retry, variant: "ghost", size: "sm", attrs: { "aria-label": again, title: again, "data-composer-retry": item.key } }) : "";
    return `<li class="mw-upload${item.state === "attached" ? "" : ` is-${item.state}`}" data-composer-file="${escapeHtml(item.key)}"${item.state === "reading" ? ' aria-busy="true"' : ""}>${mark}<span>${name}${note}</span>${retry}${
      renderButton({ label: remove, variant: "ghost", size: "icon", icon: "x", iconOnly: true, attrs: { title: remove, "data-composer-remove": item.key } })}</li>`;
  }).join("")}</ul>`;
}

/**
 * The Assistant's mark beside words: a small solid dot in the progress colour, which fades in and out slowly while the
 * Assistant is working. Decorative beside words that already say who; give `label` where it stands alone.
 */
export function renderAgentDot(options: { working?: boolean; label?: string; className?: string } = {}): string {
  const said = options.label ? ` role="img" aria-label="${escapeHtml(options.label)}"` : ' aria-hidden="true"';
  return `<i class="${cx("mw-agent-dot", options.className)}"${options.working ? ' data-working="true"' : ""}${said}></i>`;
}

export type RailRow = {
  /** Left out where it says nothing: the name keeps its place. */
  state?: StateRingState;
  name: string;
  /** One short fact, said only when it is not the default: “等对方回信”, “第 3 步，共 5 步”. */
  fact?: string;
  /** The fact asks something of the person, or says it went wrong. */
  fact_tone?: "waiting" | "failed";
  /** The row opens something: these go on its name, a button over the whole row. */
  open?: Record<string, AttrValue>;
  /** What else can be done with the row, as markup: small ghost buttons after its last rail. */
  actions?: string;
  /** What the row is, where it has no state to tell. */
  mark?: Parameters<typeof icon>[0];
  /** The Assistant holds this row; `working` while it is doing something now. */
  agent?: "holding" | "working";
  /** A known completed fraction, 0..1, drawn as a thin line after the fact. */
  progress?: number;
  /** The row's last rail: a date or a time, in tabular figures. */
  end?: string;
  /** The end is near enough to read as ink. */
  soon?: boolean;
  current?: boolean;
  /**
   * This row is the page's lead (what waits on the person): a step taller, its name a step larger, on a flat amber
   * ground, with the page's one filled button on it. At most one on a screen.
   */
  lead?: { note: string; action: string };
  attrs?: Record<string, AttrValue>;
};

export type RailGroup = { label: string; count?: number; /** `waiting` colours the label amber: the group that waits on the person. */ tone?: "waiting"; rows: readonly RailRow[] };

function renderRailRow(row: RailRow): string {
  const ring = row.state && !row.mark ? renderStateRing({ state: row.state }) : `<span class="mw-rails__mark" aria-hidden="true">${row.mark ? icon(row.mark) : ""}</span>`;
  const current = row.current ? ' aria-current="true"' : "";
  if (row.lead) {
    return `<li class="mw-lead-row" data-state="${escapeHtml(row.state ?? "")}"${current}${renderAttrs({ tabindex: 0, ...row.attrs })}>${ring}<span><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.lead.note)}</small></span><span class="mw-lead-row__action">${row.lead.action}</span></li>`;
  }
  const meter = row.progress === undefined ? "" : `<span class="mw-rails__meter" style="--at:${Math.round(Math.min(Math.max(row.progress, 0), 1) * 100)}%" aria-hidden="true"><i></i></span>`;
  const fact = row.fact || row.agent
    ? `<span class="mw-rails__fact"${row.agent ? ` data-agent="${row.agent}"` : ""}${row.fact_tone ? ` data-tone="${row.fact_tone}"` : ""}>${row.agent ? renderAgentDot({ working: row.agent === "working" }) : ""}${row.fact ? `<span class="mw-rails__words">${escapeHtml(row.fact)}</span>` : ""}${meter}</span>`
    : "";
  const end = row.end ? `<span class="mw-rails__end mw-num"${row.soon ? ' data-soon="true"' : ""}>${escapeHtml(row.end)}</span>` : "";
  return `<li class="mw-item" data-state="${escapeHtml(row.state ?? "")}"${current}${renderAttrs(row.open ? row.attrs : { tabindex: 0, ...row.attrs })}>${ring}<span><strong>${row.open ? `<button type="button" class="mw-rails__open"${renderAttrs(row.open)}>${escapeHtml(row.name)}</button>` : escapeHtml(row.name)}</strong></span><span class="mw-item__end">${fact}${end}${row.actions ?? ""}</span></li>`;
}

/**
 * A list in groups on four rails: state, name, fact, end. Every name starts on the page's one text axis and every end
 * closes on its right rail, so the edges of a page are two straight lines. A group is a label and a count over its rows;
 * rows of one group are parted by a hairline that starts at the text axis. Nothing in it has a frame.
 */
export function renderRails(options: { label: string; groups: readonly RailGroup[]; className?: string; attrs?: Record<string, AttrValue> }): string {
  const groups = options.groups.filter(group => group.rows.length > 0).map(group =>
    `<section class="mw-rails__group"${group.tone ? ` data-tone="${group.tone}"` : ""}><h3 class="mw-rails__label">${escapeHtml(group.label)}${group.count === undefined ? "" : `<small class="mw-num">${group.count}</small>`}</h3><ul>${group.rows.map(renderRailRow).join("")}</ul></section>`).join("");
  return `<div class="${cx("mw-rails", options.className)}" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${groups}</div>`;
}

/**
 * Settings of one kind in a flat well: each row is the setting's name on the left and what it is now on the right, one
 * line, the whole row the control. The explanation is not on the row.
 */
export function renderWell(options: { label: string; rows: ReadonlyArray<{ name: string; value: string; attrs?: Record<string, AttrValue> }>; className?: string; attrs?: Record<string, AttrValue> }): string {
  const rows = options.rows.map(row => `<button type="button" class="mw-well__row"${renderAttrs(row.attrs)}><strong>${escapeHtml(row.name)}</strong><span>${escapeHtml(row.value)}</span>${icon("chevron-right")}</button>`).join("");
  return `<div class="${cx("mw-well", options.className)}" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${rows}</div>`;
}

export function renderSidebar(options: {
  body: string;
  header?: string;
  footer?: string;
  variant?: "directory" | "rail";
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const variant = options.variant ?? "directory";
  return `<aside class="${cx("mw-sidebar", `mw-sidebar--${variant}`, options.className)}" data-slot="sidebar"${renderAttrs(options.attrs)}>
    ${options.header ? `<header class="mw-sidebar__header">${options.header}</header>` : ""}
    <div class="mw-sidebar__body mw-scroll">${options.body}</div>
    ${options.footer ? `<footer class="mw-sidebar__footer">${options.footer}</footer>` : ""}
  </aside>`;
}

export function renderFrame(options: {
  panel: string;
  header?: string;
  footer?: string;
  action?: string;
  title?: string;
  description?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const heading = options.title
    ? `<div class="mw-frame__heading"><h2>${escapeHtml(options.title)}</h2>${
        options.description ? `<p>${escapeHtml(options.description)}</p>` : ""
      }</div>`
    : "";
  return `<section class="${cx("mw-frame", options.className)}" data-slot="frame"${renderAttrs(options.attrs)}>
    ${options.header || heading || options.action ? `<header class="mw-frame__header">${heading}${options.header ?? ""}${
      options.action ? `<div class="mw-frame__action">${options.action}</div>` : ""
    }</header>` : ""}
    <div class="mw-frame__panel">${options.panel}</div>
    ${options.footer ? `<footer class="mw-frame__footer">${options.footer}</footer>` : ""}
  </section>`;
}

/** A few small controls side by side. `label` is for whoever cannot see them and is not shown: a heading over rows is `renderSettingsSection`. */
export function renderGroup(options: { body: string; label?: string; className?: string }): string {
  return `<div class="${cx("mw-group", options.className)}" data-slot="group"${
    options.label ? ` role="group" aria-label="${escapeHtml(options.label)}"` : ""
  }>${options.body}</div>`;
}

export function renderCard(options: {
  body: string;
  title?: string;
  description?: string;
  footer?: string;
  action?: string;
  className?: string;
}): string {
  return `<article class="${cx("mw-card", options.className)}" data-slot="card">
    ${options.title || options.description || options.action ? `<header class="mw-card__header"><div>${
      options.title ? `<h2 class="mw-card__title">${escapeHtml(options.title)}</h2>` : ""
    }${options.description ? `<p class="mw-card__description">${escapeHtml(options.description)}</p>` : ""}</div>${
      options.action ?? ""
    }</header>` : ""}
    <div class="mw-card__panel">${options.body}</div>
    ${options.footer ? `<footer class="mw-card__footer">${options.footer}</footer>` : ""}
  </article>`;
}

export function renderScrollArea(options: { body: string; className?: string }): string {
  return `<div class="${cx("mw-scroll", options.className)}" data-slot="scroll-area">${options.body}</div>`;
}

export function renderTable(options: {
  head: ReadonlyArray<string>;
  rows: ReadonlyArray<ReadonlyArray<string>>;
  className?: string;
}): string {
  return `<div class="${cx("mw-table-wrap", options.className)}" data-slot="table"><table class="mw-table"><thead><tr>${
    options.head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join("")
  }</tr></thead><tbody>${
    options.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")
  }</tbody></table></div>`;
}

export function renderCollapsible(options: { summary: string; body: string; open?: boolean; className?: string; attrs?: Record<string, AttrValue> }): string {
  return `<details class="${cx("mw-collapsible", options.className)}" data-slot="collapsible"${options.open ? " open" : ""}${renderAttrs(options.attrs)}><summary>${escapeHtml(options.summary)}</summary><div class="mw-collapsible__body">${options.body}</div></details>`;
}

export function renderList(values: string[], empty: string): string {
  if (values.length === 0) return `<p class="empty-row">${escapeHtml(uiText.text(empty))}</p>`;
  return `<ul class="doc-list">${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>`;
}

export function prefixLocalLinks(html: string, routePrefix: string): string {
  // Global assets, settings, capabilities and onboarding keep their root URLs. Project settings use the __PROJECT_SETTINGS__ token.
  // Only href itself is rewritten. Data attributes retain their own values.
  const prefixed = routePrefix
    ? html.replace(/(\s)href="\/(?!assets\/|locale(?:\?|")|projects\/|onboarding(?:[/?#"])|settings(?:[/?#"])|capabilities(?:[/?#"]))/g, `$1href="${routePrefix}/`)
    : html;
  const project = routePrefix ? encodeURIComponent(decodeLinkComponent(routePrefix.split("/")[2]!)) : "";
  return prefixed
    .replaceAll('href="__PROJECT_INDEX__"', 'href="/"')
    .replaceAll('href="__SYSTEM_CAPABILITIES__"', `href="/settings/kit${project ? `?project=${project}` : ""}"`)
    .replaceAll('href="__WORKBENCH_CSS__"', 'href="/assets/molis-work-workbench.css"')
    .replaceAll('href="__PROJECT_SETTINGS__"', `href="${routePrefix ? `${routePrefix}/settings` : "/settings/projects"}"`)
    .replaceAll('href="__PROJECT_RULES_SETTINGS__"', `href="/settings/authorizations?view=project-rules${project ? `&amp;project=${project}` : ""}"`)
    .replaceAll('href="__SYSTEM_SETTINGS__"', `href="/settings/appearance${project ? `?project=${project}` : ""}"`);
}

/** Fill the frame's existing root once. The template belongs to this page. Escape any data inserted into it. */
export function mountPluginStage(root: HTMLElement, input: { label: string; dataset: string; body: string }): void {
  root.dataset.workSurfaceLabel = input.label;
  root.setAttribute("data-" + input.dataset, "workbench");
  root.setAttribute("data-" + input.dataset + "-stage-shell", "");
  root.dataset.expanded = "false";
  root.innerHTML = input.body;
}
