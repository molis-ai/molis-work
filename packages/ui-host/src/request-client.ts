import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {
  UiFailureSteps,
  UiFailureTarget,
  UiFailureView,
  UiRequestCall,
  UiRequestFailure,
  UiRequestInit,
  UiStreamRequestInit,
  UiToastOptions,
  UiToastTarget,
} from "@molis-ai/molis-work-contracts/platform/ui";

// The one browser request helper (specs/archive/repository-anti-corruption W3-10). The two factories below are serialized with
// toString() into a page, so each stands alone: no module-level name, no import of a value, no template literal. The page
// hands them everything they touch (fetch, origin, token, text reader, clock, elements) as ports.

export type UiReadText = (text: string, values?: Record<string, string | number>) => string;

/** What the helper hands to `fetch`: always `no-store`, never a credentials or redirect override. */
export interface UiFetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly cache: "no-store";
  body?: string | Blob;
  signal?: AbortSignal;
  keepalive?: boolean;
}

export interface UiRequestPorts {
  readonly fetch: (input: string, init: UiFetchInit) => Promise<Response>;
  /** The page's own origin (`location.origin`): the only one a request may go to. */
  readonly origin: string;
  /** The page's cookie-bound CSRF proof; never the Host control credential. */
  readonly token: () => string;
  /** Bind reads to a page scope without changing the caller's global fetch. */
  readonly readHeaders?: () => Record<string,string>;
  /**
   * The page's language (`document.documentElement.lang`), sent as `accept-language` so the Host answers in the language the page is
   * in, also where the web view sends no such header on `fetch` (the desktop's). A language cookie the person set still wins on the Host.
   */
  readonly language?: () => string;
  /** Optional native transport; null delegates to the ordinary scoped browser port. */
  readonly intercept?: (input:string,init:UiFetchInit)=>Promise<Response>|null|undefined;
  /** A new one-time key. */
  readonly newKey: () => string;
  readonly readText: UiReadText;
}

/** The part of a DOM element the failure view uses. */
export interface UiViewElement extends UiFailureTarget {
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  remove(): void;
}

export interface UiViewDocument {
  readonly documentElement: { readonly dataset: Record<string, string | undefined> };
  addEventListener(type: "click", listener: (event: { readonly target: unknown }) => void, capture: boolean): void;
}

export interface UiFailureViewPorts {
  readonly createElement: (tag: string) => UiViewElement;
  /** Puts text on the clipboard; rejects when the browser refuses. */
  readonly copy: (text: string) => Promise<void>;
  readonly readText: UiReadText;
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (id: unknown) => void;
}

/**
 * Parse a non-2xx HTTP `Response` into the same structured `UiRequestFailure` that `createUiRequest` throws,
 * preserving the server's localized copy, `code`, `callId` and `recovery` while falling back cleanly on non-JSON bodies.
 */
export async function readRefusedResponse(
  response: Pick<Response, "status" | "text">,
  fallback: string,
): Promise<UiRequestFailure> {
  let raw = "";
  try {
    raw = await response.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
  }
  let body: unknown = null;
  if (raw !== "") {
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
  }
  const fields = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const field = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
  return Object.assign(new Error(field(fields.error) ?? fallback), {
    code: field(fields.code) ?? UI_HOST_CLIENT_CODES.uncoded,
    status: response.status,
    callId: field(fields.call_id) ?? field(fields.diagnostic_id),
    body,
    recovery: field(fields.recovery) as UiRequestFailure["recovery"],
  });
}

/**
 * Requests to the Host. The page-session proof (the cookie-bound `x-molis-work-page-session` value, not the Host's
 * control credential) and one-time key go on every change and only to this page's origin; a request is sent once (a person
 * decides to try again); an answer is a value or a plain Error with `code`, `status`, `callId`, `body`. The address that is
 * checked is the address that is sent: it is resolved against the origin, never against the page. A caller's headers never
 * replace the reserved headers below. With no answer a read can simply be asked again, but a write may or may not have been
 * done, and the helper does not guess. (Notes live here, not in the body: the body is sent to the page.)
 */
