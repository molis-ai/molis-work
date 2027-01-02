import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget, PluginRefreshOutput, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PageRefreshScope, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { UI_HOST_CLIENT_CODES, type OpenRecordRequest, type UiPageData, type UiPageQuery, type UiPageView, type UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { createOpenRecordHandler, markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { closeTaskFloatContent, forgetTaskFloatContent, openTaskFloatContent } from "../work-line-layout.js";
import { framePage } from "./frame-io.js";
import { childEmbeds } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId } from "./port-rpc.js";
import { childSurfaceSlots } from "./review-slots.js";
import type { FrameDown, FramePack, FrameReadError, FrameScope, FrameUp } from "./types.js";

/* ─── Open-record & locate-text relay ─── */

export interface OpenRecordAsk {
  readonly root?: HTMLElement | null;
  readonly surface: string;
  readonly view?: string;
  readonly request: OpenRecordRequest;
  readonly signal?: AbortSignal;
  reply(shown: boolean): void;
}
interface LocateTextAsk {
  readonly root?: HTMLElement | null;
  readonly surface: string;
  readonly text: string;
  reply(found: boolean): void;
}

const shortText = (value: unknown, max: number) => typeof value === "string" && value.length <= max ? value : undefined;

function plainOpenRequest(value: OpenRecordRequest): OpenRecordRequest | null {
  const reason = value?.reason;
  if (reason !== "search" && reason !== "restore" && reason !== "link") return null;
  const kind = shortText(value.kind, 200), id = shortText(value.id, 1000), text = shortText(value.text, 200);
  return { reason, ...(kind ? { kind } : {}), ...(id ? { id } : {}), ...(text ? { text } : {}) };
}

export function pageOpenRecords(port: MessagePort, scope: FrameScope, root: HTMLElement, pack: FramePack, visible: () => boolean, ready: Promise<void>) {
  const pending = new Map<number, (shown: boolean) => void>(), pendingLocate = new Map<number, (found: boolean) => void>();
  const targetsPage = (ask: OpenRecordAsk | LocateTextAsk) => ask.root === undefined
    ? ask.surface === pack.id : ask.root === root && ask.surface === root.dataset.workSurface;
  let sequence = 0;
  scope.own(() => {
    for (const reply of [...pending.values()]) reply(false); pending.clear();
    for (const reply of pendingLocate.values()) reply(false); pendingLocate.clear();
  });
  scope.listen(document, "molis-work:open-record", event => {
    const ask = (event as CustomEvent<OpenRecordAsk>).detail;
    if (event.defaultPrevented || !ask || !targetsPage(ask) || (ask.view && pack.view_id && ask.view !== pack.view_id)
      || !root.isConnected || !visible() || typeof ask.reply !== "function") return;
    const request = plainOpenRequest(ask.request);
    if (!request) return;
    event.preventDefault();
    const place = ask.root?.dataset.paneTab, current = () => scope.alive && ask.root?.dataset.paneTab === place;
    const id = ++sequence;
    const signal = ask.signal && typeof ask.signal.addEventListener === "function" && typeof ask.signal.aborted === "boolean" ? ask.signal : undefined;
    let posted = false;
    const withdraw = () => {
      if (!pending.has(id)) return;
      if (posted && scope.alive) port.postMessage({ type: "open-record-cancel", id } satisfies FrameDown);
      pending.get(id)?.(false);
    };
    pending.set(id, shown => { pending.delete(id); signal?.removeEventListener("abort", withdraw); ask.reply(shown && current()); });
    signal?.addEventListener("abort", withdraw, { once: true });
    void ready.then(() => {
      if (!pending.has(id)) return;
      if (signal?.aborted || !current() || !visible()) { withdraw(); return; }
      posted = true; port.postMessage({ type: "open-record", id, request } satisfies FrameDown);
    }, () => undefined);
  });
  scope.listen(document, "molis-work:locate-text", event => {
    const ask = (event as CustomEvent<LocateTextAsk>).detail;
    if (event.defaultPrevented || !ask || !targetsPage(ask) || !root.isConnected || !visible() || typeof ask.text !== "string" || typeof ask.reply !== "function") return;
    const text = ask.text.trim(); if (!text) return;
    event.preventDefault();
    const id = ++sequence; pendingLocate.set(id, ask.reply);
    void ready.then(() => { if (scope.alive) port.postMessage({ type: "locate-text", id, text } satisfies FrameDown); }, () => undefined);
  });
  return (message: Extract<FrameUp, { type: "open-record-result" | "locate-text-result" }>) => {
    if (message.type === "locate-text-result") {
      const reply = pendingLocate.get(message.id); pendingLocate.delete(message.id); reply?.(message.found === true); return;
    }
    pending.get(message.id)?.(message.shown === true);
  };
}

export function childOpenRecords(
  port: MessagePort, scope: FrameScope,
  select: (detail: { itemId: string; quiet: boolean }, signal?: AbortSignal) => Promise<boolean>,
  root?: HTMLElement,
) {
  const records = createOpenRecordHandler(scope.signal);
  let registered: (() => void) | undefined;
  const asks = new Map<number, AbortController>();
  return {
    onOpenRecord(handler: Parameters<typeof records.onOpenRecord>[0]): () => void {
      const off = records.onOpenRecord(handler);
      const mine = () => { off(); if (registered === mine) registered = undefined; };
      registered = mine; return mine;
    },
    receive(message: Extract<FrameDown, { type: "open-record" }>) {
      const { request } = message, ask = new AbortController();
      asks.set(message.id, ask);
      const shown = registered ? records.receive(request)
        : typeof request.id === "string" && request.id ? select({ itemId: request.id, quiet: request.reason === "restore" }, ask.signal) : Promise.resolve(false);
      void shown.then(answer => { asks.delete(message.id); if (!ask.signal.aborted) port.postMessage({ type: "open-record-result", id: message.id, shown: answer } satisfies FrameUp); });
    },
    cancel(message: Extract<FrameDown, { type: "open-record-cancel" }>) { asks.get(message.id)?.abort(); asks.delete(message.id); },
    locate(message: Extract<FrameDown, { type: "locate-text" }>) {
      const target = root ?? (typeof document !== "undefined" ? document.body : undefined);
      const text = typeof message.text === "string" ? message.text.trim() : "";
      const found = Boolean(target && text && markRecordText(target, text, { signal: scope.signal }));
      if (found && typeof document !== "undefined") {
        const lower = text.toLowerCase();
        document.documentElement.dataset.searchHit = lower;
        const clear = () => { if (typeof document !== "undefined" && document.documentElement.dataset.searchHit === lower) delete document.documentElement.dataset.searchHit; };
        const timer = setTimeout(clear, 6000);
        scope.signal.addEventListener("abort", () => { clearTimeout(timer); clear(); }, { once: true });
      }
      port.postMessage({ type: "locate-text-result", id: message.id, found } satisfies FrameUp);
    },
  };
}

/* ─── Task float projections ─── */

export interface TaskFrame {
  frame: HTMLIFrameElement;
  scope: FrameScope;
  pageId: string;
  taskInput(input: Readonly<Record<string, string>>): void;
}
export interface TaskFrameContext { input(): Readonly<Record<string, string>>; close(): void }

export function pageTaskFloat(options: {
  root: HTMLElement; frame: HTMLIFrameElement; scope: FrameScope; port: MessagePort; pageId: string;
  route(path: string): string;
  mount(root: HTMLElement, context: TaskFrameContext): Promise<TaskFrame>;
}) {
  const { root, frame, scope, port, pageId, route } = options, owner = {};
  let cached: TaskFrame | undefined, intent = 0, mountedFor = 0, latest: Readonly<Record<string, string>> = {};
  const denied = (error: unknown) => Boolean(error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status)));
  scope.own(() => { intent++; forgetTaskFloatContent(owner); });
  scope.whenVisible(() => () => { intent++; closeTaskFloatContent(owner); });
  return async (message: Extract<FrameUp, { type: "task-open" }>) => {
    if (!isSafePositiveId(message.id)) return;
    const token = ++intent, input = Object.freeze({ ...message.input });
    const current = (signal?: AbortSignal) => { scope.assertCurrent(signal); if (!scope.visible || token !== intent) throw new DOMException("Task view changed", "AbortError"); };
    const source = root.querySelector(":scope > script[data-plugin-initial]");
    const checkSource = async (signal: AbortSignal) => {
      try { await checkPageGrant(route, pageId, scope, { signal }); }
      catch (error) { current(signal); if (denied(error)) forgetTaskFloatContent(owner); throw error; }
      current(signal);
    };
    try {
      if (!source || !scope.visible || !root.dataset.pluginContribution || !validStageInput(message.input)) throw new Error("Task view unavailable");
      latest = input;
      await openTaskFloatContent(owner, async (holder, navigation) => {
        const content = holder.ownerDocument.createElement("div");
        for (const key of ["pluginClient", "pluginContribution", "pluginSurface", "pluginSlot", "pluginOwner", "pluginProducer", "pluginIntegrated"] as const)
          if (root.dataset[key] !== undefined) content.dataset[key] = root.dataset[key];
        content.style.cssText = "height:100%;width:100%;min-height:0;min-width:0";
        content.append(source.cloneNode(true)); holder.append(content);
        let projected: TaskFrame | undefined;
        const leave = () => { if (projected && cached === projected && projected.scope.alive) navigation.close(true); };
        projected = await options.mount(content, { input() { mountedFor = intent; return latest; }, close: leave });
        if (!scope.alive || !holder.isConnected) { projected.scope.dispose(); throw new DOMException("Task view closed", "AbortError"); }
        cached = projected;
        const mounted = projected;
        return { destroy() { if (cached === mounted) cached = undefined; mounted.scope.dispose(); content.remove(); } };
      }, {
        onClose: returnFocus => { intent++; if (scope.alive && scope.visible && returnFocus) { frame.focus(); port.postMessage({ type: "task-return-focus", id: message.id } satisfies FrameDown); } },
        async prepare(signal) {
          await checkSource(signal);
          if (cached) {
            if (!cached.scope.alive) return { discard: true };
            try { await checkPageGrant(route, cached.pageId, scope, { signal }); }
            catch (error) { current(signal); if (denied(error)) return { discard: true }; throw error; }
            current(signal);
          }
        },
        async beforeShow(signal) { await checkSource(signal); if (mountedFor !== token) cached?.taskInput(input); },
      });
      current(); port.postMessage({ type: "task-opened", id: message.id } satisfies FrameDown);
    } catch (error) {
      if (scope.alive) port.postMessage({ type: "task-opened", id: message.id, error: molisWorkRequest.text(error, globalThis.t.text("common.error.unavailable")) } satisfies FrameDown);
    }
  };
}

