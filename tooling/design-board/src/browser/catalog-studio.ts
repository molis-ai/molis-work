/// <reference lib="dom" />
import { catalogBrowserSay, type CatalogBrowserSay } from "./catalog-say.js";
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";

const say: CatalogBrowserSay = catalogBrowserSay;

function wirePreviewSkin(): void {
  const body = document.body;
  const choices = [...document.querySelectorAll<HTMLButtonElement>("[data-board-skin]")];
  const show = () => {
    for (const choice of choices) {
      const on = (choice.dataset.boardSkin === "studio") === !!body.dataset.uiSkin;
      choice.classList.toggle("is-current", on);
      choice.setAttribute("aria-pressed", String(on));
    }
  };
  show();
  for (const choice of choices) choice.addEventListener("click", () => {
    if (choice.dataset.boardSkin === "studio") body.dataset.uiSkin = body.dataset.studio!;
    else delete body.dataset.uiSkin;
    try { sessionStorage.setItem("mw-board-skin", choice.dataset.boardSkin!); } catch { /* Private storage is optional. */ }
    show();
  });
  // The shared theme script owns aria-pressed, including changes from another window.
  for (const button of document.querySelectorAll<HTMLElement>("#board-colors [data-theme-option]")) {
    const sync = () => button.classList.toggle("is-current", button.getAttribute("aria-pressed") === "true");
    sync();
    new MutationObserver(sync).observe(button, { attributes: true, attributeFilter: ["aria-pressed"] });
  }
}