export function createUiRequest(ports: UiRequestPorts, codes: typeof UI_HOST_CLIENT_CODES): UiRequestCall & {
  /** A plugin's project decision may use the frame channel instead of HTTP. */
  trackWrite<T extends { readonly ok: boolean }>(operation: Promise<T>): Promise<T>;
} {
  /** The proof the page's session cookie binds (captureWebSessionAuthority on the Host side); named page-session, not a control token. */
  const pageSessionHeader = "x-molis-work-page-session";
  // Kept as controlHeaders/molisWorkControlHeaders for the callers that still use those names: the values are the page-session
  // proof and the one-time key (and the retired control-token header, listed so a caller cannot send one).
  const controlHeaders = ["content-type", pageSessionHeader, "x-molis-work-control-token", "x-molis-work-idempotency-key"];
  const failure = (message: string, code: string, status: number, callId: string | null, body: unknown, recovery: string | null = null): UiRequestFailure =>
    Object.assign(new Error(message), { code, status, callId, body, recovery: recovery as UiRequestFailure["recovery"] });
  const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
  const unknownMessage = () => ports.readText("common.request-client.we-can-t-tell-whether-finished-refresh-page");
  const defaultMessage = () => ports.readText("common.request-client.can-t-do-that-right-now-try-again");
  // A damaged reply does not prove a write was refused; never let a caller's retry fallback mask an unknown write outcome.
  const invalidResponse = (status: number, write: boolean, fallback?: string, body: string | null = null) =>
    failure(write ? unknownMessage() : (fallback ?? defaultMessage()), codes.invalidResponse, status, null, body, write ? "check_result" : null);
  const noAnswer = (status: number, write: boolean) => write
    ? failure(unknownMessage(), codes.outcomeUnknown, status, null, null, "check_result")
    : failure(ports.readText("common.request-client.can-t-reach-molis-work-service-try-again"), codes.unreachable, status, null, null, "retry");
  const refused = (body: unknown, status: number, fallback: string | undefined, write: boolean): UiRequestFailure => {
    const fields = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    // A write may be accepted before the Host reports a subsequent failure. Without a code or step the reply cannot prove refusal.
    const code = text(fields.code), recovery = text(fields.recovery) ?? (write && !code ? "check_result" : null);
    const message = text(fields.error) ?? (recovery === "check_result" ? unknownMessage() : (fallback ?? defaultMessage()));
    return failure(message, code ?? codes.uncoded, status, text(fields.call_id) ?? text(fields.diagnostic_id), body, recovery);
  };
  const writeHeaders = (key?: string): Record<string, string> => ({
    "content-type": "application/json",
    [pageSessionHeader]: ports.token(),
    "x-molis-work-idempotency-key": key ?? ports.newKey(),
  });

  let writes = 0;
  const waiting = new Set<(ok: boolean) => void>();
  function finished(ok: boolean) {
    writes--;
    for (const notify of waiting) notify(ok);
  }
  function waitForWrites(): Promise<void> {
    if (!writes) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const notify = (ok: boolean) => {
        if (!ok) {
          waiting.delete(notify);
          reject(new Error("Write did not complete"));
        } else if (!writes) {
          // Let a serial edit start its next request, even through several promise continuations.
          setTimeout(() => { if (!writes && waiting.delete(notify)) resolve(); }, 0);
        }
      };
      waiting.add(notify);
    });
  }
  function track<T>(result: Promise<T>, accepted?: (value: T) => boolean): Promise<T> {
    writes++;
    void result.then(
      value => finished(!accepted || accepted(value)),
      error => finished((error as { name?: string } | null)?.name === "AbortError"),
    );
    return result;
  }
  function trackWrite<T extends { readonly ok: boolean }>(operation: Promise<T>) {
    return track(operation, reply => reply.ok);
  }
  function call(url: string, init: UiRequestInit = {}): Promise<unknown> {
    const method = init.method ?? (init.body === undefined && init.file === undefined ? "GET" : "POST");
    const write = method !== "GET" && !init.readOnly;
    const result = send(url, init, method, write);
    if (!write || init.waitOnQuit === false) return result;
    // A form may need to read the raw conflict response itself.
    return init.as === "response" ? trackWrite(result as Promise<Response>) : track(result);
  }

  async function send(url: string, init: UiRequestInit, method: string, write: boolean): Promise<unknown> {
    const as = init.as ?? "json";
    const read = method === "GET";
    let target: URL | null = null;
    try { target = new URL(url, ports.origin); } catch { target = null; }
    if (!target || target.origin !== ports.origin) throw failure(init.fallback ?? defaultMessage(), codes.crossOrigin, 0, null, null);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) if (!controlHeaders.includes(name.toLowerCase())) headers[name] = value;
    const language = ports.language?.();
    if (language && !Object.keys(headers).some(name => name.toLowerCase() === "accept-language")) headers["accept-language"] = language;
    if (!read) Object.assign(headers, writeHeaders(init.key));
    else {
      Object.assign(headers, ports.readHeaders?.());
      if (init.control) headers[pageSessionHeader] = ports.token();
    }
    const options: UiFetchInit = { method, headers, cache: "no-store" };
    if (init.signal) options.signal = init.signal;
    if (init.keepalive) options.keepalive = true;
    if (!read && init.file !== undefined) { options.body = init.file; headers["content-type"] = init.file.type || "application/octet-stream"; }
    else if (!read && init.body !== undefined) options.body = JSON.stringify(init.body);

    let response: Response;
    let answer = "";
    try {
      let intercepted: Promise<Response> | null | undefined;
      if (ports.intercept) {
        init.scope?.assertCurrent(init.signal);
        let interceptOptions = options;
        const scopeSignal = init.scope && "signal" in init.scope ? (init.scope as { readonly signal?: AbortSignal }).signal : undefined;
        if (scopeSignal) {
          const combined = init.signal && typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
            ? AbortSignal.any([scopeSignal, init.signal])
            : (init.signal ?? scopeSignal);
          interceptOptions = { method: options.method, headers: options.headers, cache: options.cache, signal: combined };
          if (options.body !== undefined) interceptOptions.body = options.body;
          if (options.keepalive !== undefined) interceptOptions.keepalive = options.keepalive;
        }
        intercepted = ports.intercept(target.href, interceptOptions);
      }
      response = await (intercepted ?? (init.scope ? init.scope.fetch(target.href, options) : ports.fetch(target.href, options)));
      if (as !== "response") answer = await response.text();
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") throw error;
      throw noAnswer(0, write);
    }
    init.scope?.assertCurrent(init.signal);
    if (as === "response") return response;
    if (response.ok || init.accept?.includes(response.status)) {
      if (as === "text") return answer;
      try { return answer === "" ? null : JSON.parse(answer); } catch {
        throw invalidResponse(response.status, write, init.fallback, answer);
      }
    }
    let body: unknown = null;
    if (answer !== "") {
      try { body = JSON.parse(answer); } catch { body = answer; }
    }
    throw refused(body, response.status, init.fallback, write);
  }

  async function stream(url: string, init: UiStreamRequestInit = {}): Promise<unknown> {
    const response = await call(url, { ...init, method: "POST", as: "response", waitOnQuit: false }) as Response;
    const write = !init.readOnly;
    const invalid = () => invalidResponse(response.status, write, init.fallback);
    const interrupted = () => noAnswer(response.status, write);
    const current = () => { init.signal?.throwIfAborted(); init.scope?.assertCurrent(init.signal); };
    current();
    if (!response.ok) {
      let raw: string;
      try { raw = await response.text(); } catch (error) {
        current(); if ((error as { name?: string } | null)?.name === "AbortError") throw error; throw interrupted();
      }
      current();
      let body: unknown = null;
      if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
      throw refused(body, response.status, init.fallback, write);
    }
    if (!response.body) throw interrupted();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "", terminal: Record<string, unknown> | null = null;
    const consume = (line: string) => {
      if (!line.trim()) return;
      current();
      if (terminal) throw invalid();
      let value: unknown;
      try { value = JSON.parse(line); } catch { throw invalid(); }
      if (!value || typeof value !== "object") throw invalid();
      const event = value as Record<string, unknown>;
      if (event.type === "progress" && typeof event.stage === "string" && typeof event.progress === "number"
        && (event.text_delta === undefined || typeof event.text_delta === "string")) {
        init.onProgress?.({ stage: event.stage, progress: event.progress, ...(event.text_delta === undefined ? {} : { text_delta: event.text_delta }) });
      } else if (event.type === "result" && Object.hasOwn(event, "result")) terminal = event;
      else if (event.type === "error" && typeof event.status === "number" && typeof event.code === "string" && typeof event.error === "string") terminal = event;
      else throw invalid();
    };
    try {
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try { chunk = await reader.read(); }
        catch (error) { current(); if ((error as { name?: string } | null)?.name === "AbortError") throw error; throw interrupted(); }
        current();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split("\n"); buffer = lines.pop()!;
        for (const line of lines) consume(line);
      }
      buffer += decoder.decode(); consume(buffer); current();
      const last = terminal as Record<string, unknown> | null;
      if (!last) throw interrupted();
      if (last.type === "error") throw refused(last, last.status as number, init.fallback, write);
      return last.result;
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  return Object.assign(call, { stream, waitForWrites, trackWrite, headers: writeHeaders, token: () => ports.token() }) as UiRequestCall & { trackWrite: typeof trackWrite };
}

