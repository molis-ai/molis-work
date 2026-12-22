import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { escapeHtml as esc, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ArrivalMotion } from "../arrival/chooser.js";
import { failureText, type Intro, type Page, type Render, type Selection, type Step } from "./state.js";
export { esc };

type Attributes = Record<string, string | number | boolean | null | undefined>;
type Action = { label: string; attrs?: Attributes };
type Check = { checked: boolean; mixed?: boolean; attrs: Attributes };
type Control = Action & { icon?: string; cls?: string; disabled?: boolean; size?: string; variant?: string; type?: string; key?: string };
type Row = { icon: string; title: string; caption?: string; count?: number | string; attrs?: Attributes };
type FileRow = { cls?: string; name: string; chip?: string; size?: string; state?: string; check?: Check; detail?: Action; remove?: Action };
type FileGroup = Row & {
  attrs: { "data-group": string };
  check?: Check;
  rows: string[];
  tools?: string;
  note?: string;
  status?: string;
  remove?: Action;
};

export const glyph = (name: string) => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
export const size = (bytes: number) =>
  bytes < 1000
    ? Math.max(1, Math.round(bytes)) + " B"
    : bytes < 1000000
      ? Math.max(1, Math.round(bytes / 1000)) + " KB"
      : bytes < 1e9
        ? (bytes / 1000000).toFixed(1) + " MB"
        : (bytes / 1e9).toFixed(1) + " GB";
export const amount = (bytes: number) => (bytes ? size(bytes) : "0 B");
/* ───────── Markup: the design system's parts, drawn in the browser (same classes as primitives/*.ts) ───────── */
export const recParts = globalThis.molisRecoveryParts!;
export const attrs = (map: Attributes = {}) =>
  Object.keys(map || {})
    .filter((k) => map[k] !== undefined && map[k] !== null && map[k] !== false)
    .map((k) => (map[k] === true ? " " + k : " " + k + '="' + esc(map[k]) + '"'))
    .join("");
// md is the default height, left to the button so it follows the person's density.
export const btn = (o: Control) =>
  '<button type="' +
  (o.type || "button") +
  '" class="mw-btn mw-btn--' +
  (o.variant || "secondary") +
  (o.size && o.size !== "md" ? " mw-btn--" + o.size : "") +
  (o.cls ? " " + o.cls : "") +
  '" data-slot="button"' +
  (o.disabled ? " disabled" : "") +
  attrs(o.attrs) +
  ">" +
  (o.icon ? glyph(o.icon) : "") +
  '<span data-slot="button-label">' +
  esc(o.label) +
  "</span>" +
  (o.key ? '<kbd class="mw-btn__key" aria-hidden="true">' + esc(o.key) + "</kbd>" : "") +
  "</button>";
export const choice = (o: Action & { selected: boolean; note?: string; icon?: string }) =>
  '<button type="button" class="mw-choice" data-slot="choice" aria-pressed="' +
  (o.selected ? "true" : "false") +
  '"' +
  attrs(o.attrs) +
  '><span class="mw-choice__label">' +
  (o.icon ? glyph(o.icon) : "") +
  esc(o.label) +
  (o.note ? "<small>" + esc(o.note) + "</small>" : "") +
  '</span><span class="mw-choice__check" aria-hidden="true">' +
  glyph("check") +
  "</span></button>";
export const status = (label: string, tone: string, icon: string | null, state?: string) =>
  '<span class="mw-status mw-status--' +
  tone +
  ' mw-status--plain" data-slot="status"' +
  (state ? ' data-mw-state="' + state + '"' : "") +
  ">" +
  (!state && icon ? glyph(icon) : "") +
  "<span>" +
  esc(label) +
  "</span></span>";
export const steps = (total: number, current: number) =>
  '<ol class="mw-steps" data-slot="steps" aria-label="' +
  esc(globalThis.t.text("workbench.context-onboarding.onboarding-progress")) +
  '">' +
  Array.from(
    { length: total },
    (_, i) => "<li" + (i === current ? ' aria-current="step"' : "") + (i < current ? ' class="is-done"' : "") + "><span></span></li>",
  ).join("") +
  "</ol>";
