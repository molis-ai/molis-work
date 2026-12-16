export const createPresentation = ({island,panel}: { island: HTMLElement; panel: HTMLElement })=>{
  const expand=island.querySelector<HTMLElement>('[data-assistant-expand]'),retract=island.querySelector<HTMLElement>('[data-assistant-retract]');
  let on=false;
  // The panel's foot is set by the sheet; its height is what reaches the work surface's top.
  const measure=()=>{
    if(!on)return;
    const stage=document.querySelector<HTMLElement>('[data-plugin-stage]'),top=stage?stage.getBoundingClientRect().top:0;
    panel.style.setProperty('--assistant-max-h',Math.max(240,Math.round(panel.getBoundingClientRect().bottom-top))+'px');
  };
  const set=(next: boolean)=>{
    if(on===next)return;
    on=next;panel.toggleAttribute('data-max',next);document.body.toggleAttribute('data-assistant-max',next);
    if(expand)expand.hidden=next;if(retract)retract.hidden=!next;
    if(next)measure();else panel.style.removeProperty('--assistant-max-h');
  };
  expand?.addEventListener('click',()=>{set(true);retract?.focus();});
  retract?.addEventListener('click',()=>{set(false);expand?.focus();});
  window.addEventListener('resize',measure,{passive:true});
  new ResizeObserver(measure).observe(island);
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
    if (want !== child) parent.insertBefore(child, want);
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
export function measureDock(bar: HTMLElement, island: HTMLElement, titlebar?: Element | null) {
  const height = bar.offsetHeight;
  if (height) document.body.style.setProperty("--dock-h", height + "px"); else document.body.style.removeProperty("--dock-h");
  bar.toggleAttribute("data-dock-hidden", !height);
  if (titlebar) document.body.style.setProperty("--workbench-titlebar-bottom", Math.ceil(titlebar.getBoundingClientRect().bottom) + "px");
  // How far the input sits below the bar's top (the line stacks over it at a phone's width): what rides above the bar starts there.
  const inset = parseFloat(getComputedStyle(bar).paddingTop) || 0;
  island.style.setProperty("--center-rise", Math.max(0, Math.round(island.getBoundingClientRect().top - bar.getBoundingClientRect().top - inset)) + "px");}
