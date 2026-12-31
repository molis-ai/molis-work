import { collectPages, motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string | null): HTMLElementTagNameMap[K];
export function el(tag: string, className?: string, text?: string | null): HTMLElement;
export function el(tag: string, className?: string, text?: string | null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** Moving a child unnecessarily would drop the focus and any selection inside it. */
export function placer(parent: Element) {
  let last: Element | null = null;
  return <T extends Element>(child: T) => {
    const want = last ? last.nextElementSibling : parent.firstElementChild;
    if (want !== child) {
      // Reordering a live row with insertBefore detaches its focused control
      // and restarts its animation. Use a state-preserving move where available.
      const target = parent as Element & { moveBefore?(node: Node, before: Node | null): void };
      if (target.moveBefore && child.parentElement === parent) target.moveBefore(child, want);
      else {
        const focus = document.activeElement;
        parent.insertBefore(child, want);
        if (focus instanceof HTMLElement && child.contains(focus) && document.activeElement === document.body) focus.focus({ preventScroll: true });
      }
    }
    last = child;
    return child;
  };
}

export function keyed<T extends HTMLElement>(parent: HTMLElement, attribute: string, key: string, create: () => T): T {
  let node = [...parent.children].find(child => child.getAttribute(attribute) === key) as T | undefined;
  if (!node) { node = create(); node.setAttribute(attribute, key); parent.append(node); }
  return node;
}
export function setText(node: Element, text: string) { if (node.textContent !== text) node.textContent = text; }

export const attr = (node: Element | null, key: string, value: string) => node?.setAttribute(key, value);
export const uuid = () => crypto.randomUUID();
export const emit = (event: Event) => document.dispatchEvent(event);
export const clip = (text: string, size: number) => text.length > size ? text.slice(0, size - 1) + "…" : text;
export const isMacPlatform = () => /Mac|iPhone|iPad/.test(navigator.platform);
export const subjectKey = (subject: { kind: string; id: string }) => subject.kind + ":" + subject.id;
/** Those a list shows: one the Assistant had with itself is only opened from what names it. */
export const listedWorks = <W extends { unlisted?: true }>(works: readonly W[]): W[] => works.filter(work => !work.unlisted);
export const workApiPath = (id: string, suffix = "") => "/works/" + encodeURIComponent(id) + suffix;
export const formatClock = (seconds: number) =>
  String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");

/** Cycle focus across keyboard-navigable controls for vertical or horizontal lists. */
export function moveFocusByArrow(items: HTMLElement[], current: Element | null, key: string, includeBounds = false) {
  const at = items.indexOf(current as HTMLElement);
  if (!items.length) return false;
  if (includeBounds && key === "Home") { items[0]?.focus(); return true; }
  if (includeBounds && key === "End") { items[items.length - 1]?.focus(); return true; }
  const delta = key === "ArrowDown" || key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "ArrowLeft" ? -1 : 0;
  if (!delta) return false;
  items[(at + delta + items.length) % items.length]?.focus();
  return true;
}

/** Collect every cursor page sequentially while stopping immediately if the caller aborts or goes stale. */
export async function readCursorPages<T>(
  fetchPage: (cursor: string | null) => Promise<{ items: T[]; next_cursor: string | null }>,
  onPage?: (items: T[], hasMore: boolean) => boolean | void,
) {
  let stopped = false;
  await collectPages(fetchPage, {
    onPage: (page, hasMore) => {
      if (onPage && onPage(page.items as T[], hasMore) === false) { stopped = true; return false; }
    },
  });
  return !stopped;
}

/** Keep the sheets above the dock and share its resting height with the bar. */
export function measureDock(bar: HTMLElement, titlebar?: Element | null) {
  const height = bar.offsetHeight;
  const titleBottom = titlebar?.getBoundingClientRect().bottom;
  if (height) document.body.style.setProperty("--dock-h", height + "px"); else document.body.style.removeProperty("--dock-h");
  if (titleBottom !== undefined) document.body.style.setProperty("--workbench-titlebar-bottom", Math.ceil(titleBottom) + "px");
}

/** A departing row no longer takes space or clicks. Animate only a still
 * available row being put away, never a removed file or an obsolete action. */
export function dockRow(row: HTMLElement, settled: (draw: () => void) => void) {
  let leaving: Animation | undefined;
  const finish = () => {
    const exit = leaving;
    leaving = undefined;
    exit?.cancel();
    row.hidden = true;
    row.inert = false;
    delete row.dataset.leaving;
  };
  return (visible: boolean, putAway = false) => {
    if (visible || !putAway) {
      if (leaving) finish();
      row.hidden = !visible;
      return;
    }
    if (row.hidden || leaving) return;
    if (!row.animate || isCraftStill()) return finish();
    row.dataset.leaving = "";
    row.inert = true;
    const exit = leaving = row.animate({ opacity: [1, 0] }, { duration: motionDuration("--dur-press"), easing: motionCurve(), fill: "forwards" });
    exit.onfinish = exit.oncancel = () => settled(() => { if (leaving === exit) finish(); });
  };
}

/** Only the navigation that requested focus may take it. A receiver can
 * briefly be disabled during a handoff. Wait at most the shell's move, and
 * yield as soon as the person picks another target. */
export function typeableOrCap(input: HTMLTextAreaElement, signal: AbortSignal) {
  const ready = () => input.isConnected && !input.disabled && !input.readOnly && !input.closest("[inert], [hidden]");
  if (signal.aborted || document.activeElement === input) return;
  if (ready()) return input.focus({ preventScroll: true });
  if (!input.isConnected) return;
  const observer = new MutationObserver(() => {
    if (!ready()) return;
    cancel();
    input.focus({ preventScroll: true });
  });
  const cancel = () => {
    observer.disconnect();
    clearTimeout(cap);
    signal.removeEventListener("abort", cancel);
    document.removeEventListener("focusin", cancel, true);
    document.removeEventListener("pointerdown", cancel, true);
  };
  const cap = window.setTimeout(cancel, motionDuration());
  signal.addEventListener("abort", cancel, { once: true });
  document.addEventListener("focusin", cancel, true);
  document.addEventListener("pointerdown", cancel, true);
  for (let node: HTMLElement | null = input; node; node = node.parentElement) {
    observer.observe(node, { attributes: true, attributeFilter: ["readonly", "disabled", "inert", "hidden"] });
  }
}
