import { flushTypedDrafts, pageDraftStore } from "../page-drafts.js";
import { editedInputs, watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** Resolves in a later task, after every microtask queued before it: what a settled draft call makes its page do next has run. */
const nextTask = () => new Promise<void>(resolve => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
  channel.port2.postMessage(null);
});

type Pending = { room: boolean; key: string; write: boolean; cas: boolean; value?: string | null;
  resolve(value: { value: string | null; swapped?: boolean }): void; reject(error: Error): void };

export function childDrafts(port: MessagePort, scope: FrameScope, team = false, realtime = false): UiPageDrafts {
  // An opaque plugin payload cannot identify what a person typed. A raw draft that
  // exactly matches a locally edited field can carry that field's pre-edit value.
  const originals = new WeakMap<HTMLInputElement | HTMLTextAreaElement, string>();
  type Edit = {name: string; value: string; base: string};
  const edited = new Map<string,Edit>();
  let typed: Edit | undefined;
  if (team) {
    const beforeInput = (event: Event) => {
      const field = event.target;
      if (!event.isTrusted || !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
          && ["text","email","url","tel","number"].includes(field.type)) || field.readOnly || field.disabled) return;
      if (!originals.has(field)) originals.set(field,field.value);
      typed = undefined;
    };
    const onInput = (event: Event) => {
      const field = event.target;
      if (!event.isTrusted || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      const base = originals.get(field);
      typed = base === undefined ? undefined : {name: field.name, value:field.value, base};
      if (typed?.name) edited.set(typed.name,typed);
    };
    document.addEventListener("beforeinput",beforeInput,true);
    document.addEventListener("input",onInput,true);
    scope.own(() => {
      document.removeEventListener("beforeinput",beforeInput,true);
      document.removeEventListener("input",onInput,true);
    });
  }
  watchTypedInputs();
  let sequence = 0, issued = 0;
  const pending = new Map<number, Pending>();
  const emptied = new Set<() => void>(), failures = new Set<string>();
  // Keys whose write this view refused after it answered. The page heard the refusal and owns what it shows next (a draft store
  // puts the value back or takes a field's kept mark off), so the view cannot tell whether anything is still unsaved: the next answer
  // reports them as not kept, asking once, and forgets them. A write of the key that lands first forgets it too.
  const refused = new Set<string>();
  // What this view last wrote and saw land, by key: the flush reads each back, so a view that sits idle while another view of the same
  // page writes over its draft is not reported as kept. A key whose last landed write took the draft away is not this view's to check.
  const written = new Map<string, string>();
  // Typed text that a draft keeps is marked `data-draft-kept` by its owner; every other typed field is reported, whatever drafts the view wrote.
  // `preparing`: the page asked for a flush and has not resumed. `closed`: this view answered it, and host.drafts takes nothing more.
  let preparing = false, closed = false, draining = false, wasInert = false, handed: Promise<void> = Promise.resolve();
  // A wait of an earlier round (a save handed then that never settled) gives way when the page resumes or asks again.
  let rounds = 0, wake = () => {};
  const restart = () => { rounds++; wake(); };
  const until = <T>(promise: Promise<T>) => new Promise<T | undefined>(resolve => { wake = () => resolve(undefined); void promise.then(resolve, () => resolve(undefined)); });
  let answer: { error?: string; edited?: boolean } = {};
  const waiting = new Set<number>();
  const idle = () => new Promise<void>(resolve => { if (pending.size) emptied.add(resolve); else resolve(); });
  scope.own(() => {
    for (const entry of pending.values()) entry.reject(new Error("View closed"));
    pending.clear(); waiting.clear(); for (const resolve of emptied) resolve(); emptied.clear(); wake();
  });
  const call = (key: string, value?: string | null, expected?: string | null, internal = false, room = false) => new Promise<{ value: string | null; swapped?: boolean }>((resolve, reject) => {
    if (!scope.alive || closed) {
      if (scope.alive && closed && value !== undefined) refused.add(key);
      reject(new Error("View closed or account is switching")); return;
    }
    const id = ++sequence; if (!internal) issued++;
    pending.set(id, { room, key, write: value !== undefined, cas: expected !== undefined, value, resolve, reject });
    const typedBase = !room && typeof value === "string" && typed?.value === value ? typed.base : undefined;
    const typedFields: {name:string; base:string}[] = [];
    if (!room && edited.size && typeof value === "string" && key.startsWith('form-draft:')) {
      try {
        const form = JSON.parse(value);
        for (const [name, current] of Object.entries(form?.fields ?? {})) {
          const change = edited.get(name);
          if (change && current === change.value && typeof form.original?.[name] === 'string') {
            typedFields.push({name, base: change.base});
          }
        }
      } catch { /* A plugin can use an opaque draft format of its own. */ }
    }
    port.postMessage({ type: "draft", id, key, ...(room ? { room: true as const } : {}), ...(typedFields.length ? {typedFields} : {}), ...(typedBase === undefined ? {} : {typedBase}), ...(value === undefined ? {} : { value }), ...(expected === undefined ? {} : { expected }) } satisfies FrameUp);
  });
  /** Whether a key this view wrote now holds something else, read back before the view answers; a read that fails counts as changed. */
  const overwritten = async (): Promise<boolean> => {
    const reads = [...written].map(([key, value]) => call(key, undefined, undefined, true).then(read => read.value !== value, () => true));
    return (await Promise.all(reads)).includes(true);
  };
  /**
   * Answer every flush waiting, once nothing this view handed is still on its way. Settled draft calls let the page go on in a later
   * task (a read it writes back after, a write it redoes over another view's), so emptiness is checked again a task later, and once
   * more after the keys are read back; only then does the view close. No timer: the top page's one deadline ends a wait that never does.
   */
  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      for (;;) {
        const round = rounds;
        await until(handed.then(() => idle()));
        if (!scope.alive || !preparing) return;
        if (round !== rounds) continue;
        await nextTask();
        if (!scope.alive || !preparing) return;
        if (round !== rounds || pending.size) continue;
        const mark = issued, edited = await until(overwritten());
        if (!scope.alive || !preparing) return;
        if (round !== rounds) continue;
        await nextTask();
        if (!scope.alive || !preparing) return;
        if (round !== rounds || pending.size || issued !== mark) continue;
        closed = true;
        answer = { ...(failures.size ? { error: "Draft save failed" } : {}), ...(edited || refused.size || editedInputs(document) ? { edited: true } : {}) };
        refused.clear();
        for (const id of waiting) port.postMessage({ type: "draft-flushed", id, ...answer } satisfies FrameUp);
        waiting.clear();
        return;
      }
    } finally { draining = false; }
  };
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type === "draft-resume") { if (preparing) document.body.inert = wasInert; preparing = false; closed = false; waiting.clear(); restart(); return; }
    if (event.data.type === "draft-flush") {
      const id = event.data.id;
      // A flush after this view answered gets the same answer: nothing was written since, though a write refused since is not kept.
      if (closed) { if (refused.size) answer = { ...answer, edited: true }; refused.clear(); port.postMessage({ type: "draft-flushed", id, ...answer } satisfies FrameUp); return; }
      // Inputs write what was typed within the last pause now and hand their saves back; host.drafts stays open until the view answers,
      // so the writes those saves start, and the writes the page makes once a read or a conflict settles, are all waited for.
      if (!preparing) { handed = flushTypedDrafts(document); wasInert = document.body.inert; restart(); }
      preparing = true; document.body.inert = true;
      waiting.add(id); void drain();
      return;
    }
    if (event.data.type !== "draft-result") return;
    const entry = pending.get(event.data.id); pending.delete(event.data.id);
    if (entry?.write) {
      const error = event.data.error !== undefined, swapped = event.data.swapped === true;
      // A write over another view's text was not made: it fails like a write that errs, until a later write of the key lands.
      if (error || entry.cas && !swapped && entry.value !== null) failures.add(entry.key); else { failures.delete(entry.key); refused.delete(entry.key); }
      if (!entry.room && !error && (!entry.cas || swapped) && entry.value) written.set(entry.key, entry.value);
      else if (!entry.room && !error && (entry.value === null || entry.value === "")) written.delete(entry.key);
    }
    if (event.data.error) entry?.reject(new Error(event.data.error)); else entry?.resolve({ value: event.data.value ?? null, swapped: event.data.swapped });
    if (!pending.size) { for (const resolve of emptied) resolve(); emptied.clear(); }
  });
  const room: UiPageDrafts["room"] = async (key, change) => {
    const result = await call(key, change && JSON.stringify(change), undefined, false, true);
    return change ? [] : JSON.parse(result.value ?? "null");
  };
  return { ...(team ? {teamRecovery: true as const} : {}), ...(team && realtime ? {room} : {}), read: async key => (await call(key)).value, write: async (key, value) => { await call(key, value); },
    compareAndSwap: async (key, expected, value) => (await call(key, value, expected)).swapped === true };
}

