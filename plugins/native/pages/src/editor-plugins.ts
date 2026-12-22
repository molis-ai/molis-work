import { Fragment, Slice } from "prosemirror-model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { EditorState, PluginView, Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { EditorView } from "prosemirror-view";
import { dropSelectedBlock, hoverKey, hoveredGroup } from "./editor-block-menu.js";
import { blockPos, commitGap, deleteSpan, replaceSpanWithNodes } from "./commands.js";
import { atHeldPlace, overlayRoot, readPagesImage, t } from "./editor-ui.js";
import type { Translate } from "./editor-ui.js";
import { carriedPictures, picturesFor, pictureArrived } from "./editor-pictures.js";
import { dataPicture, isPictureRef, pictureAddress } from "./picture-refs.js";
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
    // A picture copied from a document carries its reference and, for another space, itself (`keepPastedPictures`).
    src: pictureAddress(el) ?? undefined,
    ...(ink ? { ink } : {}),
    ...(wash ? { wash } : {}),
    ...(el.hasAttribute("data-pages-bookmark") ? { bookmark: true } : {}),
    ...(el.getAttribute("alt") ? { alt: el.getAttribute("alt") ?? "" } : {}),
    ...(el.hasAttribute("data-pages-task") ? { task: true, checked: el.getAttribute("data-checked") === "true" } : {}),
    ...(el.hasAttribute("data-pages-tasks") ? { tasks: true } : {}),
    children,
  };
}

export function handlePaste(current: EditorView, event: ClipboardEvent, slice?: Slice): boolean {
  const file = clipboardImage(event.clipboardData);
  if (file) {
    event.preventDefault();
    readPagesImage(current, file);
    return true;
  }
  const text = event.clipboardData?.getData("text/plain") ?? "";
  const plainPaste = "shiftKey" in event && Boolean((event as { shiftKey?: boolean }).shiftKey);
  const group = hoveredGroup(current);
  if (group && text) {
    const nodes = nodesForSpanPaste(text, plainPaste);
    const replaced = nodes ? replaceSpanWithNodes(current.state, group.anchor, group.head, nodes) : null;
    if (replaced) {
      event.preventDefault();
      current.dispatch(replaced.setMeta(hoverKey, { span: null, pos: -1 }));
      return true;
    }
  }
  if (plainPaste) {
    const plain = pastePlain(current.state, text);
    if (!plain) return false;
    event.preventDefault();
    current.dispatch(plain.scrollIntoView());
    return true;
  }
  const linked = pasteUrl(current.state, text);
  if (linked) {
    event.preventDefault();
    current.dispatch(linked.scrollIntoView());
    return true;
  }
  const html = event.clipboardData?.getData("text/html") ?? "", body = html && typeof DOMParser !== "undefined" ? new DOMParser().parseFromString(html, "text/html").body : null;
  if (body) keepPastedPictures(current, body);
  const marks = /data-pages-ink|data-pages-wash|<\s*u[\s>]|<\s*mark[\s>]/i.test(html);
  if (body && (!markdownLooksStructured(text) || marks)) {
    const nodes = leavesFromDom(body);
    if (nodes.length && putPasted(current, state => pasteHtml(state, nodes))) {
      event.preventDefault();
      return true;
    }
  }
  // Anything else goes in the way the editor puts it, which is left to it unless a picture stands whole in it.
  if (!putPasted(current, state => pasteMarkdown(state, text))
    && !(slice && carriedPictures(slice.content).length && putPasted(current, state => state.tr.replaceSelection(slice)))) return false;
  event.preventDefault();
  return true;
}

/** Puts a paste in. A picture standing whole in it, from a web page or a file, is kept first, so no edit of the document carries its bytes. */
function putPasted(view: EditorView, make: (state: EditorState) => Transaction | null): boolean {
  const made = make(view.state);
  if (!made) return false;
  const pictures = picturesFor(view), before = new Set(carriedPictures(view.state.doc)), given = pictures ? carriedPictures(made.doc).filter(src => !before.has(src)) : [];
  if (!pictures || !given.length) { view.dispatch(made.scrollIntoView()); return true; }
  atHeldPlace(view, async () => {
    const refs = new Map<string, string>();
    for (const src of given) refs.set(src, await pictures.add(src));
    return refs;
  }, (state, refs) => {
    const tr = make(state);
    tr?.doc.descendants((node, pos) => { const ref = node.type.name === "image" && refs.get(node.attrs.src); if (ref) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: ref }); });
    return tr;
  });
  return true;
}

