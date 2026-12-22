import { t as uiText, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page } from "./page.js";
import { el, showFailure } from "../dom.js";
import type { Overlap } from "./shapes.js";
import { holdPlace } from "./helpers.js";
import { codeLanguage, codeTokens, diffRowTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

const SECTION_SHORT_LABELS: readonly (readonly [attr: string, label: () => string])[] = [
  ["data-coding-cooperation", () => uiText.text("coding.short.cooperation")],
  ["data-coding-checkpoints", () => uiText.text("coding.short.checkpoints")],
  ["data-coding-recovery", () => uiText.text("coding.short.recovery")],
  ["data-coding-outcomes", () => uiText.text("coding.short.outcomes")],
  ["data-coding-change-reader", () => uiText.text("coding.short.change")],
  ["data-coding-commands", () => uiText.text("coding.short.commands")],
  ["data-coding-background", () => uiText.text("coding.short.background")],
];

const shortLabel = (section: HTMLElement, fallback: string): string => {
  for (const [attr, label] of SECTION_SHORT_LABELS) {
    if (section.hasAttribute(attr)) return label();
  }
  return fallback;
};

const sectionLabel = (section: HTMLElement): string => {
  const own = section.getAttribute("aria-label");
  if (own) return own;
  const by = section.getAttribute("aria-labelledby"), named = by ? document.getElementById(by) : null;
  return (named || section.querySelector(":scope > h3, :scope > header h3, :scope > details > summary"))?.textContent?.trim() || "";
};

/** The sections of the results panel the person can jump to: those on show, when the panel is open and the companion is not. */
function sectionsOnShow(page: Page, nav: HTMLElement, tools: HTMLElement): HTMLElement[] {
  const { codingResults, companionOpen } = page.root.dataset;
  if (codingResults !== "true" || companionOpen === "true") return [];
  return [...tools.children].filter((node): node is HTMLElement => node instanceof HTMLElement && node !== nav && !node.classList.contains("coding-tool-tabs") && !node.hidden && Boolean(sectionLabel(node)) && getComputedStyle(node).display !== "none");
}

/**
 * The results panel's index: one segment per section on show, to jump to it (the design system's segmented control,
 * screen-polish §6.5). It is rebuilt only when the set of sections changes; the segment last jumped to stays pressed.
 * It answers the change itself, before the page is painted: drawn later, it would push down what the person is about to press (a
 * review card below it). Its own writes change no section, so the observer's next pass ends at the signature.
 */
function resultsIndex(page: Page) {
  const { q } = page, { s } = page;
  const nav = q("[data-coding-results-index]"), tools = q("[data-coding-tools]");
  const sections = sectionsOnShow(page, nav, tools), signature = sections.map(sectionLabel).join("|");
  if (signature === s.indexSignature) return;
  s.indexSignature = signature;
  s.indexed = sections;
  nav.replaceChildren();
  sections.forEach((section, at) => {
    const chip = document.createElement("button"), text = sectionLabel(section);
    chip.type = "button";
    chip.className = at === 0 ? "mw-toggle is-current" : "mw-toggle";
    chip.setAttribute("aria-pressed", String(at === 0));
    chip.textContent = shortLabel(section, text);
    chip.title = uiText.text("coding.results.jump", { section: text });
    chip.dataset.codingResultsJump = String(at);
    nav.append(chip);
  });
  nav.hidden = sections.length < 2;
}

function resultVisibility(page: Page) {
  page.q("[data-coding-results-open]").setAttribute("aria-expanded", String(page.root.dataset.codingResults === "true"));
  resultsIndex(page);
}

/** Wires the results panel's index and its open mark. */
export function mountResultsIndex(page: Page) {
  const { lifetime, q, root } = page, { s } = page;
  lifetime.listen(q("[data-coding-results-index]"), "click", event => {
    const chip = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-coding-results-jump]") : null, tools = q("[data-coding-tools]");
    const section = chip && s.indexed[Number(chip.dataset.codingResultsJump)];
    if (!section) return;
    for (const other of q("[data-coding-results-index]").querySelectorAll("[data-coding-results-jump]")) {
      other.classList.toggle("is-current", other === chip);
      other.setAttribute("aria-pressed", String(other === chip));
    }
    tools.scrollTo({ top: section.getBoundingClientRect().top - tools.getBoundingClientRect().top + tools.scrollTop - 8, behavior: "smooth" });
    section.tabIndex = -1;
    section.focus({ preventScroll: true });
  });
  lifetime.observe(new MutationObserver(() => resultsIndex(page)), q("[data-coding-tools]"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  lifetime.observe(new MutationObserver(() => resultVisibility(page)), root, { attributes: true, attributeFilter: ["data-coding-results", "data-companion-open"] });
  resultVisibility(page);
}

// Merged from browser/main/overlap.ts
/** What the person chose about work that names the same files. */
export type OverlapChoice = "cancel" | "parallel" | "wait";

/** What an overlapping piece of work is doing, in words. */
function overlapLine(_page: Page, overlap: Overlap): string {
  const values = { task: (overlap.task || "").split("\n")[0]!.slice(0, 80), paths: listArg(overlap.paths) };
  return overlap.state === "running" ? uiText.text("coding.overlap.running", values) : uiText.text("coding.overlap.waiting", values);
}

/** Other work under way names the same files: wait for it, go ahead side by side, or not send. */
export function askOverlap(page: Page, overlaps: readonly Overlap[]): Promise<OverlapChoice> {
  const { lifetime, root } = page;
  return new Promise(resolve => {
    let settled = false;
    const dialog = el("dialog", "", "mw-dialog coding-overlap"), box = el("div", "", "mw-dialog__shell coding-overlap-body"), list = el("ul"), actions = el("div", "", "coding-overlap-actions");
    dialog.setAttribute("aria-label", uiText.text("coding.overlap.label"));
    for (const overlap of overlaps) {
      const item = el("li");
      item.append(el("strong", uiText.text("coding.quote", { title: overlap.title })), document.createTextNode(overlapLine(page, overlap)));
      list.append(item);
    }
    const settle = (value: OverlapChoice) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    const release = lifetime.own(() => settle("cancel"));
    const choose = (value: OverlapChoice) => {
      release();
      settle(value);
    };
    const button = (label: string, value: OverlapChoice, primary = false) => {
      const node = el("button", label, "mw-btn" + (primary ? " mw-btn--primary" : ""));
      node.type = "button";
      node.dataset.codingOverlap = value;
      lifetime.listen(node, "click", () => choose(value));
      actions.append(node);
    };
    button(uiText.text("coding.overlap.cancel"), "cancel");
    button(uiText.text("coding.overlap.parallel"), "parallel");
    button(uiText.text("coding.overlap.wait", { title: overlaps[0]!.title.slice(0, 20) }), "wait", true);
    lifetime.listen(dialog, "cancel", event => {
      event.preventDefault();
      choose("cancel");
    });
    box.append(el("h2", uiText.text("coding.overlap.title")), list, el("p", uiText.text("coding.overlap.hint")), actions);
    dialog.append(box);
    root.append(dialog);
    dialog.showModal();
  });
}

// Merged from browser/main/history-folds.ts
// CUI-06 and D-41 measure the laid out historical user message, independent of script or line count.
const HISTORY_HEIGHT = 300;
const EXTRA = ".coding-turn__pictures, .coding-digest, .coding-turn-receipt, [data-receipt], .mw-receipt";

const isExtra = (node: Node): boolean => node instanceof Element && node.matches(EXTRA);

function showTail(tail: HTMLElement, expanded: boolean): void {
  if (expanded) tail.removeAttribute("hidden");
  else tail.setAttribute("hidden", "until-found");
}

/** Collect prose text nodes inside `scope`, skipping pictures, digests and receipt footers. */
function textNodesOf(scope: HTMLElement): Text[] {
  const doc = scope.ownerDocument, out: Text[] = [];
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let current = walker.nextNode(); current instanceof Text; current = walker.nextNode()) {
    if (!current.length || current.parentElement?.closest(EXTRA)) continue;
    out.push(current);
  }
  return out;
}

/** Called from ResizeObserver. Do all layout range reads before any DOM writes. */
function boundary(box: HTMLElement, onInteract: () => void): (() => void) | undefined {
  if (box.hasAttribute("data-fresh") || box.hasAttribute("data-folded") || box.hasAttribute("data-user-toggled")
    || box.classList.contains("is-continuation") || box.classList.contains("is-material") || box.classList.contains("is-sending")
    || box.querySelector("[data-fold-tail]")) return;
  const scope = box.querySelector<HTMLElement>(":scope > .coding-turn-own") ?? box;
  const texts = textNodesOf(scope);
  if (!texts.length) return;
  const stops: number[] = [];
  let total = 0;
  for (const text of texts) { total += text.length; stops.push(total); }
  if (total <= 1) return;
  const locate = (at: number): { readonly node: Text; readonly offset: number } => {
    let idx = 0;
    while (idx < stops.length - 1 && stops[idx]! < at) idx++;
    const before = idx ? stops[idx - 1]! : 0;
    return { node: texts[idx]!, offset: Math.max(0, Math.min(texts[idx]!.length, at - before)) };
  };
  const doc = box.ownerDocument, range = doc.createRange(), boxTop = box.getBoundingClientRect().top;
  range.setStart(texts[0]!, 0);
  let lo = 0, hi = total;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    const point = locate(mid);
    range.setEnd(point.node, point.offset);
    if (range.getBoundingClientRect().bottom - boxTop < HISTORY_HEIGHT) lo = mid;
    else hi = mid;
  }
  let split = locate(lo);
  if (split.offset > 0 && split.node.data.charCodeAt(split.offset) >= 0xdc00 && split.node.data.charCodeAt(split.offset) <= 0xdfff) {
    lo--;
    split = locate(lo);
  }
  if (lo <= 0 || lo >= total) return;

  return () => {
    if (!box.isConnected || box.hasAttribute("data-fresh") || box.querySelector("[data-fold-tail]")) return;
    let topChild: ChildNode = split.node;
    while (topChild.parentElement && topChild.parentElement !== scope) topChild = topChild.parentElement;
    if (topChild.parentNode !== scope) return;
    const later: ChildNode[] = [];
    for (let next = topChild.nextSibling; next && !isExtra(next); next = next.nextSibling) later.push(next);
    const tails: HTMLElement[] = [];
    if (topChild instanceof Element) {
      const inner = doc.createRange();
      inner.setStart(split.node, split.offset);
      inner.setEnd(topChild, topChild.childNodes.length);
      if (!inner.collapsed) {
        const inlineTail = el("span", "", "");
        inlineTail.dataset.foldTail = "";
        inlineTail.append(inner.extractContents());
        topChild.append(inlineTail);
        tails.push(inlineTail);
      }
      if (later.length) {
        const blockTail = el("div", "", "");
        blockTail.dataset.foldTail = "";
        topChild.after(blockTail);
        blockTail.append(...later);
        tails.push(blockTail);
      }
    } else {
      const cut = doc.createRange();
      cut.setStart(split.node, split.offset);
      cut.setEndAfter(later.at(-1) ?? split.node);
      const inlineTail = el("span", "", "");
      inlineTail.dataset.foldTail = "";
      inlineTail.append(cut.extractContents());
      split.node.after(inlineTail);
      tails.push(inlineTail);
    }
    if (!tails.length) return;
    const more = el("button", "", "coding-msg-more");
    more.type = "button";
    more.dataset.codingMsgMore = box.dataset.turn ?? "";
    const fold = (closed: boolean, person = true) => {
      if (person) { box.dataset.userToggled = ""; onInteract(); }
      box.toggleAttribute("data-folded", closed);
      if (closed) { box.dataset.overflowFade = "block"; box.dataset.more = "end"; }
      else { delete box.dataset.overflowFade; delete box.dataset.more; }
      for (const tail of tails) showTail(tail, !closed);
      more.textContent = uiText.text(closed ? "coding.material.delivery.inline" : "coding.common.close");
      more.setAttribute("aria-expanded", String(!closed));
    };
    more.onclick = () => fold(!box.hasAttribute("data-folded"));
    for (const tail of tails) tail.addEventListener("beforematch", () => fold(false));
    box.after(more);
    fold(true, false);
  };
}