/** Cache identity comes from the server's page authorization, never from a child-supplied name or URL. */
export function pageDrafts(port: MessagePort, scope: FrameScope, storagePrefix: string,
  teamRequest?: (body: {room?: true; key: string; expected?: string|null; value?: string|null; typedBase?: string; typedFields?: {name:string; base:string}[]}) => Promise<{value?: string|null; swapped?: boolean}>) {
  const store = pageDraftStore(storagePrefix + "drafts", () => scope.assertCurrent());
  return async (message: Extract<FrameUp, { type: "draft" }>): Promise<void> => {
    try {
      scope.assertCurrent();
      if (typeof message.key !== "string" || message.expected !== undefined && message.value === undefined) throw new Error("Draft refused");
      if (teamRequest) {
        const {id,key,room,value,expected,typedBase,typedFields} = message;
        const result = await navigator.locks.request(storagePrefix + 'draft:' + key, () => {
          scope.assertCurrent();
          return teamRequest({key, ...(room ? {room} : {}), ...(value === undefined ? {} : {value}), ...(expected === undefined ? {} : {expected}),
            ...(typedBase === undefined ? {} : {typedBase}), ...(typedFields ? {typedFields} : {})});
        });
        scope.assertCurrent();
        port.postMessage({type:'draft-result',id,value: value ?? result.value ?? null,swapped: result.swapped} satisfies FrameDown);
        return;
      }
      const swapped = message.expected === undefined ? undefined : await store.compareAndSwap(message.key, message.expected, message.value!);
      const value = message.value === undefined ? await store.read(message.key) : message.value;
      if (message.value !== undefined && message.expected === undefined) await store.write(message.key, message.value);
      scope.assertCurrent(); port.postMessage({ type: "draft-result", id: message.id, value, ...(swapped === undefined ? {} : { swapped }) } satisfies FrameDown);
    } catch (error) {
      if (scope.alive) port.postMessage({ type: "draft-result", id: message.id, error: error instanceof Error ? error.message : "Draft unavailable" } satisfies FrameDown);
    }
  };
}
