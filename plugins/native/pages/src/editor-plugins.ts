import { Fragment, Slice } from "prosemirror-model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { PluginView, Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { EditorView } from "prosemirror-view";
import { dropSelectedBlock, hoverKey, hoveredGroup } from "./editor-block-menu.js";
import { blockPos, commitGap, cutSpan, insertSlashBelow, replaceSpanWithNodes } from "./commands.js";
import { overlayRoot, readPagesImage, t } from "./editor-ui.js";
import type { Translate } from "./editor-ui.js";
import { picturesFor } from "./editor-pictures.js";
import { isPictureRef, pictureAddress } from "./picture-refs.js";
import { toneFromCssColor } from "./schema-attrs.js";
import { nodesInSpan } from "./reorder.js";
import { markdownLooksStructured } from "./written-markdown.js";
import { nodesForSpanPaste, nodesToMarkdown, pasteHtml, pasteMarkdown, pastePlain, pasteUrl } from "./markdown.js";
import type { PasteLeaf } from "./markdown.js";
import { undo } from "prosemirror-history";
import { blockPlaceholder, findHits, replaceAllFindHits, replaceFindHit, stepFindHit } from "./convert.js";
import { pagesSchema } from "./schema.js";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";

const CLIP_IMAGE = /^image\/(png|jpeg|gif|webp)$/iu;

export function clipboardImage(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of data.items) {
    if (item.kind === "file" && CLIP_IMAGE.test(item.type)) return item.getAsFile();
  }
  return null;
}

/** An emoji, an icon or a tracking dot of a web page: part of its line, and no picture of its own. */
const isIcon = (img: HTMLElement) => ["width", "height"].some(side => { const pixels = Number.parseFloat(img.getAttribute(side) ?? ""); return pixels <= 32; });

function leafFromDom(node: globalThis.Node): PasteLeaf | string | null {
  if (node.nodeType === 3) return node.textContent || null;
  if (node.nodeType !== 1) return null;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "script" || tag === "style") return null;
  const children = leavesFromDom(el);
  const style = el.getAttribute("style") ?? "";
  const painted = (prop: string) => {
    const match = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(`;${style}`);
    return toneFromCssColor(match?.[1] ?? "");
  };
  const ink = el.getAttribute("data-pages-ink") ? toneFromCssColor(el.getAttribute("data-pages-ink")) : painted("color");
  const wash = el.getAttribute("data-pages-wash") ? toneFromCssColor(el.getAttribute("data-pages-wash")) : painted("background-color");
  return {
    tag,
    href: el.getAttribute("href") ?? undefined,
    ...(tag === "img" && !isIcon(el) ? { src: pictureAddress(el) ?? undefined } : {}),
    ...(ink ? { ink } : {}),
    ...(wash ? { wash } : {}),
    ...(el.hasAttribute("data-pages-bookmark") ? { bookmark: true } : {}),
    ...(el.getAttribute("alt") ? { alt: el.getAttribute("alt") ?? "" } : {}),
    ...(el.hasAttribute("data-pages-task") ? { task: true, checked: el.getAttribute("data-checked") === "true" } : {}),
    ...(el.hasAttribute("data-pages-tasks") ? { tasks: true } : {}),
    children,
  };
}

// Keep the same input origin as ProseMirror's default paste path.
function asPaste(tr: Transaction) {
  return tr.setMeta("paste", true).setMeta("uiEvent", "paste");
}

