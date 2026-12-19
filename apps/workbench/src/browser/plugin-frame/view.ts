import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import type { InvalidateTarget, PluginRefreshOutput, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PageRefreshScope, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { childTaskView } from "./task-child.js";
import { childEmbeds } from "./embed.js";
import { childSurfaceSlots } from "./surface-slot-child.js";
import { UI_HOST_CLIENT_CODES, type UiPageData, type UiPageQuery, type UiPageView, type UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FramePack, FrameReadError, FrameScope, FrameUp } from "./types.js";
import { framePage } from "./document.js";

/**
 * Existing row-based clients and clients that open directly by id share the shell's selection intent. The answer says whether the
 * record asked for (`itemId`) was shown: the page names it as its current object, or its declared row was chosen. A page that takes
 * the selection itself (preventDefault) answers once it names the record; a later selection, the page closing or ten seconds without
 * it answer `false`. A selection without a record answers whether the page took it.
 *
 * A quiet selection (the shell reopening what was open before a reload) gives way to the person: their own click or key in this
 * page, another selection of the page, or `signal` (the shell no longer asking) ends it with `false`, before it chooses anything.
 */
export function pageSelection(root: HTMLElement, scope: FrameScope, searchRow: FramePack["searchRow"]) {
  let stop = () => {};
  let quietStop: (() => void) | undefined;
  scope.own(() => stop());
  const personActed = (event: Event) => { if (event.isTrusted) quietStop?.(); };
  for (const name of ["pointerdown", "keydown"]) root.ownerDocument.addEventListener(name, personActed, { capture: true, signal: scope.signal });
  let asking: CustomEvent | undefined;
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
    stop = halt;
    if (quiet) quietStop = halt;
    signal?.addEventListener("abort", halt, { once: true });
    function check() {
      if (answered) return;
      if (!scope.alive) { halt(); return; }
      try {
        if (JSON.parse(root.getAttribute("data-assistant-context") || "{}").object?.id === itemId) { answer(true); halt(); return; }
      } catch { /* Only a valid object identity marks the requested record open. */ }
      if (claimed) return;
      // A record tab may also have come from a search link. Match the requested id in the record rows first.
      for (const row of [recordRow, searchRow]) {
        if (!row) continue;
        let element: HTMLElement | undefined;
        try {
          element = [...root.querySelectorAll<HTMLElement>(row.selector)].find(candidate => candidate.dataset[row.idDataset] === itemId);
        } catch { return; }
        if (element) { answer(true); halt(); element.click(); return; }
      }
    }
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-assistant-context"] });
    queueMicrotask(check);
  });
}

/** The shell's return-to-list intent applies inside the isolated document as it does to Host surfaces. */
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
      if (!context?.object) return;
      delete context.object; delete context.unsaved; node.setAttribute("data-assistant-context", JSON.stringify(context));
    } catch { /* An invalid context does not describe an open record. */ }
  });
  root.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
}

export function childView(port: MessagePort, scope: FrameScope, task?: Readonly<Record<string, string>>, initial: UiPageView["initial"] = {}): UiPageView<HTMLElement> {
  let sequence = 0;
  const pending = new Map<number, { finish(result?: UiPageData, error?: Error): void; cancel(): void }>();
  const cancel = () => { for (const entry of [...pending.values()]) entry.cancel(); };
  scope.own(cancel);
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "page-data") return;
    const entry = pending.get(event.data.id); if (!entry) return;
    const { error, page } = event.data;
    entry.finish(page, error && Object.assign(new Error(error.message), error));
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
    embed: childEmbeds(port, scope), surfaceSlot: childSurfaceSlots(port, scope),
    readData: read,
  };
}

export function validStageInput(input: unknown): input is Readonly<Record<string, string>> {
  return Boolean(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length <= 20
    && Object.entries(input).every(([key, value]) => /^[a-z][a-z0-9_]*$/.test(key) && key.length <= 80 && typeof value === "string" && value.length <= 2000));
}

async function readStageData<T = { producer: string; page: UiPageData }>(
  path: string,
  language: string,
  current: () => void,
  scope?: FrameScope,
  signal?: AbortSignal,
  headers?: Readonly<Record<string, string>>,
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
    await response.body?.cancel();
    current();
  }
  throw new Error("View unavailable");
}

/** Use the same pinned read on first open, re-open and refresh. No cached shell data crosses installations. */
export async function readFrameData(root: HTMLElement, route: (path: string) => string, pageId: string, scope: FrameScope | undefined,
  { input, object, signal }: UiPageQuery): Promise<UiPageData> {
  const language = document.documentElement.lang;
  const current = () => { signal?.throwIfAborted(); scope?.assertCurrent(signal); };
  const { pluginClient, pluginProducer, pluginSlot } = root.dataset;
  if (!pluginClient || !pluginProducer || pluginSlot !== "workbench.main") throw new Error("View unavailable");
  const check = () => molisWorkRequest(route("/api/host/plugin-page-check"), { body: object ? { object_surface: object.surface } : {},
    scope, signal, headers: { "x-molis-plugin-page": pageId } });
  await check();
  const params = new URLSearchParams(input);
  if (object) params.set("surface", object.surface);
  const suffix = object ? "/objects/" + encodeURIComponent(object.id) : "";
  const path = route("/api/stage/" + encodeURIComponent(pluginClient) + suffix) + "?" + params;
  const reply = await readStageData(path, language, current, scope, signal);
  if (reply.producer !== pluginProducer || !reply.page) throw new Error("View unavailable");
  await check();
  current();
  if (!root.isConnected || document.documentElement.lang !== language) throw new Error("View unavailable");
  return reply.page;
}

