import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiDraftFlushDetail, UiFailureSteps, UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BackgroundTaskRow, BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";

/** As long as `molisToast` holds a failure. One with an ID or a step stays longer by itself. */
const FAILURE_MS = 7000;

type BusyRunner = <R>(el: HTMLElement, fn: () => Promise<R>) => Promise<R>;

/** Runs an async action through the workbench's shared `molisBusy` button guard when available. */
export function runBusy<T>(btn: HTMLElement | null | undefined, work: () => Promise<T>): Promise<T> {
  const busy = (globalThis as typeof globalThis & { molisBusy?: BusyRunner }).molisBusy;
  return btn && busy ? busy(btn, work) : work();
}

/**
 * A failure with no place of its own on the page, as a toast: its words, its diagnostic ID and the next step it names. The one way a
 * platform page does this; a failure that has a place is shown there (`molisWorkRequest.show`), and `molisToast` is for what went well.
 * A page with no toast yet gets the one `molisToast` would have made. A cancelled call shows nothing.
 */
export function toastFailure(error: unknown, fallback = globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"), steps?: UiFailureSteps): void {
  if (isAbortError(error)) return;
  let target = document.querySelector<HTMLElement>("[data-toast], [data-molis-host-toast]");
  if (!target) {
    target = document.createElement("div");
    target.className = "mw-toast mw-toast--host";
    target.dataset.molisHostToast = "";
    target.setAttribute("role", "status");
    target.setAttribute("aria-live", "polite");
    document.body.append(target);
  }
  target.hidden = false;
  target.dataset.mwState = "failed";
  molisWorkRequest.toast(target, error, fallback, { ms: FAILURE_MS, steps });
}

/** A file's bytes as base64, the form an upload carries in JSON. */
export const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/** The project tabs and the maximized assistant on the chooser use the same navigation keys. */
export const editable = (node: HTMLElement) =>
  node?.nodeType === 1 &&
  Boolean(node.closest<HTMLTextAreaElement>('input, textarea, select, [contenteditable=""], [contenteditable="true"], .xterm'));

export const historyShortcut = (event: KeyboardEvent, mac: boolean) => {
  if (event.defaultPrevented || event.repeat) return 0;
  if (mac && event.metaKey && !event.altKey && !event.ctrlKey && (event.key === "[" || event.key === "]"))
    return event.key === "[" ? -1 : 1;
  if (
    event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
    !editable(event.target as HTMLElement)
  )
    return event.key === "ArrowLeft" ? -1 : 1;
  return 0;
};

interface Membership {
  project_id: string;
  revision: string;
  plugins: string[];
}

/** The plugins that are on, of a space as the Host answers for it: one the person switched off there can be added again, like one it does not have. */
export function pluginsOn<Row extends { plugins: string[]; switched_off?: string[] }>(row: Row): Row {
  return { ...row, plugins: row.plugins.filter((id) => !row.switched_off?.includes(id)) };
}

/** The plugins a space has on now, and the revision a change to them is made against. */
export async function spacePlugins(space: string, signal?: AbortSignal): Promise<Membership | undefined> {
  const { projects } = await molisWorkRequest<{ projects: Membership[] }>("/api/settings/project-plugins", { signal });
  const found = projects.find((project) => project.project_id === space);
  return found && pluginsOn(found);
}

/**
 * Turns a plugin on in a space named by the page: the market's own request, made against what that space has now, so a change made
 * elsewhere meanwhile is refused instead of overwritten. The person's catalog decides.
 */
export async function enablePlugin(space: string, id: string): Promise<void> {
  await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(space) + "/plugins", {
    method: "POST",
    body: { plugin_id: id, expected_revision: (await spacePlugins(space))?.revision },
    fallback: globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"),
  });
}

interface StreamEvents {
  message(data: string, name: string): void;
  id?(id: string): void;
  retry?(delay: number): void;
}

/** How long a page is out of sight before it lets a connection of its own go: looking into another tab for a moment costs nothing. */
export const REST_AFTER_MS = 30_000;

/** The SSE framing used by both bound plugin ports and Home appearance invalidation. */
export async function readEventStream(body: ReadableStream<Uint8Array>, events: StreamEvents): Promise<void> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = "", data: string[] = [], eventName = "message";
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      buffer += decoder.decode(part.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/u, ""); buffer = buffer.slice(end + 1);
        if (!line) {
          if (data.length) events.message(data.join("\n"), eventName);
          data = []; eventName = "message"; continue;
        }
        const colon = line.indexOf(":"), field = colon < 0 ? line : line.slice(0, colon), value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /u, "");
        if (field === "data") data.push(value);
        else if (field === "event") eventName = value || "message";
        else if (field === "id" && !value.includes("\0")) events.id?.(value);
        else if (field === "retry" && /^\d+$/u.test(value)) events.retry?.(Math.min(30_000, Math.max(250, Number(value))));
      }
    }
  } finally { await reader.cancel(); }
}

/** Keep keyboard movement inside the existing presentation menu, including trusted carrier and discussion documents. */
export function positionMenuKey(event: KeyboardEvent) {
  const hit = event.target as Element | null, menu = hit?.closest?.<HTMLDetailsElement>(".mw-presentation__more[open]");
  if (!menu || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Escape") {
    event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector("summary")?.focus({ preventScroll: true }); return;
  }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter(item => item.checkVisibility() && !item.matches(":disabled")
    && (item.hasAttribute("data-framed-control") || !item.matches("[aria-disabled=true]")));
  const at = items.findIndex(item => item === hit);
  const next = event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1) :
    items[(at < 0 ? event.key === "ArrowDown" ? 0 : items.length - 1 : (at + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length)];
  if (next) { event.preventDefault(); next.focus({ preventScroll: true }); next.scrollIntoView({ block: "nearest" }); }
}

