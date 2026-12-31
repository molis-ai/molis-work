import { declaredUnsaved, editedInputs, watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { accountTransition } from "./account-transition.js";
import { REST_AFTER_MS } from "./browser-utils.js";
import { prepareOutcome } from "./page-dialog.js";

export interface AccountPreparation { id: string; ownerPageId: string; intent: "switch" | "logout"; ready: boolean }

/** A reconnect is bound to the original Host page registration, never to a replacement Cookie identity. */
export function accountEventStream(
  pageId: string,
  receive: (value: { type: string; preparation?: AccountPreparation | null }) => void,
  disconnected: () => void,
  revoked: () => void,
) {
  let binding = "", source: EventSource | null = null, closed = false, resting = false, delay = 500;
  let retry: ReturnType<typeof setTimeout> | undefined, watchdog: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { source?.close(); source = null; clearTimeout(watchdog); };
  const close = () => { closed = true; stop(); clearTimeout(retry); };
  const lost = () => {
    stop(); disconnected();
    if (!closed && !retry) { retry = setTimeout(() => { retry = undefined; open(); }, delay); delay = Math.min(delay * 2, 10_000); }
  };
  const alive = () => { clearTimeout(watchdog); watchdog = setTimeout(lost, 35_000); };
  const open = () => {
    if (closed || resting || source || !binding) return;
    const stream = source = new EventSource("/api/personal/events?" + new URLSearchParams({ page: pageId, binding }));
    alive();
    stream.onmessage = event => {
      if (source !== stream) return;
      let value: Parameters<typeof receive>[0];
      try { value = JSON.parse(event.data) as Parameters<typeof receive>[0]; }
      catch { lost(); return; }
      delay = 500; alive();
      if (value.type === "revoked") { close(); revoked(); return; }
      if (value.type !== "heartbeat") receive(value);
    };
    stream.onerror = () => { if (source === stream) lost(); };
  };
  return {
    connect(value?: string) {
      if (closed || !value) return;
      if (binding && binding !== value) { close(); revoked(); return; }
      binding = value; resting = false; if (!retry) open();
    },
    /** Lets the connection go without a word to the page; `wake` takes it up again under the same binding. */
    rest() { resting = true; stop(); clearTimeout(retry); retry = undefined; },
    wake() { if (resting) { resting = false; open(); } },
    get connected() { return source !== null; },
    close,
  };
}

/** Host supplies the participant set and existing lease. This channel only prepares this page and reports its acknowledgement. */
export function accountCohort(prepare: (signal: AbortSignal, intent: AccountPreparation["intent"]) => Promise<boolean>, revoked: () => void, failure: (error: unknown) => void) {
  const pageId: string = crypto.randomUUID();
  const transition = accountTransition();
  let current: AccountPreparation | null = null, preparing: string | null = null, revision = 0;
  let cancellation: Promise<void> | null = null;
  let preparationAbort: AbortController | null = null;
  // The preparation whose own wait (its saves, then its person answering the page's dialog) is running here.
  let ownWait: string | null = null;
  let waiting: { id: string; resolve(value: string): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> | undefined } | null = null;
  const request = (action: string, id?: string, intent?: string) => molisWorkRequest<AccountPreparation | { preparation: null }>(
    "/api/personal/prepare?" + new URLSearchParams({ action, page: pageId, ...(id ? { id } : {}), ...(intent ? { intent } : {}) }), { method: "POST", body: {} });
  // The 30 seconds are for the other windows to answer (the Host's participant set); see observe for this page's own wait.
  const unanswered = (reject: (error: Error) => void) => setTimeout(() => { reject(new Error(globalThis.t.text("workbench.personal-account.window-not-responding"))); void cancel().catch(failure); }, 30000);
  const rejectWaiting = () => {
    if (waiting) { clearTimeout(waiting.timer); waiting.reject(new Error(globalThis.t.text("workbench.personal-account.cancelled"))); waiting = null; }
  };
  const settle = () => {
    preparationAbort?.abort(); preparationAbort = null;
    current = null; preparing = null; revision++; rejectWaiting();
  };
  const resume = () => { settle(); if (!transition.quitting) transition.resume(); };
  const cancel = (): Promise<void> => {
    if (cancellation) return cancellation;
    const id = current?.id; rejectWaiting();
    cancellation = (async () => {
      if (id) await request("cancel", id);
      // A failed request cannot prove that the Host cancelled its OAuth attempt.
      if (!id || current?.id === id) resume();
    })().finally(() => { cancellation = null; });
    return cancellation;
  };
  const observe = (value: AccountPreparation | null | undefined) => {
    if (!value) { if (value === null && current) resume(); return; }
    if (current?.id !== value.id) preparationAbort?.abort();
    revision++;
    current = value;
    if (value.ready && waiting?.id === value.id) { clearTimeout(waiting.timer); waiting.resolve(value.id); waiting = null; }
    if (preparing === value.id) return;
    preparing = value.id;
    const controller = preparationAbort = new AbortController();
    void (async () => {
      try {
        if (transition.quitting) { await cancel(); return; }
        ownWait = value.id;
        const ready = await prepare(controller.signal, value.intent).finally(() => { if (ownWait === value.id) ownWait = null; });
        if (!ready) { if (current?.id === value.id) await cancel(); return; }
        if (controller.signal.aborted || current?.id !== value.id) return;
        // This page's own wait (its views' saves up to the deadline, then its person reading the dialog) is no other window failing
        // to answer: the 30 seconds wait for it (begin starts none while it runs) and start again once it is done.
        if (waiting?.id === value.id) { clearTimeout(waiting.timer); waiting.timer = unanswered(waiting.reject); }
        const acknowledgedRevision = revision;
        const answer = await request("ack", value.id);
        if (current?.id === value.id && revision === acknowledgedRevision && "id" in answer) observe(answer);
      } catch (error) { if (controller.signal.aborted || current?.id !== value.id) return; try { await cancel(); } catch { /* The failure below keeps the preparation visibly unsuccessful. */ } failure(error); }
    })();
  };
  const events = accountEventStream(pageId, value => {
    if (value.type === "cancelled") { resume(); return; }
    observe(value.preparation);
  }, () => { if (current) void cancel().catch(failure); }, () => { settle(); revoked(); });
  let registered = false;
  // The browser has six connections for all the tabs of this address together. A tab nobody has looked at for a while gives its one back,
  // unless it holds something unsaved an account change has to ask about. One of the tabs out of sight keeps its own for all of them: a
  // connected page counts as in use (S-account-refresh), so a sign-in does not run out behind tabs that were left open.
  let resting: ReturnType<typeof setTimeout> | undefined, away: AbortController | undefined;
  const HOLDER = "molis-work-account-stream";
  const rest = async ({ signal }: AbortController) => {
    if (!navigator.locks || !events.connected || current || declaredUnsaved(document) || editedInputs(document)) return;
    const untilSeen = () => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); });
    const holds = await new Promise<boolean>(answer => {
      void navigator.locks.request(HOLDER, { ifAvailable: true }, lock => { answer(lock !== null); return lock ? untilSeen() : undefined; }).catch(() => answer(true));
    });
    if (holds || signal.aborted) return;
    let mine = false;
    // The next in line when the one that holds it is looked at or closed.
    void navigator.locks.request(HOLDER, { signal }, () => { mine = true; events.wake(); return untilSeen(); }).catch(() => {});
    try { await request("rest"); } catch { return; /* It keeps its place, and its connection. */ }
    if (!signal.aborted && !mine && !current) events.rest();
  };
  const onVisibility = () => {
    clearTimeout(resting); away?.abort(); away = undefined;
    if (!document.hidden) { events.wake(); return; }
    const left = away = new AbortController();
    resting = setTimeout(() => void rest(left), REST_AFTER_MS);
  };
  document.addEventListener("visibilitychange", onVisibility);
  onVisibility();
  const connect = (binding?: string) => events.connect(binding);
  const detach = transition.changed(() => { if (current) void cancel().catch(failure); });
  return {
    pageId, connect, observe, cancel,
    registerStatus(query: URLSearchParams) { registered = true; query.set("page", pageId); },
    get revision() { return revision; },
    async begin(intent: "switch" | "logout"): Promise<string | null> {
      if (cancellation) await cancellation;
      connect();
      const startedRevision = revision;
      const answer = await request("start", undefined, intent).catch(error => { if (revision === startedRevision) throw error; return null; });
      if (!answer || revision !== startedRevision && (!("id" in answer) || current?.id !== answer.id)) return null;
      if (!("id" in answer)) throw new Error(globalThis.t.text("workbench.personal-account.preparation-incomplete"));
      if (current?.id !== answer.id) observe(answer);
      if (current?.id === answer.id && current.ready) return answer.id;
      return new Promise<string>((resolve, reject) => { waiting = { id: answer.id, resolve, reject, timer: ownWait === answer.id ? undefined : unanswered(reject) }; });
    },
    close() {
      preparationAbort?.abort(); preparationAbort = null;
      clearTimeout(resting); away?.abort(); document.removeEventListener("visibilitychange", onVisibility);
      events.close(); detach();
      if (!registered) return;
      void molisWorkRequest("/api/personal/prepare?" + new URLSearchParams({ action: "leave", page: pageId }), { method: "POST", body: {}, keepalive: true })
        .catch(() => { /* An unconfirmed departure remains a missing participant and cancels a later preparation. */ });
    },
  };
}