export interface HistoryFolds {
  observe(box: HTMLElement): void;
  unobserve(box: HTMLElement): void;
  reset(): void;
}

/** Folds tall (>300px) historical user turns with `hidden="until-found"` + `beforematch` (CUI-06 / D-41). */
export function codingHistoryFolds(onInteract: () => void): HistoryFolds {
  let watching = new WeakSet<HTMLElement>();
  const size = new ResizeObserver(entries => {
    const apply: (() => void)[] = [];
    for (const entry of entries) {
      const box = entry.target as HTMLElement;
      if (!box.isConnected) { size.unobserve(box); watching.delete(box); continue; }
      const height = entry.borderBoxSize?.[0]?.blockSize ?? box.getBoundingClientRect().height;
      if (height <= HISTORY_HEIGHT) continue;
      size.unobserve(box);
      const fold = boundary(box, onInteract);
      if (fold) { watching.delete(box); apply.push(fold); }
    }
    for (const fold of apply) fold();
  });
  return {
    observe(box: HTMLElement) {
      if (watching.has(box) || box.hasAttribute("data-folded") || box.hasAttribute("data-user-toggled") || box.querySelector("[data-fold-tail]")) return;
      watching.add(box);
      size.observe(box);
    },
    unobserve(box: HTMLElement) {
      watching.delete(box);
      size.unobserve(box);
    },
    reset() {
      size.disconnect();
      watching = new WeakSet();
    },
  };
}

