import type { ComposerControl, ComposerDraftAdapter, ComposerFileFact, ComposerHandle, ComposerMention, ComposerMentionPick, ComposerOptions, ComposerOutcome } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { PLUGIN_ICON_NAMES, type MwComposerAiLabels, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BarReceiver, BridgedOutcome, ComposerCalls, ComposerDown, ComposerOp, ComposerSnapshot, ComposerUp } from "./composer-bridge.js";
import { parentComposerReadiness } from "./composer-readiness.js";
import type { FramePack, FrameScope } from "./types.js";

/* ─── The bar's receivers: one per framed page that gave an AI composer; the one in front takes the bar's input ─── */

const receivers = new Set<BarReceiver>();
let scheduled = 0, watching: MutationObserver | null = null;

/** Told once per frame, so a burst of changes (a tab switch hides one page and shows another) moves the bar once. */
function changed(): void {
  if (scheduled) return;
  scheduled = requestAnimationFrame(() => { scheduled = 0; globalThis.molisBarReceiverChanged?.(); });
}

/** The page shown in the focused pane, if it takes words now (it names who they go to); else none, and the bar is the Assistant's. */
function front(): BarReceiver | null {
  const pane = document.querySelector<HTMLElement>(".tab-workspace-panes > [data-tab-pane].is-focused:not([hidden])");
  let found: BarReceiver | null = null;
  for (const receiver of receivers) if (receiver.root.isConnected && (!pane || pane.contains(receiver.root)) && receiver.visible() && receiver.options.kind === "ai" && receiver.options.receiver?.()) found = receiver;
  return found;
}

/** Which pane is focused changes on the panes themselves: watched while any page takes words. */
function watch(): void {
  const panes = document.querySelector(".tab-workspace-panes");
  if (receivers.size && panes && !watching) {
    watching = new MutationObserver(changed);
    watching.observe(panes, { attributes: true, subtree: true, attributeFilter: ["class", "hidden"] });
    // A cover over the panes (settings, the market) hides every page without touching one: the workspace says so on itself, and
    // the bar is the Assistant's while it stands.
    const workspace = panes.closest(".tab-workspace");
    if (workspace) watching.observe(workspace, { attributes: true, attributeFilter: ["data-exclusive", "data-solo", "data-split-narrow"] });
  } else if (!receivers.size && watching) { watching.disconnect(); watching = null; }
}

globalThis.molisBarReceivers = { front };

/** The bar takes a page's AI composer only for a page shown under it: not a side view, or a pane of its own document. */
export const barTakes = (side: boolean): boolean => typeof globalThis.molisBarReceiverChanged === "function" && !side;

/* ─── One framed page's receiver ─── */

const ICONS = new Set<string>(PLUGIN_ICON_NAMES);
const plain = (value: unknown) => typeof value === "string" ? value : "";
const MODES = ["next-boundary", "interrupt", "after-run"] as const;

/*
 * What a page sends is rebuilt here from the parts the bar knows, never spread: a field of the wrong type drops the whole state
 * (S-composer-source-call item 5), so a page cannot slip markup or a shape the composer would throw on past the bar. An icon is
 * only a platform icon's name; any other is left out (it is only a glyph).
 */
