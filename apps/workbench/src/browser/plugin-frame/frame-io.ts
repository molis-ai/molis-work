import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { MATERIAL_PASTED_FIELD_HEADER, PAGE_PRESS_HEADER, PLUGIN_PAGE_PRESS_HEADER, type UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { editedInputs, watchTypedInputs } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { escapeHtml as escape, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FramePageSource } from "../../declared-stages.js";
import { appearanceRef, type AppearanceProjection } from "../appearance-view.js";
import { flushTypedDrafts, pageDraftStore } from "../browser-utils.js";
import type { TakeInteractionCredential } from "./interaction-credential.js";
import { followsShared, sharedStream } from "./shared-streams.js";
import type { FrameAnswer, FrameDown, FrameFetch, FramePack, FrameRequest, FrameScope, FrameUp } from "./types.js";

/* ─── Document & CSP policy ─── */

interface FramePage extends FramePageSource {
  readonly styles: readonly string[];
}

export function framePage(root: HTMLElement): FramePage | undefined {
  const source = root.querySelector(":scope > script[data-plugin-initial]");
  return source ? JSON.parse(source.textContent) : undefined;
}

interface PlatformContent {
  readonly markup: string;
  readonly styles: readonly string[];
}

function platformContent(root: HTMLElement): PlatformContent {
  const source = root.querySelector(":scope > script[data-platform-content]");
  if (!source) throw new Error("Missing frame content");
  return JSON.parse(source.textContent);
}

/**
 * The frame can load only its own page program at its exact path, the frame runtime and the shared composer and terminal clients.
 * It cannot load another plugin's page code or make network requests. The one nested frame it may hold
 * is a `blob:` document the page made itself (a PDF it was handed, shown in place); that document keeps this frame's sandbox and policy, so
 * it runs no script of its own (C-10). Its sheets are the Host's assets and a code package's own `client.css` at its exact path, and what a
 * sheet loads (`url()`, `@import`) is held to the same lists: images and fonts from the Host's assets only, no other origin (C-04).
 */
export function framePolicy(origin: string, pack: Pick<FramePack, "bundle" | "static">, module?: string, style?: string): string {
  const script = origin + "/assets/molis-work-plugin-frame.js";
  // A source expression has no query: a file's exact path (matched with any query) is let in.
  const exact = (address: string) => new URL(address).origin + new URL(address).pathname;
  // A code package's page is its own module at its exact address, in place of a registered bundle; nothing wider is let in.
  const page = pack.static ? null : module ? exact(module) : origin + "/assets/molis-work-plugins/" + encodeURIComponent(pack.bundle) + ".js";
  const sources = page ? [script, origin + "/assets/molis-work-composer.js", origin + "/assets/molis-work-rich-text.js", origin + "/desktop/pty-client.js", page] : [script];
  // A code package's own stylesheet, at its exact address; nothing wider is let in.
  const sheet = !pack.static && style ? " " + exact(style) : "";
  return "default-src 'none'; script-src " + sources.join(" ") + "; style-src 'unsafe-inline' " + origin + "/assets/" + sheet + "; font-src " + origin
    + "/assets/; img-src data: blob: " + origin + "/assets/; connect-src 'none'; frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'";
}

export function frameDocument(root: HTMLElement, pack: FramePack, challenge: string, appearance?: AppearanceProjection, module?: string, page?: FramePage, style?: string): string {
  const origin = location.origin;
  const script = origin + "/assets/molis-work-plugin-frame.js", policy = framePolicy(origin, pack, module, style);
  const helpJson = root.querySelector(":scope > script[data-plugin-help]")?.textContent?.trim();
  const helpTag = helpJson ? `<script type="application/json" data-mw-help-declaration>${helpJson.replaceAll("<", "\\u003c")}</script>` : "";
  const settingsSlot = root.dataset.pluginSlot === "workbench.settings";
  const { styles, markup } = page ? {
    styles: page.styles,
    markup: `<section data-ui-client-root data-work-surface="${escape(pack.id)}"${settingsSlot ? "" : ' class="desktop-work-surface plugin-stage-shell"'}></section>`,
  } : platformContent(root);
  // A code package's own sheet comes last, over the platform's; it is linked as CORS (`crossorigin`), so the Host sees the frame's load.
  const ownSheet = !pack.static && style ? `<link rel="stylesheet" crossorigin="anonymous" href="${escape(style)}">` : "";
  const headLinks = styles.map(name => `<link rel="stylesheet" href="${origin}/assets/molis-work-plugins/${encodeURIComponent(name)}.css">`).join("") + ownSheet;
  const dataset = document.documentElement.dataset;
  const device = [["theme", dataset.theme], ["resolved-theme", dataset.resolvedTheme], ["density", dataset.density],
    ["terminal-theme", dataset.terminalTheme], ["resolved-terminal-theme", dataset.resolvedTerminalTheme], ["window-active", dataset.windowActive]];
  const snapshot = appearance?.snapshot;
  const appearanceAttrs = snapshot ? [["ui-skin", appearanceRef(snapshot.skin)], ["ui-font", appearanceRef(snapshot.font.scheme)],
    ["ui-mono", appearanceRef(snapshot.font.mono)]] : [];
  const attributes = [...device, ...appearanceAttrs].map(([name, value]) => value ? ` data-${name}="${escape(value)}"` : "").join("")
    + (document.documentElement.hasAttribute("data-craft-still") ? " data-craft-still" : "");
  const sheet = appearance?.stylesheet ? `<link rel="stylesheet" data-ui-appearance-sheet href="${escape(new URL(appearance.stylesheet, origin).href)}">` : "";
  const featureLinks = (pack.styleFeatures ?? [])
    .map(feature => `<link rel="stylesheet" href="${escape(origin + "/assets/molis-work-plugins/feature-" + encodeURIComponent(feature) + ".css")}">`)
    .join("");
  // The workbench already fits the frame to the input column and sets --page to var(--paper). An independent settings window owns its own gutters and --page ground.
  const inWorkbench = settingsSlot && Boolean(document.body?.classList.contains("immersive-workbench"));
  const settingsInset = inWorkbench ? "0" : "clamp(24px,4vw,56px)";
  const settingsGround = inWorkbench ? "--page:var(--paper);" : "";
  // A page stands on the window's ground, or on the embedded object or side card that holds its frame, and paints none of its own.
  // While it loads, the workbench's ring shows through it.
  const baseCss = settingsSlot
    ? `html{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:var(--ink)}body{margin:0;width:100%;height:100%;box-sizing:border-box;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:36px ${settingsInset} 48px;${settingsGround}background:transparent;color:var(--ink);container:plugin-stage / inline-size}@media(max-width:480px){body{padding-top:24px}}body>:is([data-work-surface],[data-ui-client-root]){position:relative;width:100%;max-width:760px;height:auto;min-width:0;margin-inline:0}body[hidden],body>:is([data-work-surface],[data-ui-client-root])[hidden]{display:none}`
    : "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:var(--ink)}body{container:plugin-stage / inline-size}body>:is([data-work-surface],[data-ui-client-root]){position:relative;width:100%;height:100%;min-width:0}body[hidden],body>:is([data-work-surface],[data-ui-client-root])[hidden]{display:none}";
  return '<!doctype html><html lang="' + escape(document.documentElement.lang) + '"' + attributes + '><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
    + escape(policy) + '"><meta name="molis-work-frame-parent" content="' + escape(origin) + '"><meta name="molis-work-frame-mount" content="' + escape(challenge)
    + '"><link rel="stylesheet" href="' + origin + '/assets/molis-work-plugin-base.css">' + sheet + '<style>' + baseCss + '</style>' + featureLinks + headLinks + '</head><body class="' + (settingsSlot ? 'settings-page project-preferences-page' : 'immersive-workbench') + '">'
    + (document.querySelector("svg.icon-sprite")?.outerHTML ?? "") + markup + helpTag + (!pack.static ? '<script src="' + origin + '/assets/molis-work-rich-text.js"></script>' : "") + '<script src="' + script + '"></script></body></html>';
}

/* ─── Fetch IPC bridge ─── */

interface PendingFetch {
  resolve(response: Response): void; reject(error: Error): void; signal: AbortSignal; abort(): void;
  stream?: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
}
/** A fetch-shaped IPC client. Network access is disabled by the child document's CSP. */
export function createFrameFetch(port: MessagePort, origin: string, takeCredential?: TakeInteractionCredential): typeof fetch {
  const pending = new Map<number, PendingFetch>(); let sequence = 0;
  const finish = (id: number, error?: Error) => {
    const entry = pending.get(id); if (!entry) return;
    pending.delete(id); entry.signal.removeEventListener("abort", entry.abort);
    if (error) { entry.reject(error); entry.stream?.error(error); } else entry.stream?.close();
  };
  port.addEventListener("message", (event: MessageEvent<FrameAnswer>) => {
    const message = event.data, entry = pending.get(message.id); if (!entry) return;
    if (message.type === "response") {
      const body = [204, 205, 304].includes(message.status) ? null : new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) { entry.stream = controller; },
        pull() { port.postMessage({ type: "pull", id: message.id }); },
        cancel() { entry.abort(); },
      });
      entry.resolve(new Response(body, { status: message.status, statusText: message.statusText, headers: message.headers }));
      if (!body) finish(message.id);
    } else if (message.type === "chunk") entry.stream?.enqueue(new Uint8Array(message.bytes));
    else if (message.type === "end") finish(message.id);
    else if (message.type === "fetch-error") finish(message.id, new Error(message.message));
  });
  port.start();
  addEventListener("pagehide", () => { for (const entry of pending.values()) entry.abort(); });
  return async (input, init) => {
    const request = new Request(input instanceof Request ? input : new URL(String(input), origin), init);
    request.signal.throwIfAborted();
    const credential = request.headers.has(PAGE_PRESS_HEADER) ? takeCredential?.() : undefined;
    request.headers.delete(PAGE_PRESS_HEADER);
    const body = ["GET", "HEAD"].includes(request.method) ? null : await request.arrayBuffer();
    request.signal.throwIfAborted();
    return new Promise<Response>((resolve, reject) => {
      const id = ++sequence, abort = () => { port.postMessage({ type: "abort", id }); finish(id, request.signal.reason || new DOMException("Cancelled", "AbortError")); };
      pending.set(id, { resolve, reject, signal: request.signal, abort });
      request.signal.addEventListener("abort", abort, { once: true });
      port.postMessage({ type: "fetch", id, url: request.url, method: request.method, headers: [...request.headers], body, ...(credential === undefined ? {} : { credential }) } satisfies FrameFetch, body ? [body] : []);
    });
  };
}