/** Reads only the declared `frame_assets` projection on behalf of a consuming plugin page (`x-molis-plugin-page`). */
export async function readFrameAssetsPage(
  root: HTMLElement,
  route: (path: string) => string,
  producerPageId: string,
  consumerPageId: string,
  scope: FrameScope | undefined,
  { input, signal }: Pick<UiPageQuery, "input" | "signal">,
): Promise<UiStageProjection["frame_assets"]> {
  const language = document.documentElement.lang;
  const current = () => { signal?.throwIfAborted(); scope?.assertCurrent(signal); };
  const { pluginClient, pluginProducer, pluginSlot } = root.dataset;
  if (!pluginClient || !pluginProducer || pluginSlot !== "workbench.main") throw new Error("View unavailable");
  const checkProducer = () => molisWorkRequest(route("/api/host/plugin-page-check"), {
    body: {}, scope, signal, headers: { "x-molis-plugin-page": producerPageId },
  });
  await checkProducer();
  const params = new URLSearchParams(input);
  const path = route("/api/stage/" + encodeURIComponent(pluginClient)) + "?" + params;
  const reply = await readStageData<{ producer: string; frame_assets?: UiStageProjection["frame_assets"] }>(
    path, language, current, scope, signal,
    { "x-molis-plugin-page": consumerPageId, "x-molis-work-fragment": "frame-assets" },
  );
  if (reply.producer !== pluginProducer) throw new Error("View unavailable");
  await checkProducer();
  current();
  if (!root.isConnected || document.documentElement.lang !== language) throw new Error("View unavailable");
  return reply.frame_assets;
}

export async function replyPageData(port: MessagePort, id: number, root: HTMLElement, route: (path: string) => string,
  pageId: string, scope: FrameScope, project: (page: UiPageData) => UiPageData, object?: { id: string; surface: string }, signal?: AbortSignal, input?: Readonly<Record<string, string>>): Promise<void> {
  try {
    if (input !== undefined && !validStageInput(input)) throw new Error("View unavailable");

    if (object !== undefined && (!object || typeof object !== "object" || Array.isArray(object)
      || Object.keys(object).some(key => !["id", "surface"].includes(key)) || typeof object.id !== "string" || !object.id || object.id.length > 256 || object.id.includes("/")
      || typeof object.surface !== "string" || !object.surface || object.surface.length > 200)) throw new Error("View unavailable");
    const content = framePage(root);
    if (!content) throw new Error("View unavailable");
    const page = await readFrameData(root, route, pageId, scope, { input: input ?? (object ? undefined : content.request), object, signal });
    port.postMessage({ type: "page-data", id, page: project(page) } satisfies FrameDown);
  } catch (error) {
    if (!scope.alive || signal?.aborted) return;
    // Only the public failure fields cross the port. Never forward the response body or an exception's stack.
    const failure = error as FrameReadError | null;
    const reason: FrameReadError = typeof failure?.status === "number" && typeof failure.code === "string"
      ? { message: failure.message, code: failure.code, status: failure.status, callId: failure.callId ?? null,
        recovery: isActionRecovery(failure.recovery) ? failure.recovery : null }
      : { message: molisWorkRequest.text(null) };
    port.postMessage({ type: "page-data", id, error: reason } satisfies FrameDown);
  }
}

type Notice = Omit<RefreshEvent, "signal">;

export function viewRefreshNotice(frame: ShellEventFrame, grant: PageRefreshScope, plugin: string, visible: boolean): Notice | undefined {
  if (frame.kind === "reset") return visible ? { trigger: "invalidated" } : undefined;
  if (frame.kind !== "invalidate" || frame.partition_id !== grant.partition_id || frame.origin_page === grant.origin_page) return;
  if (frame.plugin_uuid !== plugin) return;
  const topics = frame.topics.filter(topic => topic === "self" || grant.view !== undefined && topic === "view:" + grant.view.view_id);
  if (!topics.length) return;
  const { subjects, revision } = frame;
  return { trigger: "invalidated", target: { topics, ...(subjects ? { subjects } : {}), ...(revision !== undefined ? { revision } : {}) } };
}