function childTaskView(port: MessagePort, scope: FrameScope, initial?: Readonly<Record<string, string>>): Pick<UiPageView, "openTask" | "task"> {
  let sequence = 0, input = initial ? Object.freeze({ ...initial }) : undefined;
  let returnFocus: HTMLElement | null = null, waitingForFocus: (() => void) | undefined, focusFrame = 0;
  const pending = new Map<number, { resolve(): void; reject(error: Error): void }>(), listeners = new Set<(input: Readonly<Record<string, string>>) => void>();
  const close = () => { if (scope.alive && input) port.postMessage({ type: "task-close" } satisfies FrameUp); };
  const cancelReturnFocus = () => { waitingForFocus?.(); waitingForFocus = undefined; cancelAnimationFrame(focusFrame); focusFrame = 0; };
  scope.whenVisible(() => cancelReturnFocus);
  scope.own(() => { cancelReturnFocus(); for (const one of pending.values()) one.reject(new Error("View closed")); pending.clear(); listeners.clear(); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    const message = event.data;
    if (message.type === "task-opened") {
      const one = pending.get(message.id); if (!one) return; pending.delete(message.id);
      if (message.error) one.reject(new Error(message.error)); else one.resolve();
    } else if (message.type === "task-input" && input) {
      input = Object.freeze({ ...message.input }); for (const listener of listeners) listener(input);
    } else if (message.type === "task-return-focus" && message.id === sequence) {
      const entry = returnFocus; returnFocus = null; cancelReturnFocus();
      if (!entry || !scope.visible) return;
      const restore = () => {
        if (!document.hasFocus()) return;
        cancelReturnFocus();
        focusFrame = requestAnimationFrame(() => {
          focusFrame = 0;
          if (!scope.visible || !document.hasFocus()) return;
          const target = entry.isConnected ? entry : document.getElementById(entry.id);
          if (!target || (document.activeElement !== document.body && document.activeElement !== target)) return;
          target.focus({ preventScroll: true }); target.scrollIntoView({ block: "nearest", inline: "nearest" });
        });
      };
      if (document.hasFocus()) restore(); else waitingForFocus = scope.listen(window, "focus", restore);
    }
  });
  if (initial) scope.listen(document, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key === "Escape" && !key.defaultPrevented && !key.isComposing) { key.preventDefault(); close(); }
  });
  return {
    openTask: value => new Promise<void>((resolve, reject) => {
      scope.assertCurrent(); const id = ++sequence; pending.set(id, { resolve, reject });
      cancelReturnFocus(); returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      port.postMessage({ type: "task-open", id, input: { ...value } } satisfies FrameUp);
    }),
    ...(input ? { task: { get input() { return input!; }, subscribe(listener: (value: Readonly<Record<string, string>>) => void) { listeners.add(listener); return () => listeners.delete(listener); }, close } } : {}),
  };
}