const want = (ok: boolean): void => { if (!ok) throw new Error("Malformed composer state"); };
const text = (value: unknown): string => { want(typeof value === "string"); return value as string; };
const maybe = (value: unknown) => value === undefined ? undefined : text(value);
/** The line above the box as the page sent it: one of the two tones, its words and button label validated. */
function noticeOf(value: unknown): ComposerSnapshot["notice"] {
  if (value === null || value === undefined) return null;
  const raw = record(value), action = raw.action === null || raw.action === undefined ? null : record(raw.action);
  const also = action && raw.also !== null && raw.also !== undefined ? record(raw.also) : null;
  want(raw.tone === "readonly" || raw.tone === "info");
  return { text: text(raw.text), tone: raw.tone as "readonly" | "info", ...icon(raw.icon), action: action ? { label: text(action.label) } : null, ...(also ? { also: { label: text(also.label) } } : {}) };
}
const flag = (value: unknown) => { want(value === undefined || typeof value === "boolean"); return value === true; };
const icon = (value: unknown) => { want(value === undefined || typeof value === "string"); return typeof value === "string" && ICONS.has(value) ? { icon: value as PluginIconName } : {}; };
const list = (value: unknown): unknown[] => { want(Array.isArray(value)); return value as unknown[]; };
const record = (value: unknown): Record<string, unknown> => { want(Boolean(value) && typeof value === "object" && !Array.isArray(value)); return value as Record<string, unknown>; };
const optional = <T>(key: string, value: T | undefined) => value === undefined ? {} : { [key]: value };

function controlOf(raw: unknown): ComposerSnapshot["controls"][number] {
  const item = record(raw), base = { id: text(item.id), label: text(item.label), ...(flag(item.disabled) ? { disabled: true } : {}) };
  if (item.kind === "select") return { kind: "select", ...base, ...icon(item.icon), value: text(item.value), options: list(item.options).map(one => {
    const option = record(one);
    return { value: text(option.value), label: text(option.label), ...(flag(option.disabled) ? { disabled: true } : {}) };
  }) };
  if (item.kind === "toggle") { want(typeof item.on === "boolean"); return { kind: "toggle", ...base, on: item.on as boolean }; }
  want(item.kind === "button");
  return { kind: "button", ...base, ...optional("title", maybe(item.title)) };
}

function commandOf(raw: unknown): ComposerSnapshot["commands"][number] {
  const item = record(raw);
  want(item.add === undefined || item.add === false);
  return { slash: text(item.slash), label: text(item.label), ...optional("hint", maybe(item.hint)),
    ...(item.keywords === undefined ? {} : { keywords: list(item.keywords).map(word => text(word)) }), ...icon(item.icon), ...(item.add === false ? { add: false as const } : {}),
    ...optional("group", maybe(item.group)), ...optional("warning", maybe(item.warning)) };
}

/** The `/` menu's groups and closing line as the page sent them. */
function commandMenuOf(raw: unknown): ComposerSnapshot["commandMenu"] {
  if (raw === null || raw === undefined) return null;
  const menu = record(raw);
  return { groups: list(menu.groups).map(one => { const group = record(one); return { label: text(group.label), ...optional("empty", maybe(group.empty)) }; }), ...optional("note", maybe(menu.note)) };
}

/** The command chip as the page sent it. */
function chipOf(raw: unknown): ComposerSnapshot["chip"] {
  if (raw === null || raw === undefined) return null;
  const chip = record(raw), prompt = chip.prompt === undefined ? null : record(chip.prompt);
  return { name: text(chip.name), source: text(chip.source), remove: { label: text(record(chip.remove).label) },
    ...(prompt ? { prompt: { label: text(prompt.label), text: text(prompt.text) } } : {}) };
}

function deliveryOf(raw: unknown): ComposerSnapshot["delivery"] {
  if (raw === null) return null;
  const item = record(raw), out: Record<string, { available: true } | { available: false; reason: string }> = {};
  for (const mode of MODES) {
    const one = record(item[mode]);
    if (one.available === true) out[mode] = { available: true };
    else { want(one.available === false); out[mode] = { available: false, reason: text(one.reason) }; }
  }
  return out as ComposerSnapshot["delivery"];
}

function receiverOf(raw: unknown): ComposerSnapshot["receiver"] {
  if (raw === null) return null;
  const item = record(raw);
  return { label: text(item.label), ...icon(item.icon), ...optional("detail", maybe(item.detail)),
    ...(item.others === undefined ? {} : { others: list(item.others).map(one => {
      const other = record(one), id = text(other.id);
      want(id.length > 0);
      return { id, label: text(other.label), ...optional("detail", maybe(other.detail)) };
    }) }) };
}

