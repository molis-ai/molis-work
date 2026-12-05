import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PluginRefreshOutput, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PageRefreshScope, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { pluginRouteBase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { childTaskView } from "./task-child.js";
import { childEmbeds } from "./embed.js";
import { childSurfaceSlots } from "./surface-slot-child.js";
import type { UiPageView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FrameDown, FramePack, FrameScope, FrameUp } from "./types.js";
import { renderedFrameText } from "./document.js";

/** Existing row-based clients and clients that open directly by id share the shell's selection intent. */
export function pageSelection(root: HTMLElement, scope: FrameScope, row: FramePack["searchRow"]) {
  let stop = () => {};
  scope.own(() => stop());
  return (detail: unknown) => {
    const selection = detail && typeof detail === "object" ? detail : null;
    const itemId = selection && "itemId" in selection ? selection.itemId : undefined;
    const invalidation = selection && "invalidate" in selection && selection.invalidate === true && itemId === undefined;
    if (!invalidation) stop();
    const request = new CustomEvent("molis-work:select-item", { detail, cancelable: true });
    root.dispatchEvent(request);
    if (request.defaultPrevented) return;
    if (!row || typeof itemId !== "string" || !itemId) return;
    const observer = new MutationObserver(check), deadline = setTimeout(() => stop(), 10000);
    stop = () => { observer.disconnect(); clearTimeout(deadline); };
    function check() {
      if (!scope.alive) { stop(); return; }
      try {
        if (JSON.parse(root.getAttribute("data-assistant-context") || "{}").object?.id === itemId) { stop(); return; }
      } catch { /* Only a valid object identity marks the requested record open. */ }
      const element = [...root.querySelectorAll<HTMLElement>(row!.selector)].find(element => element.dataset[row!.idDataset] === itemId);
      if (element) { stop(); element.click(); }
    }
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-assistant-context"] });
    queueMicrotask(check);
  };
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

export function childView(port: MessagePort, scope: FrameScope, task?: Readonly<Record<string, string>>): UiPageView<HTMLElement> {
  let sequence = 0;
  const pending = new Map<number, { finish(html?: string, error?: Error): void; cancel(): void }>();
  const cancel = () => { for (const entry of [...pending.values()]) entry.cancel(); };
  scope.own(cancel);
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "document") return;
    const entry = pending.get(event.data.id); if (!entry) return;
    entry.finish(event.data.html ?? "", event.data.error ? new Error(event.data.error) : undefined);
  });
  return { ...childTaskView(port, scope, task), onClosing(action) { if (scope.alive) port.postMessage({ type: "on-closing", action } satisfies FrameUp); },
    embed: childEmbeds(port, scope), surfaceSlot: childSurfaceSlots(port, scope), refreshShell() { if (scope.alive) port.postMessage({ type: "refresh-shell" } satisfies FrameUp); }, readDocument: query => new Promise<string>((resolve, reject) => {
    if (!scope.alive) { reject(new Error("View closed")); return; }
    query?.signal?.throwIfAborted();
    const id = ++sequence;
    const finish = (html?: string, error?: Error) => {
      if (!pending.delete(id)) return;
      query?.signal?.removeEventListener("abort", abort);
      if (error) reject(error); else resolve(html ?? "");
    };
    const abort = () => { port.postMessage({ type: "document-cancel", id } satisfies FrameUp); finish(undefined, new DOMException("View changed", "AbortError")); };
    pending.set(id, { finish, cancel: abort }); query?.signal?.addEventListener("abort", abort, { once: true });
    port.postMessage({ type: "read-document", id, ...(query?.object ? { object: query.object } : {}), ...(query?.input ? { input: query.input } : {}) } satisfies FrameUp);
  }) };
}

/** Address and contribution come from the trusted mount; a child supplies neither. No owner document reaches the port. */
export async function readOwnPageDocument(root: HTMLElement, route: (path: string) => string,
  pluginId: string, pageId: string, scope?: FrameScope, signal?: AbortSignal): Promise<string> {
    const language = document.documentElement.lang;
    const check = () => molisWorkRequest(route(pluginRouteBase(pluginId) + "/view-revision"), { scope, signal, headers: { "x-molis-plugin-page": pageId } });
    await check();
    const source = await molisWorkRequest<string>(location.pathname + location.search, { as: "text", scope, signal });
    const rendered = new DOMParser().parseFromString(source, "text/html");
    const html = renderedFrameText(rendered, root);
    if (html === null || rendered.documentElement.lang && rendered.documentElement.lang !== language) throw new Error("View unavailable");
    await check(); scope?.assertCurrent(signal);
    if (!root.isConnected || signal?.aborted) throw new Error("View unavailable");
    return html;
}