/* ─── Selection, collapse, stage data reads & refresh transport ─── */

export function pageSelection(root: HTMLElement, scope: FrameScope, searchRow: FramePack["searchRow"]) {
  let stop = () => {}, quietStop: (() => void) | undefined, asking: CustomEvent | undefined;
  scope.own(() => stop());
  const personActed = (event: Event) => { if (event.isTrusted) quietStop?.(); };
  for (const name of ["pointerdown", "keydown"]) root.ownerDocument.addEventListener(name, personActed, { capture: true, signal: scope.signal });
  scope.listen(root, "molis-work:select-item", event => { if (event !== asking) quietStop?.(); });
  return (detail: unknown, signal?: AbortSignal, recordRow?: FramePack["recordRow"]) => new Promise<boolean>(resolve => {
    const selection = detail && typeof detail === "object" ? detail : null;
    const itemId = selection && "itemId" in selection ? selection.itemId : undefined;
    const quiet = Boolean(selection && "quiet" in selection && selection.quiet === true);
    stop();
    if (signal?.aborted) { resolve(false); return; }
    const request = asking = new CustomEvent("molis-work:select-item", { detail, cancelable: true });
    try { root.dispatchEvent(request); } finally { asking = undefined; }
    const claimed = request.defaultPrevented;
    if (typeof itemId !== "string" || !itemId) { resolve(claimed); return; }
    if (!claimed && !recordRow && !searchRow) { resolve(false); return; }
    const observer = new MutationObserver(check), deadline = setTimeout(() => halt(), 10000);
    let answered = false;
    const answer = (shown: boolean) => { if (!answered) { answered = true; resolve(shown); } };
    const halt = () => {
      observer.disconnect(); clearTimeout(deadline); signal?.removeEventListener("abort", halt);
      if (quietStop === halt) quietStop = undefined;
      if (stop === halt) stop = () => {};
      answer(false);
    };
    stop = halt; if (quiet) quietStop = halt;
    signal?.addEventListener("abort", halt, { once: true });
    function check() {
      if (answered) return;
      if (!scope.alive) { halt(); return; }
      try { if (JSON.parse(root.getAttribute("data-assistant-context") || "{}").object?.id === itemId) { answer(true); halt(); return; } } catch { /* ignore */ }
      if (claimed) return;
      for (const row of [recordRow, searchRow]) {
        if (!row) continue;
        let element: HTMLElement | undefined;
        try { element = [...root.querySelectorAll<HTMLElement>(row.selector)].find(candidate => candidate.dataset[row.idDataset] === itemId); } catch { return; }
        if (element) { answer(true); halt(); element.click(); return; }
      }
    }
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-assistant-context"] });
    queueMicrotask(check);
  });
}