/**
 * What a person sees of a failure, and the button that copies its diagnostic ID. The ID is the first eight characters of the
 * call's ID (the Host's `shortCallId`); the button carries the whole ID, which is what the diagnostics page looks up.
 * A toast with an ID stays about eight seconds and is held while it is pointed at or has focus; one timer per target. The
 * hold does not wait for a `focusout` from a node that is removed (an engine may send none, and the desktop shell's WebKit
 * is one that might not): the toast holds only its text and its button, so putting a new message on it drops the focus hold,
 * and a message with no button, which takes no pointer, drops the pointer hold. A refused copy shows the whole ID on the
 * button, so it can be copied by hand. The click handler listens while the event goes down (capture), so a dialog or panel
 * that stops a click on its way up cannot take the button away. A word space parts a message from the button after it: in a
 * block box (a form's error line) it is the gap and the place to wrap, and in the flex toast it collapses so the toast's own gap
 * stays the only one; with no button nothing follows the message. After it comes the one next step the failure names
 * (`recovery`), when there is one to offer: a link to the model settings or the service connections, which the platform owns,
 * or a button for a step the caller carries out (`UiFailureSteps`); a step the caller did not give is not offered. The two settings
 * addresses are written here because the body cannot import: tests/ui-request-client.test.ts holds them to `ACTION_RECOVERY_SETTINGS`. A toast with a
 * step stays like one with an ID, and hiding it takes both away, so nothing hidden stays reachable by keyboard. Pressing a step the
 * page carries out takes the toast away first: it said what is now being done again, and would lie over the page while pointed at;
 * a step that fails shows its own. `molisToast` says its words on the same node and tells it so (`molis:toast-taken`): from then on the
 * node is the later one's, and nothing of the earlier one (its time, a hold, its controls) touches it. (No comments inside: the body ships as page script.)
 */