export function validStageInput(input: unknown): input is Readonly<Record<string, string>> {
  return Boolean(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length <= 20
    && Object.entries(input).every(([key, value]) => /^[a-z][a-z0-9_]*$/.test(key) && key.length <= 80 && typeof value === "string" && value.length <= 2000));
}

async function readStageDocument(path: string, language: string, current: () => void, scope?: FrameScope, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await molisWorkRequest<Response>(path, { as: "response", scope, signal });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      current();
      throw new Error(typeof body?.error === "string" && body.error !== "" ? body.error : molisWorkRequest.text(null));
    }
    if (response.headers.get("content-language") === language) return response.text();
    await response.body?.cancel();
    current();
  }
  throw new Error("View unavailable");
}

/** A parameterized page remains bound to the same owner and language before and after the read. */
export async function readInputPageDocument(root: HTMLElement, route: (path: string) => string, pluginId: string, pageId: string,
  input: Readonly<Record<string, string>>, scope?: FrameScope, signal?: AbortSignal): Promise<string> {
  if (!root.dataset.pluginProducer || !root.dataset.pluginClient || !validStageInput(input)) throw new Error("View unavailable");
  const language = document.documentElement.lang;
  const current = () => {
    scope?.assertCurrent(signal);
    if (!root.isConnected || signal?.aborted) throw new Error("View unavailable");
  };
  await readOwnPageDocument(root, route, pluginId, pageId, scope, signal);
  current();
  const path = route("/api/stage/" + encodeURIComponent(root.dataset.pluginClient)) + "?" + new URLSearchParams(input);
  const html = await readStageDocument(path, language, current, scope, signal);
  await readOwnPageDocument(root, route, pluginId, pageId, scope, signal);
  current();
  return html;
}

export async function readPageDocument(port: MessagePort, id: number, root: HTMLElement, route: (path: string) => string,
  pack: FramePack, pageId: string, scope: FrameScope, object?: { id: string; surface: string }, signal?: AbortSignal, input?: Readonly<Record<string, string>>): Promise<void> {
  const language = document.documentElement.lang;
  const current = () => scope.assertCurrent(signal);
  try {
    let html: string;
    if (input !== undefined && !validStageInput(input)) throw new Error("View unavailable");

    if (object !== undefined) {
      if (!root.dataset.pluginProducer || !root.dataset.pluginClient || !object || typeof object !== "object" || Array.isArray(object)
        || Object.keys(object).some(key => !["id", "surface"].includes(key)) || typeof object.id !== "string" || !object.id || object.id.length > 256 || object.id.includes("/")
        || typeof object.surface !== "string" || !object.surface || object.surface.length > 200) throw new Error("View unavailable");
      await molisWorkRequest(route("/api/host/plugin-page-check"), { body: { object_surface: object.surface }, scope, signal, headers: { "x-molis-plugin-page": pageId } });
      const path = route("/api/stage/" + encodeURIComponent(root.dataset.pluginClient) + "/objects/" + encodeURIComponent(object.id))
        + "?" + new URLSearchParams({ ...input, surface: object.surface });
      html = await readStageDocument(path, language, current, scope, signal);
      // Re-read the exact producer after the fragment: a new half or installation cannot supply this old page's result.
      await readOwnPageDocument(root, route, pack.plugin_id, pageId, scope, signal);
    } else if (input !== undefined) {
      html = await readInputPageDocument(root, route, pack.plugin_id, pageId, input, scope, signal);
    } else {
      html = await readOwnPageDocument(root, route, pack.plugin_id, pageId, scope, signal);
    }
    current();
    // Parameterized pages also replace the trusted document used to authorize their rendered connection slots.
    if (object === undefined) {
      const payload = root.querySelector("script[data-plugin-document]");
      if (payload) payload.textContent = JSON.stringify(html).replaceAll("<", "\\u003c");
    }
    port.postMessage({ type: "document", id, html } satisfies FrameDown);
  } catch (error) {
    if (scope.alive && !signal?.aborted) port.postMessage({ type: "document", id, error: error instanceof Error ? error.message : "View unavailable" } satisfies FrameDown);
  }
}

