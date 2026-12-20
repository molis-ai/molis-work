import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerMaterial } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerChip, ComposerCommand, ComposerControl, ComposerFileFact, ComposerHandle, ComposerMention, ComposerNotice, ComposerOptions, ComposerOutcome } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { BridgedCommand, BridgedControl, ComposerCalls, ComposerDown, ComposerSnapshot, ComposerSourcePickItem, ComposerUp } from "./composer-bridge.js";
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
function standIn(root: HTMLElement, field: HTMLTextAreaElement | null, say: { text(text: string): void; focus(): void; send(): void }) {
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
  root.addEventListener("click", pressed, true);
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-composer-send]")];
  for (const button of buttons) button.click = () => say.send();
  const release = () => {
    field?.removeEventListener("input", typed); root.removeEventListener("click", pressed, true);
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
export function childComposer(port: MessagePort, scope: FrameScope, bar: boolean, takeCredential?: TakeInteractionCredential): void {
  childComposerSourcePicker(port, scope, takeCredential);
  const local = window.molisComposer;
  if (!bar || !local) return;
  let sequence = 0, live = 0;
  let refuseReady: (() => void) | undefined;
  const send = (message: ComposerUp) => { if (scope.alive) port.postMessage(message); };
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  // Mounting the same root again lets the last one go first, as the composer itself does.
  const mounted = new WeakMap<HTMLElement, () => void>();
  // Every AI receiver still mounted, in the order they came: when the one with the bar goes, the bar is the last of these again.
  const standing: Array<{ readonly id: number; again(): void }> = [];

  window.molisComposer = (root, options) => {
    // B58-03: the child conversation stays inside the task float. Mounting it must never replace the main bar's receiver.
    if (options.placement === "local") {
      mounted.get(root)?.();
      delete root.dataset.composerRemote;
      const handle = local(root, options);
      const destroy = scope.own(handle.destroy);
      mounted.set(root, destroy);
      return { ...handle, destroy };
    }
    if (options.kind !== "ai" || options.draft && "conversation" in options.draft) return local(root, options);
    // One AI receiver per frame has the bar: the latest mount (`live`). An earlier one on another root stays mounted, keeps its words and
    // files, and takes the bar back when the later one goes (a page's own conversation, under a subtask's).
    mounted.get(root)?.();
    refuseReady?.();
    const id = live = ++sequence, field = root.querySelector<HTMLTextAreaElement>(".mw-composer__input");
    const ai = options;
    const calls = new Map<number, AbortController>(), checks = new Map<number, () => Promise<"sent" | "not-sent" | "unknown">>();
    let running = false, hold: string | null = null, materials: readonly ComposerMaterial[] = [], files: readonly ComposerFileFact[] = [], gone = false, last = "", queued = false;
    // The page's last `@` answer: only its rows' words crossed, so a row chosen in the bar is taken here, by the page's own `take`.
    let found: { list: number; rows: readonly ComposerMention[] } = { list: 0, rows: [] };
    const readiness = childComposerReadiness(send, id, () => !gone && live === id);
    refuseReady = readiness.discard;
    root.dataset.composerRemote = "";
    const snapshot = () => childSnapshot(ai, field, running, hold);
    // Every call of the handle may change what the bar shows: sent once per turn of the page's script, and only when it changed.
    const changed = () => {
      if (queued || gone) return;
      queued = true;
      queueMicrotask(() => {
        queued = false; if (gone || live !== id) return;
        let now: ComposerSnapshot, text: string;
        try { now = snapshot(); text = JSON.stringify(now); }
        catch {
          // A page handed a control, command or word of the wrong shape: the whole mount is let go, as the parent drops a
          // malformed state (S-composer-source-call item 5). The page's own script must not turn this into an uncaught error.
          destroy(); return;
        }
        if (text !== last) { last = text; send({ type: "composer-state", id, snapshot: now }); }
      });
    };
    const stand = standIn(root, field, {
      text: text => { if (live === id) send({ type: "composer-text", id, text }); },
      focus: () => send({ type: "composer-focus", id }), send: () => send({ type: "composer-send", id }),
    });
    const mirror = stand.mirror;
    const run = async <Op extends keyof ComposerCalls>(op: Op, arg: ComposerCalls[Op][0], signal: AbortSignal, acknowledge: () => void): Promise<ComposerCalls[Op][1]> => {
      const adapter = ai.draft && "adapter" in ai.draft ? ai.draft.adapter : null;
      switch (op) {
        case "draft-read": {
          const text = adapter ? await adapter.read(signal) : "";
          // The composer puts a draft back only into an empty box; the copy follows it.
          if (text && !field?.value.trim()) mirror(text);
          return text as ComposerCalls[Op][1];
        }
        case "draft-write": await adapter?.write(arg as string); return undefined as ComposerCalls[Op][1];
        case "draft-sent": mirror(""); await (adapter?.sent ? adapter.sent() : adapter?.write("")); return undefined as ComposerCalls[Op][1];
        case "stop": await ai.stop?.(signal); return undefined as ComposerCalls[Op][1];
        case "pause": await ai.pause?.()?.run(signal); return undefined as ComposerCalls[Op][1];
        case "mentions": {
          const rows = ai.mentions ? [...await ai.mentions(arg as string, signal)] : [];
          found = { list: ++sequence, rows };
          return { list: found.list, rows: rows.map(row => ({ title: row.title, ...(row.hint ? { hint: row.hint } : {}) })) } as ComposerCalls[Op][1];
        }
        case "mention-take": {
          const { list, index } = arg as ComposerCalls["mention-take"][0];
          // Only a row of the answer the bar shows now: an earlier answer's row is gone with it.
          const row = list === found.list ? found.rows[index] : undefined;
          if (!row) throw new Error("");
          const pick = await row.take(signal);
          return { ref: pick.ref, title: pick.title, label: pick.label, ...(pick.hint ? { hint: pick.hint } : {}) } as ComposerCalls[Op][1];
        }
        case "upload": {
          if (!ai.attachments) throw new Error("No attachments here");
          return await ai.attachments.upload(arg as File, signal) as ComposerCalls[Op][1];
        }
        case "check": {
          const asked = checks.get(arg as number);
          if (!asked) return "unknown" as ComposerCalls[Op][1];
          const answer = await asked();
          if (answer !== "unknown") checks.delete(arg as number);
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
            const recovery = (error as { recovery?: unknown } | null)?.recovery;
            return { state: "failed", message: error instanceof Error ? error.message : String(error), ...(isActionRecovery(recovery) ? { recovery } : {}) } as ComposerCalls[Op][1];
          }
          if (outcome.state !== "unknown") return { ...outcome, ...(outcome.state === "failed" && outcome.unreadable ? { unreadable: [...outcome.unreadable] } : {}) } as ComposerCalls[Op][1];
          const token = ++sequence; checks.set(token, outcome.check);
          return { state: "unknown", check: token } as ComposerCalls[Op][1];
        }
      }
      throw new Error("Unknown composer call");
    };
    const listen = (event: MessageEvent<ComposerDown>) => {
      const message = event.data;
      if (!message || message.type === "composer-picker-done" || message.id !== id || gone) return;
      if (message.type === "composer-ready") { readiness.answer(message); return; }
      if (message.type === "composer-text") { mirror(message.text); return; }
      if (message.type === "composer-materials") { materials = message.materials; files = message.files ?? []; ai.onMaterials?.(); changed(); return; }
      if (message.type === "composer-column") { applyBarColumn(message.width, message.left, message.over); return; }
      if (message.type === "composer-abort") { calls.get(message.call)?.abort(); calls.delete(message.call); return; }
      if (message.type === "composer-act") {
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
        changed(); return;
      }
      if (message.type !== "composer-call") return;
      const controller = new AbortController(); calls.set(message.call, controller);
      void run(message.op, message.arg as never, controller.signal, () => { if (!gone) send({ type: "composer-acknowledge", id, call: message.call }); }).then(
        value => send({ type: "composer-answer", id, call: message.call, value }),
        error => send({ type: "composer-answer", id, call: message.call, error: error instanceof Error ? error.message : String(error) }),
      ).finally(() => { calls.delete(message.call); changed(); });
    };
    port.addEventListener("message", listen);
    function destroy() {
      if (gone) return;
      gone = true; readiness.discard(); port.removeEventListener("message", listen); stand.release();
      for (const controller of calls.values()) controller.abort();
      calls.clear(); checks.clear();
      delete root.dataset.composerRemote;
      standing.splice(standing.findIndex(one => one.id === id), 1);
      send({ type: "composer-destroy", id });
      if (live === id) standing.at(-1)?.again();
    }
    scope.own(destroy); mounted.set(root, destroy);
    standing.push({ id, again() { live = id; refuseReady = readiness.discard; last = ""; changed(); } });
    changed();
    const handle: ComposerHandle = {
      ready: readiness.request,
      setRunning: (value) => { running = value; changed(); },
      hold: (reason) => { hold = reason; changed(); },
      refresh: changed,
      focus: () => send({ type: "composer-focus", id }),
      insert: (text) => send({ type: "composer-insert", id, text }),
      attach: (given, replacing = []) => send({ type: "composer-attach", id, files: [...given], ...(replacing.length ? { replacing: replacing.map(({ name, size, type, lastModified }) => ({ name, size, type, lastModified })) } : {}) }),
      materials: () => materials, files: () => files,
      destroy,
    };
    return handle;
  };
}
