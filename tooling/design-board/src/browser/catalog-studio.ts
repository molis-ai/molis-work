/// <reference lib="dom" />
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { catalogBrowserSay, type CatalogBrowserSay } from "./catalog-say.js";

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
      output.textContent = target
        ? `${output.dataset.measure} · ${target.offsetWidth} × ${target.offsetHeight} px · R ${getComputedStyle(target).borderTopLeftRadius}`
        : "";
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
