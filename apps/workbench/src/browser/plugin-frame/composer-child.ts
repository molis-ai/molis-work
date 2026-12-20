import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerMaterial } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerChip, ComposerCommand, ComposerControl, ComposerDraftAdapter, ComposerFileFact, ComposerHandle, ComposerMention, ComposerNotice, ComposerOptions, ComposerOutcome } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { BridgedCommand, BridgedControl, ComposerCalls, ComposerDown, ComposerOp, ComposerSnapshot, ComposerSourcePickItem, ComposerUp } from "./composer-bridge.js";
import { childComposerReadiness } from "./composer-readiness.js";
import type { TakeInteractionCredential } from "./interaction-credential.js";
import type { FrameScope } from "./types.js";

const STYLE = "[data-composer-remote]{display:none!important}";

function control(item: ComposerControl): BridgedControl {
  if (item.kind === "select") return { kind: "select", id: item.id, label: item.label, ...(item.icon ? { icon: item.icon } : {}), value: item.value, options: item.options.map(({ value, label, disabled }) => ({ value, label, ...(disabled ? { disabled } : {}) })), ...(item.disabled ? { disabled: true } : {}) };
  if (item.kind === "toggle") return { kind: "toggle", id: item.id, label: item.label, on: item.on, ...(item.disabled ? { disabled: true } : {}) };
  return { kind: "button", id: item.id, label: item.label, ...(item.title ? { title: item.title } : {}), ...(item.disabled ? { disabled: true } : {}) };
}

/** The line above the box as it crosses: words and tone, its button's label only (its press comes back as `composer-act` `notice`). */
function bridgedNotice(notice: ComposerNotice | null): ComposerSnapshot["notice"] {
  return notice ? { text: notice.text, tone: notice.tone, ...(notice.icon ? { icon: notice.icon } : {}), action: notice.action ? { label: notice.action.label } : null,
    ...(notice.action && notice.also ? { also: { label: notice.also.label } } : {}) } : null;
}
/** The command chip as it crosses: words only; its × comes back as `composer-act` `chip`. */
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
    chip: bridgedChip(ai.chip?.() ?? null),
    ...(ai.newDraftOnSend ? { newDraftOnSend: { ...ai.newDraftOnSend } } : {}),
    mentions: Boolean(ai.mentions), attachments: ai.attachments ? { ...(ai.attachments.release ? { release: true } : {}), ...(ai.attachments.accept ? { accept: ai.attachments.accept } : {}), ...(ai.attachments.pictures ? { pictures: { ...ai.attachments.pictures } } : {}) } : null,
    sources: ai.sources ?? true, near: ai.near?.() ?? null, ...(ai.voice ? { voice: ai.voice } : {}),
    required: required && typeof required !== "string" ? { text: required.text, label: required.label } : required,
    notice: bridgedNotice(ai.notice?.() ?? null), submitKeys: ai.submitKeys !== false,
    draft: ai.draft && "adapter" in ai.draft && ai.draft.adapter.serializesWrites ? "owner" : Boolean(ai.draft), running, hold,
  };
}

/**
 * The page's own box and send, hidden, stand for the bar's. What the page writes into its box (typed, or set from script: a draft
 * another device saved, a receipt clearing it, which fires no input event) goes to the bar, and the bar's text comes back into it
 * (`mirror`). Putting the cursor in it (it cannot take focus, hidden) puts it in the bar's; pressing its send, by a click or by
 * `.click()` from script on the hidden, often disabled button (which fires no click), asks the bar to send. `release` puts the
 * page's own behaviour back and empties the box, as the composer itself does when it goes: the next mount's draft is its own.
 */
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

/** The bar's input width, left edge and how far it covers the page's foot: a page lines its conversation up with it through these variables (§10.4, UIV-19). */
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