export function handlePaste(current: EditorView, event: ClipboardEvent, slice: Slice): boolean {
  const file = clipboardImage(event.clipboardData);
  if (file) {
    event.preventDefault();
    readPagesImage(current, file);
    return true;
  }
  const text = event.clipboardData?.getData("text/plain") ?? "";
  const plainPaste = "shiftKey" in event && Boolean((event as { shiftKey?: boolean }).shiftKey);
  const group = hoveredGroup(current);
  const html = plainPaste ? "" : event.clipboardData?.getData("text/html") ?? "";
  const body = html && typeof DOMParser !== "undefined" ? new DOMParser().parseFromString(html, "text/html").body : null;
  if (body) noteLeftBehind(current, body);
  // The editor's own slice already has the schema-checked attributes. Markdown and general HTML lose block notes.
  const own = body?.querySelector("[data-pm-slice]") && body.querySelector("[data-pages-note],[data-pages-tasks]");
  if (own && !group) return false;
  if (group && (own || text)) {
    const nodes = own ? slice.content.content : nodesForSpanPaste(text, plainPaste);
    const replaced = nodes ? replaceSpanWithNodes(current.state, group.anchor, group.head, nodes) : null;
    if (replaced) {
      event.preventDefault();
      current.dispatch(asPaste(replaced).setMeta(hoverKey, { span: null, pos: -1 }));
      return true;
    }
  }
  if (plainPaste) {
    const plain = pastePlain(current.state, text);
    if (!plain) return false;
    event.preventDefault();
    current.dispatch(asPaste(plain).scrollIntoView());
    return true;
  }
  const linked = pasteUrl(current.state, text);
  if (linked) {
    event.preventDefault();
    current.dispatch(asPaste(linked).scrollIntoView());
    return true;
  }
  const marks = /data-pages-ink|data-pages-wash|data-pages-image|<\s*u[\s>]|<\s*mark[\s>]/i.test(html);
  if (body && (!markdownLooksStructured(text) || marks)) {
    const nodes = leavesFromDom(body);
    const rich = nodes.length ? pasteHtml(current.state, nodes) : null;
    if (rich) {
      event.preventDefault();
      current.dispatch(asPaste(rich).scrollIntoView());
      return true;
    }
  }
  const pasted = pasteMarkdown(current.state, text);
  if (!pasted) return false;
  event.preventDefault();
  current.dispatch(asPaste(pasted).scrollIntoView());
  return true;
}

/** Pictures that came as a reference alone (copied before they were read, or too much at once) and are not here stayed behind: the person is told. */
function noteLeftBehind(view: EditorView, body: HTMLElement): void {
  const pictures = picturesFor(view), alone = [...new Set(Array.from(body.querySelectorAll("img[data-pages-picture]"), pictureAddress))].filter(isPictureRef);
  if (!pictures || !alone.length) return;
  pictures.missing(alone).then(missing => { if (missing.length) pictures.leftBehind(missing.length); }, () => { /* The pictures say themselves that they are not here. */ });
}

export function handleDrop(current: EditorView, event: DragEvent): boolean {
  const file = clipboardImage(event.dataTransfer);
  if (!file) return false;
  event.preventDefault();
  const point = current.posAtCoords({ left: event.clientX, top: event.clientY });
  if (point) {
    const selection = TextSelection.near(current.state.doc.resolve(point.pos));
    current.dispatch(current.state.tr.setSelection(selection));
  }
  readPagesImage(current, file);
  return true;
}

export function handleDragOver(_current: EditorView, event: DragEvent): boolean {
  const data = event.dataTransfer;
  if (!data) return false;
  for (const item of data.items) {
    if (item.kind === "file" && CLIP_IMAGE.test(item.type)) {
      event.preventDefault();
      return true;
    }
  }
  return false;
}

export function writeSpanClipboard(view: EditorView, event: ClipboardEvent, cut: boolean): boolean {
  if (!event.clipboardData) return false;
  const hover = hoverKey.getState(view.state);
  const spanned = hover && hover.anchor >= 0 && hover.head >= 0
    ? nodesInSpan(view.state.doc, hover.anchor, hover.head)
    : null;
  const single = view.state.selection instanceof NodeSelection ? view.state.selection.node : null;
  const nodes = spanned ?? (single ? [single] : null);
  if (!nodes) return false;
  const copied = view.serializeForClipboard(new Slice(Fragment.from(nodes), 0, 0));
  event.clipboardData.clearData();
  event.clipboardData.setData("text/html", copied.dom.innerHTML);
  event.clipboardData.setData("text/plain", nodesToMarkdown(nodes));
  event.preventDefault();
  if (!cut) return true;
  const { $from, from } = view.state.selection;
  const lastItem = single && $from.parent.childCount === 1 && $from.parent.attrs.note &&
    (single.type === pagesSchema.nodes.list_item || single.type === pagesSchema.nodes.task_item);
  const rows = spanned && hover ? hover : lastItem ? { anchor: from, head: from } : null;
  if (rows) {
    cutSpan(rows.anchor, rows.head)(view.state, (tr) => {
      view.dispatch(tr.setMeta(hoverKey, { span: null, pos: -1 }));
    });
    return true;
  }
  dropSelectedBlock(view.state, view.dispatch.bind(view));
  return true;
}

