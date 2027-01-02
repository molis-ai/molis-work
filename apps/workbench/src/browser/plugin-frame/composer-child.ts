import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerMaterial } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerChip, ComposerCommand, ComposerControl, ComposerDraftAdapter, ComposerFileFact, ComposerHandle, ComposerMention, ComposerNotice, ComposerOptions, ComposerOutcome } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { BridgedCommand, BridgedControl, ComposerCalls, ComposerDown, ComposerOp, ComposerSnapshot, ComposerSourcePickItem, ComposerUp } from "./composer-bridge.js";
import type { TakeInteractionCredential } from "./interaction-credential.js";
import { errorMessage } from "./port-rpc.js";
import type { FrameScope } from "./types.js";

const STYLE = "[data-composer-remote]{display:none!important}";

type ReadyRequest = Extract<ComposerUp, { type: "composer-ready" }>;
type ReadyAnswer = Extract<ComposerDown, { type: "composer-ready" }>;

/** A query belongs to one frame mount; selecting another receiver rejects it before a late reply can arrive. */
function childComposerReadiness(send: (message: ReadyRequest) => void, id: number, active: () => boolean) {
  let sequence = 0;
  let pending: { call: number; promise: Promise<void>; resolve(): void; reject(error: Error): void } | undefined;
  return {
    request() {
      if (!active()) return Promise.reject(new Error("Input is inactive"));
      if (!pending) {
        let resolve!: () => void, reject!: (error: Error) => void;
        const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
        pending = { call: ++sequence, promise, resolve, reject };
        send({ type: "composer-ready", id, call: pending.call });
      }
      return pending.promise;
    },
    answer(message: ReadyAnswer) {
      if (pending?.call !== message.call) return;
      const asked = pending; pending = undefined;
      if (message.ready && active()) asked.resolve(); else asked.reject(new Error("Input is not ready"));
    },
    discard() { pending?.reject(new Error("Input is inactive")); pending = undefined; },
  };
}

function control(item: ComposerControl): BridgedControl {
  if (item.kind === "select") return { kind: "select", id: item.id, label: item.label, value: item.value, options: item.options.map(({ value, label, disabled }) => ({ value, label, ...(disabled ? { disabled } : {}) })), ...(item.disabled ? { disabled: true } : {}) };
  if (item.kind === "toggle") return { kind: "toggle", id: item.id, label: item.label, ...(item.icon ? { icon: item.icon } : {}), on: item.on, ...(item.disabled ? { disabled: true } : {}) };
  return { kind: "button", id: item.id, label: item.label, ...(item.icon ? { icon: item.icon } : {}), ...(item.title ? { title: item.title } : {}), ...(item.disabled ? { disabled: true } : {}) };
}

function bridgedNotice(notice: ComposerNotice | null): ComposerSnapshot["notice"] {
  return notice ? { text: notice.text, tone: notice.tone, ...(notice.icon ? { icon: notice.icon } : {}), action: notice.action ? { label: notice.action.label } : null,
    ...(notice.action && notice.also ? { also: { label: notice.also.label } } : {}) } : null;
}

function bridgedChip(chip: ComposerChip | null): ComposerSnapshot["chip"] {
  return chip ? { name: chip.name, source: chip.source, remove: { label: chip.remove.label }, ...(chip.prompt ? { prompt: { label: chip.prompt.label, text: chip.prompt.text } } : {}) } : null;
}

function command(item: ComposerCommand): BridgedCommand {
  return { slash: item.slash, label: item.label, ...(item.hint ? { hint: item.hint } : {}), ...(item.keywords ? { keywords: [...item.keywords] } : {}),
    ...(item.icon ? { icon: item.icon } : {}), ...(item.add === false ? { add: false as const } : {}), ...(item.group ? { group: item.group } : {}), ...(item.warning ? { warning: item.warning } : {}) };
}

