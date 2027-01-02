import { renderButton, icon, type StateRingState } from "./state-ring.js";
import { renderStatusMark, type MwStatusTone, renderPreviewCard } from "./feedback.js";
import { cx, escapeHtml, renderAttrs, type AttrValue } from "./html.js";
import { followScroll, placeOverlay } from "../browser/floating-and-ime.js";

// The parts the Coding A-phase design added to the board (docs/design/coding-daily-basics/README.md「组件板新增」, scheme A of
// each block, user 2026-11-04): the command chip with its argument and the prompt it sends, and the review card's check line.
// The pictures waiting in the composer are the attachment strip's picture layout (`renderComposerStrip(..., { pictures: true })`),
// not a part of their own. Markup lives here so Coding, the component board and any plugin draw one source; the rules are the
// design system's (`CODING_BASICS_STYLES`).

export interface MwCommandChipOptions {
  /** The command's name, without the slash. Never translated. */
  readonly name: string;
  /** Where it comes from, in the reader's words (内置, 这个项目, 我的). */
  readonly source: string;
  /** The remove button's label, naming the command (「移除 /review-pr」); it is icon-only. */
  readonly removeLabel: string;
  readonly attrs?: Record<string, AttrValue>;
}

/** A command picked from `/`: one chip above the words; what the person types after it is the argument. */
export function renderCommandChip(options: MwCommandChipOptions): string {
  const remove = renderButton({ label: options.removeLabel, icon: "x", iconOnly: true, variant: "ghost", size: "icon", attrs: { title: options.removeLabel, "data-command-remove": options.name } });
  return `<div class="mw-cmdchip" data-command="${escapeHtml(options.name)}"${renderAttrs(options.attrs ?? {})}><span class="mw-cmdchip__name">${icon("terminal")}/${escapeHtml(options.name)}</span><span class="mw-cmdchip__source">${escapeHtml(options.source)}</span>${remove}</div>`;
}

/**
 * The whole prompt a command sends, with the argument already filled in, behind the platform's disclosure. Separate from the chip
 * so the page puts it where opening it pushes nothing the person is typing (Coding: under the box).
 */
export function renderCommandPrompt(options: { readonly label: string; readonly text: string; readonly open?: boolean; readonly attrs?: Record<string, AttrValue> }): string {
  return `<details class="mw-disclosure mw-cmdprompt"${options.open ? " open" : ""}${renderAttrs(options.attrs ?? {})}><summary>${escapeHtml(options.label)}</summary><pre>${escapeHtml(options.text)}</pre></details>`;
}

/** One fact on the check line. `done` checked and clean, or formatted; `failed` new errors, or formatting did not run; `idle` not checked. */
export interface MwCheckFact {
  readonly state: Extract<StateRingState, "done" | "failed" | "idle">;
  readonly text: string;
  /** Which tool or file said so (tsc, gopls, .prettierrc); a `done` fact's source gives way first on a narrow card. */
  readonly source?: string;
}

export interface MwCheckError {
  readonly code: string;
  /** Where, in the reader's words (「第 12 行」, 「src/a.ts:12」). */
  readonly where: string;
  readonly text: string;
}

const TONE: Record<MwCheckFact["state"], MwStatusTone> = { done: "done", failed: "blocked", idle: "quiet" };

/**
 * The review card's check line, under its title: whether the proposed text brings new errors and what formatting did, each with
 * its source; with errors, one row each under the line. Shown before the person approves, so they judge the version that will be
 * written. Only a line where everything is done is quiet: 没查 is never drawn like 没有错误.
 */
export function renderCheckLine(options: { readonly facts: readonly MwCheckFact[]; readonly errors?: readonly MwCheckError[]; readonly label: string; readonly attrs?: Record<string, AttrValue> }): string {
  const facts = options.facts.map(fact => `<span class="${cx("mw-checks__fact", fact.state === "done" && "is-done")}">${renderStatusMark({ label: fact.text, state: fact.state, tone: TONE[fact.state] })}${fact.source ? `<small>${escapeHtml(fact.source)}</small>` : ""}</span>`).join("");
  const errors = options.errors?.length
    ? `<ul class="mw-checks__errors">${options.errors.map(error => `<li>${icon("circle-alert")}<b>${escapeHtml(error.code)}</b><span>${escapeHtml(error.where)} · ${escapeHtml(error.text)}</span></li>`).join("")}</ul>`
    : "";
  const quiet = !options.errors?.length && options.facts.every(fact => fact.state === "done");
  return `<div class="${cx("mw-checks", quiet && "is-quiet")}" role="group" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs ?? {})}><div class="mw-checks__line">${facts}</div>${errors}</div>`;
}

/** The surface owns access to the source. Obtain a new reading when opening a preview;
 * keeping the words on the trigger would keep them available after access changes. */
export interface SourceReading {
  readonly excerpt?: string;
  readonly location?: string;
  readonly problem?: string;
  readonly open?: (returnTo: () => void) => void;
}