export function collapsePage(root: HTMLElement): void {
  if (root.dataset.expanded === "false") return;
  root.dataset.expanded = "false";
  const workspace = root.querySelector<HTMLElement>(".plugin-stage-workspace, [data-artifact-stage-workspace]");
  if (workspace) workspace.hidden = true;
  root.querySelectorAll(".is-selected").forEach(row => {
    row.classList.remove("is-selected");
    if (row.hasAttribute("aria-selected")) row.setAttribute("aria-selected", "false");
  });
  [root, ...root.querySelectorAll("[data-assistant-context]")].forEach(node => {
    try {
      const context = JSON.parse(node.getAttribute("data-assistant-context") ?? "null");
      if (!context?.object && !context?.open_id) return;
      delete context.object; delete context.open_id; delete context.unsaved; node.setAttribute("data-assistant-context", JSON.stringify(context));
    } catch { /* ignore */ }
  });
  root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
}

export function childView(port: MessagePort, scope: FrameScope, task?: Readonly<Record<string, string>>, initial: UiPageView["initial"] = {}, takeCredential: () => string | undefined = () => undefined): UiPageView<HTMLElement> {
  let sequence = 0;
  const pending = new Map<number, { finish(result?: UiPageData, error?: Error): void; cancel(): void }>();
  scope.own(() => { for (const entry of [...pending.values()]) entry.cancel(); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "page-data") return;
    const entry = pending.get(event.data.id); if (!entry) return;
    entry.finish(event.data.page, event.data.error && Object.assign(new Error(event.data.error.message), event.data.error));
  });
  const read = (query?: UiPageQuery) => new Promise<UiPageData>((resolve, reject) => {
    if (!scope.alive) { reject(new Error("View closed")); return; }
    query?.signal?.throwIfAborted();
    const id = ++sequence;
    const finish = (result?: UiPageData, error?: Error) => {
      if (!pending.delete(id)) return;
      query?.signal?.removeEventListener("abort", abort);
      if (error || result === undefined) reject(error ?? new Error("View unavailable")); else resolve(result);
    };
    const abort = () => { port.postMessage({ type: "page-data-cancel", id } satisfies FrameUp); finish(undefined, new DOMException("View changed", "AbortError")); };
    pending.set(id, { finish, cancel: abort }); query?.signal?.addEventListener("abort", abort, { once: true });
    port.postMessage({ type: "read-page-data", id, ...(query?.object ? { object: query.object } : {}), ...(query?.input ? { input: query.input } : {}) } satisfies FrameUp);
  });
  return { initial, ...childTaskView(port, scope, task), onClosing(action) { if (scope.alive) port.postMessage({ type: "on-closing", action } satisfies FrameUp); },
    embed: childEmbeds(port, scope, takeCredential), surfaceSlot: childSurfaceSlots(port, scope), readData: read };
}

