import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { filtering, load } from "./list.js";
import { citeNumber } from "./markdown.js";
import { part, q, type CogniaPage, type Viewport } from "./page.js";

const uiText = globalThis.t;
const pane = (page: CogniaPage) => q(page, page.editing ? "[data-cognia-editor]" : "[data-cognia-reading]");
const sources = (page: CogniaPage) => (page.draft ?? page.cur)?.references ?? [];

export function position(page: CogniaPage): Viewport {
  const sheet = pane(page), field = sheet.querySelector<HTMLTextAreaElement>("[name=body]");
  return { top: sheet.scrollTop, start: field?.selectionStart, end: field?.selectionEnd };
}

export function restore(page: CogniaPage, view: Viewport): void {
  const sheet = pane(page), field = sheet.querySelector<HTMLTextAreaElement>("[name=body]");
  if (field && !field.hidden && view.start !== undefined) {
    window.molisFit?.(field);
    field.setSelectionRange(view.start, view.end ?? view.start);
  }
  sheet.scrollTop = view.top;
}

function rows(page: CogniaPage) {
  const { materials } = page.state;
  return { materials, index: page.trail.length || page.editing ? -1 : materials.findIndex(item => item.id === page.cur?.material.id) };
}

export async function turn(page: CogniaPage, direction: number, open: (page: CogniaPage, id: string) => Promise<void>): Promise<void> {
  const { materials, index } = rows(page), current = page.cur;
  if (index < 0) return;
  if (direction > 0 && index === materials.length - 1 && page.nextCursor) await load(page, undefined, true);
  const fresh = rows(page), target = fresh.materials[fresh.index + direction];
  if (target && fresh.index >= 0 && current === page.cur && !page.opening) await open(page, target.id);
}

export function navigation(page: CogniaPage): void {
  const back = q(page, ".plugin-stage-back"), previous = page.trail.at(-1);
  const name = page.editing?.id ? "cognia.reading.body" : previous ? "draft" in previous ? "cognia.draft.title"
    : previous.editing ? "cognia.edit.title" : "cognia.reading.body" : filtering(page) ? "cognia.reading.results" : "cognia.reading.library";
  const label = uiText.text(name);
  part(back, "span").textContent = label;
  back.title = uiText.text("cognia.reading.return-to", { name: label });
  back.setAttribute("aria-label", back.title);
  const count = sources(page).length, button = q(page, ".cognia-sources");
  button.hidden = !count;
  part(button, "small").textContent = String(count);
  const steps = q(page, ".cognia-steps"), { materials, index } = rows(page);
  steps.hidden = index < 0 || materials.length < 2;
  if (steps.hidden) return;
  part(steps, "summary").textContent = `${index + 1} / ${materials.length}${page.nextCursor ? "+" : ""}`;
  part<HTMLButtonElement>(steps, "[data-cognia-action=previous]").disabled = !index;
  part<HTMLButtonElement>(steps, "[data-cognia-action=next]").disabled = index === materials.length - 1 && !page.nextCursor;
}