/**
 * What the page says of itself is drawn by the bar's composer, which escapes every word; here it is validated and rebuilt, and the
 * page's object is always the frame's own plugin's (a page cannot name another owner's object for a source's `near`).
 */
function bounded(snapshot: ComposerSnapshot): ComposerSnapshot | null {
  try {
    const raw = record(snapshot), pause = raw.pause === null ? null : record(raw.pause), attachments = raw.attachments === null ? null : record(raw.attachments);
    const next = raw.newDraftOnSend === undefined ? undefined : record(raw.newDraftOnSend);
    const near = raw.near === null ? null : record(raw.near);
    const required = raw.required === null || typeof raw.required === "string" ? raw.required : record(raw.required);
    want(typeof raw.stop === "boolean" && typeof raw.mentions === "boolean" && typeof raw.sources === "boolean" && typeof raw.submitKeys === "boolean" && (typeof raw.draft === "boolean" || raw.draft === "owner"));
    return {
      entry: text(raw.entry), labels: words(record(raw.labels)), placeholder: text(raw.placeholder),
      receiver: receiverOf(raw.receiver), delivery: deliveryOf(raw.delivery),
      pause: pause ? { label: text(pause.label), title: text(pause.title), ...(flag(pause.busy) ? { busy: true } : {}) } : null,
      stop: raw.stop as boolean, mentions: raw.mentions as boolean, sources: raw.sources as boolean, submitKeys: raw.submitKeys as boolean, draft: raw.draft as ComposerSnapshot["draft"],
      controls: list(raw.controls).map(controlOf), commands: list(raw.commands).map(commandOf), commandMenu: commandMenuOf(raw.commandMenu), chip: chipOf(raw.chip),
      ...(next ? { newDraftOnSend: { restore: text(next.restore), returnToDraft: text(next.returnToDraft), checking: text(next.checking) } } : {}),
      attachments: attachments ? { ...(flag(attachments.release) ? { release: true } : {}), ...optional("accept", maybe(attachments.accept)), ...picturesOf(attachments.pictures) } : null,
      ...optional("voice", maybe(raw.voice)),
      near: near ? { kind: text(near.kind), id: text(near.id) } as ComposerSnapshot["near"] : null,
      required: required && typeof required !== "string" ? { text: text(required.text), label: text(required.label) } : required,
      notice: noticeOf(raw.notice),
      hold: raw.hold === null ? null : text(raw.hold),
      running: raw.running === true,
    };
  } catch { return null; }
}

/**
 * A page's `@` answer, kept only as the composer reads one: a title and a hint perhaps, each row taken by asking the page for it by its
 * place in this answer (`mention-take`).
 */
function mentionsOf(answer: unknown, take: (list: number, index: number, signal: AbortSignal) => Promise<ComposerMentionPick>): ComposerMention[] {
  let named: number, rows: unknown[];
  try { const raw = record(answer); named = raw.list as number; want(Number.isSafeInteger(named)); rows = list(raw.rows); } catch { return []; }
  return rows.flatMap((one, index) => {
    try { const item = record(one); return [{ title: text(item.title), ...optional("hint", maybe(item.hint)), take: (signal: AbortSignal) => take(named, index, signal) }]; } catch { return []; }
  });
}

/**
 * What a page's `take` gave, before the bar puts it on the strip: an exact reference (`assertMaterialRef`: a file's path inside its
 * folder, a revision of the right form), a title and the words for the text. Anything else is not taken, and the menu says so in the
 * bar's own words.
 */
function pickOf(value: unknown): ComposerMentionPick {
  try {
    const raw = record(value), title = text(raw.title), label = text(raw.label);
    want(title.trim() !== "" && label.trim() !== "");
    assertMaterialRef(raw.ref);
    return { ref: raw.ref, title, label, ...optional("hint", maybe(raw.hint)) };
  } catch { throw new Error(""); }
}