const DEFAULT_JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i;

function rawRequestBlob(bytes: ArrayBuffer, contentType: string): Blob {
  const blob = new Blob([bytes], { type: contentType });
  // WHATWG File API lowercases `blob.type`, which corrupts case-sensitive `multipart/form-data; boundary=...` values.
  if (blob.type !== contentType) {
    Object.defineProperty(blob, "type", { value: contentType, enumerable: true, configurable: true });
  }
  return blob;
}

/**
 * Decodes a bridged plugin-frame request body without crashing on non-JSON payloads (`FormData`, `Blob`,
 * `URLSearchParams`, `text/plain`, or raw binary buffers) and without silently rewriting explicit
 * `+json` / parameterized JSON or non-JSON `Content-Type` headers (including empty-body writes).
 * Only plain `application/json` (or omitted `Content-Type` with valid JSON) uses `molisWorkRequest`'s JSON `body` slot.
 */
export function frameRequestPayload(
  rawBody: ArrayBuffer | null | undefined,
  contentType: string | undefined,
): { body?: unknown; file?: Blob } {
  const trimmed = contentType?.trim();
  if (!rawBody || !rawBody.byteLength) {
    if (trimmed && !DEFAULT_JSON_CONTENT_TYPE.test(trimmed)) {
      return { file: rawRequestBlob(new ArrayBuffer(0), trimmed) };
    }
    return {};
  }
  if (!trimmed || DEFAULT_JSON_CONTENT_TYPE.test(trimmed)) {
    try {
      return { body: JSON.parse(new TextDecoder().decode(rawBody)) };
    } catch {
      return { file: rawRequestBlob(rawBody, trimmed || "application/octet-stream") };
    }
  }
  return { file: rawRequestBlob(rawBody, trimmed) };
}

