import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ActionSubject, FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  MaterialRef,
  MaterialsCaptureInput,
  MaterialsCaptureResult,
  MaterialsReadResult,
} from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { renderFilePreviewHtml } from "@molis-ai/molis-work-design-system";

export interface MaterialsKit {
  renderFilePreview: typeof renderFilePreviewHtml;
  materialsReader: typeof materialsReader;
}

interface TextWindow {
  text: string;
  start: number;
  cursor: string | null;
}
interface Passage {
  start: number;
  end: number;
  cursor: string | null;
  text: string;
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

// The selection's exact place in the file: inside one window it is counted from that window's start; on a rendered page it is
// the selected words found once in the file. Anything else is chosen from the passages instead.
function selected(body: HTMLElement, name: string, state: { windows: TextWindow[]; text: string }): Passage | "split" | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !body.contains(selection.anchorNode)) return null;
  if (!body.contains(selection.focusNode)) return "split";
  const block = (node: Node | null) =>
    (node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest("[data-" + name + "-window]");
  const first = block(selection.anchorNode);
  const last = block(selection.focusNode);
  if (first && first === last) {
    const part = state.windows[Number(first.getAttribute("data-" + name + "-window"))];
    const range = selection.getRangeAt(0);
    const count = (container: Node, offset: number) => {
      const r = document.createRange();
      r.setStart(first, 0);
      r.setEnd(container, offset);
      return r.toString().length;
    };
    const a = count(range.startContainer, range.startOffset);
    const b = count(range.endContainer, range.endOffset);
    return b > a ? { start: part.start + a, end: part.start + b, cursor: part.cursor, text: part.text.slice(a, b) } : null;
  }
  if (first || last) return "split";
  const words = selection.toString();
  if (!words.trim()) return null;
  const at = state.text.indexOf(words);
  return at >= 0 && state.text.indexOf(words, at + 1) < 0 ? { start: at, end: at + words.length, cursor: null, text: words } : null;
}

function passages(windows: TextWindow[]): Passage[] {
  const list: Passage[] = [];
  for (const part of windows) {
    const re = /[^\r\n]+(?:(?:\r\n?|\n)[^\r\n]+)*/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(part.text))) {
      if (match[0].trim()) {
        list.push({
          start: part.start + match.index,
          end: part.start + match.index + match[0].length,
          cursor: part.cursor,
          text: match[0],
        });
      }
    }
  }
  return list;
}

function lineOf(text: string, at: number): number {
  // Both halves of a CRLF belong to the line they end.
  const before = text[at] === "\n" && text[at - 1] === "\r" ? at - 1 : at;
  return text.slice(0, before).split(/\r\n?|\n/u).length;
}

// Where a quote is in the file, in the words the person reads: lines when the whole file is here, else how long it is.
function labelOfRange(state: Reading, { start, end, text }: Passage): string {
  const readText = globalThis.t.text;
  if (state.whole) {
    const a = lineOf(state.text, start);
    const b = lineOf(state.text, Math.max(start, end - 1));
    return a === b ? readText("workbench.env.line", { n: a }) : readText("workbench.materials-reader.lines-b", { a, b });
  }
  return readText("workbench.materials-reader.excerpt", { n: Array.from(text).length });
}

function subjectParts(id: string): { workspace_id: string; path: string[] } | null {
  const at = id.indexOf(":");
  return at < 1 ? null : { workspace_id: id.slice(0, at), path: id.slice(at + 1).split("/") };
}

function showLongReadError(body: HTMLElement, error: unknown, retry: () => void): void {
  const readText = globalThis.t.text;
  const errBox = document.createElement("div");
  errBox.className = "side-files-problem";
  errBox.setAttribute("role", "alert");
  const msg = document.createElement("p");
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
}

