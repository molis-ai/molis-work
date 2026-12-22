import { installWorkLineLayout } from "../../browser/work-line-layout.js";
import type { PageSample } from "../work-line-page.js";

/** The board changes only this example. No drafts, attachments, model configuration or sends leave the frame. */
function mountPageInput(board: HTMLElement, open: () => void) {
  const root = board.querySelector<HTMLElement>("[data-wl-page]");
  if (!root || !window.molisComposer) return;
  const sample: PageSample = JSON.parse(root.dataset.wlPage!);
  const field = root.querySelector("textarea")!;
  let looking = true, needsModel = true;
  const handle = window.molisComposer(root, {
    kind: "ai", entry: "work-line-sample", labels: sample.labels, sources: false,
    receiver: () => ({ label: sample.destination, icon: "code", open }),
    get controls() {
      return [{ ...sample.mode, value: looking ? "look" : "change", icon: looking ? "message" : "edit",
        change(value: string) {
          looking = value === "look";
          field.placeholder = looking ? sample.placeholder : "";
          handle.refresh();
          handle.focus();
        } }] as const;
    },
    notice: () => looking ? { tone: "readonly", text: sample.notice } : null,
    required: () => needsModel ? { ...sample.requirement, run() {
      needsModel = false;
      handle.refresh("lines");
      handle.focus();
    } } : null,
    submit: async () => ({ state: "sent" }),
  });
  window.addEventListener("pagehide", event => { if (!event.persisted) handle.destroy(); });
}

/** A choice changes only the current sample. The original controls remain available for undo. */
function wireDecisions(board: HTMLElement): void {
  const template = (name: string) => board.querySelector<HTMLTemplateElement>(`template[data-wl-${name}]`)!.content;
  const editor = template("editor"), receipt = template("receipt");
  board.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-decision-answer], [data-wl-accept], [data-wl-revise]");
    if (!button) return;
    const source = button.closest<HTMLElement>(".work-stack-card, .work-card-actions")!;
    const outcome = button.dataset.decisionAnswer ?? (button.hasAttribute("data-wl-accept") ? "accept" : "revise");
    const show = (sample: HTMLElement) => {
      source.hidden = true;
      source.after(sample);
      return () => {
        sample.remove();
        source.hidden = false;
        button.focus({ preventScroll: true });
      };
    };
    const confirm = (note?: string) => {
      const row = receipt.firstElementChild!.cloneNode(true) as HTMLElement;
      const status = row.querySelector<HTMLElement>("[role=status]")!;
      const undo = row.querySelector("button")!;
      const reset = show(row);
      status.textContent = status.dataset[outcome]!;
      if (note) {
        const detail = document.createElement("small");
        detail.textContent = note;
        status.append(detail);
      }
      undo.addEventListener("click", reset);
      undo.focus({ preventScroll: true });
    };
    if (outcome !== "revise") { confirm(); return; }

    const edit = document.createElement("div");
    edit.className = "mw-wls__edit";
    edit.append(editor.querySelector("textarea")!.cloneNode(true), editor.querySelector(".work-card-actions")!.cloneNode(true));
    const field = edit.querySelector("textarea")!;
    const submit = edit.querySelector<HTMLButtonElement>("[data-decision-send]")!;
    const reset = show(edit);
    submit.disabled = true;
    field.addEventListener("input", () => { submit.disabled = !field.value.trim(); });
    edit.querySelector("[data-decision-cancel]")!.addEventListener("click", reset);
    submit.addEventListener("click", () => {
      const note = field.value;
      edit.remove();
      confirm(note);
    });
    field.addEventListener("keydown", key => {
      if (key.isComposing) return;
      if (key.key === "Escape") reset();
      if (key.key === "Enter" && !key.shiftKey) { key.preventDefault(); submit.click(); }
    });
    field.focus({ preventScroll: true });
  });
}

