import { ACTION_RECOVERY_SETTINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import { motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, renderButton, renderCommandChip, renderCommandPrompt, renderComposer, renderInteractionNextSteps, type MwComposerOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderComposerFolderChip, renderComposerNotice, renderComposerRestore, renderComposerStrip } from "../composer-parts.js";
import { composerDeliveries } from "../composer-rules.js";
import { readLocaleText } from "../micro-rules.js";
import { busy, sendable, type Composer, type ComposerBasics, type Status } from "./composer-state.js";

export { composerMenus, type ComposerMenus } from "./composer-menus.js";

/**
 * What the composer shows (browser/composer.ts): the first screen is the SDK's `renderComposer()`; after that the parts are drawn
 * again from the same function and only those are swapped (the receiver row, the status line, the end of the bar, and the start
 * of the bar when asked), so the text area, its caret and an open menu stay as they are.
 */

export function firstScreen(c: ComposerBasics, text: string): MwComposerOptions {
  const { options, ai, labels } = c;
  const common = { text, mentions: Boolean(options.mentions), add: Boolean(options.attachments || options.commands?.length || c.offersSources || (c.toolsInAdd && options.controls?.length)),
    ...(!c.toolsInAdd && options.controls ? { controls: options.controls } : {}) };
  if (!ai) return { kind: "plain", labels, ...common };
  const receiver = ai.receiver?.();
  return { kind: "ai", labels: ai.labels, canStop: Boolean(ai.stop), ...common, ...(receiver ? { receiver: { label: receiver.label, ...(receiver.icon ? { icon: receiver.icon } : {}), ...(receiver.open ? { open: true } : {}), ...(receiver.reset ? { resetLabel: receiver.resetLabel ?? c.fill(labels.remove, { name: receiver.label }) } : {}) } } : {}) };
}

/**
 * A failed send offers the step its failure names: the fix elsewhere as a link (the model settings, the service connections), nothing
 * when sending the same again would not help (the outcome is not known, the materials are too large, only the save is to be done
 * again: the failure's own words say what to do), otherwise a send again.
 */
function failedStatus(c: Composer): Status {
  const { labels } = c, base = { caption: labels.failed, text: c.failure };
  if (c.recovery === "open_model_settings") return { ...base, action: readLocaleText("common.recovery.open-model-settings", "Open model settings"), actionId: "settings", href: ACTION_RECOVERY_SETTINGS.open_model_settings };
  if (c.recovery === "reconnect") return { ...base, action: readLocaleText("common.recovery.reconnect", "Reconnect"), actionId: "settings", href: ACTION_RECOVERY_SETTINGS.reconnect };
  if (c.recovery === "check_result" || c.recovery === "adjust_materials" || c.recovery === "retry_save") return base;
  return { ...base, action: labels.retry, actionId: "retry" };
}

/** The one status line: what is under way first, then what stops a send, then notes. A turn running is the page's to say (its state circle, its conversation): the input stays as it was, so nothing above it moves when the turn starts or ends. */
function status(c: Composer): Status {
  const { labels } = c;
  if (c.phase === "sending" && c.check) return { caption: labels.unknown, text: "", action: c.options.newDraftOnSend?.checking ?? labels.check, actionId: "check" };
  if (c.phase === "sending") return c.options.newDraftOnSend ? undefined : { caption: labels.sending, text: labels.sendingText };
  const recovery = c.heldDrafts.at(-1);
  if (recovery && c.options.newDraftOnSend && c.phase !== "unknown") {
    return { caption: labels.notice, text: recovery.failure || "",
      action: recovery.failure ? c.options.newDraftOnSend.restore : c.options.newDraftOnSend.returnToDraft, actionId: "restore" };
  }
  if (c.phase === "failed") return failedStatus(c);
  if (c.phase === "unknown") return { caption: labels.unknown, text: labels.unknownText, action: labels.check, actionId: "check" };
  if (c.items.some((item) => item.state === "failed")) return { caption: labels.notice, text: labels.blocked, tone: "blocked" };
  if (c.note) return c.note;
  if (c.unsaved) return { caption: labels.notice, text: labels.unsaved, tone: "attention" };
  return undefined;
}

/**
 * Draws the parts again; the text area and an open menu stay as they are (`controls` redraws the start of the bar too). When the
 * strip gains or loses a row, the whole redraw runs inside `molisReflow`, so the rows are measured before anything around them
 * (the status line, say) changes, and each eases from where it was seen.
 */
export function paint(c: Composer, controls = false) {
  if (c.signal.aborted) return;
  const list = c.box.querySelector<HTMLElement>(".mw-composer__files");
  const shown = list ? ([...list.children] as HTMLElement[]).map((row) => row.dataset.composerFile).join(" ") : "";
  const moves = Boolean(list) && c.items.length > 0 && c.items.map((item) => item.key).join(" ") !== shown;
  const rest = atRest(c), run = () => { if (moves && window.molisReflow) window.molisReflow(list!, () => draw(c, controls, rest)); else draw(c, controls, rest); };
  if (c.shell.hasAttribute("data-rest") !== rest) settle(c, run); else run();
}

function shownState(c: Composer) {
  if (c.held && !busy(c)) return "disabled";
  return c.phase === "failed" || c.phase === "sending" || c.phase === "unknown" ? c.phase : c.ai && c.running ? "running" : undefined;
}

/**
 * The words take no more than the one row's line. Measured as that row, so the answer does not change with where the words are
 * now; only where the page sheet lays it out (`--composer-row`), elsewhere any word is past rest.
 */
function oneLine({ shell, field, toolsInAdd }: Composer) {
  if (!field.value || field.value.includes("\n")) return !field.value;
  if (!getComputedStyle(shell).getPropertyValue("--composer-row")) return false;
  const was = shell.hasAttribute("data-rest"), top = field.scrollTop;
  if (!was) shell.setAttribute("data-rest", "");
  const fits = (!toolsInAdd || field.clientWidth >= 48) && field.scrollHeight <= field.clientHeight + 2;
  if (!was) { shell.removeAttribute("data-rest"); field.scrollTop = top; }
  return fits;
}

/**
 * At rest: no more than a line written, nothing attached or brought back, nothing to say and no state (the SDK's first screen marks
 * an empty one the same way). A turn running with nothing written stays at rest, stop in send's place, so the input does not move
 * when a turn starts or ends; words written while it runs take the rows above, with stop and the delivery choice at the foot.
 */
function atRest(c: Composer) {
  // In a moved page the inline editor needs a row of its own, even before the first keystroke.
  if (c.options.placement === "local" && document.documentElement.hasAttribute("data-page-side")) return false;
  const state = shownState(c);
  return c.delivery === "next-boundary" && !c.dictating && !c.field.disabled && !c.items.length && !c.restored && (!state || state === "running" && !c.field.value.trim()) && !status(c) && oneLine(c);
}

/** A split or rotation can wrap a draft without an edit. Watch the shell, whose width does
 * not depend on which row the field occupies. A resize never redraws actions or menus. */
export function watchComposerWidth(c: Composer) {
  let width = 0;
  const observer = new ResizeObserver(([entry]) => {
    const next = entry.contentRect.width;
    if (width === next) return;
    width = next;
    if (!width || !c.field.value || c.signal.aborted) return;
    const rest = atRest(c);
    if (rest === c.shell.hasAttribute("data-rest")) return;
    c.shell.toggleAttribute("data-rest", rest);
    window.molisFit?.(c.field);
  });
  observer.observe(c.shell);
  return observer;
}

const SETTLE = "mw-composer-settle";
// The bar's own pieces, not the start group around them: at rest the group lets them into the row's columns (`display: contents`).
const PARTS = [".mw-compose__anchor", ".mw-composer__to", ".mw-composer__more", ".mw-composer__controls", ".mw-composer__input", ".mw-composer__end"];

/**
 * Rest ↔ rows (composer-styles.ts `composerRestRules`, only where the page sheet lays rest out as one row): the box eases to its
 * new height and each part from where it was seen (First, Last, Invert, Play, with the board's `--dur-move` and `--ease-quint`).
 * Nothing changes element for the input, so focus and the caret stay. Each part's start is measured with the box already held at
 * its old height, so whichever way the page grows the box (the bar grows it up) every part starts exactly where it was seen; a
 * change while one is moving starts from where things are seen.
 */
function settle(c: Composer, change: () => void) {
  const { shell, box } = c;
  if (isCraftStill() || !shell.isConnected) {
    change(); window.molisFit?.(c.field); return;
  }
  const parts = () => PARTS.map((query) => shell.querySelector<HTMLElement>(query));
  const seen = () => parts().map((node) => node?.getBoundingClientRect());
  const was = seen(), from = box.getBoundingClientRect();
  change();
  window.molisFit?.(c.field);
  for (const node of [box, ...parts()]) for (const motion of node?.getAnimations() ?? []) if (motion.id === SETTLE) motion.cancel();
  const to = box.getBoundingClientRect();
  if (Math.abs(from.height - to.height) < 1 && seen().every((rect, index) => rect?.left === was[index]?.left && rect?.top === was[index]?.top)) return;
  const duration = motionDuration(), easing = motionCurve();
  box.dataset.settling = "";
  const height = box.animate([{ height: `${from.height}px` }, { height: `${to.height}px` }], { duration, easing, id: SETTLE });
  const done = () => { if (!box.getAnimations().some((motion) => motion.id === SETTLE && motion.playState === "running")) delete box.dataset.settling; };
  height.onfinish = done; height.oncancel = done;
  // Where things are with the box at its old height: the box eases from where it was seen, and each part from where it was.
  const start = box.getBoundingClientRect(), held = seen(), lift = { x: from.left - start.left, y: from.top - start.top };
  if (lift.x || lift.y) box.animate([{ translate: `${lift.x}px ${lift.y}px` }, { translate: "0 0" }], { duration, easing, id: SETTLE });
  parts().forEach((node, index) => {
    const before = was[index], now = held[index];
    if (!node || !before || !now) return;
    // A part inside the box moves with it already.
    const inside = box.contains(node), x = before.left - now.left - (inside ? lift.x : 0), y = before.top - now.top - (inside ? lift.y : 0);
    if (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5) node.animate([{ translate: `${x}px ${y}px` }, { translate: "0 0" }], { duration, easing, id: SETTLE });
  });
}

// Keep the target under the pointer during a state transition. Adding or removing
// a sibling must not turn a press on Send into Stop, or discard keyboard focus.
function updateActions(current: HTMLElement, next: HTMLElement, field: HTMLElement) {
  const marker = (node: Element) => ["data-composer-send", "data-composer-stop", "data-composer-pause", "data-composer-voice"]
    .find(name => node.hasAttribute(name)) ?? (node.matches(".mw-btn-group") ? "group" : "");
  const old = new Map([...current.children].map(node => [marker(node), node as HTMLElement]));
  const focused = current.contains(document.activeElement) ? document.activeElement : null;
  const nodes = [...next.children].map(node => {
    const key = marker(node), prior = old.get(key);
    if (!prior || !key) return node;
    old.delete(key);
    if (key === "group") {
      prior.setAttribute("aria-label", node.getAttribute("aria-label")!);
      for (const selector of ["[data-composer-send]", "[data-compose-menu-toggle]"]) {
        same(prior.querySelector<HTMLElement>(selector)!, node.querySelector<HTMLElement>(selector)!);
      }
    } else same(prior, node as HTMLElement);
    return prior;
  });
  for (const gone of old.values()) gone.remove();
  nodes.forEach((node, index) => {
    if (current.children[index] !== node) current.insertBefore(node, current.children[index] ?? null);
  });
  if (focused && !focused.isConnected) {
    const name = marker(focused);
    (name && current.querySelector<HTMLElement>(`[${name}]`) || field).focus({ preventScroll: true });
  }
}

function draw(c: Composer, controls: boolean, rest: boolean) {
  const { shell } = c;
  const state = shownState(c);
  const now = status(c);
  // 2026-11-09 audit fix: with no turn running the target may still take 下一轮再做 (a queue the next turn the person begins carries):
  // the split button stands in the send's place once there are words to queue, never in the one-row rest state.
  const idleDelivery = Boolean(c.ai && !c.running && c.field.value.trim() && composerDeliveries(false, c.ai.delivery?.(), c.ai.labels.unsupported)["after-run"].available);
  const pause = c.ai && c.running ? c.ai.pause?.() : null;
  const drawn = { ...firstScreen(c, c.field.value), ...(state ? { state } : {}), ...(c.ai ? { delivery: c.delivery, running: c.running } : {}), ...(idleDelivery ? { idleDelivery: true } : {}), ...(now ? { status: now } : {}),
    ...(pause ? { pause: { label: pause.label, title: pause.title, busy: Boolean(pause.busy) || c.pausing } } : {}),
    // Held by the page: the first screen's own unavailable look, its reason in the status line (a send on its way says itself first).
    ...(state === "disabled" ? { disabled: { caption: c.labels.notice, reason: c.held } } : {}) } as MwComposerOptions;
  const fresh = document.createElement("template");
  fresh.innerHTML = renderComposer(drawn);
  const next = fresh.content.firstElementChild as HTMLElement;
  if (state) shell.dataset.state = state; else delete shell.dataset.state;
  shell.toggleAttribute("data-rest", rest);
  const was = shell.querySelector(".mw-composer__status"), line = next.querySelector(".mw-composer__status");
  if (line) {
    if (c.check && c.phase === "sending") {
      line.setAttribute("aria-busy", "true");
      line.querySelector("button")?.setAttribute("disabled", "");
    }
    if (!was) shell.querySelector(".mw-composer__text")!.after(line);
    else if (was.outerHTML !== line.outerHTML) was.replaceWith(line);
  } else was?.remove();
  // In the bar, who it goes to stands above the input, outside the editor's focus ring, in one row with the blocking action and with
  // what the page puts there itself (`data-composer-context`: the matter the words are about).
  const to = next.querySelector(".mw-composer__to");
  let context = shell.querySelector<HTMLElement>(":scope > .mw-composer__context");
  if (to && shell.closest(".mw-capsule")) {
    to.remove();
    if (!context) {
      context = document.createElement("div");
      context.className = "mw-composer__context";
      shell.prepend(context);
    }
    const trigger = to.querySelector<HTMLElement>("[data-composer-receiver]");
    if (trigger) trigger.title = trigger.textContent ?? "";
    const current = context.querySelector(".mw-composer__to");
    if (!current) context.prepend(to);
    else if (current.textContent !== to.textContent || current.querySelector("use")?.getAttribute("href") !== to.querySelector("use")?.getAttribute("href")) current.replaceWith(to);
    if (c.box.querySelector(".mw-composer__to")) controls = true;
    standing(context, next);
  } else {
    if (context?.querySelector(":scope > [data-composer-context]")) context.querySelector(":scope > .mw-composer__to")?.remove(); else context?.remove();
    if (to?.outerHTML !== c.box.querySelector(".mw-composer__to")?.outerHTML) controls = true;
  }
  const end = next.querySelector<HTMLElement>(".mw-composer__end")!;
  for (const button of end.querySelectorAll<HTMLButtonElement>("[data-composer-send]")) button.disabled = !sendable(c);
  end.querySelector<HTMLButtonElement>("[data-composer-stop]")?.toggleAttribute("disabled", c.stopping);
  const actionsChanged = end.outerHTML !== c.painted;
  if (actionsChanged) {
    const current = shell.querySelector<HTMLElement>(".mw-composer__end")!;
    if (c.open && current.contains(c.open)) c.close(true);
    c.painted = end.outerHTML;
    updateActions(current, end, c.field);
  }
  if (controls) startAgain(c, next.querySelector<HTMLElement>(".mw-composer__start")!);
  // The first paste can reveal the delivery arrow. Measure again with the actual space left for the draft.
  if (c.toolsInAdd && (actionsChanged || controls) && c.field.value && atRest(c) !== rest) {
    shell.toggleAttribute("data-rest", !rest);
    window.molisFit?.(c.field);
  }
  notice(c);
  requirement(c);
  strip(c);
  chip(c);
  suggested(c);
  c.box.querySelector(".mw-composer__restore")?.remove();
  if (c.restored) (c.box.querySelector(".mw-composer__files") ?? c.box).insertAdjacentHTML(c.box.querySelector(".mw-composer__files") ? "afterend" : "afterbegin", renderComposerRestore(c.labels, c.restored, c.fill));
}

const offered = new WeakMap<HTMLElement, readonly string[]>();
const suggestionsFor = (c: Composer) =>
  !c.held && !c.phase && !c.running && !c.dictating && !c.field.value && !c.items.length && !c.restored ? c.options.suggestions?.().slice(0, 3) ?? [] : [];

/** A click sends immediately. The words must still be the ones offered on this button. */
export function chosenSuggestion(c: Composer, row: HTMLElement, index: number): string | undefined {
  const words = offered.get(row)?.[index];
  return words && words === suggestionsFor(c)[index] ? words : undefined;
}

/** What the person could say, in the box's first line until they write something themselves: the same keys as the Assistant's next steps. */
function suggested(c: Composer) {
  const said = suggestionsFor(c);
  const was = c.box.querySelector<HTMLElement>(":scope > .mw-composer__next"), previous = was && offered.get(was);
  if (!said.length) { was?.remove(); return; }
  if (previous?.length === said.length && said.every((words, index) => words === previous[index])) return;
  const row = document.createElement("div");
  row.className = "mw-composer__next";
  offered.set(row, said);
  row.innerHTML = renderInteractionNextSteps(said.map((words, index) => ({ id: String(index), label: words, source: words, primary: false })), undefined, { max: said.length });
  if (was) was.replaceWith(row); else c.box.prepend(row);
}

/** What a page lets the person set for the next words stands beside who they go to, in sight, instead of behind 更多. The focus stays on the one just pressed. */
function standing(context: HTMLElement, next: HTMLElement) {
  const fresh = next.querySelector<HTMLElement>(".mw-composer__controls"), was = context.querySelector<HTMLElement>(":scope > .mw-composer__controls");
  next.querySelector(".mw-composer__more")?.remove();
  if (!fresh) { was?.remove(); return; }
  fresh.remove();
  if (was?.outerHTML === fresh.outerHTML) return;
  const held = was?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.composerControl : undefined;
  if (was) was.replaceWith(fresh); else context.querySelector(":scope > .mw-composer__to")!.after(fresh);
  if (held) fresh.querySelector<HTMLElement>(`[data-composer-control="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
}

/** The bar's start drawn again. What the page learns meanwhile does not close a menu the person has open there: ＋ and its menu stay, and what stands beside them is replaced. */
export function startAgain(c: Composer, next: HTMLElement) {
  const start = c.shell.querySelector<HTMLElement>(".mw-composer__start")!, open = c.open;
  const kept = [...start.children].find((part) => open && part.contains(open)), place = [...next.children].find((part) => part.querySelector("[data-compose-menu]"));
  if (!kept || !place || c.field.disabled || busy(c) || Boolean(c.held) || place.querySelector("[data-composer-add]:disabled")) { c.close(); start.replaceWith(next); return; }
  for (const part of [...start.children]) if (part !== kept) part.remove();
  const parts = [...next.children], at = parts.indexOf(place);
  kept.before(...parts.slice(0, at));
  kept.after(...parts.slice(at + 1));
  c.redrawAdd();
}

/** Keep a blocking action outside the entire input, including its focus outline. Preserve focus across draft edits. */
function requirement(c: Composer) {
  // A check can finish during a send. Do not offer a trip away with a temporary, empty next draft.
  const now = c.held || busy(c) ? null : c.options.required?.();
  if (!now || typeof now === "string") {
    if (c.requirement) clearRequirement(c);
    return;
  }
  if (!c.requirement) {
    const row = c.requirement = document.createElement("div");
    row.className = "mw-composer-requirement";
    row.id = c.id + "-requirement";
    row.innerHTML = icon("circle-alert") + '<span role="status"></span>' + renderButton({ label: now.label, icon: "arrow", variant: "primary" });
    row.querySelector("button")!.onclick = () => {
      const current = c.options.required?.();
      if (current && typeof current !== "string") current.run();
    };
    c.field.setAttribute("aria-describedby", [c.field.getAttribute("aria-describedby"), row.id].filter(Boolean).join(" "));
  }
  const row = c.requirement;
  const focused = row.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  const context = c.shell.querySelector<HTMLElement>(":scope > .mw-composer__context");
  const host = c.shell.closest(".mw-capsule") ?? c.shell;
  if (context) {
    if (row.parentElement !== context || row.nextElementSibling !== null) context.append(row);
  } else if (host.parentElement && (row.parentElement !== host.parentElement || row.nextElementSibling !== host)) {
    host.before(row);
  }
  if (focused && document.activeElement !== focused) focused.focus({ preventScroll: true });
  const reason = row.querySelector<HTMLElement>("[role=status]")!, label = row.querySelector("[data-slot=button-label]")!;
  if (reason.textContent !== now.text) {
    reason.textContent = reason.title = now.text;
    row.querySelector("button")!.title = now.text;
  }
  if (label.textContent !== now.label) label.textContent = now.label;
}

export function clearRequirement(c: Composer) {
  const row = c.requirement;
  if (!row) return;
  const ids = (c.field.getAttribute("aria-describedby") ?? "").split(" ").filter(id => id && id !== row.id);
  if (ids.length) c.field.setAttribute("aria-describedby", ids.join(" ")); else c.field.removeAttribute("aria-describedby");
  row.remove();
  c.requirement = undefined;
}

/**
 * The page's line above the box (`notice`), read again on every draw. The element stays while there is a line and its words change
 * in place, so nothing is announced again and focus on its button is kept; the box's outline follows its tone (`data-notice`).
 */
function notice(c: Composer) {
  const now = c.options.notice?.() ?? null, id = `${c.id}-notice`, field = c.field;
  const had = c.shell.querySelector<HTMLElement>(":scope .mw-composer__notice");
  const described = (field.getAttribute("aria-describedby") ?? "").split(" ").filter(one => one && one !== id);
  if (!now) {
    had?.remove(); delete c.shell.dataset.notice;
    if (described.length) field.setAttribute("aria-describedby", described.join(" ")); else field.removeAttribute("aria-describedby");
    return;
  }
  const fresh = document.createElement("template");
  fresh.innerHTML = renderComposerNotice(id, { text: now.text, tone: now.tone, ...(now.icon ? { icon: now.icon } : {}), action: now.action ? { label: now.action.label } : null, also: now.also ? { label: now.also.label } : null });
  const next = fresh.content.firstElementChild as HTMLElement;
  if (!had) c.box.before(next); else if (had.outerHTML !== next.outerHTML) same(had, next);
  c.shell.dataset.notice = now.tone;
  field.setAttribute("aria-describedby", [...described, id].join(" "));
}

/**
 * The command chip above the words (Coding A2) and the prompt it makes, folded under them inside the box (the bar has no room below
 * it, and opening it pushes nothing being typed): the board's parts (`renderCommandChip`, `renderCommandPrompt`), read again on every draw.
 * Each stays while there is one and changes in place, so its × keeps focus and the prompt stays open or shut as the person left it.
 */
function chip(c: Composer) {
  const now = c.options.chip?.() ?? null;
  const had = c.box.querySelector<HTMLElement>(":scope > [data-composer-chip]"), shown = c.box.querySelector<HTMLElement>(":scope > [data-composer-prompt]");
  if (!now) { had?.remove(); shown?.remove(); return; }
  const fresh = document.createElement("template");
  fresh.innerHTML = now.kind === "folder" ? renderComposerFolderChip(now.name, now.source, now.remove.label)
    : renderCommandChip({ name: now.name, source: now.source, removeLabel: now.remove.label, attrs: { "data-composer-chip": "" } });
  const next = fresh.content.firstElementChild as HTMLElement;
  if (!had) c.box.querySelector(".mw-composer__text")!.before(next); else same(had, next);
  if (!now.prompt) return shown?.remove();
  fresh.innerHTML = renderCommandPrompt({ ...now.prompt, open: (shown as HTMLDetailsElement | null)?.open ?? false, attrs: { "data-composer-prompt": "" } });
  const prompt = fresh.content.firstElementChild as HTMLElement;
  if (!shown) c.box.querySelector(".mw-composer__text")!.after(prompt); else same(shown, prompt);
}

/**
 * The strip, row by row (VUX-18): a row keeps its element from being added until it goes, so reading → read → failed changes it in
 * place (the parts that changed, so a picture's preview is not loaded again) and a button that had focus has it back; a new row
 * grows in and the others ease aside, one that goes leaves its neighbours closing up (`paint` runs it in `molisReflow`, with the board's motion tokens).
 */
function strip(c: Composer) {
  const pictures = c.options.attachments?.pictures;
  const items = pictures ? c.items.map((item) => item.thumb ? { ...item, open: c.fill(pictures.open, { name: item.title }) } : item) : c.items;
  const html = renderComposerStrip(c.labels, items, c.fill, pictures ? { pictures: true, label: pictures.label } : {}), list = c.box.querySelector<HTMLElement>(".mw-composer__files");
  if (c.paintedStrip === html) return;
  c.paintedStrip = html;
  if (!html) return list?.remove();
  const fresh = document.createElement("template");
  fresh.innerHTML = html;
  const next = fresh.content.firstElementChild as HTMLElement;
  if (!list) return c.box.prepend(next);
  const rows = [...next.children] as HTMLElement[], had = new Map(([...list.children] as HTMLElement[]).map((row) => [row.dataset.composerFile, row]));
  const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
  const again = focused && { row: focused.closest<HTMLElement>("[data-composer-file]")?.dataset.composerFile, kind: focused.hasAttribute("data-composer-retry") ? "retry" : "remove" };
  rows.forEach((row, index) => {
    const kept = had.get(row.dataset.composerFile);
    if (kept) { had.delete(row.dataset.composerFile); same(kept, row); }
    const node = kept ?? row;
    if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null);
  });
  for (const gone of had.values()) gone.remove();
  // Its own button again, or the row's × when that one is gone (a retried row is being read).
  const row = focused && !focused.isConnected && again?.row ? list.querySelector<HTMLElement>(`[data-composer-file="${CSS.escape(again.row)}"]`) : null;
  (row?.querySelector<HTMLElement>(`[data-composer-${again!.kind}]`) ?? row?.querySelector<HTMLElement>("[data-composer-remove]"))?.focus({ preventScroll: true });
}

/** Makes `kept` look as `row` does, keeping each part that did not change. */
function same(kept: HTMLElement, row: HTMLElement) {
  if (kept.outerHTML === row.outerHTML) return;
  for (const name of kept.getAttributeNames()) if (!row.hasAttribute(name)) kept.removeAttribute(name);
  for (const name of row.getAttributeNames()) kept.setAttribute(name, row.getAttribute(name)!);
  const parts = [...row.children];
  parts.forEach((part, index) => {
    const was = kept.children[index];
    if (!was) kept.append(part); else if (was.outerHTML !== part.outerHTML) was.replaceWith(part);
  });
  while (kept.children.length > parts.length) kept.lastElementChild!.remove();
}