function leavesFromDom(parent: globalThis.Node): Array<PasteLeaf | string> {
  return Array.from(parent.childNodes, leafFromDom).filter((leaf): leaf is PasteLeaf | string => leaf !== null);
}

const chromeKey = new PluginKey<{ after: number }>("pages-chrome");

export function chromePlugin(translate: Translate | undefined, renderOnly = false) {
  let provisionalView: EditorView | null = null;
  let provisional: HTMLElement | undefined;
  const field = () => provisional ??= provisionalField(translate, () => provisionalView);
  return new Plugin({
    key: chromeKey,
    state: {
      init: () => ({ after: -1 }),
      apply(tr, value) {
        const meta = tr.getMeta(chromeKey) as { after?: number } | undefined;
        if (meta && typeof meta.after === "number") return { after: meta.after };
        if (tr.docChanged && value.after >= 0) return { after: -1 };
        return value;
      },
    },
    props: {
      decorations(state) {
        const widgets: Decoration[] = [];
        const $from = state.selection.$from;
        const first = state.doc.firstChild;
        const blank = state.doc.childCount === 1 && first?.type === pagesSchema.nodes.paragraph && first.content.size === 0;
        if (blank) {
          widgets.push(Decoration.node(0, first.nodeSize, {
            class: "is-empty",
            "data-placeholder": t(translate, "pages.editor.type-to-insert-a-block-or-just-write"),
          }));
        } else {
          const hint = blockPlaceholder($from);
          if (hint) {
            widgets.push(Decoration.node($from.before(), $from.after(), {
              class: "is-empty",
              "data-placeholder": t(translate, hint),
            }));
          }
        }
        const pending = renderOnly ? -1 : chromeKey.getState(state)?.after ?? -1;
        state.doc.forEach((node, offset, index) => {
          if (index < state.doc.childCount - 1) {
            widgets.push(Decoration.widget(offset + node.nodeSize, () => gapWidget(index, translate), {
              side: -1,
              key: "gap-" + index + "-" + (offset + node.nodeSize),
              ignoreSelection: true,
            }));
          }
          if (index === pending) {
            widgets.push(Decoration.widget(offset + node.nodeSize, () => {
              const wrapper = document.createElement("div");
              wrapper.contentEditable = "false";
              wrapper.append(field());
              return wrapper;
            }, {
              side: 1,
              key: "pages-provisional-" + index,
              ignoreSelection: true,
              stopEvent: () => true,
            }));
          }
        });
        return DecorationSet.create(state.doc, widgets);
      },
      handleDOMEvents: {
        mousedown(view, event) {
          const gap = (event.target as HTMLElement).closest("[data-pages-gap]");
          if (!gap) return false;
          event.preventDefault();
          const index = Number(gap.getAttribute("data-after") || "0");
          view.dispatch(view.state.tr.setMeta(chromeKey, { after: index }));
          return true;
        },
      },
    },
    view(editorView) {
      if (renderOnly) return {};
      provisionalView = editorView;
      let shown = -1;
      return {
        update(view) {
          provisionalView = view;
          const after = chromeKey.getState(view.state)?.after ?? -1;
          if (after >= 0 && after !== shown) {
            field().replaceChildren();
            requestAnimationFrame(() => { if (provisionalView === view && shown === after) field().focus(); });
          }
          shown = after;
        },
        destroy() {
          provisionalView = null;
          provisional?.remove();
        },
      };
    },
  });
}