/**
 * The pictures a passage copied from a document brought along: kept here too, in case it came from another space. One that came as a reference
 * alone (copied before it was read, or too much at once) and is not here stayed behind, and the person is told.
 */
function keepPastedPictures(view: EditorView, body: HTMLElement): void {
  const pictures = picturesFor(view), alone = new Set<string>();
  if (!pictures) return;
  for (const img of body.querySelectorAll("img[data-pages-picture]")) {
    const ref = img.getAttribute("data-pages-picture"), src = img.getAttribute("src");
    if (!isPictureRef(ref)) continue;
    if (dataPicture(src)) pictures.add(src!).then(kept => { if (kept === ref) pictureArrived(ref); }, error => pictures.failed(error));
    else alone.add(ref);
  }
  if (alone.size) pictures.missing([...alone]).then(missing => { if (missing.length) pictures.leftBehind(missing.length); }, () => { /* The pictures say themselves that they are not here. */ });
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
  if (spanned && hover) {
    deleteSpan(hover.anchor, hover.head)(view.state, (tr) => {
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
              key: "gap-" + (offset + node.nodeSize),
              ignoreSelection: true,
            }));
          }
          if (index === pending) {
            widgets.push(Decoration.widget(offset + node.nodeSize, () => {
              const wrapper = document.createElement("div");
              wrapper.contentEditable = "false";
              wrapper.append(provisionalField(translate));
              return wrapper;
            }, {
              side: 1,
              key: "pages-provisional",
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
            provisionalField(translate).replaceChildren();
            requestAnimationFrame(() => provisionalField(translate).focus());
          }
          shown = after;
        },
        destroy() {
          provisionalView = null;
          provisionalField(translate).remove();
        },
      };
    },
  });
}

let provisional: HTMLElement | null = null;

let provisionalView: EditorView | null = null;

function provisionalField(translate: Translate | undefined): HTMLElement {
  if (provisional) return provisional;
  const field = document.createElement("div");
  field.className = "pages-provisional";
  field.contentEditable = "true";
  field.dataset.pagesProvisional = "1";
  field.setAttribute("role", "textbox");
  field.dataset.placeholder = t(translate, "pages.editor.type-to-insert-a-block-or-just-write");
  field.setAttribute("aria-label", t(translate, "pages.editor.type-here"));
  let composing = false;
  const viewOf = (): EditorView | null => provisionalView;
  const clear = () => {
    const view = viewOf();
    if (!view || (chromeKey.getState(view.state)?.after ?? -1) < 0) return;
    field.replaceChildren();
    view.dispatch(view.state.tr.setMeta(chromeKey, { after: -1 }));
    view.focus();
  };
  const commit = () => {
    const view = viewOf();
    const value = field.textContent ?? "";
    if (!view || !value.trim()) return;
    const after = chromeKey.getState(view.state)?.after ?? -1;
    if (after < 0) return;
    const tr = commitGap(view.state, after, value);
    if (!tr) return;
    field.replaceChildren();
    view.dispatch(tr.setMeta(chromeKey, { after: -1 }).scrollIntoView());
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
    commit();
  });
  field.addEventListener("keydown", (event) => {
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
  provisional = field;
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
    view: () => createFindView(translate),
  });
}

let findView: EditorView | null = null;

export function openFind(view: EditorView): void {
  const { from, to, empty } = view.state.selection;
  const current = findKey.getState(view.state);
  let query = current?.query ?? "";
  if (!empty && to - from <= 40) {
    const selected = view.state.doc.textBetween(from, to, "\n");
    if (selected && !selected.includes("\n")) query = selected;
  }
  const hits = findHits(view.state.doc, query);
  const index = Math.max(0, hits.findIndex((hit) => hit.from >= from));
  const tr = view.state.tr.setMeta(findKey, {
    open: true,
    query,
    replacement: current?.replacement ?? "",
    index: hits.length ? index : 0,
  });
  view.dispatch(tr);
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>(".pages-find input");
    input?.focus();
    input?.select();
  });
}

function createFindView(translate: Translate | undefined): PluginView {
  const bar = document.createElement("div");
  bar.className = "pages-find";
  bar.hidden = true;
  const input = document.createElement("input");
  input.className = "mw-input";
  input.type = "search";
  input.dataset.pagesFindQuery = "";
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
      bar.remove();
    },
  };
}