export const barStatus = (o: { spin?: boolean; glyph?: string; title: string; caption?: string }) =>
  '<div class="mw-bar-status" data-slot="bar-status" role="status" aria-live="polite"><span class="mw-bar-status__tile" aria-hidden="true">' +
  (o.spin ? '<span class="mw-spinner" data-slot="spinner" aria-hidden="true"></span>' : glyph(o.glyph || "info")) +
  '</span><span class="mw-bar-status__text"><strong>' +
  esc(o.title) +
  "</strong>" +
  (o.caption ? "<small>" + esc(o.caption) + "</small>" : "") +
  "</span></div>";
export const dirRow = (o: Row & { selected: boolean; cls?: string; end?: string }) =>
  '<button type="button" class="mw-dir-row mw-dir-row--meta directory-list-row' +
  (o.selected ? " is-selected" : "") +
  (o.cls ? " " + o.cls : "") +
  '" data-slot="directory-row" title="' +
  esc(o.title) +
  '"' +
  attrs(o.attrs) +
  '><span class="mw-dir-row__icon">' +
  glyph(o.icon) +
  '</span><span class="mw-dir-row__copy"><span class="mw-dir-row__headline"><strong>' +
  esc(o.title) +
  "</strong>" +
  (o.count === undefined ? "" : '<span class="mw-dir-row__count">' + esc(o.count) + "</span>") +
  "</span><small>" +
  esc(o.caption) +
  "</small></span>" +
  (o.end || "") +
  "</button>";
export const note = (text: string, icon: PluginIconName, tone?: "warning") => recParts.renderNote({ text, icon, tone });
export const kindChip = (name: string) => recParts.renderFileKind(name);
export const fileRow = (o: FileRow) =>
  '<li class="mw-file-row' +
  (o.cls ? " " + o.cls : "") +
  '" data-slot="file-row">' +
  (o.check
    ? '<label class="mw-file-row__label"><input class="mw-check" type="checkbox"' +
      (o.check.checked ? " checked" : "") +
      attrs(o.check.attrs) +
      ">" +
      (o.chip || kindChip(o.name)) +
      '<span class="mw-file-row__name">' +
      esc(o.name) +
      "</span></label>"
    : '<span class="mw-file-row__label">' + (o.chip || kindChip(o.name)) + '<span class="mw-file-row__name">' + esc(o.name) + "</span></span>") +
  (o.size ? '<span class="mw-file-row__size" title="' + esc(o.size) + '">' + esc(o.size) + "</span>" : "") +
  (o.state || "") +
  (o.detail
    ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-row__detail" data-slot="button" aria-label="' +
      esc(o.detail.label) +
      '" title="' +
      esc(o.detail.label) +
      '"' +
      attrs(o.detail.attrs) +
      ">" +
      glyph("note") +
      "</button>"
    : "") +
  (o.remove
    ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-row__x" data-slot="button" aria-label="' +
      esc(o.remove.label) +
      '" title="' +
      esc(o.remove.label) +
      '"' +
      attrs(o.remove.attrs) +
      ">" +
      glyph("x") +
      "</button>"
    : "") +
  "</li>";
