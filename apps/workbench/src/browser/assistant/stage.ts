import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";

export const createPresentation = ({island,panel,signal}: { island: HTMLElement; panel: HTMLElement; signal: AbortSignal })=>{
  const expand=island.querySelector<HTMLElement>('[data-assistant-expand]'),retract=island.querySelector<HTMLElement>('[data-assistant-retract]');
  let on=false;
  const set=(next: boolean)=>{
    if(on===next)return;
    on=next;panel.toggleAttribute('data-max',next);document.body.toggleAttribute('data-assistant-max',next);
    if(expand)expand.hidden=next;if(retract)retract.hidden=!next;
  };
  expand?.addEventListener('click',()=>{set(true);retract?.focus();},{signal});
  retract?.addEventListener('click',()=>{set(false);expand?.focus();},{signal});
  signal.addEventListener('abort', () => set(false), { once: true });
  return {set,get on(){return on;}};
};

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
    if (!row.animate || document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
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