export function createUiFailureView(ports: UiFailureViewPorts): UiFailureView & { install(doc: UiViewDocument): void; cancelToast(target: UiToastTarget): void } {
  const named = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
  const idOf = (error: unknown): string => (named(error) && typeof error.callId === "string" ? error.callId : "");
  const label = (id: string): string => ports.readText("common.request-client.diagnostic-id-id", { id: id.slice(0, 8) });
  const text = (error: unknown, fallback?: string): string => {
    if (named(error) && error.name === "AbortError") return "";
    if (named(error) && error.name === "Error" && typeof error.message === "string" && error.message !== "") return error.message;
    return fallback ?? ports.readText("common.request-client.can-t-do-that-right-now-try-again");
  };
  const handlers = new WeakMap<object, () => void>();
  const stepOf = (error: unknown): string => (named(error) && typeof error.recovery === "string" ? error.recovery : "");
  const stepControl = (step: string, surface: "page" | "toast", steps?: UiFailureSteps): UiViewElement | null => {
    const href = step === "open_model_settings" ? "/settings/models" : step === "reconnect" ? "/settings/connections" : "";
    const run = step === "retry" ? steps?.retry ?? steps?.read_again : step === "retry_save" ? steps?.retry_save : step === "check_result" ? steps?.check_result
      : step === "adjust_materials" ? steps?.adjust_materials : undefined;
    if (href === "" && !run) return null;
    const words = step === "open_model_settings" ? ports.readText("common.recovery.open-model-settings")
      : step === "reconnect" ? ports.readText("common.recovery.reconnect") : step === "retry" ? ports.readText("common.recovery.retry")
      : step === "retry_save" ? ports.readText("common.recovery.retry-save") : step === "check_result" ? ports.readText("common.recovery.check-result")
      : ports.readText("common.recovery.adjust-materials");
    const control = ports.createElement(href === "" ? "button" : "a");
    control.setAttribute("class", href && surface === "page" ? "mw-btn mw-btn--primary mw-btn--sm" : "mw-btn mw-btn--secondary mw-btn--sm");
    control.setAttribute("data-molis-failure-step", step);
    if (href === "") { control.setAttribute("type", "button"); handlers.set(control, run!); } else control.setAttribute("href", href);
    control.textContent = words;
    return control;
  };
  const place = (target: UiFailureTarget, surface: "page" | "toast", error: unknown, fallback?: string, steps?: UiFailureSteps): UiViewElement[] => {
    const message = text(error, fallback);
    const id = idOf(error);
    const step = message === "" ? null : stepControl(stepOf(error) || (steps?.read_again ? "retry" : ""), surface, steps);
    target.textContent = (id !== "" || step) && message !== "" ? message + " " : message;
    // Keep a page's recovery and copy action together below the explanation. A toast
    // already lays out its controls and removes them individually when it expires.
    let actions = target;
    if (step && surface === "page") {
      const row = ports.createElement("span");
      row.setAttribute("class", "mw-failure-actions");
      target.append(row);
      actions = row;
    }
    if (step) actions.append(step);
    if (id === "") return step ? [step] : [];
    if (step) actions.append(" ");
    const button = ports.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("class", "mw-btn mw-btn--link mw-btn--sm");
    button.setAttribute("data-molis-call-id", id);
    button.setAttribute("aria-label", ports.readText("common.request-client.copy-diagnostic-id-id", { id: id.slice(0, 8) }));
    button.textContent = label(id);
    actions.append(button);
    return step ? [step, button] : [button];
  };

  interface ToastState { timer: unknown; controls: UiViewElement[]; ms: number; pausable: boolean; pointed: boolean; focused: boolean; live: boolean; onHide?: () => void; arm(): void; hide(): void }
  const toasts = new WeakMap<UiToastTarget, ToastState>();
  const watch = (target: UiToastTarget): ToastState => {
    const hide = () => {
      if (state.timer !== null) ports.clearTimeout(state.timer);
      state.timer = null; state.live = state.pointed = state.focused = false;
      target.classList.remove("is-visible");
      target.style.pointerEvents = "";
      for (const control of state.controls) control.remove();
      state.controls = [];
      const done = state.onHide;
      state.onHide = undefined;
      done?.();
    };
    const state: ToastState = {
      timer: null, controls: [], ms: 0, pausable: false, pointed: false, focused: false, live: false, hide,
      arm() {
        if (state.timer !== null) ports.clearTimeout(state.timer);
        state.timer = state.live && !(state.pausable && (state.pointed || state.focused)) ? ports.setTimeout(hide, state.ms) : null;
      },
    };
    const track = (type: string, change: () => void) => target.addEventListener(type, () => { change(); state.arm(); });
    track("mouseenter", () => { state.pointed = true; });
    track("mouseleave", () => { state.pointed = false; });
    track("focusin", () => { state.focused = true; });
    track("focusout", () => { state.focused = false; });
    target.addEventListener("molis:toast-taken", () => {
      if (state.timer !== null) ports.clearTimeout(state.timer);
      state.timer = null; state.live = state.pointed = state.focused = false; state.controls = [];
    });
    toasts.set(target, state);
    return state;
  };
  const toast = (target: UiToastTarget, error: unknown, fallback?: string, options?: UiToastOptions & { readonly onHide?: () => void }): void => {
    const state = toasts.get(target) ?? watch(target);
    state.focused = false;
    state.onHide = options?.onHide;
    state.controls = place(target, "toast", error, fallback, options?.steps);
    for (const control of state.controls) {
      const run = handlers.get(control);
      if (run) handlers.set(control, () => { state.hide(); run(); });
    }
    state.pausable = state.controls.length > 0;
    if (!state.pausable) state.pointed = false;
    state.live = true;
    state.ms = state.pausable ? 8000 : (options?.ms ?? 2600);
    target.classList.add("is-error");
    target.classList.add("is-visible");
    target.style.pointerEvents = state.pausable ? "auto" : "";
    state.arm();
  };

  const cancelToast = (target: UiToastTarget): void => {
    const state = toasts.get(target);
    if (!state) return;
    if (state.timer !== null) ports.clearTimeout(state.timer);
    state.timer = null; state.live = state.pointed = state.focused = false;
    state.onHide = undefined;
    state.controls = [];
  };

  const install = (doc: UiViewDocument): void => {
    if (doc.documentElement.dataset.molisCallCopy) return;
    doc.documentElement.dataset.molisCallCopy = "1";
    doc.addEventListener("click", (event) => {
      const origin = event.target as { closest?: (selector: string) => UiViewElement | null } | null;
      const step = origin?.closest?.("[data-molis-failure-step]") ?? null;
      const run = step ? handlers.get(step) : undefined;
      if (run) { run(); return; }
      const button = origin?.closest?.("[data-molis-call-id]") ?? null;
      const id = button?.getAttribute("data-molis-call-id");
      if (!button || !id) return;
      const flash = (shown: string) => { button.textContent = shown; ports.setTimeout(() => { button.textContent = label(id); }, 1500); };
      ports.copy(id).then(() => flash(ports.readText("common.request-client.copied")), () => flash(ports.readText("common.request-client.could-not-copy") + " " + id));
    }, true);
  };

  return { text, show: (target, error, fallback, steps) => { place(target, "page", error, fallback, steps); }, toast, cancelToast, install };
}