/** A result that may have been written stays unavailable on this browser tab, including when its carrier reopens. */
export function unsettledSurfaceActions(namespace: string) {
  const local = new Set<string>();
  const key = (id: string) => "molis.surface-unsettled:" + namespace + ":" + id;
  return {
    has(id: string) {
      try { return local.has(id) || sessionStorage.getItem(key(id)) !== null; }
      catch { return local.has(id); }
    },
    keep(id: string, preparation: string) {
      local.add(id);
      try { sessionStorage.setItem(key(id), preparation); } catch { /* Same-page redraws still retain it. */ }
    },
    clear(id: string) {
      local.delete(id);
      try { sessionStorage.removeItem(key(id)); } catch { /* The page had no session storage. */ }
    },
  };
}

/** Asks the inputs of `target` to write their drafts now (`molis-work:draft-flush`); settles when every write they handed back has. */
export async function flushTypedDrafts(target: Document, stillQuitting?: () => boolean): Promise<void> {
  // A draft listener may use the same save action. Let it observe the original result before asking it to flush.
  if (stillQuitting) {
    await globalThis.molisWorkRequest?.waitForWrites();
    if (!stillQuitting()) return;
  }
  const writes: Promise<unknown>[] = [];
  let open = true;
  const detail: UiDraftFlushDetail = Object.freeze({ quitting: !!stillQuitting, waitUntil: (promise: Promise<unknown>) => { if (open) writes.push(promise); } });
  target.dispatchEvent(new CustomEvent<UiDraftFlushDetail>("molis-work:draft-flush", { detail }));
  open = false;
  // Some controls report a refusal inline and resolve their own promise. Also observe the writes the event just started.
  if (stillQuitting) await Promise.all([...writes, globalThis.molisWorkRequest?.waitForWrites()]);
  else await Promise.allSettled(writes);
}

/** The browser draft owner. The caller supplies its trusted namespace and lifetime; pages supply only bounded local keys. */
export function pageDraftStore(namespace: string, assertCurrent: () => void): UiPageDrafts {
  const keyOf = (key: string) => {
    if (!key || key.length > 256) throw new Error("Draft refused");
    return new URL("/.molis-draft/" + encodeURIComponent(key), location.origin).href;
  };
  const valueOf = (value: string | null) => { if (value !== null && (typeof value !== "string" || new TextEncoder().encode(value).byteLength > 16 * 1024 * 1024)) throw new Error("Draft refused"); };
  const withDraft = async <T>(key: string, use: (cache: Cache, path: string) => Promise<T>): Promise<T> => {
    assertCurrent();
    const path = keyOf(key);
    // Read and write in submission order across all documents with this owner and key.
    return await navigator.locks.request(namespace + ":" + path, async () => {
      assertCurrent(); const cache = await caches.open(namespace); assertCurrent();
      const result = await use(cache, path);
      assertCurrent();
      return result;
    });
  };
  const read = async (cache: Cache, path: string) => (await (await cache.match(path))?.text()) ?? null;
  const change = async (key: string, value: string | null, expected?: string | null) => {
    valueOf(value);
    if (expected !== undefined) valueOf(expected);
    return withDraft(key, async (cache, path) => {
      if (expected !== undefined && await read(cache, path) !== expected) return false;
      assertCurrent();
      if (value === null) await cache.delete(path); else await cache.put(path, new Response(value));
      return true;
    });
  };
  return {
    async read(key) { return withDraft(key, read); },
    async write(key, value) { await change(key, value); },
    compareAndSwap: (key, expected, value) => change(key, value, expected),
  };
}

/**
 * An answer the owner accepted keeps its control busy until a read started after it asks that owner again: the task changes on
 * its owner's side, so until then the page still shows the question or command just answered (WLN-34, WLN-10). A read that
 * cannot reach that owner, or a slice of another one, keeps it busy; the next read that does lets it go, and the control shows
 * whatever the owner offers then.
 */
export function acceptedAnswers() {
  const accepted = new Map<string, { afterSequence: number | null; afterTime: number; source: BackgroundTaskRow["source"] }>();
  const readSequence = () => (globalThis as { molisWorkAttentionSequence?: () => number }).molisWorkAttentionSequence?.();
  return {
    has: (key: string) => accepted.has(key),
    accept(key: string, source: BackgroundTaskRow["source"]): void {
      const current = readSequence();
      accepted.set(key, { afterSequence: typeof current === "number" ? current : null, afterTime: performance.now(), source });
    },
    /** `sources`: the task sources the read asked again; absent, all of them. */
    observe(issues: BackgroundTasksReadResult["issues"], started: number, sequence?: number, sources?: readonly BackgroundTaskRow["source"][]): boolean {
      let changed = false;
      for (const [key, answer] of accepted) {
        const fresher = answer.afterSequence !== null && typeof sequence === "number" ? sequence > answer.afterSequence : started > answer.afterTime;
        if (!fresher) continue;
        const { provider_id, capability_id } = answer.source;
        if (sources && !sources.some(source => source.provider_id === provider_id && source.capability_id === capability_id)) continue;
        if (issues.some(({ source }) => source.provider_id === provider_id && source.capability_id === capability_id)) continue;
        accepted.delete(key);
        changed = true;
      }
      return changed;
    },
  };
}
export type AcceptedAnswers = ReturnType<typeof acceptedAnswers>;

/** The same file as the browser knows files: a second reading of it is a new object. */
export const sameFile = (one: Pick<File, "name" | "size" | "type" | "lastModified">, other: Pick<File, "name" | "size" | "type" | "lastModified">) =>
  one.name === other.name && one.size === other.size && one.type === other.type && one.lastModified === other.lastModified;