function wireSamples(root: HTMLElement): void {
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const menu = get("#board-actions");
  const tasks = get(".mw-board-tasks");
  const template = tasks.firstElementChild!.cloneNode(true) as HTMLElement;
  const dialog = get<HTMLDialogElement>("dialog");
  const title = get<HTMLInputElement>("input[name=task]");
  const preview = get("[data-task-preview]");
  const save = get<HTMLButtonElement>("button[type=submit]");
  const projects = get("[data-projects]");
  const annotate = get("[data-demo=annotate]");
  const composer = get(".mw-composer__box");
  const draft = get<HTMLTextAreaElement>("textarea");
  const send = get<HTMLButtonElement>("[data-composer-send]");
  const attach = get<HTMLButtonElement>("[data-composer-add]");
  const action = (name: string) => get<HTMLButtonElement>(`[data-demo="${name}"]`);
  const label = (row: HTMLElement) => row.querySelector("label span")!;
  let editing: HTMLElement | null = null;

  const glyph = (button: Element, id: string) => {
    const svg = button.querySelector("svg") ?? get("svg").cloneNode(true) as SVGElement;
    svg.querySelector("use")!.setAttribute("href", "#icon-" + id);
    button.prepend(svg);
  };
  glyph(send, "arrow");
  glyph(attach, "paperclip");
  attach.title = say("workbench.catalog-board.studio.attachment");
  attach.setAttribute("aria-label", attach.title);
  attach.removeAttribute("aria-haspopup");
  attach.removeAttribute("aria-expanded");
  attach.setAttribute("aria-pressed", "false");
  for (const mode of root.querySelectorAll<HTMLButtonElement>(".mw-toggle")) glyph(mode, mode.value);

  const readSizes = () => {
    if (!root.hasAttribute("data-annotated")) return;
    for (const output of root.querySelectorAll<HTMLElement>("[data-measure]")) {
      const target = output.parentElement!.querySelector<HTMLElement>(output.dataset.measure!);
      if (target?.matches(".mw-btn") && matchMedia("(pointer: coarse)").matches) {
        output.textContent = say("workbench.catalog-board.studio.button-measure", {
          face: target.clientHeight, width: target.offsetWidth, height: target.offsetHeight,
        });
      } else {
        output.textContent = target
          ? `${output.dataset.measure} · ${target.offsetWidth} × ${target.offsetHeight} px · R ${getComputedStyle(target).borderTopLeftRadius}`
          : "";
      }
    }
  };
  const resize = new ResizeObserver(readSizes);
  for (const part of root.querySelectorAll("[data-part]")) resize.observe(part);
  annotate.addEventListener("click", () => {
    annotate.setAttribute("aria-pressed", String(root.toggleAttribute("data-annotated")));
    readSizes();
  });
  const update = () => {
    const empty = !tasks.childElementCount;
    for (const item of menu.querySelectorAll("button")) item.disabled = empty;
    action("more").disabled = empty;
    action("preview").disabled = empty;
    readSizes();
  };
  const add = (text: string) => {
    const row = template.cloneNode(true) as HTMLElement;
    label(row).textContent = text;
    row.querySelector("[data-demo=date]")!.textContent = say("workbench.catalog-board.studio.today");
    tasks.prepend(row);
    update();
  };
  const dialogTitles = {
    new: "workbench.catalog-board.studio.new",
    preview: "workbench.catalog-board.studio.preview",
    rename: "workbench.catalog-board.studio.rename",
    move: "workbench.catalog-board.studio.move",
  } as const;
  const open = (kind: keyof typeof dialogTitles, row: HTMLElement | null) => {
    editing = kind === "new" ? null : row;
    get("#board-dialog-title").textContent = say(dialogTitles[kind]);
    projects.hidden = kind !== "move";
    preview.hidden = kind !== "preview";
    title.hidden = save.hidden = !projects.hidden || !preview.hidden;
    title.value = editing ? label(editing).textContent ?? "" : "";
    save.disabled = !title.value.trim();
    if (!preview.hidden) {
      preview.replaceChildren(...[...tasks.children].map(node => {
        const line = document.createElement("p");
        const box = node.querySelector("input")!;
        const parts = node.querySelectorAll("label span, small, [data-demo=date]");
        line.textContent = (box.checked ? "✓ " : "○ ") + [...parts].map(part => part.textContent).join(" · ");
        return line;
      }));
    }
    dialog.showModal();
    if (!title.hidden) title.select();
  };
  title.addEventListener("input", () => { save.disabled = !title.value.trim(); });
  get("form").addEventListener("submit", event => {
    event.preventDefault();
    if (title.hidden || !title.value.trim()) return;
    if (editing) label(editing).textContent = title.value.trim();
    else add(title.value.trim());
    dialog.close();
  });
  const setFile = (show: boolean) => {
    composer.querySelector(".mw-tag")?.remove();
    if (show) {
      const file = document.createElement("span");
      file.className = "mw-tag";
      file.textContent = say("workbench.catalog-board.studio.attachment");
      composer.prepend(file);
    }
    attach.setAttribute("aria-pressed", String(show));
  };
  attach.addEventListener("click", () => setFile(!composer.querySelector(".mw-tag")));
  draft.addEventListener("input", () => { send.disabled = !draft.value.trim(); });
  send.addEventListener("click", () => {
    setFile(false);
    draft.value = "";
    draft.dispatchEvent(new Event("input", { bubbles: true }));
    window.molisToast?.(say("workbench.catalog-board.studio.sent"));
    draft.focus();
  });
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-demo]");
    if (!button) return;
    const row = button.closest<HTMLElement>(".mw-board-task") ?? tasks.querySelector<HTMLElement>(".mw-board-task");
    const kind = button.dataset.demo;
    switch (kind) {
      case "reset": location.reload(); break;
      case "close": dialog.close(); break;
      case "new": case "preview": case "rename": case "move": open(kind, row); break;
      case "edit": open("rename", row); break;
      case "date":
        button.dataset.day = button.dataset.day === "tomorrow" ? "today" : "tomorrow";
        button.textContent = say(button.dataset.day === "tomorrow" ? "workbench.catalog-board.studio.tomorrow" : "workbench.catalog-board.studio.today");
        break;
      case "more": action("rename").focus(); break;
      case "project":
        if (editing) {
          const project = editing.querySelector("small") ?? document.createElement("small");
          project.textContent = button.textContent;
          editing.querySelector("label")!.after(project);
        }
        dialog.close();
        break;
      case "duplicate":
        if (row) tasks.prepend(row.cloneNode(true));
        update();
        break;
      case "archive":
        if (!row) break;
        row.remove();
        update();
        window.molisToast?.(say("workbench.catalog-board.studio.archived"), {
          undoLabel: say("workbench.catalog-board.ex.pat-undo"),
          undo: () => { tasks.prepend(row); update(); },
        });
    }
  });
  menu.addEventListener("keydown", event => {
    const keys = [...menu.querySelectorAll("button")];
    if (event.key === "Escape") action("more").focus();
    const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    const shortcut = event.metaKey || event.ctrlKey ? (event.key === "d" ? "duplicate" : null)
      : event.key === "r" ? "rename" : event.key === "e" ? "archive" : null;
    if (delta || shortcut) event.preventDefault();
    if (shortcut) action(shortcut).click();
    if (delta) keys[(keys.indexOf(document.activeElement as HTMLButtonElement) + delta + keys.length) % keys.length]?.focus();
  });
}