function provisionalField(translate: Translate | undefined, viewOf: () => EditorView | null): HTMLElement {
  const field = document.createElement("div");
  field.className = "pages-provisional";
  field.contentEditable = "true";
  field.dataset.pagesProvisional = "1";
  field.setAttribute("role", "textbox");
  field.dataset.placeholder = t(translate, "pages.editor.type-to-insert-a-block-or-just-write");
  field.setAttribute("aria-label", t(translate, "pages.editor.type-here"));
  let composing = false;
  const clear = () => {
    const view = viewOf();
    if (!view || (chromeKey.getState(view.state)?.after ?? -1) < 0) return;
    field.replaceChildren();
    view.dispatch(view.state.tr.setMeta(chromeKey, { after: -1 }));
    view.focus();
  };
  const commit = (paste = false) => {
    const view = viewOf();
    const value = field.textContent ?? "";
    if (!view || !value.trim()) return;
    const after = chromeKey.getState(view.state)?.after ?? -1;
    if (after < 0) return;
    const tr = !paste && value === "/"
      ? insertSlashBelow(view.state, blockPos(view.state.doc, after), "after")
      : commitGap(view.state, after, value);
    if (!tr) return;
    field.replaceChildren();
    view.dispatch((paste ? asPaste(tr) : tr).setMeta(chromeKey, { after: -1 }).scrollIntoView());
    view.focus();
  };
  field.addEventListener("compositionstart", () => { composing = true; });
  field.addEventListener("compositionend", () => {
    composing = false;
    commit();
  });
  field.addEventListener("input", () => {
    if (!composing) commit();
  });
  field.addEventListener("paste", (event) => {
    const file = clipboardImage(event.clipboardData);
    if (file) {
      event.preventDefault();
      const view = viewOf(), after = view ? chromeKey.getState(view.state)?.after ?? -1 : -1;
      if (!view || after < 0) return;
      const pos = blockPos(view.state.doc, after), text = field.textContent;
      readPagesImage(view, file, { from: pos, to: pos + view.state.doc.child(after).nodeSize }, (state, src, anchor) => {
        if (field.textContent !== text) return null;
        const tr = commitGap(state, state.doc.resolve(anchor.from).index(0), src);
        if (!tr) return null;
        field.replaceChildren();
        return tr.setMeta(chromeKey, { after: -1 });
      });
      return;
    }
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text.trim()) return;
    field.textContent = text;
    commit(true);
  });
  field.addEventListener("keydown", (event) => {
    if (composing || event.isComposing) return;
    if (event.key === "Escape" || (event.key === "Enter" && !(field.textContent ?? "").trim())) {
      event.preventDefault();
      event.stopPropagation();
      clear();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
      event.preventDefault();
      const view = viewOf();
      clear();
      if (view) undo(view.state, view.dispatch);
    }
  });
  field.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (composing) return;
      const view = viewOf();
      if (!view || (chromeKey.getState(view.state)?.after ?? -1) < 0) return;
      if ((field.textContent ?? "").trim()) commit();
      else clear();
    }, 0);
  });
  return field;
}

function gapWidget(index: number, translate?: Translate): HTMLElement {
  const line = document.createElement("span");
  line.className = "pages-insert-line";
  line.dataset.pagesGap = "1";
  line.dataset.after = String(index);
  line.setAttribute("role", "button");
  line.setAttribute("aria-label", t(translate, "pages.editor.insert-here"));
  line.contentEditable = "false";
  return line;
}

interface FindBar {
  open: boolean;
  query: string;
  replacement: string;
  index: number;
}

const findKey = new PluginKey<FindBar>("pages-find");