// ONB-35: one file's details stay one click away without turning the compact row into a disclosure. The dialog reads
// only metadata already held by the page (upload/file metadata or the staged reference), never the material body.
// Time range and refresh stay outside the checkbox label: a button inside the label is the checkbox, so it neither changes the range nor folds the list.
export const fileGroup = (folded: Set<string>, o: FileGroup) => {
  const pick =
    (o.check
      ? '<input class="mw-check" type="checkbox"' +
        (o.check.checked ? " checked" : "") +
        (o.check.mixed ? " data-mixed" : "") +
        attrs(o.check.attrs) +
        ">"
      : "") +
    '<span class="mw-file-group__ic">' +
    glyph(o.icon) +
    '</span><span class="mw-file-group__text"><strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
    esc(o.title) +
    "</strong>" +
    (o.caption ? "<small>" + esc(o.caption) + "</small>" : "") +
    "</span>" +
    (o.count ? '<span class="mw-file-group__count">' + esc(o.count) + "</span>" : "") +
    (o.status || "");
  const id = o.attrs && o.attrs["data-group"],
    open = !id || !folded.has(id);
  const fold =
    id && (o.rows.length || o.note)
      ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-fold="' +
        esc(id) +
        '" aria-expanded="' +
        (open ? "true" : "false") +
        '" aria-label="' +
        esc(globalThis.t.text(open ? "workbench.context-onboarding.collapse-group" : "workbench.context-onboarding.expand-group")) +
        '" style="flex:none">' +
        glyph(open ? "chevron-down" : "chevron-right") +
        "</button>"
      : "";
  const remove = o.remove
    ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-group__x" data-slot="button" aria-label="' +
      esc(o.remove.label) +
      '" title="' +
      esc(o.remove.label) +
      '"' +
      attrs(o.remove.attrs) +
      ' style="flex:none">' +
      glyph("x") +
      "</button>"
    : "";
  const identity = o.check
    ? '<label class="mw-file-group__pick" style="display:flex;align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer">' +
      pick +
      "</label>"
    : '<span class="mw-file-group__pick" style="display:flex;align-items:center;gap:12px;flex:1;min-width:0">' + pick + "</span>";
  const tools = o.tools ? '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px">' + o.tools + "</div>" : "";
  return (
    '<section class="mw-file-group" data-slot="file-group"' +
    attrs(o.attrs) +
    '><div class="mw-file-group__head" style="display:flex;flex-direction:column;align-items:stretch;gap:8px"><div style="display:flex;align-items:center;gap:12px;min-width:0">' +
    identity +
    fold +
    remove +
    "</div>" +
    tools +
    "</div>" +
    (open
      ? '<ul class="mw-file-list">' + o.rows.join("") + "</ul>" + (o.note ? '<p class="mw-file-group__note">' + esc(o.note) + "</p>" : "")
      : "") +
    "</section>"
  );
};
export const empty = (o: { icon: string; title: string; body: string; action?: string }) =>
  '<div class="mw-empty" data-slot="empty"><span class="mw-empty__mark">' +
  glyph(o.icon) +
  "</span><h2>" +
  esc(o.title) +
  "</h2><p>" +
  esc(o.body) +
  "</p>" +
  (o.action || "") +
  "</div>";
export const collapsible = (summary: string, body: string) =>
  '<details class="mw-collapsible" data-slot="collapsible"><summary>' +
  esc(summary) +
  '</summary><div class="mw-collapsible__body">' +
  body +
  "</div></details>";
export const progressBar = (value: number, max: number, label: string) =>
  '<div class="mw-progress" data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="' +
  max +
  '" aria-valuenow="' +
  Math.min(value, max) +
  '" aria-label="' +
  esc(label) +
  '"><span style="width:' +
  (max ? Math.min(100, (value / max) * 100) : 0) +
  '%"></span></div>';
export const meter = (value: number, max: number, label: string, text: string) =>
  '<div class="ob-upload">' + progressBar(value, max, label) + "<small>" + esc(text) + "</small></div>";
export const toggles = (label: string, items: (Action & { current: boolean })[]) =>
  '<div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="' +
  esc(label) +
  '">' +
  items
    .map(
      (i) =>
        '<button type="button" class="mw-toggle' +
        (i.current ? " is-current" : "") +
        '" aria-pressed="' +
        (i.current ? "true" : "false") +
        '"' +
        attrs(i.attrs) +
        ">" +
        esc(i.label) +
        "</button>",
    )
    .join("") +
  "</div>";
export const title = (text: string) => '<h1 id="ob-title" tabindex="-1">' + text + "</h1>";
export const question = (text: string, sub?: string | null) =>
  '<header class="ob-q">' + title(esc(text)) + (sub ? "<p>" + esc(sub) + "</p>" : "") + "</header>";