export function wireCatalogStudio(): void {
  wirePreviewSkin();
  const notes = document.querySelector<HTMLButtonElement>("[data-board-notes]");
  notes?.addEventListener("click", () => {
    const current = document.querySelector<HTMLElement>(".mw-catalog")!;
    const edge = current.getBoundingClientRect().top;
    const first = [...current.querySelectorAll<HTMLElement>(":scope > .mw-catalog__section")].find(section => section.getBoundingClientRect().bottom > edge);
    const top = first?.getBoundingClientRect().top;
    notes.setAttribute("aria-pressed", String(document.body.toggleAttribute("data-show-notes")));
    if (first && top !== undefined) current.scrollBy({ top: first.getBoundingClientRect().top - top, behavior: "instant" });
  });
  const root = document.querySelector<HTMLElement>("[data-catalog-overview]");
  if (root) wireSamples(root);
}

const all = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string) => [...root.querySelectorAll<T>(selector)];
const press = (node: HTMLElement, value: boolean) => node.setAttribute("aria-pressed", String(value));
const current = (node: HTMLElement, value: boolean) => {
  if (value) node.setAttribute("aria-current", "true");
  else node.removeAttribute("aria-current");
};

/** The directory and links continue to identify individual sections. A topic groups those sections for reading. */
export function wireGallery(): void {
  const board = document.querySelector<HTMLElement>(".mw-catalog");
  if (!board) return;
  const topics = all<HTMLAnchorElement>(board, "[data-topic]");
  if (!topics.length) return;
  const index = board.querySelector<HTMLElement>("[data-catalog-index]")!;
  const expand = board.querySelector<HTMLButtonElement>("[data-expand-gallery]")!;
  const sections = all(board, ":scope > .mw-catalog__section");
  const named = new URLSearchParams(location.search).get("section");
  const groups = topics.map(tab => tab.dataset.topic!.split(" "));
  let expanded = false;
  const render = () => {
    const id = location.hash.slice(1) || named;
    const topic = Math.max(0, groups.findIndex(group => id && group.includes(id)));
    const members = groups[topic]!;
    const mode = expanded ? "all" : "topic";
    if (board.dataset.gallery !== mode) board.dataset.gallery = mode;
    press(expand, expanded);
    expand.querySelector("span")!.textContent = say(expanded ? "workbench.catalog-board.gallery.collapse" : "workbench.catalog-board.gallery.expand");
    index.style.gridRow = "1 / span " + (1 + (expanded ? sections.length : members.length));
    topics.forEach((tab, i) => current(tab, i === topic && !expanded));
    sections.forEach(section => {
      const at = members.indexOf(section.id);
      section.hidden = !expanded && at < 0;
      section.style.order = expanded ? "" : String(at + 1);
      section.toggleAttribute("data-lead", !expanded && at === 0);
    });
    const chosen = topics[topic]!;
    const rail = chosen.parentElement!;
    const left = chosen.offsetLeft - rail.scrollLeft;
    if (left < 0 || left + chosen.offsetWidth > rail.clientWidth) rail.scrollLeft = chosen.offsetLeft;
    const section = id && sections.find(item => item.id === id);
    if (section && !expanded && id !== members[0]) section.scrollIntoView({ block: "start", behavior: "instant" });
    else board.scrollTo({ top: 0, behavior: "instant" });
  };
  // Use the same hash as the complete catalog. pushState avoids the browser scrolling the heading out of sight.
  board.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[data-topic],a[data-catalog-section]");
    if (!link || !link.getAttribute("href")?.startsWith("#")) return;
    event.preventDefault();
    if (link.hash !== location.hash) history.pushState(null, "", link.hash);
    if (link.hasAttribute("data-topic")) expanded = false;
    render();
    if (expanded) document.getElementById(link.hash.slice(1))?.scrollIntoView({ block: "start", behavior: "instant" });
  });
  expand.addEventListener("click", () => { expanded = !expanded; render(); });
  window.addEventListener("hashchange", render);
  window.addEventListener("load", render, { once: true });
  for (const section of sections) {
    if (section.id === "compare-adopt-bar") wireCompare(section);
    if (section.id === "arrival") wireWelcome(section);
    else if (section.id !== "palette") wireExamples(section);
    const preview = section.querySelector<HTMLElement>("[data-style-preview]");
    if (preview) wireStyle(preview);
  }
  render();
}