/** Files a page named to be replaced, as plain facts; anything else names none. */
const factsOf = (value: unknown): ComposerFileFact[] => Array.isArray(value) ? value.flatMap(one => {
  try { const raw = record(one); want(typeof raw.size === "number" && typeof raw.lastModified === "number"); return [{ name: text(raw.name), size: raw.size as number, type: text(raw.type), lastModified: raw.lastModified as number }]; } catch { return []; }
}) : [];

/** The words of a strip of pictures, when the page asked for one: all three, or none. */
function picturesOf(value: unknown): { pictures?: { label: string; open: string; close: string } } {
  if (value === undefined) return {};
  const raw = record(value);
  return { pictures: { label: text(raw.label), open: text(raw.open), close: text(raw.close) } };
}

/** A page's answer to a file it was given to read, as one of the two the composer knows; anything else did not go. */
const uploadOf = (raw: unknown): ComposerCalls["upload"][1] => {
  try {
    const item = record(raw);
    if (item.state === "attached") return { state: "attached", ref: text(item.ref), title: text(item.title), ...optional("meta", maybe(item.meta)), ...optional("excerpt", maybe(item.excerpt)) };
    if (item.state === "failed") return { state: "failed", reason: text(item.reason) };
  } catch { /* falls through: the page's answer is not one the composer reads */ }
  return { state: "failed", reason: "" };
};

/** Only words: a string each (a mode's three words too); anything else is left out, and the bar puts its own in its place. */
function words(labels: unknown): ComposerSnapshot["labels"] {
  const kept: Record<string, unknown> = {};
  if (!labels || typeof labels !== "object") return kept as ComposerSnapshot["labels"];
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value === "string") kept[key] = value;
    else if (key === "modes" && value && typeof value === "object") {
      const modes: Record<string, unknown> = {};
      for (const mode of ["next-boundary", "interrupt", "after-run"]) {
        const one = (value as Record<string, { name?: unknown; title?: unknown; description?: unknown }>)[mode];
        if (one && [one.name, one.title, one.description].every(part => typeof part === "string")) modes[mode] = { name: plain(one.name), title: plain(one.title), description: plain(one.description) };
      }
      kept.modes = modes;
    }
  }
  return kept as ComposerSnapshot["labels"];
}

/** What needs a new mount. A strip's words are not: they follow the language and are applied in place (`apply`), so the box and its caret stay. */
const shape = (snapshot: ComposerSnapshot) => JSON.stringify([snapshot.entry, snapshot.stop, snapshot.mentions,
  snapshot.newDraftOnSend, snapshot.attachments && { accept: snapshot.attachments.accept, release: snapshot.attachments.release, pictures: Boolean(snapshot.attachments.pictures) }, snapshot.sources, snapshot.voice, snapshot.submitKeys, snapshot.draft]);

/** Rebuild the child's submission result at the frame boundary; checking still belongs to the original mount's call. */
function outcomeOf(value: BridgedOutcome, check: (key: number) => Promise<ComposerCalls["check"][1]>): ComposerOutcome {
  return !value || typeof value !== "object" ? { state: "failed", message: "" }
    : value.state === "unknown"
    ? { state: "unknown", check: () => check(value.check).then(answer => answer === "sent" || answer === "not-sent" ? answer : "unknown") }
    : value.state === "failed" ? { state: "failed", message: plain(value.message), ...(value.feedback === "page" ? { feedback: "page" } : {}),
      ...(isActionRecovery(value.recovery) ? { recovery: value.recovery } : {}), ...(Array.isArray(value.unreadable) ? { unreadable: value.unreadable
      .filter(one => one && Number.isInteger(one.index) && typeof one.reason === "string").map(one => ({ index: one.index, reason: plain(one.reason) })) } : {}) }
    : value.state === "sent" ? { state: "sent", ...(value.receipt && typeof value.receipt === "object" ? { receipt: value.receipt as never } : {}) }
    : { state: "failed", message: "" };
}