export function validStageInput(input: unknown): input is Readonly<Record<string, string>> {
  return Boolean(isRecord(input) && Object.keys(input).length <= 20
    && Object.entries(input).every(([key, value]) => /^[a-z][a-z0-9_]*$/.test(key) && key.length <= 80 && typeof value === "string" && value.length <= 2000));
}

const viewUnavailable = () => new Error(globalThis.t.text("common.error.unavailable"));

async function readStageData<T = { producer: string; page: UiPageData }>(
  path: string, language: string, current: () => void, scope?: FrameScope, signal?: AbortSignal, headers?: Readonly<Record<string, string>>,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await molisWorkRequest<Response>(path, { as: "response", scope, signal, ...(headers ? { headers } : {}) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      current();
      const field = (value: unknown) => typeof value === "string" && value !== "" ? value : null;
      throw Object.assign(new Error(field(body?.error) ?? molisWorkRequest.text(null)), {
        status: response.status, code: field(body?.code) ?? UI_HOST_CLIENT_CODES.uncoded,
        callId: field(body?.call_id), recovery: field(body?.recovery),
      });
    }
    if (response.headers.get("content-language") === language) return response.json() as Promise<T>;
    await response.body?.cancel(); current();
  }
  throw viewUnavailable();
}

async function readCheckedStage<T extends { producer: string }>(
  root: HTMLElement, route: (path: string) => string, pageId: string, scope: FrameScope | undefined, signal: AbortSignal | undefined,
  body: Record<string, unknown> | undefined, buildPath: (pluginClient: string) => string,
  headers?: Readonly<Record<string, string>>, ok?: (reply: T) => boolean,
): Promise<T> {
  const language = document.documentElement.lang, current = () => { signal?.throwIfAborted(); scope?.assertCurrent(signal); };
  const { pluginClient, pluginProducer, pluginSlot } = root.dataset;
  if (!pluginClient || !pluginProducer || pluginSlot !== "workbench.main") throw viewUnavailable();
  const check = () => checkPageGrant(route, pageId, scope, body ? { signal, body } : { signal });
  await check();
  const reply = await readStageData<T>(buildPath(pluginClient), language, current, scope, signal, headers);
  if (reply.producer !== pluginProducer || ok && !ok(reply)) throw viewUnavailable();
  await check(); current();
  if (!root.isConnected || document.documentElement.lang !== language) throw viewUnavailable();
  return reply;
}

export async function readFrameData(root: HTMLElement, route: (path: string) => string, pageId: string, scope: FrameScope | undefined,
  { input, object, signal }: UiPageQuery): Promise<UiPageData> {
  const params = new URLSearchParams(input);
  if (object) params.set("surface", object.surface);
  return (await readCheckedStage<{ producer: string; page: UiPageData }>(
    root, route, pageId, scope, signal, object ? { object_surface: object.surface } : {},
    pluginClient => route("/api/stage/" + encodeURIComponent(pluginClient) + (object ? "/objects/" + encodeURIComponent(object.id) : "")) + "?" + params,
    undefined, reply => Boolean(reply.page),
  )).page;
}