export const errorLine = (text: unknown) => '<p class="cx-error" role="alert">' + esc(failureText(text || "")) + "</p>";
// Every step of the journey is a Welcome step: the question on the left, what it makes on the right.
export const split = (view: string, left?: string, right?: string, cls?: string) =>
  '<div class="stage-single"><div class="stage-sheet welcome onboard" data-ob-view="' +
  view +
  '"><section class="welcome-q ob-left" data-scroll>' +
  left +
  '</section><div class="welcome-scene"><section class="ob-right' +
  (cls ? " " + cls : "") +
  '" data-scroll>' +
  right +
  "</section></div></div></div>";
export const stageHead = (heading: string, meta: string) =>
  '<header class="ob-stage-head"><h2>' + esc(heading) + "</h2><span>" + meta + "</span></header>";
export const primaryText = (label: string, action: string, o?: { disabled?: boolean; attrs?: Attributes }) =>
  btn({
    variant: "primary",
    size: "lg",
    label,
    key: "↵",
    cls: "ob-continue",
    disabled: o?.disabled,
    attrs: { "data-action": action, "aria-keyshortcuts": "Enter", ...(o?.attrs || {}) },
  });
export const primary = (label: string, action: string, options?: { disabled?: boolean }) =>
  primaryText(globalThis.t.text(label), action, options);
// A phone hides the label of a button that has an icon, so it keeps its name.
export const secondary = (label: string, action: string, o?: { disabled?: boolean; icon?: string }) =>
  btn({
    variant: "secondary",
    size: "lg",
    icon: o?.icon,
    label: globalThis.t.text(label),
    disabled: o?.disabled,
    attrs: { "data-action": action, ...(o?.icon ? { "aria-label": globalThis.t.text(label) } : {}) },
  });

export function createSteps(firstRun: boolean, noProject: boolean) {
  const stepLabels = () =>
    firstRun ? ["language", "appearance", "sources", "scope", "model", "reading", "start"] : ["sources", "scope", "model", "reading", "start"];
  const stepIndex = (step: string) => stepLabels().indexOf(step);
  const stepsBar = (step: string) => steps(stepLabels().length, stepIndex(step));
  const exitButton = () => {
    const label = globalThis.t.text(noProject ? "workbench.first-run.back" : "workbench.context-onboarding.return-project");
    return btn({ variant: "ghost", size: "lg", icon: "back", label, cls: "arrival-back", attrs: { id: "cx-exit", "aria-label": label } });
  };
  /** Where the way out goes: the place its words name. */
  const exitPath = noProject ? "/projects/" + PERSONAL_SPACE_PROJECT_ID + "/" : "/";
  return { stepIndex, stepsBar, exitButton, exitPath, stepLabels };
}
export type Steps = ReturnType<typeof createSteps>;

