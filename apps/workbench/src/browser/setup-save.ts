import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { BlueprintOpening } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintSetupCaptureResult, BlueprintSetupSaveResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { overflowSides } from "@molis-ai/molis-work-design-system/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { btn, glyph } from "../onboarding-parts.js";
import { keptOf, missedName, rowLabel, setupGroups, setupRows, setupWithout, toggledParts, SETUP_OPENING, type SetupGroup, type SetupWords } from "../setup-parts.js";
import { SETUP_SAVE_STYLES } from "../styles/setup-save.js";
import { requestTransfer } from "./shell/spatial-transfer.js";
import type { SetupSaveClient, SetupSaveHost } from "./shell/setup-save.js";
import { toastFailure } from "./browser-utils.js";

/**
 * 「把这套摆法存下来」 (118-4; docs/design/whole-product `ob-save`): no window opens. The workbench itself steps back, its content fades, and
 * what stands is what would be saved, beside a name and the kinds of things in it. Leaving puts everything where it was.
 */
const say = (key: string, values?: Record<string, string | number>) => globalThis.t.text(key, values);
const words: SetupWords = ref => "literal" in ref ? ref.literal : globalThis.say.text("owner" in ref ? ref : { ...ref, owner: "workbench" });

let leave: (() => void) | null = null;
/** What is still to be put back once the workbench has moved to its place again. */
let settling: (() => void) | null = null;