export async function readFrameAssetsPage(
  root: HTMLElement, route: (path: string) => string, producerPageId: string, consumerPageId: string,
  scope: FrameScope | undefined, { input, signal }: Pick<UiPageQuery, "input" | "signal">,
): Promise<UiStageProjection["frame_assets"]> {
  return (await readCheckedStage<{ producer: string; frame_assets?: UiStageProjection["frame_assets"] }>(
    root, route, producerPageId, scope, signal, undefined,
    pluginClient => route("/api/stage/" + encodeURIComponent(pluginClient)) + "?" + new URLSearchParams(input),
    { "x-molis-plugin-page": consumerPageId, "x-molis-work-fragment": "frame-assets" },
  )).frame_assets;
}

export async function replyPageData(port: MessagePort, id: number, root: HTMLElement, route: (path: string) => string,
  pageId: string, scope: FrameScope, project: (page: UiPageData) => UiPageData, object?: { id: string; surface: string }, signal?: AbortSignal, input?: Readonly<Record<string, string>>, refused?: (failure: unknown) => void): Promise<void> {
  try {
    if (input !== undefined && !validStageInput(input)) throw viewUnavailable();
    if (object !== undefined && (!isRecord(object)
      || Object.keys(object).some(key => !["id", "surface"].includes(key)) || typeof object.id !== "string" || !object.id || object.id.length > 256 || object.id.includes("/")
      || typeof object.surface !== "string" || !object.surface || object.surface.length > 200)) throw viewUnavailable();
    const content = framePage(root); if (!content) throw viewUnavailable();
    const page = await readFrameData(root, route, pageId, scope, { input: input ?? (object ? undefined : content.request), object, signal });
    port.postMessage({ type: "page-data", id, page: project(page) } satisfies FrameDown);
  } catch (error) {
    if (!scope.alive || signal?.aborted) return;
    refused?.(error);
    const failure = error as FrameReadError | null;
    const reason: FrameReadError = typeof failure?.status === "number" && typeof failure.code === "string"
      ? { message: failure.message, code: failure.code, status: failure.status, callId: failure.callId ?? null, recovery: isActionRecovery(failure.recovery) ? failure.recovery : null }
      : { message: molisWorkRequest.text(null) };
    port.postMessage({ type: "page-data", id, error: reason } satisfies FrameDown);
  }
}

type RefreshNotice = Omit<RefreshEvent, "signal">;
type ShellReader = Parameters<typeof subscribeShellEvents>[0];

export function viewRefreshNotice(frame: ShellEventFrame, grant: PageRefreshScope, plugin: string): RefreshNotice | undefined {
  // The missed changes are unknown, so the whole page is out of date. A hidden page keeps this one notice and reads when it is shown.
  if (frame.kind === "reset") return { trigger: "invalidated" };
  if (frame.kind !== "invalidate" || frame.partition_id !== grant.partition_id || frame.origin_page === grant.origin_page || frame.plugin_uuid !== plugin) return;
  const topics = frame.topics.filter(topic => topic === "self" || grant.view !== undefined && topic === "view:" + grant.view.view_id);
  if (!topics.length) return;
  return { trigger: "invalidated", target: { topics, ...(frame.subjects ? { subjects: frame.subjects } : {}), ...(frame.revision !== undefined ? { revision: frame.revision } : {}) } };
}