export interface Frame {
  frame: HTMLElement;
  app: HTMLElement;
  bar: HTMLElement;
  arrival: ArrivalMotion;
  firstRun: boolean;
}
export function createStage(
  { app, bar, frame, firstRun }: Frame,
  selection: Selection,
  page: Page,
  { stepIndex }: Steps,
  view: () => Step,
  startOpening: () => void,
) {
  /** The parts that depend on the stage only: the left (the question) and the right (what the choices make). */
  const stageHtml = (model: Step) => model.html || split(model.view, model.left, model.right, model.rightCls);

  /* ───────── Drawing: the stage is replaced, the bar's blocks are changed one by one ───────── */
  let lastView: string | null = null,
    lastIndex = -1;
  const barCache: Partial<Step["bar"]> = {};
  const barSlot = { start: ".bar-start", center: ".bar-center", end: ".bar-end" };
  function paintBar(parts: Step["bar"]) {
    for (const slot of Object.keys(barSlot) as (keyof Step["bar"])[]) {
      const html = parts[slot] || "",
        element = bar.querySelector(barSlot[slot])!;
      if (barCache[slot] === html) continue;
      barCache[slot] = html;
      element.innerHTML = html;
    }
    bar.dataset.bar = firstRun && page.introStep ? "welcome" : "onboard";
  }
  const render: Render = (focus, part) => {
    app.setAttribute("aria-busy", String(page.busy));
    const model = view(),
      moved = lastView !== null && model.view !== lastView,
      index = stepIndex(model.step),
      wasOpening = lastView === "opening";
    frame.dataset.screen = model.kind;
    if (model.view === "opening" && wasOpening) {
      paintBar(model.bar);
      return;
    }
    // Language changes translate the welcome question and its bar in place. A late paint of this step keeps those nodes.
    if (model.kind === "welcome" && model.view === lastView) return;
    const keep = !moved ? [...app.querySelectorAll<HTMLElement>("[data-scroll]")].map((node) => node.scrollTop) : [];
    const activeId = document.activeElement && app.contains(document.activeElement) ? document.activeElement.id : "";
    if (part === "right" && !moved && model.right !== undefined && app.querySelector(".ob-right"))
      app.querySelector(".ob-right")!.innerHTML = model.right;
    else {
      app.innerHTML = stageHtml(model);
      if (keep.length)
        [...app.querySelectorAll<HTMLElement>("[data-scroll]")].forEach((node, i) => {
          if (keep[i]) node.scrollTop = keep[i];
        });
    }
    const modelError = app.querySelector("[data-ob-model-failure]");
    if (modelError && model.modelFailure)
      molisWorkRequest.show(modelError, model.modelFailure.error, globalThis.t.text("workbench.onboarding-model-slide.model-settings-operation-failed"));
    if (page.error && typeof page.error === "object")
      app.querySelectorAll(".cx-error").forEach((node) => molisWorkRequest.show(node, page.error));
    if (!selection.journey && page.loadError && typeof page.loadError === "object")
      molisWorkRequest.show(app.querySelector(".mw-empty p")!, page.loadError);
    const right = app.querySelector(".ob-right");
    if (right) right.classList.toggle("is-empty", Boolean(model.rightCls));
    app.querySelectorAll<HTMLElement>("[data-scroll]").forEach((pane) => {
      if (!pane.querySelector("a[href], button, input, select, textarea, summary, [tabindex]")) {
        pane.tabIndex = 0;
        pane.setAttribute("role", "region");
        pane.setAttribute("aria-label", globalThis.t.text("workbench.context-onboarding.details"));
      }
    });
    paintBar(model.bar);
    app.querySelectorAll<HTMLInputElement>(".mw-check[data-mixed]").forEach((box) => {
      box.indeterminate = true;
    });
    if (moved) window.molisCraft?.turn(app.firstElementChild, index < lastIndex);
    lastView = model.view;
    lastIndex = index;
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
    else if (moved) document.getElementById("ob-title")?.focus({ preventScroll: true });
    else if (activeId) document.getElementById(activeId)?.focus({ preventScroll: true });
    if (model.view === "opening" && !wasOpening) startOpening();
  };

  return {
    render,
    get lastView() {
      return lastView;
    },
  };
}

const introKey = "molis-work:onboarding-intro";
export const readIntro = () => {
  try {
    return localStorage.getItem(introKey);
  } catch {
    return null;
  }
};
export const miniRow = (g: string, w: number, s: number) =>
  '<div class="ob-mini-row"><i>' + glyph(g) + '</i><span><b style="width:' + w + '%"></b><s style="width:' + s + '%"></s></span></div>';

function miniWorkbench() {
  return (
    '<div class="ob-mini"><div class="ob-mini-surface"><b class="ob-mini-title"></b>' +
    miniRow("target", 62, 40) +
    miniRow("rss", 48, 58) +
    miniRow("note", 70, 36) +
    '</div><div class="ob-mini-bar"><span class="ob-mini-dock"><i></i><i class="is-on"></i><i></i></span><span class="ob-mini-composer"><i></i><em></em></span><span class="ob-mini-avatar"></span></div></div>'
  );
}

function openingStep({ exitButton }: Steps): Step {
  return {
    kind: "opening",
    view: "opening",
    step: "",
    html:
      '<div class="stage-single"><div class="stage-sheet opening" data-view="opening"><div class="opening-glow" aria-hidden="true"></div><div class="opening-copy"><div class="opening-caption">' +
      (document.getElementById("cx-caption")?.innerHTML || "") +
      '</div><h1 class="ob-greeting-wordmark" id="ob-title" tabindex="-1">' +
      (document.getElementById("cx-wordmark")?.innerHTML || "") +
      "</h1></div></div></div>",
    bar: { start: exitButton(), center: "", end: primary("workbench.context-onboarding.begin", "intro-next") },
  };
}

