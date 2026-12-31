import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { FrameBox, FrameScope } from "./types.js";

/** Extracts a safe message string from an error value without assuming this realm's `Error` constructor. */
export function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) return error.message || fallback || String(error);
  if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message || fallback || String(error);
  }
  return fallback ?? String(error);
}

export function isSafePositiveId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

export function safeBridgeKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

export function plainRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function validBox(box: FrameBox | null | undefined): box is FrameBox {
  return Boolean(box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0);
}

export function createPortRpc<Result>(
  port: MessagePort,
  scope: FrameScope,
  match: (data: unknown) => { id: number; resolveValue?: Result; error?: Error } | null,
  closedError: () => Error = () => new Error("View closed"),
) {
  let sequence = 0;
  const pending = new Map<number, { resolve(value: Result): void; reject(error: Error): void; cleanup(): void }>();
  scope.own(() => {
    for (const entry of [...pending.values()]) {
      entry.cleanup();
      entry.reject(closedError());
    }
    pending.clear();
  });
  scope.listen(port, "message", (event) => {
    const matched = match((event as MessageEvent<unknown>).data);
    if (!matched) return;
    const entry = pending.get(matched.id);
    if (!entry) return;
    pending.delete(matched.id);
    entry.cleanup();
    if (matched.error) entry.reject(matched.error);
    else entry.resolve(matched.resolveValue as Result);
  });
  return (send: (id: number) => void, options?: { signal?: AbortSignal; onAbort?: (id: number) => void; abortError?: () => Error }) =>
    new Promise<Result>((resolve, reject) => {
      if (!scope.alive) { reject(closedError()); return; }
      const signal = options?.signal;
      if (signal?.aborted) { reject(signal.reason || (options?.abortError ? options.abortError() : new DOMException("Aborted", "AbortError"))); return; }
      const id = ++sequence;
      const onAbort = () => {
        if (!pending.delete(id)) return;
        options?.onAbort?.(id);
        reject(signal?.reason || (options?.abortError ? options.abortError() : new DOMException("Aborted", "AbortError")));
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      pending.set(id, { resolve, reject, cleanup });
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        send(id);
      } catch (error) {
        pending.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
}

export function checkPageGrant(
  route: (path: string) => string,
  pageId: string,
  scope: FrameScope | undefined,
  options?: { signal?: AbortSignal; body?: Record<string, unknown> },
): Promise<unknown> {
  return molisWorkRequest(route("/api/host/plugin-page-check"), {
    readOnly: true, body: options?.body ?? {},
    headers: { "x-molis-plugin-page": pageId },
    scope,
    ...(options?.signal ? { signal: options.signal } : {}),
  });
}

export function shellTopWindow(sameOriginOnly = true): Window | null {
  let shell: Window = window;
  try {
    if (window.top && (!sameOriginOnly || window.top.location.origin === location.origin)) shell = window.top;
  } catch {
    return sameOriginOnly ? window : null;
  }
  return shell;
}

export function focusPaneOf(host: { focusPane?(paneId: string): void }, root: HTMLElement): string | undefined {
  const paneId = root.closest<HTMLElement>("[data-tab-pane]")?.dataset.tabPane;
  if (paneId) host.focusPane?.(paneId);
  return paneId;
}

export function createSvgIcon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}