export function pageRefreshTransport(root: HTMLElement, scope: FrameScope, plugin: string,
  grant: NonNullable<FramePack["authorization"]>, route: (path: string) => string, visible: () => boolean,
  post: (event: RefreshNotice) => void, revoke: () => void, failed: (error: unknown) => void,
  subscribe: (reader: ShellReader, fromRenderedPage: boolean) => { close(): void } = subscribeShellEvents) {
  let stop: (() => void) | undefined, syncVisible: ((shown: boolean) => void) | undefined, revision: string | undefined;
  const permissions = grant.refresh, view = permissions?.view, headers = { "x-molis-plugin-page": grant.page_id };
  const dispatch = (detail: RefreshNotice) => root.dispatchEvent(new CustomEvent("molis-work:view-refresh", { detail }));
  const listen = () => {
    if (stop || !permissions) return;
    const lifetime = new AbortController(), signal = AbortSignal.any([scope.signal, lifetime.signal]);
    const handlers = createRefreshHandlers(signal, () => {}, failed);
    let shown = visible(), timer: ReturnType<typeof setInterval> | undefined, first = true, delivery = Promise.resolve(), fresh = false;
    handlers.setVisible(shown);
    const verify = (source?: string) => checkPageGrant(route, grant.page_id, scope, { signal, body: { refresh_activation: permissions.activation, ...(source ? { refresh_source: source } : {}) } });
    const sources = new Set<string>();
    handlers.onRefresh(async ({ trigger, target }) => {
      const verified = fresh, batch = [...sources]; fresh = false; sources.clear();
      if (trigger !== "invalidated" && view?.action) {
        const topic = `view:${view.view_id}` as const;
        const answer = await molisWorkRequest<PluginRefreshOutput>(route("/api/host/plugin-page-actions"), { scope, signal, headers, readOnly: true, body: { reference: view.action, input: { trigger, topics: [topic] } } });
        if (!answer?.changed || answer.revision !== undefined && answer.revision === revision) return;
        revision = answer.revision;
        if (answer.invalidated_topics && !answer.invalidated_topics.some(item => item === "self" || item === topic)) return;
      } else if (target) revision = target.revision;
      const embedded = batch.filter(id => id !== plugin);
      if (embedded.length) {
        const checks = await Promise.allSettled(embedded.map(verify));
        if (checks.some(check => check.status === "rejected")) {
          if (target && trigger === "invalidated" && embedded.length === batch.length && checks.every(check => check.status === "rejected")) return;
          target = undefined;
        }
      }
      if (!verified || trigger !== "invalidated" || embedded.length) {
        try { await verify(); } catch { return; }
      }
      signal.throwIfAborted(); scope.assertCurrent();
      post({ trigger, ...(target ? { target } : {}) });
    });
    const unbind = scope.listen(root, "molis-work:view-refresh", event => handlers.receive((event as CustomEvent<RefreshNotice>).detail));
    const stream = subscribe({ frame(frame) {
      if (frame.kind === "directory" && frame.partition_id === permissions.partition_id) {
        void verify().catch((error: { status?: number }) => { if (error.status === 403 && scope.alive && !signal.aborted) { revoke(); stop?.(); } });
        return;
      }
      const notice = viewRefreshNotice(frame, permissions, plugin);
      if (!notice) return;
      delivery = delivery.then(async () => {
        await verify(frame.kind === "invalidate" ? frame.plugin_uuid : undefined);
        if (signal.aborted || !scope.alive) return;
        if (frame.kind === "invalidate") sources.add(frame.plugin_uuid);
        fresh = true;
        try { dispatch(notice); } finally { fresh = false; }
      }).catch(() => {});
    } }, true);
    const blur = scope.listen(window, "focus", () => { if (visible() && view?.refresh?.revalidate_on_focus) dispatch({ trigger: "focus" }); });
    const armInterval = () => {
      clearInterval(timer);
      const ms = view?.refresh?.interval_ms;
      timer = typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? setInterval(() => { if (visible()) dispatch({ trigger: "interval" }); }, Math.min(ms, MAX_TIMER_MS)) : undefined;
    };
    const setShown = (next: boolean) => {
      if (next === shown) return;
      shown = next; clearInterval(timer); timer = undefined; handlers.setVisible(shown);
      if (shown) { if (!first && view?.refresh?.revalidate_on_visible) dispatch({ trigger: "visible" }); first = false; armInterval(); }
    };
    if (shown) { first = false; armInterval(); }
    syncVisible = setShown;
    const visibility = scope.whenVisible(() => { setShown(visible()); return () => setShown(false); });
    stop = () => { clearInterval(timer); timer = undefined; syncVisible = undefined; lifetime.abort(); unbind(); stream.close(); blur(); visibility(); stop = undefined; };
  };
  scope.own(() => stop?.());
  return {
    subscribe(active: boolean) { if (active) listen(); else stop?.(); },
    setVisible(shown: boolean) { syncVisible?.(shown); },
    invalidate(target?: InvalidateTarget) { void molisWorkRequest(route(pluginRouteBase(plugin) + "/invalidate"), { scope, headers, body: target ?? {} }).catch(failed); },
  };
}