// Merged from browser/main/round-heights.ts
/**
 * A round out of view is skipped by the browser (`content-visibility`, styles.ts) and stands at the height it was last laid out with
 * (`--run-h`). It is skipped only once it has one, so scrolling back meets every round at its own height, never at a guess. A new column
 * width makes the kept heights wrong: the rounds are laid out once more when the width has settled.
 */
export function mountRoundHeights(page: Page) {
  const { lifetime, s, turns } = page;
  let width = 0, settled: number | undefined;
  const measureAgain = () => holdPlace(page, () => turns.querySelectorAll(":scope > [data-measured]").forEach(block => block.removeAttribute("data-measured")));
  s.roundSizes = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      // Nothing has a size while the page is hidden.
      if (!contentRect.width) continue;
      if (target !== turns) { (target as HTMLElement).style.setProperty("--run-h", contentRect.height + "px"); target.setAttribute("data-measured", ""); continue; }
      if (width && contentRect.width !== width) { lifetime.clearTimeout(settled); settled = lifetime.timeout(measureAgain, 200); }
      width = contentRect.width;
    }
  });
  s.roundSizes.observe(turns);
  lifetime.own(() => s.roundSizes.disconnect());
}

// Merged from browser/main/code.ts
/**
 * Web addresses in a turn (a dev server the round started, a page it read) are links, built from text nodes, never from
 * model-written markup; the Workbench opens them in the side panel's browser (specs/archive/side-panel).
 */
