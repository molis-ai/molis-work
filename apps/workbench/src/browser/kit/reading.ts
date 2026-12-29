export function rememberScroll(body: HTMLElement) {
  const positions = new Map<Element, number>();
  for (let node = body.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight) positions.set(node, node.scrollTop);
  }
  return () => { for (const [node, position] of positions) node.scrollTop = position; };
}

/** Only measure visible names, including the scrolled portion of a long directory. */
function titles(body: HTMLElement, rail: HTMLElement | null) {
  const bounds = rail?.getBoundingClientRect();
  const rows = body.querySelectorAll<HTMLElement>('.kit-rows [data-kit-act="item"], .kit-rail [data-kit-act="item"]');
  const visible = new Map<string, { box: DOMRect; title: HTMLElement }>();
  for (const row of rows) {
    const title = row.querySelector("strong")!;
    const box = title.getBoundingClientRect();
    if (box.height && box.bottom > Math.max(0, bounds?.top ?? 0) && box.top < Math.min(innerHeight, bounds?.bottom ?? innerHeight))
      visible.set(row.dataset.kitV!, { box, title });
  }
  return visible;
}

/** The rail scrolls independently. Carry the names above both layouts so its scrollport cannot clip the motion. */
export function changeReading(body: HTMLElement, draw: () => void, next: boolean) {
  const rail = body.querySelector<HTMLElement>(".kit-rail");
  const still = document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const before = !still && Boolean(rail) !== next ? titles(body, rail) : undefined;
  const retained = rail?.scrollTop ?? 0;
  const previous = body.querySelector(".kit-motion");
  if (previous) {
    previous.remove();
    // A second click can reuse the rail before the first transition has finished.
    for (const effect of rail?.getAnimations({ subtree: true }) ?? []) {
      if (effect.id === "kit-reveal") effect.cancel();
    }
  }
  draw();
  const current = body.querySelector<HTMLElement>(".kit-rail");
  const active = current?.querySelector<HTMLElement>("[aria-current]");
  if (current && active) {
    current.scrollTop = retained;
    const frame = current.getBoundingClientRect(), box = active.getBoundingClientRect();
    if (box.top < frame.top || box.bottom > frame.bottom) current.scrollTop += box.top - frame.top - (frame.height - box.height) / 2;
  }
  if (still) return;
  const tokens = getComputedStyle(body);
  const duration = parseFloat(tokens.getPropertyValue("--dur-arrive"));
  const easing = tokens.getPropertyValue("--ease-quint").trim();
  if (!(duration > 0) || !easing) return;
  const move = before?.size && (!current || current.clientWidth);
  if (move) {
    const frame = body.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "kit-motion";
    layer.setAttribute("aria-hidden", "true");
    const arrival = duration * .85;
    for (const [key, { box, title }] of titles(body, current)) {
      const start = before.get(key)?.box;
      if (!start) continue;
      const copy = document.createElement("span");
      copy.textContent = title.textContent;
      const style = getComputedStyle(title);
      Object.assign(copy.style, { left: box.left - frame.left + "px", top: box.top - frame.top + "px", width: box.width + "px",
        fontSize: style.fontSize, lineHeight: style.lineHeight, fontWeight: style.fontWeight });
      layer.append(copy);
      // Only the moving copy is visible until it reaches the title's final position.
      title.animate([{ opacity: 0 }, { opacity: 0 }], { id: "kit-reveal", duration: arrival });
      copy.animate([{ transform: `translate(${start.left - box.left}px,${start.top - box.top}px) scale(${next ? 1.2 : .84})` },
        { transform: "none" }], { id: "kit-title", duration: arrival, easing });
    }
    body.append(layer);
    const remove = () => layer.remove();
    void layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: arrival, easing: "step-end", fill: "forwards" }).finished.then(remove, remove);
    const list = current ?? body.querySelector(".kit-rows");
    list?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: duration * .55, delay: duration * .42, easing, fill: "backwards" });
  }
  body.querySelector(".kit-detail")?.animate([{ opacity: 0, transform: move ? "translateX(32px)" : "translateY(4px)" }, { opacity: 1, transform: "none" }],
    { id: "kit-reading", duration: duration * (move ? .85 : .36), easing, delay: move ? duration * .24 : 0, fill: "backwards" });
}
