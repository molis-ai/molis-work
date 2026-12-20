import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ActionSubject, FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  MaterialRef,
  MaterialsCaptureInput,
  MaterialsCaptureResult,
  MaterialsReadResult,
} from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { renderFilePreviewHtml } from "@molis-ai/molis-work-design-system";
import { selected, passages, type TextWindow, type Passage } from "./selection.js";

export interface MaterialsKit {
  renderFilePreview: typeof renderFilePreviewHtml;
  materialsReader: typeof materialsReader;
}

type Port = "before" | "after";
interface HeldItem {
  ref: MaterialRef;
  title: string;
  label: string;
}
interface Reading {
  subject: ActionSubject;
  workspace_id: string;
  path: string[];
  title: string;
  media_type: string;
  file: FileContent;
  whole: boolean;
  text: string;
  revision: string;
  windows: TextWindow[];
  next: string | null;
  quote: HeldItem | null;
  pinned: HeldItem | null;
}
interface ReaderOptions {
  name: "stage-materials" | "side-materials" | "picker-materials";
  esc(value: string): string;
  body: HTMLElement;
  tools: HTMLElement;
  held: HTMLElement;
  problem: HTMLElement;
  post<T>(path: string, body: unknown): Promise<T>;
  renderFile(file: FileContent): void;
  take?(item: { ref: MaterialRef; title: string; hint: string }): void;
  ports?: boolean;
}