export interface SourcePreview {
  readonly title: string;
  /** Called on a new authorized view while a reading is open. */
  readonly available?: () => boolean;
  readonly read: (signal: AbortSignal) => Promise<SourceReading> | SourceReading;
}

// D-41. A short visit to a chip on the way past does not cause a read. Once open,
// moving between chips is immediate, including across the gap to the card.
const FIRST_VISIT_MS = 250, CROSS_GAP_MS = 200;

/** Shared by material chips and answer citations. In a plugin frame,
 * declare ui.style_features: ["composer"] for the interactive preview. */
export function sourcePreviews(root: HTMLElement, words: {
  loading: string; open: string; close: string;
  onReading?: (trigger: HTMLElement) => void;
}) {
  const triggers = new WeakMap<HTMLElement, SourcePreview>();
  const lifetime = new AbortController();
  const active = { signal: lifetime.signal };
  let visit: ReturnType<typeof setTimeout> | undefined, leave: ReturnType<typeof setTimeout> | undefined;
  let current: { item: SourcePreview; trigger: HTMLElement; panel: HTMLElement; pinned: boolean; end: () => void } | undefined;
  let restoring = false;

  function clear() { clearTimeout(visit); clearTimeout(leave); }
  function dismiss(restore = false) {
    clear();
    if (!current) return;
    const { trigger, end } = current;
    current = undefined;
    end();
    if (restore && trigger.isConnected) restoreFocus(trigger);
  }
  function restoreFocus(trigger: HTMLElement) {
    // What is around it may have grown while the card was open. Where it is still whole in view, nothing moves.
    trigger.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    restoring = true;
    trigger.focus({ preventScroll: true });
    restoring = false;
  }
  function bridge() {
    clear();
    if (!current?.pinned) leave = setTimeout(() => dismiss(), CROSS_GAP_MS);
  }
  function show(trigger: HTMLElement, pin: boolean) {
    clear();
    if (current?.trigger === trigger) {
      if (pin && !current.pinned) promote();
      return;
    }
    if (current?.pinned && !pin) return;
    const item = triggers.get(trigger);
    if (!item || !trigger.isConnected || item.available?.() === false) return;
    dismiss();
    const controller = new AbortController(), { signal } = controller;
    const template = document.createElement("template");
    template.innerHTML = renderPreviewCard({ title: item.title, body: words.loading, className: "mw-source-preview" });
    const panel = template.content.firstElementChild as HTMLElement;
    panel.tabIndex = -1;
    panel.setAttribute("role", "tooltip");
    panel.setAttribute("aria-label", item.title);
    const body = panel.querySelector("p")!;
    body.setAttribute("aria-live", "polite");
    const place = () => {
      if (signal.aborted) return;
      if (!trigger.isConnected || !trigger.getClientRects().length) return dismiss();
      placeOverlay(panel, trigger.getBoundingClientRect(), "above");
      panel.dataset.positioned = "";
    };
    const unfollow = followScroll(panel, place);
    const watch = new ResizeObserver(place);
    current = { item, trigger, panel, pinned: false, end() {
      controller.abort(); unfollow(); watch.disconnect(); panel.remove(); trigger.removeAttribute("aria-expanded");
    } };
    panel.addEventListener("pointerenter", clear, { signal });
    panel.addEventListener("pointerleave", bridge, { signal });
    window.addEventListener("resize", place, { signal });
    document.addEventListener("pointerdown", event => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) dismiss();
    }, { capture: true, signal });
    document.addEventListener("focusin", event => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) dismiss();
    }, { signal });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault(); event.stopImmediatePropagation();
        dismiss(current?.pinned || panel.contains(document.activeElement));
      }
    }, { capture: true, signal });
    document.body.append(panel);
    watch.observe(panel); watch.observe(trigger);
    place();
    if (signal.aborted) return;
    if (pin) promote();
    void read();

    async function read() {
      let result: SourceReading;
      try { result = await item!.read(signal); }
      catch (error) {
        if (signal.aborted) return;
        molisWorkRequest.show(body, error, undefined, { read_again() {
          body.textContent = words.loading;
          body.removeAttribute("data-problem");
          // The button pressed is gone; the keyboard stays in the card.
          panel.focus({ preventScroll: true });
          void read();
        } });
        body.toggleAttribute("data-problem", true);
        body.toggleAttribute("data-inline", true);
        place();
        return;
      }
      if (signal.aborted) return;
      if (result.location) {
        const location = document.createElement("small");
        location.textContent = result.location;
        body.before(location);
      }
      body.textContent = result.problem ?? result.excerpt ?? "";
      body.toggleAttribute("data-problem", !!result.problem);
      body.toggleAttribute("data-inline", !result.open);
      if (result.open) {
        panel.insertAdjacentHTML("beforeend", renderButton({ label: words.open, variant: "secondary" }));
        panel.querySelector<HTMLElement>("button:last-child")!.onclick = () => {
          dismiss();
          result.open!(() => {
            if (trigger.isConnected) restoreFocus(trigger);
          });
        };
      }
      place();
    }
  }

  function promote() {
    if (!current) return;
    const { trigger, panel } = current;
    current.pinned = true;
    words.onReading?.(trigger);
    panel.setAttribute("role", "dialog");
    trigger.setAttribute("aria-expanded", "true");
    panel.insertAdjacentHTML("afterbegin", renderButton({ label: words.close, icon: "x", iconOnly: true, variant: "ghost" }));
    panel.querySelector("button")!.onclick = () => dismiss(true);
    panel.focus({ preventScroll: true });
  }

  const find = (event: Event) => (event.target as Element).closest<HTMLElement>("[data-mw-source]");
  root.addEventListener("pointerover", event => {
    if (event.pointerType === "touch" || current?.pinned) return;
    const trigger = find(event);
    if (!trigger || trigger.contains(event.relatedTarget as Node)) return;
    clear();
    if (current) show(trigger, false);
    else visit = setTimeout(() => show(trigger, false), FIRST_VISIT_MS);
  }, active);
  root.addEventListener("pointerout", event => {
    const trigger = find(event);
    if (trigger && !trigger.contains(event.relatedTarget as Node)) bridge();
  }, active);
  root.addEventListener("focusin", event => {
    const trigger = find(event);
    if (trigger && !restoring && trigger.matches(":focus-visible")) show(trigger, false);
  }, active);
  root.addEventListener("click", event => {
    const trigger = find(event);
    if (trigger && triggers.has(trigger)) { event.preventDefault(); show(trigger, true); }
  }, active);
  return {
    bind(trigger: HTMLElement, item: SourcePreview) {
      trigger.dataset.mwSource = "";
      trigger.setAttribute("aria-haspopup", "dialog");
      triggers.set(trigger, item);
    },
    refresh() {
      if (current && (!current.trigger.isConnected || current.item.available?.() === false)) dismiss();
    },
    get pinned() { return current?.pinned ?? false; },
    dismiss: () => dismiss(),
    dispose() { lifetime.abort(); dismiss(); },
  };
}