export function linkedText(node: HTMLElement, text: string) {
  node.replaceChildren();
  let at = 0;
  const pattern = /https?:\/\/[^\s<>"'`）】」]+[^\s<>"'`）】」.,;:!?。，；：！？)]/g;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) node.append(document.createTextNode(text.slice(at, match.index)));
    const link = el("a", match[0]);
    link.href = match[0];
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    node.append(link);
    at = match.index + match[0].length;
  }
  if (at < text.length) node.append(document.createTextNode(text.slice(at)));
}

/** The rows of one side of a diff list, with the text each holds. */
function diffRows(codes: readonly HTMLElement[]) {
  return codes.map(code => {
    const sign = code.querySelector(".mw-diff-sign");
    return { code, sign, kind: code.dataset.kind || code.parentElement?.dataset.kind || "", text: [...code.childNodes].filter(node => node !== sign).map(node => node.textContent).join("") };
  });
}

/** Colours the diffs of a container, a slice a frame; a row is painted once. */
export function paintDiffs(page: Page, scope: ParentNode) {
  const { host, lifetime } = page, { paintRows } = page.refs;
  scope.querySelectorAll<HTMLElement>("[data-code-path] .mw-diff-rows").forEach(list => (list.classList.contains("mw-diff-split") ? [".mw-diff-left", ".mw-diff-right"] : [""]).forEach(side => {
    const codes = [...list.querySelectorAll<HTMLElement>(":scope > li > code" + side)].filter(code => code.dataset.kind !== "blank");
    if (!codes.some(code => !code.dataset.painted)) return;
    const language = codeLanguage(list.closest<HTMLElement>("[data-code-path]")?.dataset.codePath || ""), rows = diffRows(codes);
    // A line past 40,000 characters stays text and the rest are coloured, a slice a frame (paintRows); splitting is cheap.
    const painted = language ? diffRowTokens(rows, language, codeTokens) : null;
    const fresh = rows.flatMap((row, index) => {
      const pieces = painted?.[index];
      if (row.code.dataset.painted || !pieces) return [];
      row.code.dataset.painted = "true";
      return [{ code: row.code, sign: row.sign, text: row.text, pieces }];
    });
    paintRows(fresh, step => lifetime.frame(() => {
      if (list.isConnected) step();
    }), list, release => host.mountPluginClient(list)?.own(release) ?? (() => undefined));
  }));
}