function openPassageListbox(
  name: ReaderOptions["name"],
  tools: HTMLElement,
  button: HTMLButtonElement,
  windows: TextWindow[],
  onPick: (item: Passage) => void,
): void {
  const list = passages(windows);
  if (!list.length) return;
  const box = document.createElement("ul");
  box.className = "side-materials-passages";
  box.setAttribute("role", "listbox");
  box.setAttribute("aria-label", globalThis.t.text("workbench.materials-reader.choose"));
  box.setAttribute("data-" + name + "-passages", "");
  box.tabIndex = 0;
  list.forEach((item, index) => {
    const row = document.createElement("li");
    row.setAttribute("role", "option");
    row.id = name + "-passage-" + index;
    row.textContent = item.text;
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
    if (item) onPick(item);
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
}

function createPinPopoverMenu(
  name: ReaderOptions["name"],
  button: HTMLButtonElement,
  onPick: (port?: Port) => void,
): HTMLDivElement {
  const readText = globalThis.t.text;
  const popup = document.createElement("div");
  popup.className = "mw-menu mw-menu--context side-materials-menu";
  popup.setAttribute("popover", "auto");
  popup.setAttribute("role", "menu");
  popup.setAttribute("aria-label", readText("workbench.picker.pin-snapshot"));
  popup.setAttribute("data-" + name + "-menu", "");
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
    popup.append(item);
  }
  popup.addEventListener("click", (event) => {
    const item = (event.target as Element | null)?.closest<HTMLElement>("[role=menuitem]");
    if (!item) return;
    popup.hidePopover();
    button.focus();
    onPick((item.dataset.port as Port) || undefined);
  });
  popup.addEventListener("keydown", (event) => {
    const items = [...popup.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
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
  popup.addEventListener("toggle", (event) => button.setAttribute("aria-expanded", String(event.newState === "open")));
  document.body.append(popup);
  return popup;
}

function paintHeldItem(
  name: ReaderOptions["name"],
  escape: (value: string) => string,
  tools: HTMLElement,
  held: HTMLElement,
  state: Reading | null,
): void {
  const readText = globalThis.t.text;
  const item = state?.quote || state?.pinned;
  held.hidden = !item;
  held.innerHTML = item
    ? "<span>" + escape(item.label) + "</span>" +
      renderButton({
        label: readText("workbench.materials-reader.remove-item"), variant: "ghost", size: "sm",
        icon: "x", iconOnly: true, attrs: { ["data-" + name]: "drop" },
      })
    : "";
  const pin = tools.querySelector<HTMLButtonElement>("[data-" + name + '="pin"]');
  if (pin) {
    pin.disabled = !state || !state.whole;
    pin.title = state && !state.whole ? readText("workbench.placement.long-pin") : "";
  }
}

// Each window is its own block, so a selection's place in the file is counted from where that block starts.
function paintReaderText(
  name: ReaderOptions["name"],
  escape: (value: string) => string,
  body: HTMLElement,
  renderFile: (file: FileContent) => void,
  state: Reading,
): void {
  const markdown = state.whole && /markdown/.test(state.media_type);
  if (markdown) renderFile({ ...state.file, data: state.text, revision: state.revision, truncated: false });
  else {
    // HTML parsing normalizes carriage returns and drops the newline after <pre>. Ranges must index the exact source.
    body.replaceChildren(...state.windows.map((part, index) => {
      const block = document.createElement("pre");
      block.className = "side-materials-text";
      block.setAttribute("data-" + name + "-window", String(index));
      block.textContent = part.text;
      return block;
    }));
  }
  if (state.next) {
    body.insertAdjacentHTML(
      "beforeend",
      '<p class="side-materials-more"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-' +
        name +
        '="next">' +
        escape(globalThis.t.text("workbench.materials-reader.read")) +
        "</button></p>",
    );
  }
}

async function readMaterialWindow(
  post: ReaderOptions["post"],
  cursor: string | null,
  target: Reading,
) {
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
}

async function captureMaterialPassage(
  post: ReaderOptions["post"],
  range: Partial<Passage>,
  port: Port | undefined,
  target: Reading,
  isCurrent: () => boolean,
  say: (error: unknown) => void,
): Promise<MaterialsCaptureResult | null> {
  const input: MaterialsCaptureInput = {
    workspace_id: target.workspace_id, path: target.path,
    ...(range.cursor ? { cursor: range.cursor } : { fingerprint: target.revision }),
    ...(range.end !== undefined ? { start: range.start, end: range.end } : {}),
    ...(port ? { port } : {}),
  };
  try {
    const result = await post<MaterialsCaptureResult>("/api/materials/capture", input);
    return isCurrent() ? result : null;
  } catch (error) {
    if (isCurrent()) say(error);
    return null;
  }
}

function showPinPopover(menu: HTMLDivElement, button: HTMLButtonElement): void {
  menu.showPopover();
  const box = button.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.round(box.bottom + 4) + "px";
  menu.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
}

function addMaterialItem(state: Reading, take: ReaderOptions["take"]): void {
  const item: HeldItem = state.quote || state.pinned || {
    ref: { subject: state.subject, pin: { mode: "current", read_revision: state.revision } },
    title: state.title, label: "",
  };
  // A quote's title already says where it is; a snapshot says so in its hint.
  if (take) {
    take({ ref: item.ref, title: item.title || state.title, hint: item.title && item.title !== state.title ? "" : item.label || "" });
    return;
  }
  document.dispatchEvent(new CustomEvent("molis:assistant-open", {
    detail: {
      source: { surface: "materials", title: globalThis.t.text("workbench.knowledge-entry.project-knowledge") },
      materials: [{ title: item.title || state.title, ref: item.ref }],
    },
  }));
}

/** Every reader owns its current file, selections and menus, including when a tab is cloned. */
export function materialsReader({ name, esc: escape, body, tools, held, problem, post, renderFile, take, ports }: ReaderOptions) {
  let state: Reading | null = null;
  let menu: HTMLDivElement | null = null;
  const readText = globalThis.t.text;
  // Each place names its own controls (the side panel's, the main area's), so two readers on one page never answer each other.
  const sel = (value?: string) => (value == null ? "[data-" + name + "]" : "[data-" + name + '="' + value + '"]');
  // What went wrong with the last thing asked, on its own line: the toolbar keeps its buttons.
  const say = (error: unknown) => {
    problem.hidden = !error;
    problem.replaceChildren();
    if (error) molisWorkRequest.show(problem, error);
  };
  const paintHeld = () => {
    paintHeldItem(name, escape, tools, held, state);
    const add = tools.querySelector<HTMLButtonElement>(sel("add"));
    if (add) add.textContent = state?.pinned || state?.quote
      ? readText(take ? "workbench.picker.add-choice" : "workbench.materials-reader.add-task")
      : readText(take ? "workbench.materials-reader.choose-file" : "workbench.materials-reader.add-file");
  };
  // Keep focus on the trigger. A pending quote or snapshot must never turn into adding the entire file.
  let saving = false;
  const setSaving = (busy: boolean) => {
    saving = busy;
    for (const action of ["quote", "pin", "add", "drop"]) {
      const button = tools.querySelector<HTMLButtonElement>(sel(action));
      if (busy) button?.setAttribute("aria-disabled", "true");
      else button?.removeAttribute("aria-disabled");
    }
  };
  const close = () => {
    state = null;
    setSaving(false);
    say(null);
    tools.hidden = true;
    held.hidden = true;
    held.innerHTML = "";
    tools.querySelector("[data-" + name + "-passages]")?.remove();
  };
  const open = async ({ item, file, isCurrent, onPreview }: {
    item?: { subject?: ActionSubject; title?: string } | null;
    file: FileContent;
    isCurrent(): boolean;
    // A handled preview may be showing an error. Its in-place retry uses the same selection.
    onPreview?(shown: boolean): void;
  }) => {
    close();
    const subject = item?.subject || file?.subject;
    const where = subject?.kind === "workspace_file" ? subjectParts(subject.id) : null;
    if (!where || file.encoding !== "utf8" || file.revision === "unreadable") { close(); return false; }
    const target: Reading = (state = {
      subject, ...where, title: file.title || item?.title || "", media_type: file.media_type, file, whole: true,
      text: file.data, revision: file.revision, windows: [{ text: file.data, start: 0, cursor: null }], next: null, quote: null, pinned: null,
    });
    // What the panel showed in place of a long file is a sentence; the file itself is read on in windows.
    if (/^size:/.test(file.revision)) {
      try {
        const first = await readMaterialWindow(post, null, target);
        if (!isCurrent() || state !== target) return true;
        Object.assign(target, { whole: !first.cursor, text: first.text, revision: first.revision, windows: [{ text: first.text, start: first.start, cursor: first.cursor }], next: first.next });
      } catch (error) {
        if (!isCurrent() || state !== target) return true;
        close();
        if (isAbort(error)) return true;
        onPreview?.(false);
        showLongReadError(body, error, () => {
          if (!isCurrent()) return;
          const note = document.createElement("p");
          note.className = "side-files-note";
          note.setAttribute("role", "status");
          note.textContent = readText("workbench.assistant-tabs.loading");
          body.replaceChildren(note);
          void open({ item, file, isCurrent, onPreview });
        });
        return true;
      }
    }
    tools.hidden = false;
    paintReaderText(name, escape, body, renderFile, target);
    paintHeld();
    onPreview?.(true);
    return true;
  };
  const quote = async (range: Passage) => {
    const target = state;
    if (!target) return;
    const label = labelOfRange(target, range);
    if (saving) return;
    setSaving(true);
    const fixed = await captureMaterialPassage(post, range, undefined, target, () => state === target, say);
    if (state === target) setSaving(false);
    if (fixed && state === target) {
      target.quote = { ref: fixed.ref, label: readText("workbench.materials-reader.selection") + " · " + label, title: target.title + " · " + label };
      paintHeld();
    }
  };
  // A whole file fixed as it is now; handed to Diff as the version before or after when the person says so (one commit with the port).
  const pin = async (port?: Port) => {
    const target = state;
    if (!target) return;
    if (saving || !target.whole) return;
    setSaving(true);
    const fixed = await captureMaterialPassage(post, { start: 0 }, port, target, () => state === target, say);
    if (state === target) setSaving(false);
    if (fixed && state === target) {
      target.pinned = {
        ref: fixed.ref,
        label: port
          ? readText("workbench.picker.pin-snapshot") + " · " + readText(port === "before" ? "workbench.materials-reader.before" : "workbench.materials-reader.after")
          : readText("workbench.picker.pin-snapshot"),
        title: target.title,
      };
      target.quote = null;
      paintHeld();
    }
  };
  const act = async (action: string | null, button: HTMLButtonElement) => {
    if (!state || saving || button.getAttribute("aria-disabled") === "true") return;
    const choices = tools.querySelector("[data-" + name + "-passages]");
    if (choices && action !== "quote") return;
    say(null);
    if (action === "next") {
      const target = state;
      if (!target.next) return;
      button.disabled = true;
      try {
        const part = await readMaterialWindow(post, target.next, target);
        if (state !== target) return;
        target.windows.push({ text: part.text, start: part.start, cursor: part.cursor });
        target.next = part.next;
        paintReaderText(name, escape, body, renderFile, target);
      } catch (error) {
        if (state === target) { button.disabled = false; say(error); }
      }
      return;
    }
    if (action === "drop") { state.quote = state.pinned = null; paintHeld(); return; }
    if (action === "quote") {
      const range = selected(body, name, state);
      choices?.remove();
      if (range === "split") { say(new Error(readText("workbench.materials-reader.split-selection"))); return; }
      if (range) await quote(range);
      else openPassageListbox(name, tools, button, state.windows, (item) => { void quote(item); });
      return;
    }
    if (action === "pin") {
      if (ports) {
        menu ??= createPinPopoverMenu(name, button, (port) => { void pin(port); });
        showPinPopover(menu, button);
      } else await pin();
      return;
    }
    if (action === "add") addMaterialItem(state, take);
  };
  // Pressing 引用选区 must not move focus off the text: where the text sits in a focused box (the picker), that clears the selection.
  tools.addEventListener("mousedown", (event) => {
    if ((event.target as Element | null)?.closest?.(sel("quote"))) event.preventDefault();
  });
  for (const container of [tools, held, body]) {
    container.addEventListener("click", (event) => {
      const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>(sel());
      if (button) void act(button.getAttribute("data-" + name), button);
    });
  }
  return {
    open,
    close: () => { menu?.hidePopover?.(); close(); },
    dispose: () => {
      if (menu) {
        try { menu.hidePopover(); } catch { /* Popover may already be closed or detached. */ }
        menu.remove();
        menu = null;
      }
      close();
    },
    say,
  };
}

function renderStageFile(
  body: HTMLElement,
  file: FileContent,
  renderFilePreview: MaterialsKit["renderFilePreview"],
): void {
  const readText = globalThis.t.text;
  const type = file.media_type || "text/plain";
  if (
    file.encoding === "base64" &&
    /^image\/(png|jpeg|gif|webp|avif)$/.test(type) &&
    typeof file.data === "string" &&
    /^[A-Za-z0-9+/=\s]+$/.test(file.data)
  ) {
    const img = document.createElement("img");
    img.alt = file.title || "";
    img.src = "data:" + type + ";base64," + file.data.replace(/\s+/g, "");
    body.replaceChildren(img);
    return;
  }
  if (file.encoding === "base64") {
    body.innerHTML = '<p class="side-files-note">' + esc(readText("workbench.materials-stage.no-preview", { type })) + "</p>";
    return;
  }
  body.innerHTML = renderFilePreview({ ...file, truncated: false }, { escape: esc, text: readText });
}

export function mountMaterialsStage(host: { route(path: string): string; kit: MaterialsKit }) {
  const readText = globalThis.t.text;
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>(host.route(path), { body, fallback: readText("workbench.settings-page.that-did-not-finish") });
  const { renderFilePreview, materialsReader: createReader } = host.kit;
  const mountMaterials = (root: HTMLElement | null) => {
    if (!root) return null;
    const $ = (selector: string) => root.querySelector<HTMLElement>(selector);
    const body = $("[data-materials-stage-body]"), title = $("[data-materials-stage-title]"), meta = $("[data-materials-stage-meta]");
    if (!body || !title || !meta) return null;
    const render = (file: FileContent) => renderStageFile(body, file, renderFilePreview);
    const reader = createReader({
      name: "stage-materials", ports: true, esc, body,
      tools: $("[data-stage-materials-tools]")!, held: $("[data-stage-materials-held]")!, problem: $("[data-stage-materials-problem]")!,
      post, renderFile: render,
    });
    let current = "", sequence = 0, disposed = false;
    const show = async (id: string) => {
      const at = id.indexOf(":"), request = ++sequence;
      current = id;
      delete root.dataset.assistantContext;
      if (at < 1) {
        reader.close();
        delete root.dataset.assistantContext;
        body.innerHTML = '<p class="side-files-problem">' + esc(readText("workbench.materials-stage.outside")) + "</p>";
        return;
      }
      const path = id.slice(at + 1).split("/"), subject = { kind: "workspace_file", id };
      title.textContent = path.at(-1) || readText("workbench.settings-agent-diagnostics.file");
      meta.textContent = path.slice(0, -1).join(" / ");
      reader.close();
      body.innerHTML = '<p class="side-files-note">' + esc(readText("workbench.assistant-tabs.loading")) + "</p>";
      body.scrollTop = 0;
      const isCurrent = () => !disposed && sequence === request && root.isConnected;
      const unreadable = () => {
        delete root.dataset.assistantContext;
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      };
      try {
        const file = await molisWorkRequest<FileContent>(host.route("/api/materials/content?id=" + encodeURIComponent(id)), {
          fallback: readText("workbench.side-panel-files.file-could-not-be-read"),
        });
        if (!isCurrent()) return;
        const onPreview = (shown: boolean) => {
          if (!isCurrent()) return;
          if (!shown) return unreadable();
          root.dataset.assistantContext = JSON.stringify({
            plugin_id: "system.materials",
            object: { kind: subject.kind, id, title: file.title || title.textContent },
          });
        };
        if (await reader.open({ item: { subject, title: file.title }, file, isCurrent, onPreview })) return;
        if (!isCurrent()) return;
        render(file);
        onPreview(true);
      } catch (error) {
        if (!isCurrent()) return;
        current = "";
        body.innerHTML = '<p class="side-files-problem"></p>';
        molisWorkRequest.show(body.querySelector("p")!, error, globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"));
        unreadable();
      }
    };
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<{ itemId?: string }>).detail || {};
      if (detail.itemId && detail.itemId !== current) void show(detail.itemId);
    };
    root.addEventListener("molis-work:select-item", onSelect);
    return {
      dispose() {
        disposed = true;
        current = "";
        root.removeEventListener("molis-work:select-item", onSelect);
        reader.dispose();
      },
    };
  };
  mountMaterials(document.querySelector('[data-work-surface="materials"]:not([data-pane-clone])'));
  return { mountClone: mountMaterials };
}