/**
 * The page program: builds both halves from the page's own fetch, origin, meta tag, `crypto`, text reader and clipboard,
 * installs the copy handler, and publishes the result as `molisWorkRequest`. `molisWorkControlHeaders` stays as the
 * headers-only entrance of the same helper for the callers that have not moved yet; the name is historical — what it returns is
 * the page-session proof (`x-molis-work-page-session`) plus a fresh idempotency key, never the Host's control credential. Runs once per page. The page budget counts
 * every byte of the Workbench program, so the factories go in without the compiler's indentation: a line's leading blanks are
 * all that is taken out, which is safe because nothing in them spans lines inside a string (they have no template literal).
 */
const compact = (source: string): string => source.replace(/\n[ \t]+/g, "\n");
export const UI_REQUEST_CLIENT_SCRIPT = /* @__PURE__ */ (() => `
;(() => {
  if (globalThis.molisWorkRequest) return;
  const readText = (key, values) => globalThis.t.text(key, values);
  const call = (${compact(createUiRequest.toString())})({
    fetch: (input, init) => fetch(input, init), origin: location.origin,
    intercept: (input, init) => globalThis.molisWorkUiTransport?.(input, init),
    token: () => document.querySelector('meta[name="molis-work-page-session"]')?.content || "",
    readHeaders: () => ({"x-molis-work-page-session": document.querySelector('meta[name="molis-work-page-session"]')?.content || ""}),
    language: () => document.documentElement.lang,
    newKey: () => crypto.randomUUID(), readText,
  }, ${JSON.stringify(UI_HOST_CLIENT_CODES)});
  const view = (${compact(createUiFailureView.toString())})({
    createElement: (tag) => document.createElement(tag), readText,
    copy: (text) => Promise.resolve().then(() => navigator.clipboard.writeText(text)),
    setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: (id) => clearTimeout(id),
  });
  view.install(document);
  globalThis.molisWorkRequest = Object.assign(call, { text: view.text, show: view.show, cancelToast: view.cancelToast, toast: (target, error, fallback, options) => { globalThis.__molisCancelHostToast?.(target); const hostOwned = target instanceof HTMLElement && target.hasAttribute("data-molis-host-toast"); const nextOptions = hostOwned ? { ...options, onHide: () => { target.hidden = true; target.classList.remove("is-error"); delete target.dataset.mwState; options?.onHide?.(); } } : options; if (hostOwned) target.hidden = false; view.toast(target, error, fallback, nextOptions); if (target instanceof Element) target.setAttribute("data-mw-state", "failed"); } });
  globalThis.molisWorkControlHeaders ??= call.headers;
})();
`)();