/** Code blocks of a turn get colours and a copy button; the copy is the text as written, not from the colours. */
export function enrichCode(page: Page, node: ParentNode) {
  const { lifetime } = page, { codeSource, paintBlock } = page.refs;
  node.querySelectorAll<HTMLElement>("pre:not([data-enriched])").forEach(pre => {
    pre.dataset.enriched = "";
    const code = pre.querySelector("code");
    codeSource.set(pre, (code || pre).textContent ?? "");
    if (code) paintBlock(code);
    const button = el("button", uiText.text("coding.copy.label"), "mw-btn coding-code-copy");
    button.type = "button";
    lifetime.listen(button, "click", () => window.molisCopy?.(button, () => codeSource.get(pre) ?? "", { done: uiText.text("coding.copy.done"), failed: uiText.text("coding.copy.failed") }));
    pre.append(button);
  });
}

// Merged from browser/main/files-face.ts
const FOLDER_READ: ActionReference = { capability_id: "projects.workspace.files.read" };
const MATERIALS_OPEN: ActionReference = { capability_id: "materials.open" };

type Entry = Extract<WorkspaceFileResult, { outcome: "directory" }>["entries"][number];

/** The files face as the page drives it: shown or hidden with its face, and following the folder the session works in. */
export interface FilesFace {
  show(visible: boolean): void;
  /** The folder the open session's next round runs in; the face follows it unless the person is looking at another one. */
  follow(workspaceId: string): void;
}

/**
 * Where Coding works and the project's other folders (design A, materials-ui-contract §5). The tree is read a folder at a time
 * through the platform's folder read, as the person, with this page's declarations; opening a file is the platform's
 * 「打开资料」 (it remembers where they read and hands the folder on to whatever takes it), and the file then shows in the side
 * panel's reader, where it is quoted, fixed, or handed to Diff. Another folder is only looked at: the session keeps working where it is.
 */