function languageStep({ exitButton, stepsBar }: Steps): Step {
  const current = document.documentElement.dataset.uiLanguageTag;
  const catalog = globalThis.molisWorkLanguageCatalog?.().languages || [];
  const next = encodeURIComponent(location.pathname + location.search);
  const option = (row: (typeof catalog)[number]) =>
    '<a class="mw-choice" data-slot="choice" data-ui-language="' +
    row.tag +
    '" href="/locale?lang=' +
    row.tag +
    "&next=" +
    next +
    '" lang="' +
    row.html_lang +
    '" hreflang="' +
    row.html_lang +
    '"' +
    (current === row.tag ? ' aria-current="true"' : "") +
    '><span class="mw-choice__label">' +
    esc(row.name) +
    '</span><span class="mw-choice__check" aria-hidden="true">' +
    glyph("check") +
    "</span></a>";
  return {
    kind: "welcome",
    view: "language",
    step: "language",
    html:
      '<div class="stage-single"><div class="stage-sheet welcome" data-view="welcome" data-step="language"><section class="welcome-q">' +
      title(globalThis.t.text("workbench.context-onboarding.language")) +
      "<p>" +
      globalThis.t.text("workbench.context-onboarding.start-language-know-best-can-change-settings-any") +
      '</p><div class="welcome-options" role="group" aria-label="' +
      globalThis.t.text("workbench.context-onboarding.language-2") +
      '">' +
      catalog.map(option).join("") +
      '</div></section><aside class="welcome-scene" aria-hidden="true"><div class="ob-greeting"><strong>' +
      globalThis.t("workbench.context-onboarding.greeting") +
      "</strong><span>Molis Work</span></div></aside></div></div>",
    bar: { start: exitButton() + stepsBar("language"), center: "", end: primary("workbench.context-onboarding.continue", "intro-next") },
  };
}

function appearanceStep({ exitButton, stepsBar }: Steps): Step {
  const preferences = globalThis.molisWorkPreferences;
  const theme = preferences?.theme() ?? document.documentElement.dataset.theme;
  const density = preferences?.density() ?? document.documentElement.dataset.density;
  const opt = (attr: string, value: string, label: string, current: string | undefined, g: string) =>
    choice({ label, icon: g, selected: current === value, attrs: { [attr]: value } });
  return {
    kind: "welcome",
    view: "appearance",
    step: "appearance",
    html:
      '<div class="stage-single"><div class="stage-sheet welcome" data-view="welcome" data-step="appearance"><section class="welcome-q">' +
      title(globalThis.t.text("workbench.context-onboarding.appearance")) +
      "<p>" +
      globalThis.t.text("workbench.context-onboarding.choose-light-dark-follow-system-changes-apply-once") +
      '</p><div class="welcome-options" role="group" aria-label="' +
      globalThis.t.text("workbench.context-onboarding.theme") +
      '">' +
      opt("data-theme-option", "light", globalThis.t.text("workbench.context-onboarding.light"), theme, "sun") +
      opt("data-theme-option", "dark", globalThis.t.text("workbench.context-onboarding.dark"), theme, "moon") +
      opt("data-theme-option", "system", globalThis.t.text("workbench.context-onboarding.follow-system"), theme, "system") +
      '</div><p class="welcome-label">' +
      globalThis.t.text("workbench.context-onboarding.interface-density") +
      '</p><div class="welcome-options" role="group" aria-label="' +
      globalThis.t.text("workbench.context-onboarding.interface-density") +
      '">' +
      opt("data-density-option", "standard", globalThis.t.text("workbench.context-onboarding.standard"), density, "rows") +
      opt("data-density-option", "compact", globalThis.t.text("workbench.context-onboarding.compact"), density, "list") +
      '</div></section><aside class="welcome-scene" aria-hidden="true">' +
      miniWorkbench() +
      "</aside></div></div>",
    bar: {
      start: exitButton() + stepsBar("appearance"),
      center: "",
      end:
        secondary("workbench.context-onboarding.previous", "intro-back", { icon: "back" }) +
        primary("workbench.context-onboarding.continue", "intro-next"),
    },
  };
}