function childSnapshot(ai: Extract<ComposerOptions, { kind: "ai" }>, field: HTMLTextAreaElement | null, running: boolean, hold: string | null): ComposerSnapshot {
  const receiver = ai.receiver?.() ?? null, pause = ai.pause?.() ?? null;
  const required = ai.required?.() ?? null;
  return {
    entry: ai.entry, labels: { ...ai.labels }, placeholder: field?.placeholder ?? "",
    receiver: receiver ? { label: receiver.label, ...(receiver.icon ? { icon: receiver.icon } : {}), ...(receiver.detail ? { detail: receiver.detail } : {}),
      ...(receiver.others ? { others: receiver.others.map(one => ({ id: one.id, label: one.label, ...(one.detail ? { detail: one.detail } : {}) })) } : {}) } : null,
    delivery: ai.delivery?.() ?? null, pause: pause ? { label: pause.label, title: pause.title, ...(pause.busy ? { busy: true } : {}) } : null,
    stop: Boolean(ai.stop), controls: (ai.controls ?? []).map(control), commands: (ai.commands ?? []).map(command),
    commandMenu: ai.commandMenu ? { groups: (ai.commandMenu.groups ?? []).map(group => ({ label: group.label, ...(group.empty ? { empty: group.empty } : {}) })), ...(ai.commandMenu.note ? { note: ai.commandMenu.note } : {}) } : null,
    chip: bridgedChip(ai.chip?.() ?? null), suggestions: [...ai.suggestions?.() ?? []],
    ...(ai.newDraftOnSend ? { newDraftOnSend: { ...ai.newDraftOnSend } } : {}),
    mentions: Boolean(ai.mentions), attachments: ai.attachments ? { ...(ai.attachments.release ? { release: true } : {}), ...(ai.attachments.accept ? { accept: ai.attachments.accept } : {}), ...(ai.attachments.pictures ? { pictures: { ...ai.attachments.pictures } } : {}) } : null,
    sources: ai.sources ?? true, excerpts: Boolean(ai.excerpts), near: ai.near?.() ?? null,
    required: required && typeof required !== "string" ? { text: required.text, label: required.label } : required,
    notice: bridgedNotice(ai.notice?.() ?? null), submitKeys: ai.submitKeys !== false,
    draft: ai.draft && "adapter" in ai.draft && ai.draft.adapter.serializesWrites ? "owner" : Boolean(ai.draft), ...(ai.draft && "adapter" in ai.draft && ai.draft.adapter.held ? { held: true as const } : {}), running, hold,
  };
}

function standIn(root: HTMLElement, field: HTMLTextAreaElement | null, say: { text(text: string): void; focus(): void; send(): void; check(): void }) {
  let heard = field?.value ?? "", echo = false;
  const mirror = (text: string) => {
    if (!field || field.value === text) return;
    echo = true; heard = text;
    try { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); } finally { echo = false; }
  };
  const typed = () => { if (!echo && field && field.value !== heard) { heard = field.value; say.text(heard); } };
  field?.addEventListener("input", typed);
  const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (field && value?.get && value.set) Object.defineProperty(field, "value", { configurable: true, get() { return value.get!.call(this); }, set(text: string) { value.set!.call(this, text); typed(); } });
  if (field) field.focus = () => say.focus();
  const pressed = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-composer-send]")) return;
    event.preventDefault(); event.stopImmediatePropagation(); say.send();
  };
  const checked = () => say.check();
  root.addEventListener("click", pressed, true);
  root.addEventListener("molis-work:composer-check", checked);
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-composer-send]")];
  for (const button of buttons) button.click = () => say.send();
  const release = () => {
    field?.removeEventListener("input", typed); root.removeEventListener("click", pressed, true); root.removeEventListener("molis-work:composer-check", checked);
    if (field) { Reflect.deleteProperty(field, "value"); field.value = ""; Reflect.deleteProperty(field, "focus"); }
    for (const button of buttons) Reflect.deleteProperty(button, "click");
  };
  return { mirror, release };
}

function applyBarColumn(width: number, left?: number, over?: number): void {
  const style = document.documentElement.style;
  if (Number.isFinite(width) && width > 0) style.setProperty("--mw-bar-column", Math.round(width) + "px");
  if (Number.isFinite(left)) style.setProperty("--mw-bar-left", Math.round(left!) + "px");
  if (Number.isFinite(over)) style.setProperty("--mw-bar-over", Math.round(over!) + "px");
}