interface ActiveFetch { controller: AbortController; reader?: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>; reading: boolean }
/** The owner uses its existing request helper; the child's idempotency keys are namespaced to this page. */
type PresentationStage = { root: HTMLElement; pluginId: string; actionPath: string };

/** Only the Host's accepted command can name an announcement for this installation's mounted stage. */
function dispatchPluginAnnouncement(stage: PresentationStage, method: string, url: URL, response: Response): void {
  const announcement = response.headers.get("x-molis-plugin-event");
  if (response.ok && method === "POST" && url.pathname === stage.actionPath && announcement && /^[a-z][a-z0-9-]{0,63}$/.test(announcement)) {
    stage.root.dispatchEvent(new CustomEvent("plugin:" + stage.pluginId + "/" + announcement));
  }
}

export function frameRequests(port: MessagePort, pageId: string, scope: FrameScope,
  stage: PresentationStage, takePasted?: (text: string) => boolean, refused?: (failure: unknown) => void, pressed?: (credential: unknown) => boolean) {
  const active = new Map<number, ActiveFetch>();
  const send = (message: FrameAnswer, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  const fail = (id: number, error: unknown) => { stop(id); if (scope.alive) send({ type: "fetch-error", id, message: error instanceof Error ? error.message : "Request failed" }); };
  const stop = (id: number) => {
    const entry = active.get(id); active.delete(id); entry?.controller.abort();
    void entry?.reader?.cancel().catch(() => { /* The request was already cancelled. */ });
  };
  scope.own(() => { for (const id of active.keys()) stop(id); });
  return async (message: FrameRequest): Promise<void> => {
    if (message.type === "abort") { stop(message.id); return; }
    if (message.type === "pull") {
      const entry = active.get(message.id); if (!entry?.reader || entry.reading) return;
      entry.reading = true;
      try {
        scope.assertCurrent();
        const chunk = await entry.reader.read();
        scope.assertCurrent();
        if (!active.has(message.id)) return;
        if (chunk.done) { active.delete(message.id); send({ type: "end", id: message.id }); }
        else { const bytes = chunk.value.slice().buffer; send({ type: "chunk", id: message.id, bytes }, [bytes]); }
      } catch (error) { fail(message.id, error); }
      finally { entry.reading = false; }
      return;
    }
    if (message.type !== "fetch") return;
    const id = message.id;
    if (!Number.isSafeInteger(id) || active.has(id)) return;
    try {
      scope.assertCurrent();
      const url = new URL(message.url), method = message.method;
      if (url.origin !== location.origin || url.username || url.password || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error("Request refused");
      const headers: Record<string, string> = { "x-molis-plugin-page": pageId };
      // Only an absent key may get a fresh one. A malformed explicit key must never turn a retry into a new write.
      let key: string | null | undefined;
      let contentType: string | undefined, pastedField: string | undefined;
      for (const [name, value] of message.headers || []) {
        const lower = name.toLowerCase();
        if (lower === "accept" || lower === "last-event-id" && value.length <= 1024) headers[name] = value;
        else if (lower === "x-molis-work-idempotency-key" && method !== "GET") {
          key = key === undefined && typeof value === "string" && value.length <= 128 && value.trim() ? pageId + ":" + value : null;
        }
        else if (lower === MATERIAL_PASTED_FIELD_HEADER) pastedField = value;
        else if (lower === "content-type" && value.length <= 256 && !/[\r\n]/.test(value)) contentType = value;
      }
      const entry: ActiveFetch = { controller: new AbortController(), reading: false }; active.set(id, entry);
      const payload = frameRequestPayload(message.body, method === "GET" ? undefined : contentType);
      if (method === "POST" && pastedField && payload.body && typeof payload.body === "object" && Object.hasOwn(payload.body, pastedField)) {
        const value = (payload.body as Record<string, unknown>)[pastedField];
        if (typeof value === "string" && takePasted?.(value.trim())) headers[MATERIAL_PASTED_FIELD_HEADER] = pastedField;
      }
      // Only this shell can prove a press in the frame; what a page says of itself under this name is not passed on.
      if (method === "POST" && message.credential !== undefined && pressed?.(message.credential)) headers[PLUGIN_PAGE_PRESS_HEADER] = "1";
      const signal = AbortSignal.any([scope.signal, entry.controller.signal]);
      const response = key === null
        ? Response.json({ code: "actions.input_invalid", error: uiText.text("workbench.http.request-missing-valid-one-time-operation-key") }, { status: 400 })
        : followsShared(method, url) ? await sharedStream(url.href, headers, signal)
        : await molisWorkRequest<Response>(url.href, { method: method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE", headers,
          ...payload, key, as: "response", waitOnQuit: false, signal });
      scope.assertCurrent();
      if (!active.has(id)) return;
      dispatchPluginAnnouncement(stage, method, url, response);
      if (refused && response.status === 403) void response.clone().json().then(refused, () => { /* A refusal that is not the Host's JSON names no permission. */ });
      entry.reader = response.body?.getReader();
      send({ type: "response", id, status: response.status, statusText: response.statusText, headers: [...response.headers] });
      if (!entry.reader) { active.delete(id); send({ type: "end", id }); }
    } catch (error) { fail(id, error); }
  };
}

/* ─── Drafts & CAS storage ─── */

/** Resolves in a later task, after every microtask queued before it: what a settled draft call makes its page do next has run. */
const nextTask = () => new Promise<void>(resolve => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
  channel.port2.postMessage(null);
});

type PendingDraft = { room: boolean; key: string; write: boolean; cas: boolean; value?: string | null;
  resolve(value: { value: string | null; swapped?: boolean }): void; reject(error: Error): void };

type TeamInputField = HTMLInputElement | HTMLTextAreaElement;
const TEAM_INPUT_TYPES = new Set(["", "text", "email", "url", "tel", "number"]);

function controlTarget(fieldKey: string): { name: string; id?: string } {
  if (fieldKey.startsWith("\0")) {
    try {
      const parsed: unknown = JSON.parse(fieldKey.slice(1));
      if (Array.isArray(parsed) && typeof parsed[0] === "string") {
        return typeof parsed[1] === "string" ? { name: parsed[0], id: parsed[1] } : { name: parsed[0] };
      }
    } catch { /* Treat as a literal field name. */ }
  }
  return { name: fieldKey };
}

function trackTeamInputs(scope: FrameScope) {
  const originals = new WeakMap<TeamInputField, string>();
  type Edit = { field: TeamInputField; name: string; id: string; value: string; base: string };
  const edited = new Map<TeamInputField, Edit>();
  let typed: Edit | undefined;
  const beforeInput = (event: Event) => {
    const field = event.target;
    if (!event.isTrusted || !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
      && TEAM_INPUT_TYPES.has(field.type)) || field.readOnly || field.disabled) return;
    const previous = edited.get(field);
    if (!originals.has(field) || (previous && previous.value !== field.value)) {
      originals.set(field, field.value);
      edited.delete(field);
    }
    typed = undefined;
  };
  const onInput = (event: Event) => {
    const field = event.target;
    if (!event.isTrusted || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
    const base = originals.get(field);
    typed = base === undefined ? undefined : { field, name: field.name, id: field.id, value: field.value, base };
    if (typed) edited.set(field, typed);
  };
  document.addEventListener("beforeinput", beforeInput, true);
  document.addEventListener("input", onInput, true);
  scope.own(() => {
    document.removeEventListener("beforeinput", beforeInput, true);
    document.removeEventListener("input", onInput, true);
    edited.clear();
    typed = undefined;
  });
  const prune = () => {
    for (const [field, change] of edited) {
      if (!field.isConnected || field.value !== change.value) {
        edited.delete(field);
        originals.delete(field);
        if (typed?.field === field) typed = undefined;
      }
    }
  };
  const matchString = (text: string): string | undefined => {
    if (typed?.value === text) return typed.base;
    let matchedBase: string | undefined;
    for (const change of edited.values()) {
      if (change.value !== text) continue;
      if (matchedBase === undefined) matchedBase = change.base;
      else if (matchedBase !== change.base) return undefined;
    }
    return matchedBase;
  };
  return (room: boolean, _key: string, value: string | null | undefined) => {
    prune();
    let typedBase: string | undefined;
    let typedJson: true | undefined;
    const typedFields: { name: string; base: string }[] = [];
    if (!room && typeof value === "string") {
      typedBase = matchString(value);
      if (typedBase === undefined && edited.size) {
        try {
          const parsed: unknown = JSON.parse(value);
          if (typeof parsed === "string") {
            const base = matchString(parsed);
            if (base !== undefined) { typedBase = base; typedJson = true; }
          } else if (isRecord(parsed)) {
            const form = parsed as { fields?: unknown; original?: unknown };
            if (isRecord(form.fields)
              && isRecord(form.original)) {
              const fields = form.fields as Record<string, unknown>;
              const original = form.original as Record<string, unknown>;
              const used = new Set<TeamInputField>();
              for (const [name, current] of Object.entries(fields)) {
                if (typeof current !== "string" || !Object.hasOwn(original, name) || typeof original[name] !== "string") continue;
                const target = controlTarget(name);
                const matches = [...edited.values()].filter(change =>
                  !used.has(change.field) && change.name === target.name
                  && (target.id === undefined || change.id === target.id)
                  && current === change.value);
                if (!matches.length) continue;
                const picked = matches.length === 1 ? matches[0]! : matches.sort((a, b) => {
                  if (a.field.isConnected && b.field.isConnected && typeof a.field.compareDocumentPosition === "function") {
                    const pos = a.field.compareDocumentPosition(b.field);
                    if (pos & 4) return -1;
                    if (pos & 2) return 1;
                  }
                  return 0;
                })[0]!;
                used.add(picked.field);
                typedFields.push({ name, base: picked.base });
              }
            }
          }
        } catch { /* A plugin can use an opaque draft format of its own. */ }
      }
    }
    return { typedBase, typedJson, typedFields };
  };
}

export function childDrafts(port: MessagePort, scope: FrameScope, team = false, realtime = false): UiPageDrafts {
  const readTeamEdits = team ? trackTeamInputs(scope) : undefined;
  watchTypedInputs();
  let sequence = 0, issued = 0;
  const pending = new Map<number, PendingDraft>();
  const emptied = new Set<() => void>(), failures = new Set<string>();
  const refused = new Set<string>();
  const written = new Map<string, string>();
  let preparing = false, closed = false, draining = false, wasInert = false, handed = Promise.resolve(false);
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
    const { typedBase, typedJson, typedFields } = readTeamEdits?.(room, key, value) ?? { typedBase: undefined, typedJson: undefined, typedFields: [] };
    port.postMessage({ type: "draft", id, key, ...(room ? { room: true as const } : {}), ...(typedFields.length ? { typedFields } : {}), ...(typedBase === undefined ? {} : { typedBase }), ...(typedJson ? { typedJson } : {}), ...(value === undefined ? {} : { value }), ...(expected === undefined ? {} : { expected }) } satisfies FrameUp);
  });
  const overwritten = async (): Promise<boolean> => {
    const reads = [...written].map(([key, value]) => call(key, undefined, undefined, true).then(read => read.value !== value, () => true));
    return (await Promise.all(reads)).includes(true);
  };
  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      for (;;) {
        const round = rounds;
        const failed = await until(handed);
        if (!scope.alive || !preparing) return;
        if (round !== rounds) continue;
        if (failed) {
          for (const id of waiting) port.postMessage({ type: "draft-flushed", id, error: "Save failed" } satisfies FrameUp);
          waiting.clear();
          return;
        }
        await until(idle());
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
      if (closed) { if (refused.size) answer = { ...answer, edited: true }; refused.clear(); port.postMessage({ type: "draft-flushed", id, ...answer } satisfies FrameUp); return; }
      if (!preparing) {
        wasInert = document.body.inert;
        restart();
        const round = rounds;
        handed = flushTypedDrafts(document, event.data.quitting ? () => scope.alive && round === rounds : undefined).then(() => false, () => true);
      }
      preparing = true; document.body.inert = true;
      waiting.add(id); void drain();
      return;
    }
    if (event.data.type !== "draft-result") return;
    const entry = pending.get(event.data.id); pending.delete(event.data.id);
    if (entry?.write) {
      const error = event.data.error !== undefined, swapped = event.data.swapped === true;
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
  return { ...(team ? { teamRecovery: true as const } : {}), ...(team && realtime ? { room } : {}), read: async key => (await call(key)).value, write: async (key, value) => { await call(key, value); },
    compareAndSwap: async (key, expected, value) => (await call(key, value, expected)).swapped === true };
}