export function findPlugin(translate: Translate | undefined) {
  return new Plugin({
    key: findKey,
    state: {
      init: () => ({ open: false, query: "", replacement: "", index: 0 }),
      apply(tr, value) {
        const meta = tr.getMeta(findKey) as FindBar | undefined;
        if (meta) return meta;
        if (!value.open || !tr.docChanged) return value;
        const hits = findHits(tr.doc, value.query);
        return { ...value, index: hits.length ? Math.min(value.index, hits.length - 1) : 0 };
      },
    },
    props: {
      decorations(state) {
        const value = findKey.getState(state);
        if (!value?.open || !value.query.trim()) return null;
        const hits = findHits(state.doc, value.query);
        const marks = hits.map((hit, index) => Decoration.inline(hit.from, hit.to, {
          class: index === value.index ? "pages-find-hit is-current" : "pages-find-hit",
        }));
        return marks.length ? DecorationSet.create(state.doc, marks) : null;
      },
    },
    view: (view) => createFindView(view, translate),
  });
}

const findInputs = new WeakMap<EditorView, HTMLInputElement>();

export function openFind(view: EditorView): void {
  const { from, to, empty } = view.state.selection;
  const current = findKey.getState(view.state);
  const selected = !empty && to - from <= 40 ? view.state.doc.textBetween(from, to, "\n", "\n") : "";
  const query = empty ? current?.query ?? "" : selected.includes("\n") ? "" : selected;
  // A selection that the search cannot match in place must never seed a replacement elsewhere.
  const index = findHits(view.state.doc, query).findIndex(hit => empty ? hit.from >= from : hit.from === from && hit.to === to);
  const tr = view.state.tr.setMeta(findKey, {
    open: true,
    query: empty || index >= 0 ? query : "",
    replacement: current?.replacement ?? "",
    index: Math.max(0, index),
  });
  view.dispatch(tr);
  requestAnimationFrame(() => {
    const input = findInputs.get(view);
    if (view.isDestroyed || !findKey.getState(view.state)?.open) return;
    input?.focus();
    input?.select();
  });
}