/** A source is one edition in one answer. Never match on a file name or search prose for likely claims. */
export function linkSource(listItem: HTMLElement, claims: readonly { marker: HTMLElement; text: readonly HTMLElement[] }[]) {
  let index = 0;
  function light(on: boolean) {
    for (const claim of claims) for (const text of claim.text) text.toggleAttribute("data-mw-highlight", on);
  }
  const clear = () => light(false);
  listItem.onpointerenter = () => light(true);
  // Scrolling to a claim can deliver pointerleave after focus has moved to its marker.
  listItem.onpointerleave = () => {
    const focused = claims.find(({ marker }) => marker.matches(":focus"));
    if (focused) focused.marker.addEventListener("blur", clear, { once: true });
    else light(listItem.matches(":focus-visible"));
  };
  listItem.onfocus = () => light(true);
  listItem.onblur = clear;
  listItem.onclick = () => {
    const claim = claims[index];
    if (!claim) return;
    index = (index + 1) % claims.length;
    claim.marker.scrollIntoView({ block: "center", behavior: "instant" });
    claim.marker.focus({ preventScroll: true });
    light(true);
    claim.marker.addEventListener("blur", clear, { once: true });
  };
}

/** One source in the list at an answer's end; `preview` binds a source the answer only carries attached and says whether it can be read. */
export interface ListedSource { readonly name: string; readonly preview: (item: HTMLElement) => boolean }

/**
 * The list at an answer's end (CUI-11), into `box`: each source the answer cites leads to its claims in turn (`linkSource`); one only
 * attached is listed apart and previews when chosen. `markers` are the answer's bound markers; `sources` stand at their indexes, null for none.
 */
export function sourceList(box: HTMLElement, markers: readonly HTMLElement[], sources: readonly (ListedSource | null)[],
  words: { cited: string; attached: string; jump: (name: string, count: number) => string }) {
  const make = (tag: string, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
  box.classList.add("mw-cite-sources");
  box.replaceChildren(make("summary", "", words.cited));
  const attached = make("div", "mw-cite-sources__attached");
  for (const [index, source] of sources.entries()) {
    if (!source) continue;
    const claims = markers.flatMap(marker => Number(marker.dataset.sourceIndex) === index && marker.previousElementSibling
      ? [{ marker, text: [marker.previousElementSibling as HTMLElement] }] : []);
    const item = make("button", "mw-cite-sources__item", source.name) as HTMLButtonElement;
    item.type = "button";
    if (claims.length) {
      item.setAttribute("aria-label", words.jump(source.name, claims.length));
      linkSource(item, claims);
      box.append(item);
    } else if (source.preview(item)) attached.append(item);
  }
  if (attached.childElementCount) { attached.prepend(words.attached); box.append(attached); }
}