function open(host: SetupSaveHost): void {
  const app = document.querySelector<HTMLElement>(".app"), work = app?.querySelector<HTMLElement>(":scope > .immersive-workspace");
  if (!app || !work || leave) return;
  // Opened again while the last one was still on its way back: that one is over first.
  settling?.();
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null, view = document.createElement("section");
  const opening: BlueprintOpening | null = host.opening();
  let read: BlueprintSetupCaptureResult | null = null, failure = "", left: ReadonlySet<string> = new Set(), row = "", saving = false, groups: readonly SetupGroup[] = [];
  for (const pane of app.querySelectorAll<HTMLElement>("[data-tab-pane]")) pane.dataset.setupShown = host.shownIn(pane.dataset.tabPane!);
  view.className = "su-save"; view.setAttribute("role", "region"); view.setAttribute("aria-label", say("workbench.setups.save-title"));
  view.innerHTML = `<ul class="su-save__held" aria-hidden="true"></ul><form class="su-save__form" novalidate><label for="su-save-name">${esc(say("workbench.setups.save-as"))}</label><input id="su-save-name" data-mw-plain-input data-plain-field autocomplete="off" spellcheck="false" value="${esc(host.title)}">
    <div data-setup-body data-overflow-fade="block"></div><p>${esc(say("workbench.setups.stays"))}</p><p class="su-save__error" role="alert" hidden></p><footer>${btn({ variant: "primary", label: say("workbench.setups.keep"), attrs: { "data-setup-keep": true } })}${
    btn({ variant: "ghost", label: say("workbench.setups.not-now"), attrs: { "data-setup-leave": true } })}</footer></form>`;
  const at = <T extends HTMLElement>(selector: string) => view.querySelector<T>(selector)!, name = at<HTMLInputElement>("#su-save-name"), body = at("[data-setup-body]"), held = at(".su-save__held"), keep = at<HTMLButtonElement>("[data-setup-keep]"), error = at(".su-save__error");

  /** Where more is to be read than fits, the edge says so. */
  const fade = () => { const more = overflowSides(body.scrollTop, body.scrollHeight - body.clientHeight); if (more) body.dataset.more = more; else delete body.dataset.more; };
  const sized = new ResizeObserver(fade);
  const chosen = () => read ? setupWithout(read.blueprint, left) : null;
  /** Rows are drawn whole; ticks and folds after that only change what they are, so nothing jumps. */
  function draw() {
    if (!read) {
      body.innerHTML = failure ? `<p class="su-missed">${esc(failure)}</p>${btn({ label: say("common.control.retry"), size: "sm", attrs: { "data-setup-again": true } })}` : `<div class="su-save__wait" role="status"><span class="mw-spinner" aria-hidden="true"></span>${esc(say("workbench.setups.reading"))}</div>`;
    } else {
      groups = setupGroups(read.blueprint, say, words);
      body.innerHTML = setupRows({ groups, left, open: row, missed: read.missed.map(kind => missedName(kind, say, words)) }, say, "su-save");
      held.innerHTML = groups.filter(({ key }) => key !== "plugin" && key !== SETUP_OPENING && key !== "setting").flatMap(({ key, items }) => items.map(item =>
        `<li data-part="${esc(item.part_id)}">${key === "role" ? glyph("user") : ""}${esc(item.name)}</li>`)).join("");
    }
    sized.disconnect();
    for (const node of [body, ...body.children]) sized.observe(node);
    settle();
  }
  function settle() {
    const next = chosen(), plugins = next?.parts.some(part => part.proposal.kind === "plugin") ?? true;
    keep.disabled = saving || !next?.parts.length;
    app!.classList.toggle("is-one", left.has(SETUP_OPENING));
    app!.classList.toggle("is-bare", !plugins);
    for (const item of held.querySelectorAll<HTMLElement>("[data-part]")) item.classList.toggle("is-out", left.has(item.dataset.part!));
    if (!read) return;
    for (const tick of body.querySelectorAll<HTMLElement>("[data-setup-tick]")) {
      const kept = keptOf(tick.dataset.setupTick!.split(" "), left);
      tick.setAttribute("aria-checked", kept);
      tick.closest(tick.closest(".su-item") ? ".su-item" : ".su-row")!.classList.toggle("is-out", kept === "false");
    }
    for (const button of body.querySelectorAll<HTMLElement>("[data-setup-open]")) {
      const on = button.dataset.setupOpen === row, group = groups.find(({ key }) => key === button.dataset.setupOpen);
      if (group) button.querySelector("span")!.textContent = rowLabel(group, left);
      button.setAttribute("aria-expanded", String(on));
      document.getElementById(button.getAttribute("aria-controls")!)!.inert = !on;
    }
  }
  async function capture() {
    failure = ""; read = null; draw();
    try {
      const result = await molisWorkRequest<BlueprintSetupCaptureResult>(host.route("/api/blueprints/setup"));
      // Only this page knows how its panes stand; the rest is the owners' to say.
      const here = new Set(result.blueprint.parts.flatMap(({ proposal }) => proposal.kind === "plugin" ? [proposal.plugin_uuid] : []));
      read = { ...result, blueprint: setupWithout({ ...result.blueprint, ...(opening && here.size ? { opening } : {}) }, new Set()) };
    } catch (problem) { failure = molisWorkRequest.text(problem); }
    draw();
  }
  /** Where the project circle will be once the workbench is back: it is still small when the setup sets off. */
  function landing(): Element {
    const circle = work!.querySelector('[data-bar-menu="projects"]'), mark = document.createElement("span");
    work!.style.transition = "none"; app!.dataset.setupSave = "ready";
    const { left: x, top: y, width, height } = (circle ?? work!).getBoundingClientRect();
    app!.dataset.setupSave = "open"; void work!.offsetWidth; work!.style.transition = "";
    Object.assign(mark.style, { position: "fixed", left: x + "px", top: y + "px", width: width + "px", height: height + "px", pointerEvents: "none" });
    document.body.append(mark);
    setTimeout(() => { mark.remove(); if (!isCraftStill()) circle?.animate([{ transform: "none" }, { transform: "scale(1.16)" }, { transform: "none" }], { duration: 320, easing: "ease-out" }); }, 900);
    return mark;
  }
  function close(focus = true) {
    if (!leave) return;
    leave = null;
    document.removeEventListener("keydown", keys, true);
    work!.inert = false;
    app!.classList.remove("is-one", "is-bare");
    app!.dataset.setupSave = "closing";
    view.classList.add("is-leaving");
    sized.disconnect();
    const over = () => { if (settling !== over) return; settling = null; view.remove(); delete app!.dataset.setupSave; for (const pane of app!.querySelectorAll<HTMLElement>("[data-setup-shown]")) delete pane.dataset.setupShown; };
    settling = over;
    if (isCraftStill()) over(); else setTimeout(over, 620);
    if (focus) back?.focus({ preventScroll: true });
  }
  async function save() {
    const title = name.value.trim(), blueprint = chosen();
    if (!title) { error.textContent = say("workbench.setups.needs-name"); error.hidden = false; name.focus(); return; }
    if (!blueprint?.parts.length || saving) return;
    saving = true; error.hidden = true; settle();
    try {
      const { setup } = await molisWorkRequest<BlueprintSetupSaveResult>("/api/blueprints/save", { body: { blueprint: { ...blueprint, title: { literal: title } } } });
      // Whoever left while it was being kept is back at work already: it is only said.
      if (leave) {
        const { x, y, width, height } = work!.getBoundingClientRect(), to = landing();
        close(false);
        requestTransfer({ to, from: { layout: "card", title, icon: "columns", rect: { x, y, width, height } } });
      }
      window.molisToast?.(say("workbench.setups.saved", { name: title }), { undo: async () => {
        try { await molisWorkRequest("/api/blueprints/delete", { body: { setup_id: setup.source.setup_id } }); }
        catch (problem) { toastFailure(problem); }
      } });
    } catch (problem) {
      const why = molisWorkRequest.text(problem);
      if (!leave) { window.molisToast?.(why, { tone: "error" }); return; }
      saving = false; error.textContent = why; error.hidden = false; settle();
    }
  }
  function keys(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
  }
  view.addEventListener("submit", event => { event.preventDefault(); void save(); });
  view.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button || button.disabled) return;
    const { setupOpen, setupTick } = button.dataset;
    if (setupOpen !== undefined) { row = row === setupOpen ? "" : setupOpen; settle(); }
    else if (setupTick !== undefined) { left = toggledParts(left, setupTick.split(" "), button.getAttribute("aria-checked") === "true"); settle(); }
    else if ("setupAgain" in button.dataset) void capture();
    else if ("setupLeave" in button.dataset) close();
    else if ("setupKeep" in button.dataset) void save();
  });
  body.addEventListener("scroll", fade, { passive: true });
  document.addEventListener("keydown", keys, true);
  app.dataset.setupSave = "ready";
  app.append(view);
  // The next style read lets the step back be a movement and not a jump.
  void work.offsetWidth;
  app.dataset.setupSave = "open";
  work.inert = true;
  leave = close;
  void capture();
  setTimeout(() => { name.focus({ preventScroll: true }); name.select(); }, isCraftStill() ? 0 : 420);
}

const style = document.createElement("style");
style.textContent = SETUP_SAVE_STYLES;
document.head.append(style);
globalThis.molisWorkSetupSave = { open } satisfies SetupSaveClient;