export function installReader(page: CogniaPage): void {
  const steps = q<HTMLDetailsElement>(page, ".cognia-steps details");
  steps.addEventListener("toggle", () => {
    if (!steps.open) return;
    part(steps, ".plugin-stage-more-actions").innerHTML = rows(page).materials.map(item =>
      `<button type="button" class="mw-btn mw-btn--ghost" data-cognia-action="jump" data-id="${esc(item.id)}" aria-current="${item.id === page.cur?.material.id}">${esc(item.title)}</button>`).join("");
    steps.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  });
  page.root.addEventListener("pointerdown", event => {
    for (const menu of page.root.querySelectorAll<HTMLDetailsElement>(".cognia-pane details[open]")) {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
  });
}

/** The reader already removed the repeated title and rendered Markdown. Never interpret the raw text again. */
export function updateOutline(page: CogniaPage): void {
  const reading = q(page, "[data-cognia-reading]");
  const body = reading.querySelector(".cognia-body");
  if (!body) { page.outline.update([]); return; }
  const headings = [...body.querySelectorAll<HTMLElement>("h3,h4,h5,h6")];
  const first = headings.reduce((level, node) => Math.min(level, Number(node.tagName[1])), 6);
  const sidebar = reading.querySelector<HTMLElement>(".cognia-aside");
  const sections = headings.map(target => ({
    target, title: target.textContent.trim(), level: Math.min(3, Number(target.tagName[1]) - first + 1),
  }));
  const links = sidebar ? [...sidebar.querySelectorAll<HTMLElement>("section > h2")].map(target => ({
    target, title: target.textContent, level: 1, sidebar,
  })) : [];
  page.outline.update([...sections, ...links].filter(item => item.title));
}

export function hideProof(page: CogniaPage): void {
  const panel = q(page, "#cognia-proof");
  panel.hidden = true;
  panel.replaceChildren();
  q(page, ".cognia-sources").setAttribute("aria-expanded", "false");
  page.proof = undefined;
}

export function peek(page: CogniaPage, anchor?: HTMLElement, number?: string): void {
  const panel = q(page, "#cognia-proof"), refs = sources(page), previous = page.proof;
  const selected = number ?? anchor?.dataset.cite ?? (previous ? undefined : refs[0] && citeNumber(refs[0]));
  const close = !anchor || !selected || selected === previous?.number || !refs.some(ref => citeNumber(ref) === selected);
  const sheet = pane(page), view = position(page), button = q(page, ".cognia-sources");
  for (const mark of sheet.querySelectorAll<HTMLElement>(".cognia-cite")) mark.setAttribute("aria-pressed", String(!close && selected === mark.dataset.cite));
  if (close) {
    const width = sheet.clientWidth;
    const unchanged = previous && Math.abs(previous.at - view.top) < 2;
    hideProof(page);
    // An explicit return to the same line takes precedence over the index's normal resize anchor.
    if (unchanged && width !== sheet.clientWidth && !page.editing && q(page, "[data-cognia-action=raw]").getAttribute("aria-pressed") !== "true") {
      page.outline.update([]);
      updateOutline(page);
    }
    (previous?.anchor.isConnected ? previous.anchor : button).focus({ preventScroll: true });
    restore(page, unchanged ? { ...view, top: previous.view.top } : view);
    return;
  }
  panel.hidden = false;
  button.setAttribute("aria-expanded", "true");
  panel.innerHTML = `<header>${uiText("cognia.reading.references")}<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-cognia-action="sources" aria-label="${uiText("cognia.dialog.close")}">${icon("x")}</button></header><div>`
    + refs.map(ref => {
      const num = citeNumber(ref), active = num === selected;
      return `<section><button type="button" data-cognia-action="cite" data-cite="${esc(num)}" aria-expanded="${active}"><b>[${esc(num)}]</b>${esc(ref.title)}${icon(active ? "chevron-up" : "chevron-down")}</button>`
        + (active ? `<small>${esc(uiText.text(ref.changed ? "cognia.reading.version-changed" : "cognia.reading.version", { number: ref.revision }))}</small><blockquote>${esc(ref.body)}</blockquote>
          <button type="button" class="cognia-link" data-cognia-action="reference" data-id="${esc(ref.material_id)}" data-revision="${ref.revision}">${uiText("cognia.reading.original")}${icon("external")}</button>` : "") + "</section>";
    }).join("") + "</div>";
  const list = part(panel, "div"), active = part(panel, "[aria-expanded=true]");
  list.scrollTop += active.getBoundingClientRect().top - list.getBoundingClientRect().top;
  (previous ? active : part(panel, "header button")).focus({ preventScroll: true });
  restore(page, view);
  if (anchor.matches(".cognia-cite")) {
    const top = anchor.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
    if (top < 0 || top > sheet.clientHeight - 36) sheet.scrollTop += top - sheet.clientHeight / 2;
  }
  page.proof = { number: selected, anchor: previous?.anchor ?? anchor, view: previous && Math.abs(previous.at - view.top) < 2 ? previous.view : view, at: sheet.scrollTop };
}
