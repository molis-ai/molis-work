import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { setLetters } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SKILL_CARD_STYLES } from "../../styles/skill-cards.js";
import { SKILL_READING_STYLES } from "../../styles/skill-reading.js";

export const pageSize = 8;

export function overviewButton(label: string) {
  return renderButton({ icon: "grid", iconOnly: true, variant: "ghost", size: "icon", label,
    className: "kit-overview", attrs: { title: label, "data-craft-tip": "", "data-kit-act": "overview" } });
}

export function pager(page: number, total: number, count: number) {
  const readText = globalThis.t.text;
  const arrow = (back: boolean) => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-kit-act="page" data-kit-v="${page + (back ? -1 : 1)}"
    aria-label="${esc(readText(back ? "workbench.kit.previous" : "workbench.kit.next"))}"${(back ? !page : page + 1 >= total) ? " disabled" : ""}>${icon(back ? "chevron-left" : "chevron-right")}</button>`;
  return `<footer class="kit-pager"><span class="kit-shortcuts"><kbd>1</kbd>${count > 1 ? ` – <kbd>${count}</kbd>` : ""} ${esc(readText("workbench.kit.select"))}　<kbd>/</kbd> ${esc(readText("workbench.capabilities.search"))}</span>
    ${total > 1 ? `<div>${arrow(true)}<span aria-live="polite">${page + 1}　/　${total}</span>${arrow(false)}</div>` : ""}</footer>`;
}

export function addReadingStyles() {
  if (document.querySelector("style[data-skill-reading]")) return;
  const style = document.createElement("style");
  style.dataset.skillReading = "";
  style.textContent = SKILL_CARD_STYLES + SKILL_READING_STYLES;
  document.head.append(style);
}

export function readingKeys(event: KeyboardEvent, root: HTMLElement, search: HTMLInputElement, reading: boolean, back: () => void) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || !root.isConnected || !root.checkVisibility()) return;
  const target = event.target as HTMLElement;
  if (!root.contains(target) && target !== document.body) return;
  if (target.closest("input,textarea,select,[contenteditable=true],dialog,[popover]") || document.querySelector("dialog[open],:popover-open")) return;
  if (reading && event.key === "Escape") back();
  else if (event.key === "/" && search.checkVisibility()) search.focus();
  else if (reading) return stepReading(root, event);
  else {
    const cards = Array.from(root.querySelectorAll<HTMLElement>(".kit-rows .skill-tile"));
    const index = cards.indexOf(target);
    if (/^[1-8]$/.test(event.key) && cards[Number(event.key) - 1]) cards[Number(event.key) - 1]!.click();
    else if (index >= 0 && ["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(event.key)) {
      const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
      const cols = vertical ? getComputedStyle(root.querySelector(".kit-rows")!).gridTemplateColumns.split(" ").length : 1;
      cards[index + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -cols : cols)]?.focus();
    } else return;
  }
  event.preventDefault();
}

function stepReading(root: HTMLElement, event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const target = event.target as HTMLElement;
  if (!target.matches(".kit-rail :is(button,a), .kit-detail h3")) return;
  const current = target.matches("button,a") ? target : root.querySelector(".kit-rail [aria-current]");
  const next = event.key === "ArrowDown" ? current?.nextElementSibling : current?.previousElementSibling;
  if (!(next instanceof HTMLElement) || !next.checkVisibility()) return;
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

// A single column needs the name of the directory even when the workbench has no window toolbar.
function prepareReadingBar(body: HTMLElement) {
  const trail = body.querySelector<HTMLElement>(".kit-detail > .mw-list-detail__trail");
  if (!trail || trail.classList.contains("kit-reading-bar")) return;
  const back = trail.querySelector<HTMLElement>("[data-list-up]");
  if (!back) return;
  const label = back.querySelector('[data-slot="button-label"]');
  const previous = back.dataset.upEntry;
  if (previous) {
    // Keep the full action in a split view and the short destination in the compact toolbar.
    if (label?.textContent) back.setAttribute("aria-label", label.textContent);
    const name = document.createElement("span");
    name.className = "kit-return";
    name.textContent = previous;
    back.append(name);
  } else {
    const page = body.closest(".settings-document");
    const title = page?.querySelector<HTMLSelectElement>("[data-kit-kind]")?.selectedOptions[0]?.text
      ?? page?.querySelector(".kit-toolbar h1")?.textContent;
    if (title && label) {
      label.textContent = title;
      back.setAttribute("aria-label", globalThis.t.text("workbench.kit.back-to-entry", { name: title }));
      trail.querySelector(".mw-list-detail__path")?.remove();
    }
  }
  const chrome = document.querySelector("body.project-preferences-page > .project-preferences-chrome");
  trail.classList.add("kit-reading-bar");
  if (chrome) trail.append(chrome.cloneNode(true));
}

/** Only split the names on the visible page and those the person has actually reached in the directory. */
export function prepareReading(body: HTMLElement) {
  prepareReadingBar(body);
  const rail = body.querySelector<HTMLElement>(".kit-rail");
  if (!rail) {
    body.querySelectorAll<HTMLElement>(".kit-rows .kit-row").forEach(letterName);
    return;
  }
  const active = rail.querySelector<HTMLElement>("[aria-current]");
  if (active) {
    letterName(active);
    const frame = rail.getBoundingClientRect(), box = active.getBoundingClientRect();
    if (box.height && (box.top < frame.top + 8 || box.bottom > frame.bottom - 8))
      rail.scrollTop += box.top - frame.top - (frame.height - box.height) / 2;
  }
  if (rail.dataset.ready) return;
  rail.dataset.ready = "true";
  // The source stays in every accessible name. Visually, mark a change of source once.
  let previous: string | undefined;
  for (const label of rail.querySelectorAll("small")) {
    if (label.textContent !== previous && previous !== undefined) label.dataset.groupStart = "";
    previous = label.textContent;
  }
  if (rail.querySelector("[data-group-start]")) rail.querySelector("small")!.dataset.groupStart = "";
  const fade = () => {
    const above = rail.scrollTop > 1, below = rail.scrollHeight - rail.clientHeight - rail.scrollTop > 1;
    if (above || below) rail.dataset.more = above && below ? "both" : above ? "start" : "end";
    else delete rail.dataset.more;
  };
  rail.addEventListener("scroll", fade, { passive: true });
  rail.addEventListener("pointerover", event => {
    const row = (event.target as Element).closest<HTMLElement>("button,a");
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
