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
  if (height) document.body.style.setProperty("--dock-h", height + "px"); else document.body.style.removeProperty("--dock-h");
  if (titlebar) document.body.style.setProperty("--workbench-titlebar-bottom", Math.ceil(titlebar.getBoundingClientRect().bottom) + "px");
}