/** Every reader owns its current file, selections and menus, including when a tab is cloned. */
export function materialsReader({ name, esc, body, tools, held, problem, post, renderFile, take, ports }: ReaderOptions) {
  let state: Reading | null = null;
  const readText = globalThis.t.text;
  // Each place names its own controls (the side panel's, the main area's), so two readers on one page never answer each other.
  const sel = (value?: string) => (value == null ? "[data-" + name + "]" : "[data-" + name + '="' + value + '"]');
  // What went wrong with the last thing asked, on its own line: the toolbar keeps its buttons.
  const say = (error: unknown) => {
    problem.hidden = !error;
    problem.replaceChildren();
    if (error) molisWorkRequest.show(problem, error);
  };
  const lineOf = (text: string, at: number) => text.slice(0, at).split("\n").length;
  // Where a quote is in the file, in the words the person reads: lines when the whole file is here, else how long it is.
  const labelOf = (state: Reading, start: number, end: number) => {
    if (state.whole) {
      const a = lineOf(state.text, start),
        b = lineOf(state.text, Math.max(start, end - 1));
      return a === b ? readText("workbench.env.line", { n: a }) : readText("workbench.materials-reader.lines-b", { a, b });
    }
    return readText("workbench.materials-reader.excerpt", { n: end - start });
  };
  const paintHeld = () => {
    const item = state?.quote || state?.pinned;
    held.hidden = !item;
    held.innerHTML = item
      ? "<span>" + esc(item.label) + "</span>" +
        renderButton({
          label: readText("workbench.materials-reader.remove-item"), variant: "ghost", size: "sm",
          icon: "x", iconOnly: true, attrs: { ["data-" + name]: "drop" },
        })
      : "";
    const pin = tools.querySelector<HTMLButtonElement>(sel("pin"));
    if (pin) {
      pin.disabled = !state || !state.whole;
      pin.title = state && !state.whole ? readText("workbench.placement.long-pin") : "";
    }
  };
  // Each window is its own block, so a selection's place in the file is counted from where that block starts.
  const paintText = (state: Reading) => {
    const markdown = state.whole && /markdown/.test(state.media_type);
    if (markdown) renderFile({ ...state.file, truncated: false });
    else
      body.innerHTML = state.windows
        .map((part, index) => '<pre class="side-materials-text" data-' + name + '-window="' + index + '">' + esc(part.text) + "</pre>")
        .join("");
    if (state.next)
      body.insertAdjacentHTML(
        "beforeend",
        '<p class="side-materials-more"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-' +
          name +
          '="next">' +
          esc(readText("workbench.materials-reader.read")) +
          "</button></p>",
      );
  };
  const subjectParts = (id: string) => {
    const at = id.indexOf(":");
    return at < 1 ? null : { workspace_id: id.slice(0, at), path: id.slice(at + 1).split("/") };
  };
  // A long file: its first window, read through the materials service as the person, without fixing or remembering anything.
  const readWindow = async (cursor: string | null, target: Reading) => {
    const result = await post<MaterialsReadResult>("/api/materials/read", {
      ref: { subject: target.subject, pin: { mode: "current", read_revision: target.revision || "size:0" } },
      mode: "text",
      ...(cursor ? { cursor } : {}),
    });
    const part = result.window;
    return {
      text: result.text || "",
      start: part?.start || 0,
      cursor: part?.cursor || null,
      next: part?.next_cursor || null,
      revision: result.read_revision,
    };
  };
  const open = async ({
    item,
    file,
    isCurrent,
  }: {
    item?: { subject?: ActionSubject; title?: string } | null;
    file: FileContent;
    isCurrent(): boolean;
  }) => {
    const subject = item?.subject || file?.subject;
    const where = subject?.kind === "workspace_file" ? subjectParts(subject.id) : null;
    if (!where || file.encoding !== "utf8" || file.revision === "unreadable") {
      close();
      return false;
    }
    const target: Reading = (state = {
      subject,
      ...where,
      title: file.title || item?.title || "",
      media_type: file.media_type,
      file,
      whole: true,
      text: file.data,
      revision: file.revision,
      windows: [{ text: file.data, start: 0, cursor: null }],
      next: null,
      quote: null,
      pinned: null,
    });
    // What the panel showed in place of a long file is a sentence; the file itself is read on in windows.
    if (/^size:/.test(file.revision)) {
      try {
        const first = await readWindow(null, target);
        if (!isCurrent() || state !== target) return true;
        Object.assign(target, {
          whole: !first.cursor,
          text: first.text,
          revision: first.revision,
          windows: [{ text: first.text, start: first.start, cursor: first.cursor }],
          next: first.next,
        });
      } catch (error) {
        if (!isCurrent() || state !== target) return true;
        if (isAbort(error)) {
          close();
          return true;
        }
        close();
        const errBox = document.createElement("div");
        errBox.className = "side-files-problem";
        errBox.setAttribute("role", "alert");
        const msg = document.createElement("p");
        const retry = () => {
          if (!isCurrent()) return;
          const note = document.createElement("p");
          note.className = "side-files-note";
          note.setAttribute("role", "status");
          note.textContent = readText("workbench.assistant-tabs.loading");
          body.replaceChildren(note);
          void open({ item, file, isCurrent });
        };
        molisWorkRequest.show(msg, error, readText("workbench.side-panel-files.file-could-not-be-read"), { retry });
        errBox.append(msg);
        if (!stepOf(error)) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "mw-btn mw-btn--secondary mw-btn--sm";
          btn.textContent = readText("common.control.retry");
          btn.addEventListener("click", retry);
          errBox.append(btn);
        }
        body.replaceChildren(errBox);
        return true;
      }
    }
    tools.hidden = false;
    paintText(target);
    paintHeld();
    return true;
  };
  const unlist = () => tools.querySelector("[data-" + name + "-passages]")?.remove();
  const close = () => {
    state = null;
    say(null);
    tools.hidden = true;
    held.hidden = true;
    held.innerHTML = "";
    unlist();
  };
  const next = async (button: HTMLButtonElement) => {
    const target = state;
    if (!target?.next) return;
    button.disabled = true;
    try {
      const part = await readWindow(target.next, target);
      if (state !== target) return;
      target.windows.push({ text: part.text, start: part.start, cursor: part.cursor });
      target.next = part.next;
      paintText(target);
    } catch (error) {
      if (state === target) {
        button.disabled = false;
        say(error);
      }
    }
  };
  const fix = async (range: Partial<Passage>, button: HTMLButtonElement, port: Port | undefined, target: Reading) => {
    const input: MaterialsCaptureInput = {
      workspace_id: target.workspace_id,
      path: target.path,
      ...(range.cursor ? { cursor: range.cursor } : { fingerprint: target.revision }),
      ...(range.end !== undefined ? { start: range.start, end: range.end } : {}),
      ...(port ? { port } : {}),
    };
    // Native disabled would blur the trigger just focused by the passage list. Block activation in act instead.
    button.setAttribute("aria-disabled", "true");
    try {
      const result = await post<MaterialsCaptureResult>("/api/materials/capture", input);
      return state === target ? result : null;
    } catch (error) {
      if (state === target) say(error);
      return null;
    } finally {
      button.removeAttribute("aria-disabled");
    }
  };
  const quote = async (range: Passage, button: HTMLButtonElement) => {
    const target = state;
    if (!target) return;
    const label = labelOf(target, range.start, range.end),
      fixed = await fix(range, button, undefined, target);
    if (fixed && state === target) {
      target.quote = {
        ref: fixed.ref,
        label: readText("workbench.materials-reader.selection") + " · " + label,
        title: target.title + " · " + label,
      };
      paintHeld();
    }
  };
  const choosePassage = (button: HTMLButtonElement, windows: TextWindow[]) => {
    unlist();
    const list = passages(windows);
    if (!list.length) return;
    const box = document.createElement("ul");
    box.className = "side-materials-passages";
    box.setAttribute("role", "listbox");
    box.setAttribute("aria-label", readText("workbench.materials-reader.choose"));
    box.setAttribute("data-" + name + "-passages", "");
    box.tabIndex = 0;
    list.forEach((item, index) => {
      const row = document.createElement("li");
      row.setAttribute("role", "option");
      row.id = name + "-passage-" + index;
      row.textContent = item.text.slice(0, 120);
      row.dataset.index = String(index);
      box.append(row);
    });
    let at = 0;
    const mark = () => {
      box.querySelectorAll("[role=option]").forEach((row, index) => row.setAttribute("aria-selected", String(index === at)));
      box.setAttribute("aria-activedescendant", name + "-passage-" + at);
      box.children[at]?.scrollIntoView({ block: "nearest" });
    };
    const done = (item: Passage | null) => {
      box.remove();
      button.focus();
      if (item) void quote(item, button);
    };
    box.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        at = Math.max(0, Math.min(list.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
        mark();
      } else if (event.key === "Enter") {
        event.preventDefault();
        done(list[at]);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        done(null);
      }
    });
    box.addEventListener("click", (event) => {
      const row = (event.target as Element).closest<HTMLElement>("[role=option]");
      if (row) done(list[Number(row.dataset.index)]);
    });
    tools.append(box);
    mark();
    box.focus();
  };
  const add = () => {
    if (!state) return;
    const item: HeldItem = state.quote ||
      state.pinned || {
        ref: { subject: state.subject, pin: { mode: "current", read_revision: state.revision } },
        title: state.title,
        label: "",
      };
    // A quote's title already says where it is; a snapshot says so in its hint.
    if (take) {
      take({ ref: item.ref, title: item.title || state.title, hint: item.title && item.title !== state.title ? "" : item.label || "" });
      return;
    }
    document.dispatchEvent(
      new CustomEvent("molis:assistant-open", {
        detail: {
          source: { surface: "materials", title: readText("workbench.knowledge-entry.project-knowledge") },
          materials: [{ title: item.title || state.title, ref: item.ref }],
        },
      }),
    );
  };
  // A whole file fixed as it is now; handed to Diff as the version before or after when the person says so (one commit with the port).
  const pin = async (button: HTMLButtonElement, port?: Port) => {
    const target = state;
    if (!target) return;
    const fixed = await fix({ start: 0 }, button, port, target);
    if (fixed && state === target) {
      target.pinned = {
        ref: fixed.ref,
        label: port
          ? readText("workbench.picker.pin-snapshot") +
            " · " +
            readText(port === "before" ? "workbench.materials-reader.before" : "workbench.materials-reader.after")
          : readText("workbench.picker.pin-snapshot"),
        title: target.title,
      };
      target.quote = null;
      paintHeld();
    }
  };
  let menu: HTMLDivElement | null = null;
  const pinMenu = (button: HTMLButtonElement) => {
    if (!menu) {
      const popup = (menu = document.createElement("div"));
      menu.className = "mw-menu mw-menu--context side-materials-menu";
      menu.setAttribute("popover", "auto");
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", readText("workbench.picker.pin-snapshot"));
      menu.setAttribute("data-" + name + "-menu", "");
      for (const [port, label] of [
        ["", readText("workbench.materials-reader.pin-one")],
        ["before", readText("workbench.materials-reader.as-before")],
        ["after", readText("workbench.materials-reader.as-after")],
      ]) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "mw-menu__item";
        item.setAttribute("role", "menuitem");
        item.dataset.port = port;
        item.textContent = label;
        menu.append(item);
      }
      menu.addEventListener("click", (event) => {
        const item = (event.target as Element | null)?.closest<HTMLElement>("[role=menuitem]");
        if (!item) return;
        popup.hidePopover();
        button.focus();
        void pin(button, (item.dataset.port as Port) || undefined);
      });
      menu.addEventListener("keydown", (event) => {
        const items = [...popup.querySelectorAll<HTMLButtonElement>("[role=menuitem]")],
          at = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          popup.hidePopover();
          button.focus();
        }
      });
      menu.addEventListener("toggle", (event) => button.setAttribute("aria-expanded", String(event.newState === "open")));
      document.body.append(menu);
    }
    menu.showPopover();
    const box = button.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.round(box.bottom + 4) + "px";
    menu.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  };
  const act = async (action: string | null, button: HTMLButtonElement) => {
    if (!state || button.getAttribute("aria-disabled") === "true") return;
    say(null);
    if (action === "next") {
      await next(button);
      return;
    }
    if (action === "drop") {
      state.quote = null;
      state.pinned = null;
      paintHeld();
      return;
    }
    if (action === "quote") {
      const range = selected(body, name, state);
      if (range === "split") {
        say(new Error(readText("workbench.materials-reader.split-selection")));
        return;
      }
      if (range) await quote(range, button);
      else choosePassage(button, state.windows);
      return;
    }
    if (action === "pin") {
      if (ports) pinMenu(button);
      else await pin(button);
      return;
    }
    if (action === "add") add();
  };
  // Pressing 引用选区 must not move focus off the text: where the text sits in a focused box (the picker), that clears the selection.
  tools.addEventListener("mousedown", (event) => {
    if ((event.target as Element | null)?.closest?.(sel("quote"))) event.preventDefault();
  });
  for (const container of [tools, held, body])
    container.addEventListener("click", (event) => {
      const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>(sel());
      if (button) void act(button.getAttribute("data-" + name), button);
    });
  const dispose = () => {
    if (menu) {
      try {
        menu.hidePopover();
      } catch {
        /* Popover may already be closed or detached. */
      }
      menu.remove();
      menu = null;
    }
    close();
  };
  return {
    open,
    close: () => {
      menu?.hidePopover?.();
      close();
    },
    dispose,
    say,
  };
}