/** Cache identity comes from the server's page authorization, never from a child-supplied name or URL. */
export function pageDrafts(port: MessagePort, scope: FrameScope, storagePrefix: string,
  teamRequest?: (body: { room?: true; key: string; expected?: string | null; value?: string | null; typedBase?: string; typedJson?: true; typedFields?: { name: string; base: string }[] }) => Promise<{ value?: string | null; swapped?: boolean }>) {
  const store = pageDraftStore(storagePrefix + "drafts", () => scope.assertCurrent());
  return async (message: Extract<FrameUp, { type: "draft" }>): Promise<void> => {
    try {
      scope.assertCurrent();
      if (typeof message.key !== "string" || message.expected !== undefined && message.value === undefined) throw new Error("Draft refused");
      if (teamRequest) {
        const { id, key, room, value, expected, typedBase, typedJson, typedFields } = message;
        const result = await navigator.locks.request(storagePrefix + "draft:" + key, () => {
          scope.assertCurrent();
          return teamRequest({ key, ...(room ? { room } : {}), ...(value === undefined ? {} : { value }), ...(expected === undefined ? {} : { expected }),
            ...(typedBase === undefined ? {} : { typedBase }), ...(typedJson ? { typedJson } : {}), ...(typedFields ? { typedFields } : {}) });
        });
        scope.assertCurrent();
        port.postMessage({ type: "draft-result", id, value: value ?? result.value ?? null, swapped: result.swapped } satisfies FrameDown);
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