interface PickerOpenRequest {
  readonly mode: "sources" | "mention";
  readonly layer: "ai" | "plain";
  readonly query?: string;
  readonly near?: { readonly kind: string; readonly id: string } | null;
  readonly anchor?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
  readonly labels?: { readonly searching?: string; readonly nothing?: string; readonly unavailable?: string; readonly title?: string };
}

/** Opens the trusted parent-hosted `+` source / `@` mention picker overlay for local framed composers. */
export function childComposerSourcePicker(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): void {
  let sequence = 0;
  const pending = new Map<number, { resolve(value: ComposerSourcePickItem | null): void; cleanup(): void }>();
  const listen = (event: MessageEvent<ComposerDown>) => {
    const message = event.data;
    if (!message || message.type !== "composer-picker-done") return;
    const entry = pending.get(message.call);
    if (!entry) return;
    pending.delete(message.call);
    entry.cleanup();
    entry.resolve(message.picked ?? null);
  };
  port.addEventListener("message", listen);
  const open = (request: PickerOpenRequest, signal?: AbortSignal): Promise<ComposerSourcePickItem | null> =>
    new Promise<ComposerSourcePickItem | null>(resolve => {
      if (!scope.alive || signal?.aborted) { resolve(null); return; }
      const call = ++sequence;
      const onAbort = () => {
        if (!pending.delete(call)) return;
        if (scope.alive) port.postMessage({ type: "composer-picker-close", call } satisfies ComposerUp);
        resolve(null);
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      pending.set(call, { resolve, cleanup });
      signal?.addEventListener("abort", onAbort, { once: true });
      const credential = takeCredential?.();
      try {
        port.postMessage({
          type: "composer-picker-open", call, mode: request.mode, layer: request.layer,
          ...(request.query !== undefined ? { query: request.query } : {}),
          ...(request.near !== undefined ? { near: request.near } : {}),
          ...(request.anchor !== undefined ? { anchor: request.anchor } : {}),
          ...(request.labels !== undefined ? { labels: request.labels } : {}),
          ...(credential !== undefined ? { credential } : {}),
        } satisfies ComposerUp);
      } catch {
        pending.delete(call); cleanup(); resolve(null);
      }
    });
  const target = globalThis as { molisComposerSourcePicker?: typeof open };
  target.molisComposerSourcePicker = open;
  scope.own(() => {
    port.removeEventListener("message", listen);
    for (const [call, entry] of [...pending.entries()]) {
      entry.cleanup();
      if (scope.alive) port.postMessage({ type: "composer-picker-close", call } satisfies ComposerUp);
      entry.resolve(null);
    }
    pending.clear();
    if (target.molisComposerSourcePicker === open) delete target.molisComposerSourcePicker;
  });
}

const MAX_PARKED_CLEAN = 24;
/** What goes on after the page turned to another draft: a passage let go for the last one is kept for that one (`excerpt`). */
const PARKED_OPS: ReadonlySet<ComposerOp> = new Set(["submit", "check", "draft-write", "draft-sent", "held-keep", "held-drop", "excerpt"]);

interface Slot {
  readonly id: number;
  readonly adapter: ComposerDraftAdapter | null;
  readonly calls: Map<number, { readonly op: ComposerOp; readonly controller: AbortController }>;
  readonly checks: Map<number, () => Promise<"sent" | "not-sent" | "unknown">>;
  active: boolean;
  activation: number;
  ai: Extract<ComposerOptions, { kind: "ai" }>;
  root: HTMLElement | null;
  field: HTMLTextAreaElement | null;
  stand: ReturnType<typeof standIn> | null;
  readiness: ReturnType<typeof childComposerReadiness> | null;
  running: boolean;
  hold: string | null;
  materials: readonly ComposerMaterial[];
  files: readonly ComposerFileFact[];
  hasFiles: boolean;
  failedAway: boolean;
  last: string;
  queued: boolean;
  found: { list: number; rows: readonly ComposerMention[] };
}

interface ComposerState {
  sequence: number;
  live: number;
  refuseReady?: () => void;
  readonly send: (message: ComposerUp) => void;
  readonly mounted: WeakMap<HTMLElement, (reason: "replace" | "destroy") => void>;
  readonly slots: Map<number, Slot>;
  readonly byAdapter: WeakMap<ComposerDraftAdapter, Slot>;
  readonly parked: Slot[];
  readonly standing: Array<{ readonly id: number; readonly activation: number; again(): void }>;
}

const isBusySlot = (slot: Slot) => slot.active || slot.calls.size > 0 || slot.checks.size > 0 || slot.hasFiles || slot.failedAway;

function retireSlot(state: ComposerState, slot: Slot): void {
  slot.active = false; slot.activation = 0;
  slot.readiness?.discard(); slot.readiness = null;
  slot.stand?.release(); slot.stand = null;
  if (slot.root) { delete slot.root.dataset.composerRemote; slot.root = null; }
  slot.field = null;
  for (const entry of slot.calls.values()) entry.controller.abort();
  slot.calls.clear(); slot.checks.clear();
  const sIdx = state.standing.findIndex(one => one.id === slot.id);
  if (sIdx >= 0) state.standing.splice(sIdx, 1);
  const pIdx = state.parked.indexOf(slot);
  if (pIdx >= 0) state.parked.splice(pIdx, 1);
  state.slots.delete(slot.id);
  if (slot.adapter && state.byAdapter.get(slot.adapter) === slot) state.byAdapter.delete(slot.adapter);
  state.send({ type: "composer-destroy", id: slot.id });
}

function pruneParkedSlots(state: ComposerState): void {
  for (let i = 0; i < state.parked.length && state.parked.length > MAX_PARKED_CLEAN;) {
    const victim = state.parked[i]!;
    if (isBusySlot(victim)) { i++; continue; }
    state.parked.splice(i, 1);
    retireSlot(state, victim);
  }
}

function scheduleSnapshot(state: ComposerState, slot: Slot): void {
  if (slot.queued || !slot.active) return;
  slot.queued = true;
  queueMicrotask(() => {
    slot.queued = false;
    if (!slot.active || state.live !== slot.id) return;
    let now: ComposerSnapshot, text: string;
    try { now = childSnapshot(slot.ai, slot.field, slot.running, slot.hold); text = JSON.stringify(now); }
    catch {
      const wasLive = state.live === slot.id;
      retireSlot(state, slot);
      if (wasLive) state.standing.at(-1)?.again();
      return;
    }
    if (text !== slot.last) { slot.last = text; state.send({ type: "composer-state", id: slot.id, snapshot: now }); }
  });
}

async function runSlotOp<Op extends keyof ComposerCalls>(
  state: ComposerState,
  slot: Slot,
  op: Op,
  arg: ComposerCalls[Op][0],
  signal: AbortSignal,
  acknowledge: () => void,
): Promise<ComposerCalls[Op][1]> {
  const ai = slot.ai, adapter = slot.adapter;
  switch (op) {
    case "draft-read": {
      const text = adapter ? await adapter.read(signal) : "";
      if (slot.active && state.live === slot.id && text && !slot.field?.value.trim()) slot.stand?.mirror(text);
      return text as ComposerCalls[Op][1];
    }
    case "draft-write": await adapter?.write(arg as string); return undefined as ComposerCalls[Op][1];
    case "draft-sent":
      if (slot.active && state.live === slot.id) slot.stand?.mirror("");
      await (adapter?.sent ? adapter.sent() : adapter?.write(""));
      return undefined as ComposerCalls[Op][1];
    case "held-read": return await adapter!.held!.read() as ComposerCalls[Op][1];
    case "held-keep": await adapter!.held!.keep(arg as ComposerCalls["held-keep"][0]); return undefined as ComposerCalls[Op][1];
    case "held-drop": await adapter!.held!.drop(arg as string); return undefined as ComposerCalls[Op][1];
    case "stop": await ai.stop?.(signal); return undefined as ComposerCalls[Op][1];
    case "pause": await ai.pause?.()?.run(signal); return undefined as ComposerCalls[Op][1];
    case "mentions": {
      const rows = ai.mentions ? [...await ai.mentions(arg as string, signal)] : [];
      slot.found = { list: ++state.sequence, rows };
      return { list: slot.found.list, rows: rows.map(row => ({ title: row.title, ...(row.hint ? { hint: row.hint } : {}) })) } as ComposerCalls[Op][1];
    }
    case "mention-take": {
      const { list, index } = arg as ComposerCalls["mention-take"][0];
      const row = list === slot.found.list ? slot.found.rows[index] : undefined;
      if (!row) throw new Error("");
      const pick = await row.take(signal);
      return { ref: pick.ref, title: pick.title, label: pick.label, ...(pick.hint ? { hint: pick.hint } : {}) } as ComposerCalls[Op][1];
    }
    case "upload": {
      if (!ai.attachments) throw new Error("No attachments here");
      return await ai.attachments.upload(arg as File, signal) as ComposerCalls[Op][1];
    }
    case "excerpt": {
      if (!ai.excerpts) throw new Error("No passages here");
      const { ref, title, hint } = await ai.excerpts.keep(arg as ComposerCalls["excerpt"][0], signal);
      return { ref, title, ...(hint ? { hint } : {}) } as ComposerCalls[Op][1];
    }
    case "check": {
      const asked = slot.checks.get(arg as number);
      if (!asked) return "unknown" as ComposerCalls[Op][1];
      const answer = await asked();
      if (answer !== "unknown") {
        slot.checks.delete(arg as number);
        if (answer === "not-sent" && !slot.active) slot.failedAway = true;
      }
      return answer as ComposerCalls[Op][1];
    }
    case "submit": {
      const missing = ai.required?.();
      if (missing) return { state: "failed", ...(typeof missing === "string" ? { message: missing } : { message: missing.text, feedback: "page" }) } as ComposerCalls[Op][1];
      let outcome: ComposerOutcome;
      try { outcome = await ai.submit(arg as ComposerCalls["submit"][0], signal, acknowledge); }
      catch (error) {
        if (!slot.active) slot.failedAway = true;
        const { recovery, callId } = (error ?? {}) as { recovery?: unknown; callId?: unknown };
        return { state: "failed", message: errorMessage(error), ...(isActionRecovery(recovery) ? { recovery } : {}), ...(typeof callId === "string" ? { call_id: callId } : {}) } as ComposerCalls[Op][1];
      }
      if (outcome.state === "sent") slot.failedAway = false;
      else if (outcome.state === "failed" && !slot.active) slot.failedAway = true;
      if (outcome.state !== "unknown") return { ...outcome, ...(outcome.state === "failed" && outcome.unreadable ? { unreadable: [...outcome.unreadable] } : {}) } as ComposerCalls[Op][1];
      const token = ++state.sequence; slot.checks.set(token, outcome.check);
      return { state: "unknown", check: token } as ComposerCalls[Op][1];
    }
  }
  throw new Error("Unknown composer call");
}

function dispatchComposerAct(slot: Slot, message: Extract<ComposerDown, { type: "composer-act" }>): void {
  const ai = slot.ai;
  if (message.act === "command") ai.commands?.find(item => item.slash === message.key)?.run();
  else if (message.act === "required") { const missing = ai.required?.(); if (missing && typeof missing !== "string") missing.run(); }
  else if (message.act === "notice") { const line = ai.notice?.(); (message.key === "also" ? line?.also : line?.action)?.run(); }
  else if (message.act === "release") ai.attachments?.release?.(message.key);
  else if (message.act === "chip") ai.chip?.()?.remove.run();
  else if (message.act === "receiver") {
    const named = ai.receiver?.();
    if (named?.others?.some(one => one.id === message.key)) named.choose?.(message.key);
  } else {
    const item = ai.controls?.find(one => one.id === message.key);
    if (item?.kind === "select" && item.options.some(option => option.value === message.value && !option.disabled)) item.change?.(message.value!);
    else if (item?.kind === "toggle") item.change?.(message.value === "on");
    else if (item?.kind === "button") item.run();
  }
}

function mountRemoteSlot(state: ComposerState, root: HTMLElement, options: Extract<ComposerOptions, { kind: "ai" }>): ComposerHandle {
  state.mounted.get(root)?.("replace");
  state.refuseReady?.();
  const adapter = options.draft && "adapter" in options.draft ? options.draft.adapter : null;
  const field = root.querySelector<HTMLTextAreaElement>(".mw-composer__input");
  let slot = adapter ? state.byAdapter.get(adapter) : undefined;
  if (slot?.active && slot.root) state.mounted.get(slot.root)?.("replace");
  if (slot) {
    const idx = state.parked.indexOf(slot);
    if (idx >= 0) state.parked.splice(idx, 1);
    Object.assign(slot, { ai: options, root, field, running: false, hold: null, failedAway: false, last: "", queued: false, found: { list: 0, rows: [] }, active: true });
  } else {
    const id = ++state.sequence;
    slot = {
      id, adapter, calls: new Map(), checks: new Map(), active: true, activation: 0, ai: options, root, field,
      stand: null, readiness: null, running: false, hold: null, materials: [], files: [], hasFiles: false, failedAway: false,
      last: "", queued: false, found: { list: 0, rows: [] },
    };
    state.slots.set(id, slot);
    if (adapter) state.byAdapter.set(adapter, slot);
  }
  const current = slot, id = current.id, activation = current.activation = ++state.sequence;
  state.live = id;
  const readiness = current.readiness = childComposerReadiness(state.send, id, () => current.active && current.activation === activation && state.live === id);
  state.refuseReady = readiness.discard;
  root.dataset.composerRemote = "";
  current.stand = standIn(root, field, {
    text: text => { if (current.active && current.activation === activation && state.live === id) state.send({ type: "composer-text", id, text }); },
    focus: () => { if (current.active && current.activation === activation) state.send({ type: "composer-focus", id }); },
    send: () => { if (current.active && current.activation === activation) state.send({ type: "composer-send", id }); },
    check: () => { if (current.active && current.activation === activation) state.send({ type: "composer-check", id }); },
  });
  const unmount = (reason: "replace" | "destroy") => {
    if (!current.active || current.activation !== activation) return;
    const wasLive = state.live === id;
    current.active = false; current.activation = 0;
    current.readiness?.discard(); current.readiness = null;
    current.stand?.release(); current.stand = null;
    if (state.mounted.get(root) === unmount) state.mounted.delete(root);
    delete root.dataset.composerRemote; current.root = null; current.field = null;
    const sIdx = state.standing.findIndex(one => one.id === id);
    if (sIdx >= 0) state.standing.splice(sIdx, 1);
    if (current.adapter) {
      for (const [callId, entry] of [...current.calls.entries()]) {
        if (!PARKED_OPS.has(entry.op)) { entry.controller.abort(); current.calls.delete(callId); }
      }
      const pIdx = state.parked.indexOf(current);
      if (pIdx >= 0) state.parked.splice(pIdx, 1);
      state.parked.push(current);
      state.send({ type: "composer-destroy", id, keep: true });
      pruneParkedSlots(state);
    } else retireSlot(state, current);
    if (reason === "destroy" && wasLive) state.standing.at(-1)?.again();
  };
  const destroy = () => unmount("destroy");
  state.mounted.set(root, unmount);
  state.standing.push({ id, activation, again() {
    if (!current.active || current.activation !== activation) return;
    state.live = id; state.refuseReady = readiness.discard; current.last = ""; scheduleSnapshot(state, current);
  } });
  scheduleSnapshot(state, current);
  const active = () => current.active && current.activation === activation;
  return {
    ready: readiness.request,
    setRunning: value => { if (!active()) return; current.running = value; scheduleSnapshot(state, current); },
    hold: reason => { if (!active()) return; current.hold = reason; scheduleSnapshot(state, current); },
    refresh: () => { if (active()) scheduleSnapshot(state, current); },
    focus: () => { if (active()) state.send({ type: "composer-focus", id }); },
    insert: text => { if (active()) state.send({ type: "composer-insert", id, text }); },
    attach: (given, replacing = []) => { if (active()) state.send({ type: "composer-attach", id, files: [...given], ...(replacing.length ? { replacing: replacing.map(({ name, size, type, lastModified }) => ({ name, size, type, lastModified })) } : {}) }); },
    materials: () => active() ? current.materials : [],
    files: () => active() ? current.files : [],
    destroy,
  };
}

/** The page's side of the one input (composer-bridge.ts). */
export function childComposer(port: MessagePort, scope: FrameScope, bar: boolean, takeCredential?: TakeInteractionCredential): void {
  childComposerSourcePicker(port, scope, takeCredential);
  const local = window.molisComposer;
  if (!local) return;
  // Only the workbench hands a box what comes from elsewhere: a page's own handle has no `put`.
  const own = (root: HTMLElement, options: ComposerOptions): ComposerHandle => { const { put: _put, ...handle } = local(root, options); return handle; };
  if (!bar) { window.molisComposer = own; return; }
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  const state: ComposerState = {
    sequence: 0, live: 0,
    send: message => { if (scope.alive) port.postMessage(message); },
    mounted: new WeakMap(), slots: new Map(), byAdapter: new WeakMap(), parked: [], standing: [],
  };
  const listen = (event: MessageEvent<ComposerDown>) => {
    const message = event.data;
    if (!message || message.type === "composer-picker-done") return;
    const slot = state.slots.get(message.id);
    if (!slot) return;
    if (message.type === "composer-ready") { if (slot.active) slot.readiness?.answer(message); return; }
    if (message.type === "composer-text") { if (slot.active && state.live === slot.id) slot.stand?.mirror(message.text); return; }
    if (message.type === "composer-materials") {
      const had = slot.materials.length > 0 || slot.files.length > 0;
      slot.materials = message.materials; slot.files = message.files ?? [];
      slot.hasFiles = slot.materials.length > 0 || slot.files.length > 0;
      if (slot.active && (had || slot.hasFiles)) { slot.ai.onMaterials?.(); scheduleSnapshot(state, slot); }
      return;
    }
    if (message.type === "composer-column") { applyBarColumn(message.width, message.left, message.over); return; }
    if (message.type === "composer-abort") { slot.calls.get(message.call)?.controller.abort(); slot.calls.delete(message.call); return; }
    if (message.type === "composer-act") { if (!slot.active) return; dispatchComposerAct(slot, message); scheduleSnapshot(state, slot); return; }
    if (message.type !== "composer-call") return;
    if (!slot.active && !PARKED_OPS.has(message.op)) { state.send({ type: "composer-answer", id: slot.id, call: message.call, error: "View closed" }); return; }
    const controller = new AbortController();
    slot.calls.set(message.call, { op: message.op, controller });
    void runSlotOp(state, slot, message.op, message.arg as never, controller.signal, () => {
      if (state.slots.has(slot.id)) state.send({ type: "composer-acknowledge", id: slot.id, call: message.call });
    }).then(
      value => state.send({ type: "composer-answer", id: slot.id, call: message.call, value }),
      error => state.send({ type: "composer-answer", id: slot.id, call: message.call, error: errorMessage(error) }),
    ).finally(() => {
      slot.calls.delete(message.call);
      if (slot.active) scheduleSnapshot(state, slot); else pruneParkedSlots(state);
    });
  };
  port.addEventListener("message", listen);
  scope.own(() => {
    port.removeEventListener("message", listen);
    for (const slot of [...state.slots.values()]) retireSlot(state, slot);
    state.parked.length = 0; state.standing.length = 0;
  });
  window.molisComposer = (root, options) => {
    if (options.placement === "local") {
      state.mounted.get(root)?.("destroy"); delete root.dataset.composerRemote;
      const handle = own(root, options), destroy = scope.own(handle.destroy);
      state.mounted.set(root, () => destroy());
      return { ...handle, destroy };
    }
    if (options.kind !== "ai" || options.draft && "conversation" in options.draft) return own(root, options);
    return mountRemoteSlot(state, root, options);
  };
}
