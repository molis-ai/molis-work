import type { PageRefreshScope, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import { frameEnvironment, frameLanguage } from "./appearance.js";
import { installFrameFailures } from "./child.js";
import { framePage, frameRequests, pageDrafts } from "./frame-io.js";
import { sanitizeFrameToastOptions } from "./parent-shell.js";
import { SANDBOX_ENDED } from "./sandbox-ended.js";
import { SKETCH_REQUEST } from "./sketch.js";
import type { FrameConfig, FrameDown, FrameScope, FrameUp } from "./types.js";
import { pageRefreshTransport, readFrameData, replyPageData } from "./view.js";

/** What the Host's preview page (`plugin-studio/preview.ts`) says about the one draft it shows. */
export interface SandboxPreviewPage {
  readonly challenge: string;
  /** The preview's own addresses: signed for this sandbox instance, and nothing outside the sandbox answers them. */
  readonly invoke: string;
  readonly stage: string;
  readonly open: string;
  readonly events: string;
  readonly token: string;
  readonly actions: readonly string[];
  readonly refresh: PageRefreshScope;
  /** Everything the frame is told as it opens, but the stage's first data, which is read from the sandbox. */
  readonly config: Omit<FrameConfig, "initial">;
  /** Said when the page asks for something only an installed plugin's Host has. */
  readonly unavailable: string;
}

type SandboxAnswer = { ok: boolean; output?: unknown; error?: { code: string; text: string } };

/** What opens where the page goes to another plugin, in the reader's words. */
type Opened = { readonly opens: boolean; readonly text: string };

/** Where a link of the workbench's own goes: a plugin, or an object by its kind, and which one. */
function goesTo(url: string): { readonly at: string; readonly id?: string } | undefined {
  const { origin, searchParams } = URL.parse(url, location.origin) ?? {}, at = searchParams?.get("openPlugin") ?? searchParams?.get("openObject"), id = searchParams?.get("openItem");
  return origin === location.origin && at ? { at, ...(id ? { id } : {}) } : undefined;
}

/** What a page reports without expecting anything: the preview has no shell to tell. */
const REPORTS: ReadonlySet<FrameUp["type"]> = new Set<FrameUp["type"]>(["interaction", "interaction-claim", "context", "modal", "announce", "storage", "invalidate",
  "frame-asset-layout", "placement-slots", "placement-materials-sync", "context-report", "context-key", "on-closing", "transfer-pressed",
  "transfer-anchor-set", "replace-own-url", "shortcut", "draft-flushed"]);
const SHELL_NOTES: ReadonlySet<string> = new Set(["setTitle", "status", "recordGone", "recordSelected", "hideDirectory"]);

/**
 * The page around Plugin Studio's sandbox preview: the parent end of the frame's port, with the draft's isolated sandbox as its only
 * data port. The frame itself runs the installed page's own child (`startChild`), so there is one host to write a page against; what an
 * installation alone can offer (the shell, connections, files, other plugins) is refused here, and the person is told so.
 */
export function startSandboxPreview(mountClient: (root: HTMLElement) => FrameScope | null): void {
  const source = document.querySelector("script[data-studio-sandbox-page]"), frame = document.querySelector<HTMLIFrameElement>("[data-studio-sandbox-frame]");
  const root = document.querySelector<HTMLElement>("[data-plugin-initial]")?.parentElement, scope = mountClient(document.body);
  if (!source || !frame || !root || !scope) return;
  const page: SandboxPreviewPage = JSON.parse(source.textContent), { config } = page, pageId = page.refresh.origin_page;
  frameLanguage(config.text);

  const send = window.fetch.bind(window), route = (path: string) => path;
  const ask = (address: string, body: unknown, signal?: AbortSignal | null) => send(address, { method: "POST", credentials: "same-origin", signal, body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-molis-work-idempotency-key": crypto.randomUUID(), "x-molis-work-page-session": page.token } });
  const post = async (address: string, body: unknown, signal?: AbortSignal | null): Promise<Response> => {
    const response = await ask(address, body, signal);
    const { ok, output, error }: SandboxAnswer = await response.json();
    return ok ? reply(output, 200, response.headers) : reply({ code: error?.code, error: error?.text }, response.ok ? 400 : response.status);
  };
  const reply = (body: unknown, status = 200, from?: Headers) => new Response(JSON.stringify(body ?? null), { status,
    headers: { "content-type": "application/json", "content-language": from?.get("content-language") ?? "" } });
  /** Every request of the frame, and of the frame code that answers it, ends here: the sandbox answers it, or nothing does. */
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    if (url.pathname.startsWith("/api/stage/")) return post(page.stage, { path: url.pathname + url.search }, init?.signal);
    if (url.pathname === "/api/host/plugin-page-check") return reply({ current: true });
    if (url.pathname === "/api/host/plugin-page-actions") {
      const { mode, reference, input: given } = JSON.parse(String(init?.body));
      const capability_id = reference?.capability_id;
      if (mode !== "availability") return post(page.invoke, { capability_id, provider_id: reference?.provider_id, input: given }, init?.signal);
      if (page.actions.includes(capability_id)) return reply({ available: true });
    }
    return reply({ code: "actions.unavailable", error: page.unavailable }, 503);
  };
  const failures = installFrameFailures(text => navigator.clipboard.writeText(text));
  globalThis.molisWorkRequest = Object.assign(
    createUiRequest({ fetch, origin: location.origin, token: () => "", newKey: () => crypto.randomUUID(), readText: uiText.text }, UI_HOST_CLIENT_CODES),
    { text: failures.text, show: failures.show, toast: failures.toast });

  const unavailable = () => { window.molisToast?.(page.unavailable, { tone: "warning" }); };
  /** Another plugin, or one entry of it. There is no other page here, so what would open is looked up where that plugin runs beside the draft, and said. */
  const open = async (surface: unknown, id?: unknown) => {
    if (typeof surface !== "string" || id !== undefined && typeof id !== "string") return;
    try {
      const response = await ask(page.open, { surface, id }), answer: Opened & Pick<SandboxAnswer, "error"> = await response.json();
      // That it could not be looked up is not that there is no such entry.
      window.molisToast?.(response.ok ? answer.text : answer.error?.text ?? page.unavailable, { tone: response.ok && answer.opens ? "default" : "warning" });
    } catch { unavailable(); }
  };
  const fail = (reason: string) => {
    const notice = document.querySelector<HTMLElement>("[data-studio-sandbox-error]")!;
    notice.querySelector("p")!.textContent = reason;
    notice.hidden = false; frame.hidden = true;
    document.body.dataset.studioSandboxError = reason;
  };

  const connect = async () => {
    const initial = framePage(root)?.query ? await readFrameData(root, route, pageId, scope, {}) : undefined;
    const { port1: port, port2 } = new MessageChannel();
    const post = (message: FrameDown) => port.postMessage(message);
    const requests = frameRequests(port, pageId, scope, { root, pluginId: config.pluginId, actionPath: "/api/host/plugin-page-actions" });
    const kept = new Map<string, string | null>();
    const drafts = pageDrafts(port, scope, "molis-studio-sandbox:" + pageId, async ({ key, value, expected }) => {
      const current = kept.get(key) ?? null, swapped = expected === undefined || current === expected;
      if (value !== undefined && swapped) kept.set(key, value);
      return { value: kept.get(key) ?? null, swapped };
    });
    const environment = frameEnvironment(port, scope, document.body, frame);
    const refresh = pageRefreshTransport(root, scope, config.pluginId, { page_id: pageId, storage_scope: "", refresh: page.refresh }, route, environment.visible,
      event => post({ type: "refresh", ...event }), () => post({ type: "refresh-revoke" }), error => failures.toast(document.body, error),
      reader => {
        const events = new EventSource(page.events);
        events.onmessage = event => reader.frame(JSON.parse(event.data) as ShellEventFrame);
        return events;
      });
    const state = () => { const shown = environment.visible(); environment.publishState(shown); refresh.setVisible(shown); };
    environment.observeState(state);
    scope.whenVisible(() => { state(); return state; });
    const reads = new Map<number, AbortController>();
    port.onmessage = ({ data: message }: MessageEvent<FrameUp>) => {
      if (message.type === "fetch" || message.type === "abort" || message.type === "pull") void requests(message);
      else if (message.type === "read-page-data") {
        const { id, object, input } = message, controller = new AbortController();
        reads.set(id, controller);
        void replyPageData(port, id, root, route, pageId, scope, data => data, object, controller.signal, input).finally(() => reads.delete(id));
      } else if (message.type === "page-data-cancel") reads.get(message.id)?.abort();
      else if (message.type === "draft") void drafts(message);
      else if (message.type === "refresh-subscribe") refresh.subscribe(message.active);
      else if (message.type === "ready") { document.body.dataset.studioSandboxReady = "mounted"; state(); }
      else if (message.type === "failed") fail(message.message);
      else if (message.type === "ui" && message.name === "showToast") {
        const [text, options] = message.args, undo = (options as { undo?: unknown } | undefined)?.undo;
        if (typeof text !== "string") return;
        const shown = sanitizeFrameToastOptions(options);
        window.molisToast?.(text, typeof undo === "string" && shown && typeof shown === "object" ? { ...shown, undo: () => post({ type: "toast-undo", token: undo }) } : shown ?? undefined);
      } else if (message.type === "ui" && (message.name === "openItem" || message.name === "openBeside" || message.name === "openPlugin")) {
        // An entry of the draft's own opens in a tab, which the preview has not.
        void open(message.args[0], message.name === "openPlugin" ? undefined : message.args[1]);
      } else if (message.type === "link" && goesTo(message.url)) {
        const { at, id } = goesTo(message.url)!;
        void open(at, id);
      } else if (!(message.type === "ui" ? SHELL_NOTES.has(message.name) : REPORTS.has(message.type))) unavailable();
    };
    frame.contentWindow!.postMessage({ type: "studio-sandbox-init", challenge: page.challenge, config: { ...config, initial } satisfies FrameConfig }, "*", [port2]);
  };

  // On a copy of the person's data, which goes once no page has looked at it for a while: this one says that it does, whether or not the draft's own
  // wants to hear of changes. A stream that breaks is asked for again at once, and where there is none any more, the workbench is told.
  if (new URLSearchParams(location.search).get("i")?.startsWith("copy-")) {
    let stream: EventSource;
    const follow = () => {
      let opened = false;
      stream = new EventSource(page.events);
      stream.addEventListener("open", () => { opened = true; });
      stream.addEventListener("error", () => { stream.close(); if (!scope.alive) return; if (opened) follow(); else window.parent.postMessage({ type: SANDBOX_ENDED }, location.origin); });
    };
    follow();
    scope.own(() => stream.close());
  }

  // The workbench around this page asks what the draft's page looks like: the frame that has it answers.
  scope.listen(window, "message", incoming => {
    const { isTrusted, source, origin, data, ports } = incoming as MessageEvent<{ type?: unknown } | null>;
    if (isTrusted && source === window.parent && origin === location.origin && data?.type === SKETCH_REQUEST && ports[0]) frame.contentWindow!.postMessage(data, "*", [ports[0]]);
  });

  const unlisten = scope.listen(window, "message", incoming => {
    const event = incoming as MessageEvent<{ type?: string; challenge?: string } | undefined>;
    if (!event.isTrusted || event.source !== frame.contentWindow || event.origin !== "null" || event.data?.type !== "studio-sandbox-boot" || event.data.challenge !== page.challenge) return;
    unlisten();
    void connect().catch(error => fail(failures.text(error)));
  });
}