export function pageRefreshTransport(root: HTMLElement, scope: FrameScope, plugin: string,
  grant: NonNullable<FramePack["authorization"]>, route: (path: string) => string, visible: () => boolean,
  post: (event: Notice) => void, revoke: () => void, failed: (error: unknown) => void) {
  let stop: (() => void) | undefined;
  let syncVisible: ((shown: boolean) => void) | undefined;
  const permissions = grant.refresh;
  const view = permissions?.view;
  const headers = { "x-molis-plugin-page": grant.page_id };
  const dispatch = (detail: Notice) => root.dispatchEvent(new CustomEvent("molis-work:view-refresh", { detail }));
  let revision: string | undefined;
  const listen = () => {
    if (stop || !permissions) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([scope.signal, lifetime.signal]);
    const handlers = createRefreshHandlers(signal, () => {}, failed);
    let shown = visible();
    let timer: ReturnType<typeof setInterval> | undefined;
    handlers.setVisible(shown);
    const verify = (source?: string) => molisWorkRequest(route("/api/host/plugin-page-check"), {
      scope, signal, headers, body: { refresh_activation: permissions.activation, ...(source ? { refresh_source: source } : {}) },
    });
    const sources = new Set<string>();
    handlers.onRefresh(async ({ trigger, target }) => {
      const batch = [...sources]; sources.clear();
      if (trigger !== "invalidated" && view?.action) {
        const topic = `view:${view.view_id}` as const;
        const answer = await molisWorkRequest<PluginRefreshOutput>(route("/api/host/plugin-page-actions"), { scope, signal, headers,
          body: { reference: view.action, input: { trigger, topics: [topic] } } });
        if (!answer?.changed || answer.revision !== undefined && answer.revision === revision) return;
        revision = answer.revision;
        if (answer.invalidated_topics && !answer.invalidated_topics.some(item => item === "self" || item === topic)) return;
      } else if (target) revision = target.revision;
      const embedded = batch.filter(id => id !== plugin);
      const checks = await Promise.allSettled(embedded.map(verify));
      if (checks.some(check => check.status === "rejected")) {
        if (target && trigger === "invalidated" && embedded.length === batch.length && checks.every(check => check.status === "rejected")) return;
        target = undefined;
      }
      try { await verify(); } catch { return; }
      signal.throwIfAborted();
      scope.assertCurrent();
      if (trigger === "invalidated" && !target && !visible()) return;
      post({ trigger, ...(target ? { target } : {}) });
    });
    const unbind = scope.listen(root, "molis-work:view-refresh", event => handlers.receive((event as CustomEvent<Notice>).detail));

    let delivery = Promise.resolve();
    const stream = subscribeShellEvents({ visible, frame(frame) {
      if (frame.kind === "directory" && frame.partition_id === permissions.partition_id) {
        void verify().catch((error: { status?: number }) => {
          if (error.status === 403 && scope.alive && !signal.aborted) { revoke(); stop?.(); }
        });
        return;
      }
      const notice = viewRefreshNotice(frame, permissions, plugin, visible());
      if (!notice) return;
      delivery = delivery.then(async () => {
        await verify(frame.kind === "invalidate" ? frame.plugin_uuid : undefined);
        if (signal.aborted || !scope.alive || frame.kind === "reset" && !visible()) return;
        if (frame.kind === "invalidate") sources.add(frame.plugin_uuid);
        dispatch(notice);
      }).catch(() => { /* The source or page closed before DOM delivery. */ });
    } }, true);
    const focus = () => { if (visible() && view?.refresh?.revalidate_on_focus) dispatch({ trigger: "focus" }); };
    const blur = scope.listen(window, "focus", focus);
    let first = true;
    const armInterval = () => {
      clearInterval(timer);
      const ms = view?.refresh?.interval_ms;
      timer = typeof ms === "number" && Number.isFinite(ms) && ms > 0
        ? setInterval(() => { if (visible()) dispatch({ trigger: "interval" }); }, Math.min(ms, MAX_TIMER_MS))
        : undefined;
    };
    const setShown = (next: boolean) => {
      if (next === shown) return;
      shown = next;
      clearInterval(timer);
      timer = undefined;
      handlers.setVisible(shown);
      if (shown) {
        if (!first && view?.refresh?.revalidate_on_visible) dispatch({ trigger: "visible" });
        first = false;
        armInterval();
      }
    };
    if (shown) { first = false; armInterval(); }
    syncVisible = setShown;
    const visibility = scope.whenVisible(() => {
      setShown(visible());
      return () => setShown(false);
    });
    stop = () => { clearInterval(timer); timer = undefined; syncVisible = undefined; lifetime.abort(); unbind(); stream.close(); blur(); visibility(); stop = undefined; };
  };
  scope.own(() => stop?.());
  return {
    subscribe(active: boolean) { if (active) listen(); else stop?.(); },
    setVisible(shown: boolean) { syncVisible?.(shown); },
    invalidate(target?: InvalidateTarget) {
      void molisWorkRequest(route(pluginRouteBase(plugin) + "/invalidate"), { scope, headers, body: target ?? {} }).catch(failed);
    },
  };
}