type Notice = Omit<RefreshEvent, "signal">;

export function viewRefreshNotice(frame: ShellEventFrame, grant: PageRefreshScope, plugin: string, view: string | undefined, visible: boolean): Notice | undefined {
  if (frame.kind === "reset") return visible ? { trigger: "invalidated" } : undefined;
  if (frame.kind !== "invalidate" || frame.partition_id !== grant.partition_id || frame.origin_page === grant.origin_page) return;
  const own = frame.plugin_uuid === plugin;
  if (!own && !grant.embedded.includes(frame.plugin_uuid)) return;
  const topics = frame.topics.filter(topic => topic === "self" || (own ? view !== undefined && topic === "view:" + view : topic.startsWith("view:")));
  if (!topics.length) return;
  const { subjects, revision } = frame;
  return { trigger: "invalidated", target: { topics, ...(subjects ? { subjects } : {}), ...(revision !== undefined ? { revision } : {}) } };
}

export function frameRefresh(root: HTMLElement, port: MessagePort, scope: FrameScope, pack: FramePack,
  grant: NonNullable<FramePack["authorization"]>, route: (path: string) => string, visible: () => boolean, failed: (error: unknown) => void) {
  let stop: (() => void) | undefined;
  const permissions = grant.refresh;
  const side = document.body.dataset.sideView?.split("/").at(-1);
  const view = permissions?.views.find(item => (item.contribution_id ?? pack.plugin_id + "." + item.view_id) === root.dataset.pluginContribution)
    ?? permissions?.views.find(item => item.view_id === (side ?? pack.id));
  const post = (detail: Notice) => port.postMessage({ type: "refresh", ...detail });
  const headers = { "x-molis-plugin-page": grant.page_id };
  const dispatch = (detail: Notice) => root.dispatchEvent(new CustomEvent("molis-work:view-refresh", { detail }));
  let revision: string | undefined;
  const listen = () => {
    if (stop || !permissions) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([scope.signal, lifetime.signal]);
    const handlers = createRefreshHandlers(signal, () => {}, failed);
    handlers.setVisible(visible());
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
      const embedded = batch.filter(id => id !== pack.plugin_id);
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
    const stream = subscribeShellEvents({ frame(frame) {
      if (frame.kind === "directory" && frame.partition_id === permissions.partition_id) {
        void verify().catch((error: { status?: number }) => {
          if (error.status === 403 && scope.alive && !signal.aborted) { port.postMessage({ type: "refresh-revoke" }); stop?.(); }
        });
        return;
      }
      const notice = viewRefreshNotice(frame, permissions, pack.plugin_id, view?.view_id, visible());
      if (!notice) return;
      delivery = delivery.then(async () => {
        await verify(frame.kind === "invalidate" ? frame.plugin_uuid : undefined);
        if (signal.aborted || !scope.alive || frame.kind === "reset" && !visible()) return;
        if (frame.kind === "invalidate") sources.add(frame.plugin_uuid);
        dispatch(notice);
      }).catch(() => { /* The source or page closed before DOM delivery. */ });
    } });
    const focus = () => { if (visible() && view?.refresh?.revalidate_on_focus) dispatch({ trigger: "focus" }); };
    const blur = scope.listen(window, "focus", focus);
    let first = true;
    const visibility = scope.whenVisible(() => {
      handlers.setVisible(true);
      if (!first && view?.refresh?.revalidate_on_visible) dispatch({ trigger: "visible" });
      first = false;
      const timer = view?.refresh?.interval_ms === undefined ? undefined : setInterval(() => { if (visible()) dispatch({ trigger: "interval" }); }, Math.min(view.refresh.interval_ms, 2 ** 31 - 1));
      return () => { clearInterval(timer); handlers.setVisible(false); };
    });
    stop = () => { lifetime.abort(); unbind(); stream.close(); blur(); visibility(); stop = undefined; };
  };
  scope.own(() => stop?.());
  return (message: Extract<FrameUp, { type: "refresh-subscribe" | "invalidate" }>) => {
    if (message.type === "refresh-subscribe") { if (message.active) listen(); else stop?.(); return; }
    void molisWorkRequest(route(pluginRouteBase(pack.plugin_id) + "/invalidate"), { scope, headers, body: message.target ?? {} }).catch(failed);
  };
}