/** Trusted same-origin carrier documents save through their parent; opaque plugin documents never receive this bridge. */
export function accountFrameCohort(prepare: (signal: AbortSignal, intent: AccountPreparation["intent"]) => Promise<boolean>): ReturnType<typeof accountCohort> | null {
  const frame = window.frameElement;
  if (window.parent === window || !frame || window.parent.location.origin !== location.origin) return null;
  const transition = accountTransition();
  watchTypedInputs();
  let detach: (() => void) | undefined, unwatch: (() => void) | undefined, closed = false, controller = new AbortController();
  // The carrier joins the top window's preparation as soon as it loads, signed in or not: saving its views' drafts before a reload
  // needs no account. Everything about an account stays in flush('switch' | 'logout'), which runs only when the top window prepares an
  // account change; the top window's own `connect` (its server binding) still waits for a signed-in account.
  const join = async () => {
    // An arriving carrier is still inert; it joins only after the parent's account preparation ends.
    while (!closed && (!window.parent.molisWorkAccountTransition || window.parent.molisWorkAccountTransition.preparing)) await new Promise(resolve => setTimeout(resolve, 50));
    if (closed || detach) return;
    const attach = () => window.parent.molisWorkAccountTransition!.page(frame as HTMLElement, async purpose => {
      // The window loads again in the same account (a language change): this carrier saves its views' drafts and tells the top
      // window what typed text it would lose; the top window asks once, and nothing here speaks of an account.
      if (purpose === "reload" || purpose === "quit") return prepareOutcome(await transition.prepare(purpose)).unkept || editedInputs(document) || declaredUnsaved(document);
      if (!await prepare(controller.signal, purpose)) throw new Error(globalThis.t.text("workbench.personal-account.cancelled"));
    }, () => { closed = true; unwatch?.(); controller.abort(); return transition.invalidate(); }, () => { controller.abort(); controller = new AbortController(); transition.resume(); });
    detach = attach();
    // A nested carrier or plugin mounting/unmounting changes the top window's preparation too.
    unwatch = transition.changed(() => { if (!closed) { detach?.(); detach = attach(); } });
  };
  void join();
  return {
    pageId: "", revision: 0, registerStatus() {}, async connect() {}, observe() {}, async cancel() {},
    async begin() { throw new Error(globalThis.t.text("workbench.personal-account.main-window")); },
    close() { closed = true; unwatch?.(); controller.abort(); detach?.(); },
  };
}