export function mountFilesFace(page: Page): FilesFace {
  const { directory, lifetime, host, s } = page;
  const panel = directory.querySelector<HTMLElement>("[data-coding-files-face]")!;
  const part = <T extends HTMLElement>(name: string) => panel.querySelector<T>(`[data-coding-files-${name}]`)!;
  const folder = part<HTMLSelectElement>("folder"), tree = part("tree"), role = part("role"), note = part("note"), said = part("status");
  const back = part<HTMLButtonElement>("back"), icons = part<HTMLTemplateElement>("icons");
  let visible = false, viewing: string | null = null, ticket = 0;
  const working = () => s.workspaceId || s.state.workspace?.workspace_id || s.state.workspaces[0]?.workspace_id || "";
  const shown = () => viewing ?? working();
  const nameOf = (id: string) => {
    const row = s.state.workspaces.find(item => item.workspace_id === id);
    return String(row?.name || row?.canonical_path?.split("/").filter(Boolean).at(-1) || id);
  };
  const icon = (kind: "folder" | "file") => icons.content.querySelector(`[data-icon="${kind}"]`)?.cloneNode(true) ?? document.createElement("span");

  function paint(): void {
    const id = shown(), reference = Boolean(id) && id !== working();
    folder.replaceChildren(...s.state.workspaces.map(row => new Option(nameOf(row.workspace_id), row.workspace_id, false, row.workspace_id === id)));
    folder.disabled = s.state.workspaces.length < 2;
    role.textContent = id ? uiText.text(reference ? "coding.files.reference" : "coding.files.working") : "";
    role.hidden = !id;
    note.textContent = !id ? "" : reference ? uiText.text("coding.files.reference-note", { name: nameOf(working()) }) : uiText.text("coding.files.working-note");
    back.hidden = !reference;
  }

  function row(entry: Entry): { item: HTMLLIElement; button: HTMLButtonElement } {
    const item = document.createElement("li"), button = document.createElement("button");
    button.type = "button"; button.className = "mw-dir-row mw-dir-row--compact"; button.title = entry.path.join("/");
    const mark = document.createElement("span"); mark.className = "mw-dir-row__icon"; mark.append(icon(entry.kind === "directory" ? "folder" : "file"));
    const copy = document.createElement("span"); copy.className = "mw-dir-row__copy";
    const headline = document.createElement("span"); headline.className = "mw-dir-row__headline";
    const label = document.createElement("strong"); label.textContent = entry.name;
    headline.append(label); copy.append(headline); button.append(mark, copy); item.append(button);
    return { item, button };
  }

  /** One folder into `into`; a folder below opens in place the first time. */
  async function list(id: string, path: readonly string[], into: HTMLElement, at: number): Promise<void> {
    const read = await host.invokeAction<WorkspaceFileResult>(FOLDER_READ, { workspace_id: id, path, kind: "directory" });
    if (at !== ticket) return;
    if (read.outcome !== "directory") throw new Error(uiText.text("coding.files.unreadable"));
    const items = document.createElement("ul");
    for (const entry of read.entries) {
      const { item, button } = row(entry);
      if (entry.kind === "directory") {
        const below = document.createElement("div"); below.hidden = true; item.append(below);
        button.setAttribute("aria-expanded", "false");
        lifetime.listen(button, "click", async () => {
          const open = button.getAttribute("aria-expanded") !== "true";
          button.setAttribute("aria-expanded", String(open)); below.hidden = !open;
          if (!open || below.firstChild) return;
          button.disabled = true;
          try { await list(id, entry.path, below, at); } catch (error) { if (at === ticket) showFailure(below, error); } finally { button.disabled = false; }
        });
      } else if (entry.kind === "file") {
        lifetime.listen(button, "click", () => void openFile(id, entry, button));
      } else button.disabled = true;
      items.append(item);
    }
    into.replaceChildren(items);
    if (!read.entries.length) into.append(Object.assign(document.createElement("p"), { className: "coding-face-note", textContent: uiText.text("coding.files.empty") }));
    if (read.truncated) into.append(Object.assign(document.createElement("p"), { className: "coding-face-note", textContent: uiText.text("coding.files.truncated") }));
  }

  async function openFile(id: string, entry: Entry, button: HTMLButtonElement): Promise<void> {
    button.disabled = true; said.textContent = "";
    try {
      await host.invokeAction(MATERIALS_OPEN, { workspace_id: id, path: entry.path });
      lifetime.assertCurrent();
      document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true,
        detail: { tab: "files", target: { subject: { kind: "workspace_file", id: id + ":" + entry.path.join("/") }, title: entry.name }, focus: true } }));
      said.textContent = uiText.text("coding.files.opened", { name: entry.name });
    } catch (error) {
      if (lifetime.alive) showFailure(said, error);
    } finally { button.disabled = false; }
  }

  async function load(): Promise<void> {
    const at = ++ticket, id = shown();
    paint();
    tree.replaceChildren();
    if (!id) { said.textContent = uiText.text("coding.files.none"); return; }
    said.textContent = uiText.text("coding.files.reading");
    try { await list(id, [], tree, at); if (at === ticket) said.textContent = ""; }
    catch (error) { if (at === ticket && lifetime.alive) showFailure(said, error); }
  }

  lifetime.listen(folder, "change", () => { viewing = folder.value === working() ? null : folder.value; void load(); });
  lifetime.listen(back, "click", () => { viewing = null; void load(); folder.focus(); });
  lifetime.listen(part("refresh"), "click", () => void load());
  return {
    show(on) { visible = on; panel.hidden = !on; if (on) void load(); },
    follow() { if (visible && viewing === null) void load(); },
  };
}