function bindWelcomeKeys(page: Page, app: HTMLElement, bar: HTMLElement, endOpeningTyping: () => void) {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = e.target as HTMLElement;
    if (target !== document.body && target?.id !== "ob-title") return;
    // On the opening the first Enter ends the typing; the way on is there once the name has been typed.
    const opening = page.introStep === "opening" ? app.querySelector(".opening") : null;
    if (opening && !opening.classList.contains("is-ready")) {
      e.preventDefault();
      endOpeningTyping();
      return;
    }
    const next = bar.querySelector<HTMLButtonElement>(".ob-continue:not(:disabled)");
    if (next) {
      e.preventDefault();
      next.click();
    }
  });
  // Any key or click ends the opening's typing early; Enter (or the button) goes on.
  document.addEventListener("keydown", (e) => {
    if (page.introStep === "opening" && e.key !== "Enter" && e.key !== "Tab") endOpeningTyping();
  });
  app.addEventListener("click", (e) => {
    if (page.introStep === "opening" && !(e.target as Element).closest("button")) endOpeningTyping();
  });
}

export function createWelcome(
  page: Page,
  app: HTMLElement,
  arrival: ArrivalMotion,
  firstRun: boolean,
  stepsApi: Steps,
  render: Render,
) {
  if (firstRun && readIntro() !== "done") {
    let saved = null;
    try {
      saved = sessionStorage.getItem(introKey);
    } catch {
      /* Ignore unavailable sessionStorage during onboarding intro. */
    }
    page.introStep = saved === "appearance" ? "appearance" : saved === "language" ? "language" : "opening";
  }
  const setIntro = (next: Intro) => {
    page.introStep = next;
    try {
      if (next) sessionStorage.setItem(introKey, next);
      else {
        sessionStorage.removeItem(introKey);
        localStorage.setItem(introKey, "done");
      }
    } catch {
      /* Ignore unavailable web storage while persisting onboarding step. */
    }
  };
  let openingHandle: ReturnType<ArrivalMotion["typeWordmark"]> = null;
  function startOpening() {
    const wordmark = app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"),
      titleMark = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
    if (titleMark) titleMark.style.visibility = "hidden";
    arrival.mountCaption(app.querySelector(".opening-caption [data-caption]"));
    openingHandle = arrival.typeWordmark(wordmark, {
      pace: "ritual",
      onDone: () => app.querySelector(".opening")?.classList.add("is-done", "is-ready"),
    });
  }
  /** Any key or click ends the typing at once, and the way on is there. */
  function endOpeningTyping() {
    openingHandle?.skip?.();
    app.querySelector(".opening")?.classList.add("is-done", "is-ready");
  }
  /** The opening ends by settling its wordmark into the title bar. */
  async function leaveOpening(next: Intro) {
    const big = app.querySelector<HTMLElement>(".ob-greeting-wordmark [data-wordmark]"),
      small = document.querySelector<HTMLElement>(".arrival-titlebar [data-wordmark]");
    openingHandle?.skip?.();
    if (small) {
      small.style.visibility = "visible";
      small.dataset.state = "done";
    }
    if (big && small && !arrival.still()) {
      small.style.visibility = "hidden";
      await arrival.flyTo(big, small);
      small.style.visibility = "visible";
    }
    setIntro(next);
    render();
  }
  return {
    opening: () => openingStep(stepsApi),
    language: () => languageStep(stepsApi),
    appearance: () => appearanceStep(stepsApi),
    startOpening,
    leaveOpening,
    setIntro,
    bindKeys: (bar: HTMLElement) => bindWelcomeKeys(page, app, bar, endOpeningTyping),
  };
}
export type Welcome = ReturnType<typeof createWelcome>;