// Short side-by-side examples are useful for comparison. Longer variations share one stage.
const together = new Set(["button", "button-group", "groups", "advanced-field", "feedback", "menu", "mic", "kind-mark",
  "icon-counts", "typeface", "pairing", "field-wash", "usage-figure", "look-card", "item-choice", "step-dot", "note"]);

function wireExamples(section: HTMLElement): void {
  if (together.has(section.id)) return;
  const groups = all(section, ":scope > .mw-catalog__specimens");
  const items = groups.flatMap(group => all(group, ":scope > figure, :scope > [data-primitive]:has(>figure)"));
  if (items.length < 2) return;
  const controls = document.createElement("div");
  controls.className = "mw-example-nav";
  const select = document.createElement("select");
  select.dataset.mwSelectSkip = "true";
  select.setAttribute("aria-label", say("workbench.catalog-board.gallery.pick"));
  const active = document.createElement("span");
  active.setAttribute("aria-live", "polite");
  const picker = document.createElement("label");
  picker.append(active, select);
  const count = document.createElement("small");
  const titles: Record<string, () => string[]> = {
    composition: () => [say("workbench.catalog-board.gallery.current"), say("workbench.catalog-board.gallery.original"), say("workbench.catalog-board.gallery.rules")],
    "platform-feedback": () => [say("workbench.catalog-board.gallery.busy"), say("workbench.catalog-board.gallery.toast"), say("workbench.catalog-board.gallery.autosave"), say("workbench.catalog-board.gallery.optimistic"), say("workbench.catalog-board.gallery.confirm")],
    "compare-adopt-bar": () => [say("workbench.catalog-board.gallery.passed"), say("workbench.catalog-board.gallery.failed"), say("workbench.catalog-board.gallery.conflict")],
    "settings-rows": () => [say("workbench.catalog-board.gallery.notification"), say("workbench.catalog-board.gallery.places"), say("workbench.catalog-board.gallery.runtime"), say("workbench.catalog-board.gallery.memory")],
    "service-connections": () => [say("workbench.catalog-board.gallery.services"), say("workbench.catalog-board.gallery.connecting"), say("workbench.catalog-board.gallery.need"), say("workbench.catalog-board.gallery.usage")],
    charts: () => [say("workbench.catalog-board.gallery.overview"), say("workbench.catalog-board.gallery.empty"), say("workbench.catalog-board.gallery.loading")],
  };
  const shortTitles = titles[section.id]?.();
  items.forEach((item, index) => {
    const title = item.querySelector("figcaption")?.textContent?.trim();
    const text = shortTitles?.[index] ?? title;
    select.add(new Option(text || String(index + 1), String(index)));
    item.dataset.example = String(index);
  });
  const updateWidths = fitWidths(controls);
  const show = (i: number) => {
    select.selectedIndex = i;
    updateWidths(items[i]!);
    const name = select.options[i]!.text;
    active.textContent = name;
    picker.title = name;
    count.textContent = `${i + 1} / ${items.length}`;
    for (const [n, item] of items.entries()) item.toggleAttribute("data-current-example", n === i);
    for (const group of groups) group.toggleAttribute("data-dormant", !group.contains(items[i]!));
  };
  select.addEventListener("change", () => show(select.selectedIndex));
  const move = (offset: number) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", say(offset > 0 ? "workbench.catalog-board.gallery.next" : "workbench.catalog-board.gallery.previous"));
    button.dataset.move = String(offset);
    button.addEventListener("click", () => show((select.selectedIndex + offset + items.length) % items.length));
    return button;
  };
  controls.prepend(picker);
  controls.append(count, move(-1), move(1));
  groups[0]!.before(controls);
  section.dataset.examples = "";
  show(section.id === "motion" ? 1 : 0);
}

