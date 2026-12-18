import type {
  AssistantRelatedWork, AssistantObjectRef, AssistantLanding,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import { dockRow, type el } from "./stage.js";
import type { ReadText } from "./types.js";

export interface StripItem {
  key: string; label: string; work?: AssistantRelatedWork; object?: AssistantObjectRef; auto?: boolean;
  source?: string; excerpt?: string; issue?: boolean; retry?: () => void;
  landing?: boolean; put?: boolean; note?: string; inlineNote?: string; optional?: boolean;
  addDisabled?: boolean; disabledReason?: string; infoOnly?: boolean;
}
interface Landing extends Pick<AssistantLanding, "plugin_id" | "position" | "object"> {
  targets?: { text: string }[]; surroundings?: { heading_path?: string[]; before?: string };
}

export const createContextStrip = (input: { signal: AbortSignal; settled(draw: () => void): void; field: HTMLTextAreaElement; onReading(): void; strip: HTMLElement; el: typeof el; readText: ReadText; items(): StripItem[]; open(): boolean; focused(): boolean; go(work: AssistantRelatedWork): void; add(item: StripItem): void; drop(item: StripItem): void }) => {
  const { strip, readText, el } = input;
  const visible = dockRow(strip, input.settled);
  let signature = "";
  const row = el("div", "assistant-strip-row");
  row.dataset.overflowFade = "";
  strip.append(row);
  const previews = sourcePreviews(strip, {
    loading: readText("workbench.assistant-source.loading"), close: readText("workbench.assistant-source.close"),
    open: readText("workbench.assistant-source.open"), failed: () => readText("workbench.assistant-source.failed"),
    onReading: input.onReading,
  });
  input.signal.addEventListener("abort", previews.dispose, { once: true });
  row.addEventListener("focusin", (event) => (event.target as Element).scrollIntoView({ block: "nearest", inline: "nearest" }), { signal: input.signal });
  // With the panel closed the field can be the only thing keeping this row visible.
  // Do not let a pointer press blur it and remove the button before its click.
  row.addEventListener("mousedown", event => {
    if (!event.button && input.focused() && (event.target as Element).closest("button")) event.preventDefault();
  }, { signal: input.signal });
  row.addEventListener("wheel", (event) => {
    if (row.scrollWidth <= row.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    row.scrollLeft += event.deltaY; event.preventDefault();
  }, { passive: false, signal: input.signal });
  const act = (text: string, label: string, run: () => void) => {
    const button = el("button", "assistant-strip-act", text); button.type = "button";
    button.setAttribute("aria-label", label);
    button.addEventListener("click", run);
    return button;
  };
  const chip = (item: StripItem) => {
    if (item.issue) {
      if (!item.retry) return el("span", "assistant-strip-chip", item.label);
      const retry = el("button", "assistant-strip-chip", item.label);
      retry.type = "button";
      retry.addEventListener("click", item.retry);
      return retry;
    }
    if (item.work) {
      const go = el("button", "assistant-strip-chip is-work", "→ " + item.work.title); go.type = "button";
      go.title = item.label; go.setAttribute("aria-label", readText("workbench.assistant-context-strip.switch-work-title", { title: item.work.title }));
      go.addEventListener("click", () => input.go(item.work!));
      return go;
    }
    const node = el("span", "assistant-strip-chip" + (item.optional ? " is-optional" : "") + (item.landing ? " is-landing" : ""));
    const hint = item.disabledReason || item.note || (item.optional ? readText("workbench.assistant-context-strip.not-added-assistant-can-t-see-work-won") : item.auto ? readText("workbench.assistant-context-strip.page") : readText("workbench.assistant-context-strip.added"));
    const label = el(item.landing ? "span" : "button", "assistant-strip-label", item.label);
    if (label instanceof HTMLButtonElement) {
      label.type = "button";
      previews.bind(label, { title: item.label, read() {
        // Resolve on demand: a selection or page draft may have changed since the
        // strip was drawn. Optional objects have not been handed over for reading.
        const all = input.items();
        const current = all.find(one => one.key === item.key);
        if (!current) return { problem: readText("workbench.assistant-source.unavailable") };
        const place = current.source ?? (current.key.startsWith("file:") ? readText("workbench.assistant-source.attachment", {
          n: all.filter(one => one.key.startsWith("file:")).indexOf(current) + 1,
        }) : undefined);
        return { location: place, excerpt: current.optional ? hint : current.excerpt || hint };
      } });
    } else node.title = hint;
    // The arrow and the short name are for the eye; a screen reader hears the whole sentence (「放进去的位置：…」).
    if (item.landing) { const arrow = el("span", "", "→"); arrow.setAttribute("aria-hidden", "true"); label.setAttribute("aria-hidden", "true"); node.append(arrow, el("span", "mw-sr-only", item.note)); }
    node.append(label);
    if (item.optional) {
      const plus = act("+", readText("workbench.assistant-context-strip.add-title", { title: item.label }), () => input.add(item));
      if (item.addDisabled) { plus.disabled = true; plus.title = item.disabledReason || ""; }
      node.append(el("span", "assistant-strip-note", item.disabledReason || readText("workbench.assistant-context-strip.not-added")), plus);
    } else {
      if (item.inlineNote) node.append(el("span", "assistant-strip-note", item.inlineNote));
      if (!item.infoOnly) node.append(act("×", readText("workbench.assistant-context-strip.leave-out-title", { title: item.label }), () => { if (item.landing) { left = landing!.object.id; paint(); } else input.drop(item); }));
    }
    return node;
  };
  // Where a thing would be put on the left, as its owner reported it (molis:surface-landing): one chip after the rest, there
  // while the object it is in goes with the Send (§21.5 L-1); × leaves it out until the landing moves to another object. Named
  // by the heading above the place, the place and the text beside it (L-3), never by counting paragraphs.
  // Only the page that reported it takes it back: a split pane and the page beside it each report their own.
  let landing: Landing | null = null, from: EventTarget | null = null, left = "";
  document.addEventListener("molis:surface-landing", (event) => {
    if ((event as CustomEvent<Landing>).detail && (event as CustomEvent<Landing>).detail.object) { landing = (event as CustomEvent<Landing>).detail; from = event.target; } else if (from === event.target) landing = null;
    paint();
  }, { signal: input.signal });
  const WHERE: Record<string, string> = { cursor: "workbench.assistant-context-strip.cursor", selection: "workbench.assistant-context-strip.selection", end: "workbench.assistant-context-strip.end" };
  const kept = (items: StripItem[]) => landing && WHERE[landing.position] && left !== landing.object.id
    && items.some((item) => item.key === "object" && !item.optional && item.object && item.object.kind === landing!.object.kind && item.object.id === landing!.object.id) ? landing : null;
  const landingItem = (items: StripItem[]) => {
    const at = kept(items);
    if (!at) return null;
    const heading = ((at.surroundings || {}).heading_path || []).slice(-1)[0] || "", where = readText(WHERE[at.position]), name = at.object.title || at.object.id;
    const near = (at.position === "selection" ? ((at.targets || [])[0] || {}).text || "" : ((at.surroundings || {}).before || "").split("\n").pop()!.slice(-12)).replace(/\s+/g, " ").trim();
    const shownHeading = heading ? readText("workbench.assistant-context-strip.heading-quoted", { heading: heading.length > 10 ? heading.slice(0, 10) + "…" : heading }) : "";
    return { key: "landing", landing: true, label: name + " · " + shownHeading + where,
      note: readText("workbench.assistant-context-strip.where-would-go-place", { place: globalThis.listArg([name, heading ? readText("workbench.assistant-context-strip.heading-quoted", { heading }) : "", where].filter(Boolean)) })
        + (near ? (at.position === "selection" ? readText("workbench.assistant-context-strip.replacing-text", { text: near.slice(0, 20) }) : readText("workbench.assistant-context-strip.after-text", { text: near })) : "") };
  };
  /** What the Send carries of the landing (contracts AssistantLanding; the Host bounds it): only while its chip is on the strip. */
  const carried = () => {
    const at = kept(input.items()), part = at && (at.targets || [])[0];
    return at ? { landing: { plugin_id: at.plugin_id, object: at.object, position: at.position, ...at.surroundings, ...(at.position === "selection" && part ? { selected: part.text } : {}) } } : {};
  };
  const draw = () => {
    const items = input.items(), there = landingItem(items);
    if (there) items.push(there);
    const held = strip.contains(document.activeElement);
    const shown = items.length > 0 && (input.open() || previews.pinned || held || input.focused() || items.some((item) => item.put));
    visible(shown, items.length > 0);
    if (!shown) {
      previews.dismiss();
      signature = "";
      if (row.childElementCount) row.replaceChildren();
      if (held) input.field.focus({ preventScroll: true });
      return;
    }
    const look = (item: StripItem) => JSON.stringify([item.label, item.optional, item.note, item.inlineNote, item.addDisabled, item.disabledReason, item.infoOnly]);
    const next = JSON.stringify(items.map((item) => [item.key, look(item)]));
    if (next === signature) return;
    signature = next;
    const focused = strip.contains(document.activeElement) ? document.activeElement : null, had = focused?.closest<HTMLElement>("[data-strip-key]")?.dataset.stripKey;
    const previous = focused?.closest<HTMLElement>("[data-strip-key]");
    const index = previous ? [...row.children].indexOf(previous) : -1;
    const action = focused?.matches(".assistant-strip-act");
    const old = new Map(([...row.children] as HTMLElement[]).map((node) => [node.dataset.stripKey, node]));
    const nodes = items.map((item: StripItem) => {
      const kept = old.get(item.key), seen = look(item);
      if (kept && kept.dataset.stripLook === seen) return kept;
      const node = chip(item); node.dataset.stripKey = item.key; node.dataset.stripLook = seen;
      if (!kept || kept.tagName !== node.tagName) return node;
      for (const { name } of [...kept.attributes]) kept.removeAttribute(name);
      for (const { name, value } of [...node.attributes]) kept.setAttribute(name, value);
      kept.replaceChildren(...node.childNodes);
      return kept;
    });
    const place = () => { nodes.forEach((node, index) => { if (row.children[index] !== node) row.insertBefore(node, row.children[index] || null); }); while (row.children.length > nodes.length) row.lastElementChild!.remove(); };
    if (window.molisReflow) window.molisReflow(row, place); else place();
    if (had && !strip.contains(document.activeElement)) {
      const same = nodes.find(node => node.dataset.stripKey === had);
      const next = same ?? nodes[index] ?? nodes[index - 1];
      const focus = same && action && same.querySelector<HTMLElement>(".assistant-strip-act:not(:disabled)");
      (focus || (next?.matches("button") ? next : next?.querySelector<HTMLElement>("button:not(:disabled)")) || input.field).focus({ preventScroll: true });
    }
  };
  const paint = () => input.settled(draw);
  strip.setAttribute("aria-label", readText("workbench.assistant-context-strip.going-send"));
  const resetPage = () => {
    landing = null; from = null; left = "";
    previews.dismiss();
    row.replaceChildren();
    signature = "";
  };
  return { paint, carried, resetPage, dismiss: previews.dismiss };
};