/** The preview is self-contained. Only the display preferences come from its same-origin catalog. */
function installWorkLineGallery(board: HTMLElement): void {
  const gallery = window.frameElement?.closest<HTMLElement>(".mw-catalog");
  const examples = (item: Element) => item.querySelectorAll<HTMLElement>("[data-wl-example]");
  const choices = (item: Element) => item.querySelectorAll<HTMLButtonElement>("[data-wl-choice]");
  const select = (item: Element, value: string) => {
    for (const button of choices(item)) button.setAttribute("aria-pressed", String(button.dataset.wlChoice === value));
    for (const example of examples(item)) example.hidden = !board.hasAttribute("data-all") && example.dataset.wlExample !== value;
  };
  if (gallery) {
    const host = gallery.ownerDocument.body;
    const sync = () => {
      board.toggleAttribute("data-notes", host.hasAttribute("data-show-notes"));
      board.toggleAttribute("data-all", gallery.dataset.gallery === "all");
      if (host.dataset.uiSkin) document.body.dataset.uiSkin = host.dataset.uiSkin;
      else delete document.body.dataset.uiSkin;
      for (const selected of board.querySelectorAll<HTMLElement>('[data-wl-choice][aria-pressed=true]')) {
        select(selected.closest("[data-wl-specimen]")!, selected.dataset.wlChoice!);
      }
    };
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(gallery, { attributes: true, attributeFilter: ["data-gallery"] });
    watch.observe(host, { attributes: true, attributeFilter: ["data-show-notes", "data-ui-skin"] });
    window.addEventListener("pagehide", event => { if (!event.persisted) watch.disconnect(); });
  }

  wireDecisions(board);
  board.addEventListener("keydown", event => {
    const trigger = (event.target as Element).closest<HTMLButtonElement>("[data-wl-choice]");
    if (!trigger || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const group = [...choices(trigger.parentElement!)];
    const step = event.key === "ArrowRight" ? 1 : -1;
    const index = event.key === "Home" ? 0 : event.key === "End" ? group.length - 1 : (group.indexOf(trigger) + step + group.length) % group.length;
    group[index]!.focus();
    group[index]!.click();
  });

  // Show the same rows as the standalone list, keeping any disconnected rows local to their own dialog.
  const showInfo = (tab: HTMLElement) => {
    const side = tab.closest<HTMLElement>(".assistant-side")!;
    const key = tab.dataset.infoTab!;
    side.dataset.info = key;
    side.querySelector<HTMLElement>(".info-pane")!.hidden = key !== "info";
    const lists = side.querySelector<HTMLElement>("[data-work-lists]")!;
    lists.hidden = key === "info";
    if (lists.hidden) return;
    lists.querySelector("[data-work-lists-title]")!.textContent = tab.querySelector("span:not(.work-dg)")!.textContent;
    const body = lists.querySelector<HTMLElement>("[data-work-lists-body]")!;
    let current = body.querySelector<HTMLElement>(`[data-work-list-rows="${key}"]`);
    if (!current) {
      current = board.querySelector(`[data-wl-list="${key}"]`)!.cloneNode(true) as HTMLElement;
      delete current.dataset.wlList;
      current.dataset.workListRows = key;
      body.append(current);
    }
    for (const list of body.querySelectorAll<HTMLElement>("[data-work-list-rows]")) list.hidden = list !== current;
    body.scrollTop = 0;
  };
  const reveal = (id: string, index: number, selector: string) => {
    const item = board.querySelector<HTMLElement>(`[data-wl-specimen="${id}"]`)!;
    const example = examples(item)[index];
    if (example) select(item, String(index));
    const destination = (example ?? item).querySelector<HTMLElement>(".mw-wls__edit textarea, [data-wl-undo]") ?? (example ?? item).querySelector<HTMLElement>(selector)!;
    destination.focus({ preventScroll: true });
    (board.hasAttribute("data-all") && example ? example : item).scrollIntoView({ block: "start" });
    return destination;
  };

  mountPageInput(board, () => reveal("wl-dialog", 3, ".assistant-page-takes button"));

  board.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    const section = button?.closest<HTMLElement>("[data-wl-specimen]");
    if (!button || !section) return;
    const data = button.dataset;
    if (data.wlChoice !== undefined) select(section, data.wlChoice);
    if (data.infoTab) showInfo(button);
    if (data.placeList) button.closest(".assistant-side")!.querySelector<HTMLElement>(`[data-info-tab="${data.placeList}"]`)!.click();
    if (data.workList || button.hasAttribute("data-dialog-open")) {
      const tab = reveal("wl-dialog", data.workList ? 1 : 0, `[data-info-tab="${data.workList || "info"}"]`);
      tab.click();
    }
    if (data.workEvent && !button.matches('[data-state=denied],[data-state=gone]')) {
      const container = button.closest(".work-list") ?? section;
      container.querySelector("[data-work-event][aria-current]")?.removeAttribute("aria-current");
      button.setAttribute("aria-current", "true");
    }
    if (data.taskOpen === "t-fix") reveal("wl-task-panel", 0, "[data-task-panel-close]");
    if (button.hasAttribute("data-task-panel-close")) reveal("wl-lists", 1, '[data-task-open="t-fix"]');
    if (data.waitingGo || data.workStackOpen === "quote" || data.taskOpen === "t-quote") reveal("wl-event-card", 1, "[data-decision-answer=approve]");
    if (data.workStackOpen === "talk") reveal("wl-reply", 0, "[data-task-control=retry]");
    if (button.hasAttribute("data-work-stack-next")) reveal("wl-stack", 2, "[data-work-stack-look]");
    if (button.hasAttribute("data-work-stack-look")) reveal("wl-event-card", 2, ".work-card-actions button");
    if (section.dataset.wlSpecimen === "wl-hand") {
      const restore = section.querySelector<HTMLButtonElement>("[data-wl-restore]")!;
      const chips = [...section.querySelectorAll<HTMLElement>(".assistant-strip-chip")];
      if (button.matches(".assistant-strip-act")) {
        button.closest<HTMLElement>(".assistant-strip-chip")!.hidden = true;
        restore.hidden = false;
        (chips.find(chip => !chip.hidden)?.querySelector("button") ?? restore).focus({ preventScroll: true });
      }
      if (button === restore) {
        for (const chip of chips) chip.hidden = false;
        restore.hidden = true;
        chips[0]!.querySelector("button")!.focus({ preventScroll: true });
      }
    }
  });
}

/** The 事项线 frame's program (board/work-line-page.ts): its specimens answer a press in place, and the line and the task panel are laid out by the product's own code. */
const board = document.querySelector<HTMLElement>("[data-wl-board]");
if (board) {
  installWorkLineGallery(board);
  installWorkLineLayout(board);
}