/** Keep each original specimen at its real breakpoint. Paired cards of the same width are distinct states. */
function fitWidths(controls: HTMLElement) {
  const widths = document.createElement("div");
  widths.className = "mw-example-width";
  widths.setAttribute("role", "group");
  widths.setAttribute("aria-label", say("workbench.catalog-board.gallery.width"));
  let requested = 0;
  return (item: HTMLElement) => {
    const cards = all(item, ":is(.mw-is-board__stage,.mw-cn-board__stage,.mw-send-board__stage) > .mw-platform-area");
    const values = [...new Set(cards.map(card => card.style.width))];
    widths.remove();
    if (values.length < 2) return;
    const choose = (value: string) => {
      for (const card of cards) card.toggleAttribute("data-other-width", card.style.width !== value);
      for (const button of all<HTMLButtonElement>(widths, "button")) press(button, button.value === value);
    };
    widths.replaceChildren(...values.map(value => {
      const button = document.createElement("button");
      button.type = "button";
      button.value = value;
      button.textContent = value.replace("px", "");
      button.addEventListener("click", () => { requested = parseInt(value, 10); choose(value); });
      return button;
    }));
    controls.append(widths);
    const available = requested || item.closest("section")!.clientWidth - 36;
    choose(values.find(value => parseInt(value, 10) <= available) ?? values.at(-1)!);
  };
}

/** Reuse the mounted wordmark, caption and file groups. Restore their original positions in reference mode. */
function wireWelcome(section: HTMLElement): void {
  const flow = section.querySelector<HTMLElement>("[data-walkthrough]")!;
  const scene = flow.querySelector<HTMLElement>(".mw-walkthrough__scene")!;
  const stages = [["wordmark", "caption"], ["file-list"]];
  const slots = stages.map(names => names.map(name => {
    const node = section.querySelector<HTMLElement>(`[data-primitive="${name}"] .mw-catalog__row`)!;
    return { node, parent: node.parentElement! };
  }));
  const files = slots[1]![0]!.node;
  const groupCheck = files.querySelector<HTMLInputElement>(".mw-file-group__head input")!;
  const fileChecks = all<HTMLInputElement>(files, ".mw-file-row input");
  const sync = () => {
    const count = fileChecks.filter(check => check.checked).length;
    groupCheck.checked = count === fileChecks.length;
    groupCheck.indeterminate = count > 0 && count < fileChecks.length;
    files.querySelector(".mw-file-group__count")!.textContent = `${count}/${fileChecks.length}`;
  };
  files.addEventListener("change", event => {
    if (event.target === groupCheck) fileChecks.forEach(input => { input.checked = groupCheck.checked; });
    sync();
  });
  const restore = document.createElement("button");
  restore.type = "button";
  restore.textContent = say("workbench.catalog-board.gallery.restore");
  restore.hidden = true;
  restore.className = "mw-btn mw-btn--link mw-btn--sm";
  files.append(restore);
  const restoreFiles = () => {
    all(files, "[data-removed]").forEach(item => item.removeAttribute("data-removed"));
    restore.hidden = true;
  };
  restore.addEventListener("click", restoreFiles);
  files.addEventListener("click", event => {
    const remove = (event.target as Element).closest(".mw-file-row__x,.mw-file-group__x");
    if (!remove) return;
    remove.closest(".mw-file-group,.mw-file-row")?.setAttribute("data-removed", "");
    restore.hidden = false;
  });
  sync();
  const steps = all(flow, "[data-welcome-step]");
  const back = flow.querySelector<HTMLButtonElement>("[data-welcome-back]")!;
  const next = flow.querySelector<HTMLButtonElement>("[data-welcome-next]")!;
  const reset = flow.querySelector<HTMLButtonElement>("[data-welcome-reset]")!;
  let step = 0;
  const update = () => {
    const reference = section.closest("[data-gallery=all]");
    flow.dataset.step = String(step);
    steps.forEach((tab, i) => current(tab, i === step));
    for (const [i, entries] of slots.entries()) {
      for (const { node, parent } of entries) (i === step && !reference ? scene : parent).append(node);
    }
    back.hidden = step === 0;
    next.hidden = step === stages.length - 1;
    reset.hidden = !next.hidden;
    if ((document.activeElement === next && next.hidden) || (document.activeElement === back && back.hidden)) steps[step]!.focus();
  };
  for (const [i, button] of steps.entries()) button.addEventListener("click", () => { step = i; update(); });
  next.addEventListener("click", () => { step = Math.min(step + 1, stages.length - 1); update(); });
  back.addEventListener("click", () => { step = Math.max(step - 1, 0); update(); });
  reset.addEventListener("click", () => {
    fileChecks.forEach(input => { input.checked = input.defaultChecked; });
    restoreFiles();
    sync();
    step = 0;
    update();
    next.focus();
  });
  new MutationObserver(update).observe(section.parentElement!, { attributes: true, attributeFilter: ["data-gallery"] });
  update();
}

