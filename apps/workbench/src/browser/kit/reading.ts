import { setLetters } from "../letters.js";
import { SKILL_CARD_STYLES } from "../../styles/skill-cards.js";
import { SKILL_READING_STYLES } from "../../styles/skill-reading.js";

export function addReadingStyles() {
  if (document.querySelector("style[data-skill-reading]")) return;
  const style = document.createElement("style");
  style.dataset.skillReading = "";
  style.textContent = SKILL_CARD_STYLES + SKILL_READING_STYLES;
  document.head.append(style);
}

export function stepReading(root: HTMLElement, event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const target = event.target as HTMLElement;
  if (!target.matches(".kit-rail button, .kit-detail h3")) return;
  const current = target.matches("button") ? target : root.querySelector(".kit-rail [aria-current]");
  const next = event.key === "ArrowDown" ? current?.nextElementSibling : current?.previousElementSibling;
  if (!(next instanceof HTMLButtonElement) || !next.checkVisibility()) return;
  event.preventDefault();
  next.click();
  if (next.hasAttribute("aria-current")) next.focus({ preventScroll: true });
}

export function rememberScroll(body: HTMLElement) {
  const positions = new Map<Element, number>();
  for (let node = body.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight) positions.set(node, node.scrollTop);
  }
  return () => { for (const [node, position] of positions) node.scrollTop = position; };
}

function letterName(row: HTMLElement) {
  const name = row.querySelector<HTMLElement>("strong");
  if (!name || name.firstElementChild || !name.textContent) return;
  const text = name.textContent;
  if (setLetters(name, text, { word: "kit-word", letter: "kit-letter" })) name.setAttribute("aria-label", text);
}

/** Only split the names on the visible page and those the person has actually reached in the directory. */
export function prepareReading(body: HTMLElement) {
  const rail = body.querySelector<HTMLElement>(".kit-rail");
  if (!rail) {
    body.querySelectorAll<HTMLElement>(".kit-rows .kit-row").forEach(letterName);
    return;
  }
  const active = rail.querySelector<HTMLElement>("[aria-current]");
  if (active) letterName(active);
  if (rail.dataset.ready) return;
  rail.dataset.ready = "true";
  const fade = () => {
    const above = rail.scrollTop > 1, below = rail.scrollHeight - rail.clientHeight - rail.scrollTop > 1;
    if (above || below) rail.dataset.more = above && below ? "both" : above ? "start" : "end";
    else delete rail.dataset.more;
  };
  rail.addEventListener("scroll", fade, { passive: true });
  rail.addEventListener("pointerover", event => {
    const row = (event.target as Element).closest("button");
    if (row && event.pointerType !== "touch") letterName(row);
  });
  if ("ResizeObserver" in window) new ResizeObserver(fade).observe(rail);
  fade();
}

const still = () => document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Only the chosen name changes place. The other names arrive where they will stay. */
export function changeReading(body: HTMLElement, draw: () => void, next: boolean, key?: string) {
  const rail = body.querySelector<HTMLElement>(".kit-rail");
  const selected = key ? `[data-kit-v="${CSS.escape(key)}"] strong` : ".kit-rail [aria-current] strong";
  const move = !still() && Boolean(rail) !== next;
  const start = move ? body.querySelector<HTMLElement>(selected)?.getBoundingClientRect() : undefined;
  const retained = rail?.scrollTop ?? 0;
  const previous = body.querySelector(".kit-motion");
  if (previous) {
    previous.remove();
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
    if (box.top < frame.top + 8 || box.bottom > frame.bottom - 8)
      current.scrollTop += box.top - frame.top - (frame.height - box.height) / 2;
  }
  if (still()) return;
  const tokens = getComputedStyle(body);
  const duration = parseFloat(tokens.getPropertyValue("--dur-arrive"));
  const easing = tokens.getPropertyValue("--ease-quint").trim();
  if (!(duration > 0) || !easing) return;

  const keyAfter = next ? active?.dataset.kitV : rail?.querySelector<HTMLElement>("[aria-current]")?.dataset.kitV;
  const title = start?.height && keyAfter ? body.querySelector<HTMLElement>(`[data-kit-v="${CSS.escape(keyAfter)}"] strong`) : null;
  const box = title?.getBoundingClientRect();
  if (start && title && box?.height) {
    const frame = body.getBoundingClientRect();
    const copy = document.createElement("span");
    const style = getComputedStyle(title);
    copy.textContent = title.textContent;
    Object.assign(copy.style, { left: box.left - frame.left + "px", top: box.top - frame.top + "px", width: box.width + "px",
      fontSize: style.fontSize, lineHeight: style.lineHeight, fontWeight: style.fontWeight });
    const layer = document.createElement("div");
    layer.className = "kit-motion";
    layer.setAttribute("aria-hidden", "true");
    layer.append(copy);
    body.append(layer);
    const arrival = duration * .82;
    title.animate([{ opacity: 0 }, { opacity: 0 }], { id: "kit-reveal", duration: arrival });
    const travel = copy.animate([{ transform: `translate(${start.left - box.left}px,${start.top - box.top}px)` },
      { transform: "none" }], { id: "kit-title", duration: arrival, easing });
    const remove = () => layer.remove();
    void travel.finished.then(remove, remove);
    const list = current ?? title.closest(".kit-rows");
    if (list) {
      const rows = [...list.children], at = rows.findIndex(row => row.contains(title));
      const viewport = current?.getBoundingClientRect();
      const visible = rows.filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.top < (viewport?.bottom ?? innerHeight) && rect.bottom > (viewport?.top ?? 0);
      });
      for (const row of visible) {
        const distance = Math.abs(rows.indexOf(row) - at);
        row.animate([{ opacity: 0 }, { opacity: 1 }], {
          id: "kit-reveal", duration: duration * .56, delay: duration * (.18 + Math.min(4, distance) * .07), easing, fill: "backwards",
        });
      }
    }
  }
  const detail = body.querySelector<HTMLElement>(".kit-detail");
  if (detail) {
    [...detail.children].forEach((part, i) => {
      if (!part.matches(".mw-list-detail__trail")) part.animate([{ opacity: 0 }, { opacity: 1 }],
        { id: "kit-reading", duration: duration * .7, delay: duration * ((move ? .28 : 0) + Math.min(i, 4) * .055), easing, fill: "backwards" });
    });
  }
}