function createFindView(owner: EditorView, translate: Translate | undefined): PluginView {
  let findView: EditorView | null = owner;
  const bar = document.createElement("div");
  bar.className = "pages-find";
  bar.hidden = true;
  const input = document.createElement("input");
  input.className = "mw-input";
  input.type = "search";
  input.dataset.pagesFindQuery = "";
  findInputs.set(owner, input);
  input.placeholder = t(translate, "pages.editor.find-in-the-text");
  input.setAttribute("aria-label", input.placeholder);
  // Its width is the widest two-digit position ("88/88" ghost), so typing a query never pushes the replace field.
  const count = document.createElement("span");
  count.className = "pages-find-count mw-num";
  count.dataset.align = "end";
  count.dataset.numGhost = "88/88";
  const replaceInput = document.createElement("input");
  replaceInput.className = "mw-input";
  // Both boxes are search fields: what is typed in them is a passing query, not text the page keeps, so a reload never asks to keep it.
  replaceInput.type = "search";
  replaceInput.dataset.pagesFindReplace = "";
  replaceInput.placeholder = t(translate, "pages.editor.replace-with");
  replaceInput.setAttribute("aria-label", replaceInput.placeholder);
  const replaceOne = document.createElement("button");
  replaceOne.type = "button";
  replaceOne.textContent = t(translate, "pages.editor.replace");
  const replaceAll = document.createElement("button");
  replaceAll.type = "button";
  replaceAll.textContent = t(translate, "pages.editor.all");
  bar.append(input, count, replaceInput, replaceOne, replaceAll);
  overlayRoot().append(bar);
  const close = (view: EditorView) => {
  view.dispatch(view.state.tr.setMeta(findKey, {
    open: false,
    query: input.value,
    replacement: replaceInput.value,
    index: 0,
  }));
  view.focus();
  };
  const showHit = (view: EditorView, query: string, index: number) => {
    const hits = findHits(view.state.doc, query);
    const hit = hits[index];
    const tr = view.state.tr.setMeta(findKey, {
      open: true,
      query,
      replacement: findKey.getState(view.state)?.replacement ?? "",
      index,
    });
    if (hit) tr.setSelection(TextSelection.create(tr.doc, hit.from, hit.to)).scrollIntoView();
    view.dispatch(tr);
  };
  input.addEventListener("input", () => {
    const view = findView;
    if (!view) return;
    const query = input.value;
    const hits = findHits(view.state.doc, query);
    const index = hits.findIndex((hit) => hit.from >= view.state.selection.from);
    showHit(view, query, index >= 0 ? index : 0);
  });
  const findIme = createImeGuard();
  findIme.bind(input);
  input.addEventListener("keydown", (event) => {
    const view = findView;
    if (!view || findIme.isActive(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(view);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const value = findKey.getState(view.state);
    const hits = findHits(view.state.doc, value?.query ?? input.value);
    if (!hits.length || !value) return;
    const index = stepFindHit(hits, view.state.selection.from, event.shiftKey ? -1 : 1);
    showHit(view, value.query, index);
  });
  const runReplace = (view: EditorView, all: boolean) => {
    const value = findKey.getState(view.state);
    if (!value?.query.trim()) return;
    const replacement = replaceInput.value;
    if (all) {
      const next = replaceAllFindHits(view.state.doc, value.query, replacement);
      if (!next) return;
      const tr = view.state.tr.replace(0, view.state.doc.content.size, next.slice(0));
      const hits = findHits(tr.doc, value.query);
      tr.setMeta(findKey, { open: true, query: value.query, replacement, index: 0 });
      const hit = hits[0];
      if (hit) tr.setSelection(TextSelection.create(tr.doc, hit.from, hit.to)).scrollIntoView();
      view.dispatch(tr);
      return;
    }
    const plan = replaceFindHit(view.state.doc, value.query, value.index, replacement);
    if (!plan) return;
    const tr = plan.text
      ? view.state.tr.replaceWith(plan.from, plan.to, plan.text)
      : view.state.tr.delete(plan.from, plan.to);
    const caret = plan.from + (plan.text?.text?.length ?? 0);
    const hits = findHits(tr.doc, value.query);
    let index = hits.findIndex((hit) => hit.from >= caret);
    if (index < 0) index = 0;
    tr.setMeta(findKey, { open: true, query: value.query, replacement, index: hits.length ? index : 0 });
    const hit = hits[index];
    if (hit) tr.setSelection(TextSelection.create(tr.doc, hit.from, hit.to));
    else tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(Math.max(caret, 1), tr.doc.content.size))));
    view.dispatch(tr.scrollIntoView());
  };
  replaceInput.addEventListener("input", () => {
    const view = findView;
    if (!view) return;
    const value = findKey.getState(view.state);
    if (!value) return;
    view.dispatch(view.state.tr.setMeta(findKey, { ...value, replacement: replaceInput.value }));
  });
  const replaceIme = createImeGuard();
  replaceIme.bind(replaceInput);
  replaceInput.addEventListener("keydown", (event) => {
    const view = findView;
    if (!view || replaceIme.isActive(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(view);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    runReplace(view, event.metaKey || event.ctrlKey);
  });
  const keepFindFocus = (event: MouseEvent) => event.preventDefault();
  replaceOne.addEventListener("mousedown", keepFindFocus);
  replaceAll.addEventListener("mousedown", keepFindFocus);
  replaceOne.addEventListener("click", () => { if (findView) runReplace(findView, false); });
  replaceAll.addEventListener("click", () => { if (findView) runReplace(findView, true); });
  return {
    update(view) {
      findView = view;
      const value = findKey.getState(view.state);
      bar.hidden = !value?.open;
      if (!value?.open) return;
      if (document.activeElement !== input && input.value !== value.query) input.value = value.query;
      if (document.activeElement !== replaceInput && replaceInput.value !== value.replacement) {
        replaceInput.value = value.replacement;
      }
      const hits = findHits(view.state.doc, value.query);
      count.textContent = hits.length ? `${Math.min(value.index, hits.length - 1) + 1}/${hits.length}` : "0";
    },
    destroy() {
      findView = null;
      findInputs.delete(owner);
      bar.remove();
    },
  };
}