/** A working decision footer, with reversible edits confined to this specimen. */
function wireCompare(section: HTMLElement): void {
  for (const frame of all(section, "[data-compare-frame]")) {
    const bar = frame.querySelector<HTMLElement>(".mw-compare-adopt-bar")!;
    const versions = document.createElement("div");
    versions.className = "mw-versions";
    for (const [caption, heading, lede] of [
      [say("workbench.catalog-board.gallery.old-copy"), say("workbench.catalog-board.gallery.old-heading"), say("workbench.catalog-board.gallery.old-lede")],
      [say("workbench.catalog-board.gallery.new-copy"), say("workbench.catalog-board.gallery.new-heading"), say("workbench.catalog-board.gallery.new-lede")],
    ] as const) {
      const copy = document.createElement("article");
      for (const [tag, text] of [["small", caption], ["h3", heading], ["p", lede]] as const) {
        const block = document.createElement(tag);
        block.textContent = text;
        copy.append(block);
      }
      versions.append(copy);
    }
    const result = document.createElement("div");
    result.className = "mw-version-result";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "mw-btn mw-btn--ghost mw-btn--sm";
    undo.textContent = say("workbench.catalog-board.gallery.undo");
    result.append(status, undo);
    bar.before(versions);
    bar.after(result);
    const choices = all<HTMLButtonElement>(bar, ".mw-compare-adopt-bar__actions button");
    for (const button of choices) button.addEventListener("click", () => {
      if (section.closest("[data-gallery=all]")) return;
      const keep = !button.classList.contains("mw-btn--primary");
      frame.dataset.decision = keep ? "kept" : "used";
      status.textContent = say(keep ? "workbench.catalog-board.gallery.kept" : "workbench.catalog-board.gallery.used");
      undo.focus();
    });
    undo.addEventListener("click", () => {
      delete frame.dataset.decision;
      choices[0]?.focus();
    });
  }
}

function wireStyle(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLElement>(".mw-style-preview__canvas")!;
  const defaults = all(root, "[data-choice][aria-pressed=true]");
  const apply = (choice: HTMLElement) => {
    const group = choice.closest<HTMLElement>("[data-tuning]")!;
    const value = choice.dataset.choice!;
    const property = group.dataset.tuning!;
    for (const other of all(group, "[data-choice]")) press(other, other === choice);
    canvas.dataset[property] = value;
    if (property === "size") {
      const size = value === "small" ? "sm" : value === "large" ? "lg" : "md";
      for (const button of buttons) {
        button.classList.remove("mw-btn--sm", "mw-btn--md", "mw-btn--lg");
        button.classList.add("mw-btn--" + size);
      }
    }
    if (property === "corner") canvas.style.setProperty("--curve", value + "px");
    if (property === "emphasis") canvas.style.setProperty("--category", choice.style.getPropertyValue("--category"));
  };
  const buttons = all(root, "[data-local-save],[data-local-toggle]");
  const initialLabels = new Map(buttons.map(button => [button, button.querySelector("[data-slot=button-label]")!.textContent]));
  const toggle = (button: HTMLElement, on: boolean) => {
    const slot = button.querySelector<HTMLElement>("[data-slot=button-label]")!;
    const save = root.dataset.stylePreview === "button" && button.hasAttribute("data-local-save");
    press(button, on);
    slot.textContent = on ? say(save ? "workbench.catalog-board.gallery.saved" : "workbench.catalog-board.gallery.save") : initialLabels.get(button)!;
  };
  root.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("button");
    if (!target) return;
    if (target.dataset.choice) apply(target);
    if (buttons.includes(target)) toggle(target, target.getAttribute("aria-pressed") !== "true");
    if (target.hasAttribute("data-local-reset")) {
      defaults.forEach(apply);
      buttons.forEach(button => toggle(button, false));
    }
  });
  defaults.forEach(apply);
}