/**
 * The parent's side of the one input (composer-bridge.ts): the page's state becomes a receiver whose options the bar's composer
 * reads as any page's, each function a call to the page answered through the port. Only the receiver in front is bound to the bar.
 */
export function pageComposer(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pack: FramePack, visible: () => boolean, itemTabId: () => string | null) {
  let id = 0, snapshot: ComposerSnapshot | null = null, receiver: BarReceiver | null = null, bound: ComposerHandle | null = null, field: HTMLTextAreaElement | null = null;
  let retitle: (() => void) | undefined, selected: (() => boolean) | undefined;
  let sequence = 0, shown = "", lit = "", text = "", generation = 0;
  const answers = new Map<number, { readonly mount: number; resolve(value: unknown): void; reject(error: Error): void }>();
  // How each mount's last message is taken out of its draft: it may be known to have arrived only after its send was answered.
  const receipts = new Map<number, { readonly call: number; acknowledge(): void }>();
  // Each mount's draft, for as long as the page keeps that mount: the bar's composer holds a draft's files and revisions by its adapter, so
  // a refresh of the same mount, or one that takes the bar back from a later mount, finds them. What it was asked is answered meanwhile too.
  const drafts = new Map<number, ComposerDraftAdapter>();
  // Checks asked by the page before the bar finishes binding that draft slot run as soon as its composer is ready.
  const pendingChecks = new Set<number>();
  const post = (message: ComposerDown) => port.postMessage(message);
  const triggerCheck = (mine: number, handle: ComposerHandle, box: HTMLTextAreaElement | null) => {
    void handle.ready().then(() => {
      if (bound === handle && id === mine && box) {
        box.closest(".mw-composer")?.parentElement?.dispatchEvent(new CustomEvent("molis-work:composer-check"));
      }
    }, () => undefined);
  };
  const readiness = parentComposerReadiness(post, () => ({ id, handle: bound, visible: Boolean(selected?.()), alive: scope.alive }));
  // The bar's text, as the page last heard it; sent again after anything that may have changed it without an input event.
  const down = () => { if (field && bound && field.value !== text) { text = field.value; post({ type: "composer-text", id, text }); } };
  const typed = (event: Event) => { if (event.target === field) down(); };
  // Each mount's calls go to that mount only: a bar composer let go after the page gave that mount up (another session) flushes its last
  // edit into nothing, never into the next mount's draft.
  const call = <Op extends ComposerOp>(mine: number, op: Op, arg: ComposerCalls[Op][0], signal?: AbortSignal, acknowledge?: () => void) => new Promise<ComposerCalls[Op][1]>((resolve, reject) => {
    const number = ++sequence;
    if (!drafts.has(mine)) { reject(new Error("View closed")); return; }
    if (signal?.aborted) { reject(signal.reason); return; }
    if (acknowledge) receipts.set(mine, { call: number, acknowledge });
    answers.set(number, { mount: mine, resolve: value => resolve(value as ComposerCalls[Op][1]), reject });
    signal?.addEventListener("abort", () => { if (answers.delete(number)) { post({ type: "composer-abort", id: mine, call: number }); reject(signal.reason); } }, { once: true });
    post({ type: "composer-call", id: mine, call: number, op, ...(arg === undefined ? {} : { arg }) });
  }).finally(() => setTimeout(down, 0));
  const act = (mine: number, kind: Extract<ComposerDown, { type: "composer-act" }>["act"], key: string, value?: string) => { if (mine === id) post({ type: "composer-act", id, act: kind, key, ...(value === undefined ? {} : { value }) }); };
  const options = (): ComposerOptions => {
    // A mount let go keeps drawing what it last showed (the bar may read it once more while it unmounts); its calls are refused.
    const mine = id;
    let last = snapshot!;
    const now = () => (mine === id && snapshot ? (last = snapshot) : last);
    const control = (item: ComposerSnapshot["controls"][number]): ComposerControl => item.kind === "select" ? { ...item, change: (value: string) => act(mine, "control", item.id, value) }
      : item.kind === "toggle" ? { ...item, change: (on: boolean) => act(mine, "control", item.id, on ? "on" : "off") } : { ...item, run: () => act(mine, "control", item.id) };
    const draft = drafts.get(mine) ?? {
      get serializesWrites() { return now().draft === "owner" ? true as const : undefined; },
      read: (signal: AbortSignal) => call(mine, "draft-read", undefined, signal).then(value => typeof value === "string" ? value : ""),
      write: (value: string) => call(mine, "draft-write", value), sent: () => call(mine, "draft-sent", undefined) };
    drafts.set(mine, draft);
    const at = now();
    return {
      // Sources run in the person's parent bar. Their choices cross only in submit, never in the page's material notifications.
      kind: "ai", entry: at.entry, labels: at.labels as MwComposerAiLabels, sources: at.sources, ...(at.voice ? { voice: at.voice } : {}),
      ...(at.submitKeys ? {} : { submitKeys: false as const }), ...(at.draft ? { draft: { adapter: draft } } : {}),
      receiver: () => { const named = now().receiver; return named ? { ...named, icon: named.icon as PluginIconName | undefined, choose: (key: string) => act(mine, "receiver", key) } : null; }, delivery: () => now().delivery ?? { "next-boundary": { available: true }, interrupt: { available: true }, "after-run": { available: true } },
      ...(at.stop ? { stop: (signal: AbortSignal) => call(mine, "stop", undefined, signal) } : {}),
      pause: () => { const pause = now().pause; return pause ? { ...pause, run: (signal: AbortSignal) => call(mine, "pause", undefined, signal) } : null; },
      get controls() { return now().controls.map(control); },
      get commands() { return now().commands.map(command => ({ ...command, icon: command.icon as PluginIconName | undefined, run: () => act(mine, "command", command.slash) })); },
      ...(at.mentions ? { mentions: (query: string, signal: AbortSignal) => call(mine, "mentions", query, signal)
        .then(answer => mentionsOf(answer, (list, index, aborted) => call(mine, "mention-take", { list, index }, aborted).then(pickOf))) } : {}),
      ...(at.newDraftOnSend ? { newDraftOnSend: at.newDraftOnSend } : {}),
      ...(at.attachments ? { attachments: { accept: at.attachments.accept, pictures: at.attachments.pictures,
        ...(at.attachments.release ? { release: (ref: string) => act(mine, "release", ref) } : {}), upload: (file: File, signal: AbortSignal) => call(mine, "upload", file, signal).then(uploadOf) } } : {}),
      onMaterials: () => { if (bound && mine === id) post({ type: "composer-materials", id, materials: bound.materials().filter(item => item.kind === "attachment"), files: bound.files().map(({ name, size, type, lastModified }) => ({ name, size, type, lastModified })) }); },
      near: () => { const near = now().near; return near ? { ...near, plugin_id: pack.plugin_id } : null; },
      get commandMenu() { return now().commandMenu ?? undefined; },
      chip: () => { const chip = now().chip; return chip ? { ...chip, remove: { label: chip.remove.label, run: () => act(mine, "chip", "") } } : null; },
      required: () => {
        const required = now().required;
        return required && typeof required !== "string" ? { ...required, run: () => act(mine, "required", "") } : required;
      },
      notice: () => { const line = now().notice; return line ? { text: line.text, tone: line.tone, ...(line.icon ? { icon: line.icon as PluginIconName } : {}), ...(line.action ? { action: { label: line.action.label, run: () => act(mine, "notice", "") } } : {}), ...(line.action && line.also ? { also: { label: line.also.label, run: () => act(mine, "notice", "also") } } : {}) } : null; },
      // Sent is sent: the bar going to another mount of the page for a while takes nothing back, and the answer still finds this draft.
      submit: (input, _signal, acknowledge) => call(mine, "submit", input, undefined, acknowledge).then(value => outcomeOf(value, key => call(mine, "check", key))),
    };
  };
  let named = false, col = "";
  // While the bar is this page's, the page hears where its input stands and how wide, so its conversation aligns with it (UIV-19).
  const sendColumn = () => {
    if (!bound || !field) return;
    const input = field.closest<HTMLElement>(".mw-composer");
    if (!input) return;
    const at = input.getBoundingClientRect(), box = frame.getBoundingClientRect(), top = (input.closest(".work-line-input") ?? input).getBoundingClientRect().top;
    const w = Math.round(at.width), l = Math.round(at.left - box.left), over = Math.max(0, Math.round(box.bottom - top)), key = `${w},${l},${over}`;
    if (w > 0 && box.width > 0 && key !== col) { col = key; post({ type: "composer-column", id, width: w, left: l, over }); }
  };
  const measure = new ResizeObserver(sendColumn);
  const apply = () => {
    // A page that starts or stops naming a receiver (a session opened or closed) takes the bar or gives it back.
    if (Boolean(snapshot?.receiver) !== named) { named = !named; changed(); }
    if (!snapshot || !receiver) return;
    receiver.options.labels = snapshot.labels as MwComposerAiLabels;
    const pictures = snapshot.attachments?.pictures;
    if (pictures && receiver.options.attachments?.pictures) receiver.options.attachments.pictures = { ...pictures };
    if (!bound) return;
    bound.setRunning(snapshot.running); bound.hold(snapshot.hold);
    if (field && field.placeholder !== snapshot.placeholder) field.placeholder = snapshot.placeholder;
    const drawn = JSON.stringify([snapshot.labels, snapshot.attachments?.pictures, snapshot.receiver, snapshot.delivery, snapshot.pause, snapshot.controls, snapshot.commands, snapshot.commandMenu]);
    // The lines read on every draw can change with nothing else (a picture refused, the chip's prompt as words are typed): drawn
    // again without the bar's start, so a menu that is open stays.
    const lines = JSON.stringify([snapshot.notice, snapshot.required, snapshot.chip]);
    if (drawn !== shown) { shown = drawn; lit = lines; retitle?.(); bound.refresh(); }
    else if (lines !== lit) { lit = lines; bound.refresh("lines"); }
  };
  const make = () => {
    const at = snapshot!, key = pack.plugin_id + ":" + id + ":" + ++generation;
    if (receiver) receivers.delete(receiver);
    receiver = {
      key, root, visible, itemTabId, placeholder: at.placeholder, options: options(),
      bind(handle: ComposerHandle | null, box?: HTMLTextAreaElement, updateWords?: () => void, owns?: () => boolean) {
        if (bound !== handle) readiness.discard();
        if (bound && box !== field) field?.removeEventListener("input", typed);
        bound = handle; field = handle ? box ?? null : null; retitle = updateWords; selected = owns; shown = ""; lit = ""; col = ""; measure.disconnect(); window.removeEventListener("resize", sendColumn);
        if (!handle) return;
        field?.addEventListener("input", typed);
        const input = field?.closest<HTMLElement>(".mw-composer");
        if (input) { measure.observe(input.closest(".work-line-input") ?? input); measure.observe(frame); window.addEventListener("resize", sendColumn, { passive: true }); sendColumn(); }
        text = ""; down(); apply();
        post({ type: "composer-materials", id, materials: handle.materials().filter(item => item.kind === "attachment"), files: handle.files().map(({ name, size, type, lastModified }) => ({ name, size, type, lastModified })) });
        if (pendingChecks.delete(id)) triggerCheck(id, handle, field);
      },
    };
    receivers.add(receiver); watch(); named = Boolean(at.receiver); changed();
  };
  const forget = (mount?: number) => {
    if (mount === undefined) receipts.clear(); else receipts.delete(mount);
    for (const [number, pending] of answers) if (mount === undefined || pending.mount === mount) { answers.delete(number); pending.reject(new Error("View closed")); }
  };
  const drop = () => {
    readiness.discard(); field?.removeEventListener("input", typed); measure.disconnect(); window.removeEventListener("resize", sendColumn);
    if (receiver) { receivers.delete(receiver); receiver = null; watch(); changed(); }
    bound = null; field = null; snapshot = null; retitle = selected = undefined;
  };
  scope.own(() => { drop(); forget(); drafts.clear(); pendingChecks.clear(); });
  // Shown or hidden (another tab, another pane), the bar may have to change hands.
  scope.whenVisible(() => { changed(); return changed; });
  return (message: ComposerUp) => {
    if (message.type === "composer-picker-open" || message.type === "composer-picker-close") return;
    if (!Number.isSafeInteger(message.id) || message.id <= 0) return;
    if (message.type === "composer-state") {
      const next = bounded(message.snapshot);
      if (!next) return;
      if (message.id !== id) { drop(); id = message.id; }
      const remount = !snapshot || shape(snapshot) !== shape(next);
      snapshot = next;
      if (remount) make(); else apply();
      return;
    }
    if (message.type === "composer-ready") {
      if (message.id !== id) post({ ...message, ready: false }); else readiness.request(message);
      return;
    }
    if (message.type === "composer-destroy") {
      if (!message.keep) { drafts.delete(message.id); pendingChecks.delete(message.id); forget(message.id); }
      if (message.id === id) { drop(); id = 0; }
      return;
    }
    if (message.type === "composer-check") {
      if (!drafts.has(message.id)) return;
      if (message.id === id && bound && field) triggerCheck(message.id, bound, field);
      else pendingChecks.add(message.id);
      return;
    }
    // A mount is answered for what it was asked, in front or not.
    if (message.type === "composer-acknowledge") {
      const receipt = receipts.get(message.id);
      if (receipt?.call === message.call) { receipts.delete(message.id); receipt.acknowledge(); }
      return;
    }
    if (message.type === "composer-answer") {
      const pending = answers.get(message.call);
      if (pending?.mount !== message.id) return;
      answers.delete(message.call);
      if (message.error !== undefined) pending.reject(new Error(plain(message.error))); else pending.resolve(message.value);
      return;
    }
    if (message.id !== id) return;
    // What the page does to the bar's box acts only while the bar is its own and the page is in sight.
    if (!bound || !field || !visible()) return;
    if (message.type === "composer-text" && typeof message.text === "string") {
      if (field.value === message.text) return;
      text = field.value = message.text; window.molisFit?.(field); field.dispatchEvent(new Event("input", { bubbles: true }));
    } else boxAct(message, bound, field);
  };
}

/** The page's insert, focus, files and send, on the bar's box while it is the page's own and in sight. */
function boxAct(message: ComposerUp, bound: ComposerHandle, field: HTMLTextAreaElement) {
  if (message.type === "composer-insert" && typeof message.text === "string") bound.insert(message.text);
  else if (message.type === "composer-focus") bound.focus();
  else if (message.type === "composer-attach" && Array.isArray(message.files) && message.files.every(file => file instanceof File)) bound.attach(message.files, factsOf(message.replacing));
  else if (message.type === "composer-send") {
    // A page may submit its own words/files, but cannot make the person disclose another owner's selected reference.
    if (bound.materials().some(item => item.kind === "material")) { bound.focus(); return; }
    field.closest(".mw-composer")?.querySelector<HTMLButtonElement>("[data-composer-send]")?.click();
  }
}