/**
 * Opens the trusted parent-hosted `+` source / `@` mention picker overlay for local framed composers (`SLIM-17` / `A-12`,
 * `S-composer-source-call` item 5). All source listing, picking, and search menus stay strictly in the parent document;
 * the child frame receives only `null` or the single `MaterialRef` explicitly selected by the human.
 */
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
    new Promise<ComposerSourcePickItem | null>((resolve) => {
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
          type: "composer-picker-open",
          call,
          mode: request.mode,
          layer: request.layer,
          ...(request.query !== undefined ? { query: request.query } : {}),
          ...(request.near !== undefined ? { near: request.near } : {}),
          ...(request.anchor !== undefined ? { anchor: request.anchor } : {}),
          ...(request.labels !== undefined ? { labels: request.labels } : {}),
          ...(credential !== undefined ? { credential } : {}),
        } satisfies ComposerUp);
      } catch {
        pending.delete(call);
        cleanup();
        resolve(null);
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

/**
 * The page's side of the one input (composer-bridge.ts): `window.molisComposer` for an AI composer becomes a receiver of the bar
 * when the frame is in a workbench pane with one. The page keeps its handle and its options; the root it gave stays hidden, its
 * text box a copy of the bar's. Every other composer (a comment's, one in a side view) is drawn in the page as before, and opens
 * the parent-hosted picker overlay (`childComposerSourcePicker`) for `+` sources and `@` search.
 */
const MAX_PARKED_CLEAN = 24;
const PARKED_OPS: ReadonlySet<ComposerOp> = new Set(["submit", "check", "draft-write", "draft-sent"]);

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

export function childComposer(port: MessagePort, scope: FrameScope, bar: boolean, takeCredential?: TakeInteractionCredential): void {
  childComposerSourcePicker(port, scope, takeCredential);
  const local = window.molisComposer;
  if (!bar || !local) return;
  let sequence = 0, live = 0;
  let refuseReady: (() => void) | undefined;
  const send = (message: ComposerUp) => { if (scope.alive) port.postMessage(message); };
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  // Mounting the same root again lets the last one go first, as the composer itself does; draft-backed mounts park their slot by
  // adapter identity so returning to that session reconnects to its retained attachments, in-flight send, and unknown-outcome check.
  const mounted = new WeakMap<HTMLElement, (reason: "replace" | "destroy") => void>();
  const slots = new Map<number, Slot>();
  const byAdapter = new WeakMap<ComposerDraftAdapter, Slot>();
  const parked: Slot[] = [];
  // Every AI receiver still mounted, in the order they came: when the one with the bar goes, the bar is the last of these again.
  const standing: Array<{ readonly id: number; readonly activation: number; again(): void }> = [];

  const busySlot = (slot: Slot) => slot.active || slot.calls.size > 0 || slot.checks.size > 0 || slot.hasFiles || slot.failedAway;
  const retire = (slot: Slot) => {
    slot.active = false;
    slot.activation = 0;
    slot.readiness?.discard(); slot.readiness = null;
    slot.stand?.release(); slot.stand = null;
    if (slot.root) { delete slot.root.dataset.composerRemote; slot.root = null; }
    slot.field = null;
    for (const entry of slot.calls.values()) entry.controller.abort();
    slot.calls.clear(); slot.checks.clear();
    const standingIdx = standing.findIndex(one => one.id === slot.id);
    if (standingIdx >= 0) standing.splice(standingIdx, 1);
    const parkedIdx = parked.indexOf(slot);
    if (parkedIdx >= 0) parked.splice(parkedIdx, 1);
    slots.delete(slot.id);
    if (slot.adapter && byAdapter.get(slot.adapter) === slot) byAdapter.delete(slot.adapter);
    send({ type: "composer-destroy", id: slot.id });
  };
  const pruneParked = () => {
    for (let i = 0; i < parked.length && parked.length > MAX_PARKED_CLEAN;) {
      const victim = parked[i]!;
      if (busySlot(victim)) { i++; continue; }
      parked.splice(i, 1);
      retire(victim);
    }
  };
  const changed = (slot: Slot) => {
    if (slot.queued || !slot.active) return;
    slot.queued = true;
    queueMicrotask(() => {
      slot.queued = false;
      if (!slot.active || live !== slot.id) return;
      let now: ComposerSnapshot, text: string;
      try { now = childSnapshot(slot.ai, slot.field, slot.running, slot.hold); text = JSON.stringify(now); }
      catch {
        // A page handed a control, command or word of the wrong shape: the whole mount is let go, as the parent drops a
        // malformed state (S-composer-source-call item 5). The page's own script must not turn this into an uncaught error.
        const wasLive = live === slot.id;
        retire(slot);
        if (wasLive) standing.at(-1)?.again();
        return;
      }
      if (text !== slot.last) { slot.last = text; send({ type: "composer-state", id: slot.id, snapshot: now }); }
    });
  };
  const run = async <Op extends keyof ComposerCalls>(slot: Slot, op: Op, arg: ComposerCalls[Op][0], signal: AbortSignal, acknowledge: () => void): Promise<ComposerCalls[Op][1]> => {
    const ai = slot.ai, adapter = slot.adapter;
    switch (op) {
      case "draft-read": {
        const text = adapter ? await adapter.read(signal) : "";
        // The composer puts a draft back only into an empty box; the copy follows it only while this slot owns the root.
        if (slot.active && live === slot.id && text && !slot.field?.value.trim()) slot.stand?.mirror(text);
        return text as ComposerCalls[Op][1];
      }
      case "draft-write": await adapter?.write(arg as string); return undefined as ComposerCalls[Op][1];
      case "draft-sent":
        if (slot.active && live === slot.id) slot.stand?.mirror("");
        await (adapter?.sent ? adapter.sent() : adapter?.write(""));
        return undefined as ComposerCalls[Op][1];
      case "stop": await ai.stop?.(signal); return undefined as ComposerCalls[Op][1];
      case "pause": await ai.pause?.()?.run(signal); return undefined as ComposerCalls[Op][1];
      case "mentions": {
        const rows = ai.mentions ? [...await ai.mentions(arg as string, signal)] : [];
        slot.found = { list: ++sequence, rows };
        return { list: slot.found.list, rows: rows.map(row => ({ title: row.title, ...(row.hint ? { hint: row.hint } : {}) })) } as ComposerCalls[Op][1];
      }
      case "mention-take": {
        const { list, index } = arg as ComposerCalls["mention-take"][0];
        // Only a row of the answer the bar shows now: an earlier answer's row is gone with it.
        const row = list === slot.found.list ? slot.found.rows[index] : undefined;
        if (!row) throw new Error("");
        const pick = await row.take(signal);
        return { ref: pick.ref, title: pick.title, label: pick.label, ...(pick.hint ? { hint: pick.hint } : {}) } as ComposerCalls[Op][1];
      }
      case "upload": {
        if (!ai.attachments) throw new Error("No attachments here");
        return await ai.attachments.upload(arg as File, signal) as ComposerCalls[Op][1];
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
        // What is missing is the page's to say at the moment of sending, not as the bar last heard it.
        const missing = ai.required?.();
        if (missing) return { state: "failed", ...(typeof missing === "string" ? { message: missing } : { message: missing.text, feedback: "page" }) } as ComposerCalls[Op][1];
        let outcome: ComposerOutcome;
        // A thrown failure crosses as the failed outcome the bar's composer makes of one, keeping the step it names.
        try { outcome = await ai.submit(arg as ComposerCalls["submit"][0], signal, acknowledge); }
        catch (error) {
          if (!slot.active) slot.failedAway = true;
          const recovery = (error as { recovery?: unknown } | null)?.recovery;
          return { state: "failed", message: error instanceof Error ? error.message : String(error), ...(isActionRecovery(recovery) ? { recovery } : {}) } as ComposerCalls[Op][1];
        }
        if (outcome.state === "sent") slot.failedAway = false;
        else if (outcome.state === "failed" && !slot.active) slot.failedAway = true;
        if (outcome.state !== "unknown") return { ...outcome, ...(outcome.state === "failed" && outcome.unreadable ? { unreadable: [...outcome.unreadable] } : {}) } as ComposerCalls[Op][1];
        const token = ++sequence; slot.checks.set(token, outcome.check);
        return { state: "unknown", check: token } as ComposerCalls[Op][1];
      }
    }
    throw new Error("Unknown composer call");
  };
  const listen = (event: MessageEvent<ComposerDown>) => {
    const message = event.data;
    if (!message || message.type === "composer-picker-done") return;
    const slot = slots.get(message.id);
    if (!slot) return;
    if (message.type === "composer-ready") { if (slot.active) slot.readiness?.answer(message); return; }
    if (message.type === "composer-text") { if (slot.active && live === slot.id) slot.stand?.mirror(message.text); return; }
    if (message.type === "composer-materials") {
      const had = slot.materials.length > 0 || slot.files.length > 0;
      slot.materials = message.materials;
      slot.files = message.files ?? [];
      slot.hasFiles = slot.materials.length > 0 || slot.files.length > 0;
      if (slot.active && (had || slot.hasFiles)) { slot.ai.onMaterials?.(); changed(slot); }
      return;
    }
    if (message.type === "composer-column") { applyBarColumn(message.width, message.left, message.over); return; }
    if (message.type === "composer-abort") { slot.calls.get(message.call)?.controller.abort(); slot.calls.delete(message.call); return; }
    if (message.type === "composer-act") {
      if (!slot.active) return;
      const ai = slot.ai;
      if (message.act === "command") ai.commands?.find(item => item.slash === message.key)?.run();
      else if (message.act === "required") {
        const missing = ai.required?.();
        if (missing && typeof missing !== "string") missing.run();
      }
      else if (message.act === "notice") { const line = ai.notice?.(); (message.key === "also" ? line?.also : line?.action)?.run(); }
      else if (message.act === "release") ai.attachments?.release?.(message.key);
      else if (message.act === "chip") ai.chip?.()?.remove.run();
      else if (message.act === "receiver") {
        // Only one the page itself listed.
        const named = ai.receiver?.();
        if (named?.others?.some(one => one.id === message.key)) named.choose?.(message.key);
      } else {
        const item = ai.controls?.find(one => one.id === message.key);
        if (item?.kind === "select" && item.options.some(option => option.value === message.value && !option.disabled)) item.change?.(message.value!);
        else if (item?.kind === "toggle") item.change?.(message.value === "on");
        else if (item?.kind === "button") item.run();
      }
      changed(slot); return;
    }
    if (message.type !== "composer-call") return;
    if (!slot.active && !PARKED_OPS.has(message.op)) {
      send({ type: "composer-answer", id: slot.id, call: message.call, error: "View closed" });
      return;
    }
    const controller = new AbortController();
    slot.calls.set(message.call, { op: message.op, controller });
    void run(slot, message.op, message.arg as never, controller.signal, () => {
      if (slots.has(slot.id)) send({ type: "composer-acknowledge", id: slot.id, call: message.call });
    }).then(
      value => send({ type: "composer-answer", id: slot.id, call: message.call, value }),
      error => send({ type: "composer-answer", id: slot.id, call: message.call, error: error instanceof Error ? error.message : String(error) }),
    ).finally(() => {
      slot.calls.delete(message.call);
      if (slot.active) changed(slot); else pruneParked();
    });
  };
  port.addEventListener("message", listen);
  scope.own(() => {
    port.removeEventListener("message", listen);
    for (const slot of [...slots.values()]) retire(slot);
    parked.length = 0;
    standing.length = 0;
  });

  window.molisComposer = (root, options) => {
    // B58-03: the child conversation stays inside the task float. Mounting it must never replace the main bar's receiver.
    if (options.placement === "local") {
      mounted.get(root)?.("destroy");
      delete root.dataset.composerRemote;
      const handle = local(root, options);
      const destroy = scope.own(handle.destroy);
      mounted.set(root, () => destroy());
      return { ...handle, destroy };
    }
    if (options.kind !== "ai" || options.draft && "conversation" in options.draft) return local(root, options);
    // One AI receiver per frame has the bar: the latest mount (`live`). An earlier one on another root stays mounted, keeps its words and
    // files, and takes the bar back when the later one goes (a page's own conversation, under a subtask's).
    mounted.get(root)?.("replace");
    refuseReady?.();
    const adapter = options.draft && "adapter" in options.draft ? options.draft.adapter : null;
    const field = root.querySelector<HTMLTextAreaElement>(".mw-composer__input");
    let slot = adapter ? byAdapter.get(adapter) : undefined;
    if (slot?.active && slot.root) mounted.get(slot.root)?.("replace");
    if (slot) {
      const parkedIdx = parked.indexOf(slot);
      if (parkedIdx >= 0) parked.splice(parkedIdx, 1);
      slot.ai = options; slot.root = root; slot.field = field;
      slot.running = false; slot.hold = null;
      slot.failedAway = false; slot.last = ""; slot.queued = false; slot.found = { list: 0, rows: [] };
      slot.active = true;
    } else {
      const id = ++sequence;
      slot = {
        id, adapter, calls: new Map(), checks: new Map(), active: true, activation: 0, ai: options, root, field,
        stand: null, readiness: null, running: false, hold: null, materials: [], files: [], hasFiles: false, failedAway: false,
        last: "", queued: false, found: { list: 0, rows: [] },
      };
      slots.set(id, slot);
      if (adapter) byAdapter.set(adapter, slot);
    }
    const current = slot, id = current.id, activation = current.activation = ++sequence;
    live = id;
    const readiness = current.readiness = childComposerReadiness(send, id, () => current.active && current.activation === activation && live === id);
    refuseReady = readiness.discard;
    root.dataset.composerRemote = "";
    current.stand = standIn(root, field, {
      text: text => { if (current.active && current.activation === activation && live === id) send({ type: "composer-text", id, text }); },
      focus: () => { if (current.active && current.activation === activation) send({ type: "composer-focus", id }); },
      send: () => { if (current.active && current.activation === activation) send({ type: "composer-send", id }); },
      check: () => { if (current.active && current.activation === activation) send({ type: "composer-check", id }); },
    });
    const unmount = (reason: "replace" | "destroy") => {
      if (!current.active || current.activation !== activation) return;
      const wasLive = live === id;
      current.active = false;
      current.activation = 0;
      current.readiness?.discard(); current.readiness = null;
      current.stand?.release(); current.stand = null;
      if (mounted.get(root) === unmount) mounted.delete(root);
      delete root.dataset.composerRemote;
      current.root = null; current.field = null;
      const standingIdx = standing.findIndex(one => one.id === id);
      if (standingIdx >= 0) standing.splice(standingIdx, 1);
      if (current.adapter) {
        for (const [callId, entry] of [...current.calls.entries()]) {
          if (!PARKED_OPS.has(entry.op)) { entry.controller.abort(); current.calls.delete(callId); }
        }
        const parkedIdx = parked.indexOf(current);
        if (parkedIdx >= 0) parked.splice(parkedIdx, 1);
        parked.push(current);
        send({ type: "composer-destroy", id, keep: true });
        pruneParked();
      } else {
        retire(current);
      }
      if (reason === "destroy" && wasLive) standing.at(-1)?.again();
    };
    const destroy = () => unmount("destroy");
    mounted.set(root, unmount);
    standing.push({ id, activation, again() {
      if (!current.active || current.activation !== activation) return;
      live = id; refuseReady = readiness.discard; current.last = ""; changed(current);
    } });
    changed(current);
    const active = () => current.active && current.activation === activation;
    const handle: ComposerHandle = {
      ready: readiness.request,
      setRunning: (value) => { if (!active()) return; current.running = value; changed(current); },
      hold: (reason) => { if (!active()) return; current.hold = reason; changed(current); },
      refresh: () => { if (active()) changed(current); },
      focus: () => { if (active()) send({ type: "composer-focus", id }); },
      insert: (text) => { if (active()) send({ type: "composer-insert", id, text }); },
      attach: (given, replacing = []) => { if (active()) send({ type: "composer-attach", id, files: [...given], ...(replacing.length ? { replacing: replacing.map(({ name, size, type, lastModified }) => ({ name, size, type, lastModified })) } : {}) }); },
      materials: () => active() ? current.materials : [],
      files: () => active() ? current.files : [],
      destroy,
    };
    return handle;
  };
}
