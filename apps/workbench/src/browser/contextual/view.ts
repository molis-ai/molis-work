import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ContextualCandidate,
  ContextualJudgeResponse,
  SurfaceFocus,
  SurfaceFocusTarget,
  SurfaceScreenAnchor,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { sharedSurfaces, type KnownSurfaces } from "./api.js";

const groupTitles = {
  understand: "workbench.context-bar.group-understand",
  question: "workbench.context-bar.group-question",
  expand: "workbench.context-bar.group-expand",
  organize: "workbench.context-bar.group-organize",
  relate: "workbench.context-bar.group-relate",
  rewrite: "workbench.context-bar.group-rewrite",
  combine: "workbench.context-bar.group-combine",
  capture: "workbench.context-bar.group-capture",
  advance: "workbench.context-bar.group-advance",
  whole: "workbench.context-bar.group-whole",
};

type Text = UiTextTool["text"];
export type RankStage = "candidates" | "judged" | "failed";

export function failedBasis(text: Text) {
  return { state: "failed", text: text("workbench.context-bar.judgment-failed-rules"), title: "" };
}

function basisOf({ plan, judgment, receipt: { fallback } }: ContextualJudgeResponse, stage: RankStage, text: Text) {
  if (stage === "failed") return failedBasis(text);
  return {
    state: stage === "candidates" ? "running" : fallback === "unconfigured" ? "unavailable"
      : fallback === "failed" ? "failed" : "ready",
    text: stage === "candidates" ? text("workbench.context-bar.rules-judging")
      : fallback === "failed" ? text("workbench.context-bar.judgment-failed-rules")
      : plan.basis === "judgment" ? text("workbench.context-bar.model-basis") : text("workbench.context-bar.rule"),
    title: judgment
      ? text("workbench.context-bar.basis-timing", {
          model: judgment.model || text("workbench.context-bar.model-basis"),
          ms: globalThis.format.number(Math.round(judgment.latency_ms)),
        })
      : fallback === "unconfigured" ? text("workbench.context-bar.no-judgment-model-ordered-shape-selection-only")
      : text("workbench.context-bar.rule-order-shape-selection-not-its-meaning"),
  };
}

/** A selection and an Assistant starter can run the same action with one press. */
export function actionNote(item: ContextualCandidate, mine: string, text: Text) {
  const provider = item.source.provider_id !== mine ? item.provider_title : "";
  // Opening an intake can ask the model for a draft even when the eventual write is local.
  const cost = item.metered ? text("common.presentation.cost")
    : item.origin === "intake" && !item.always_card ? text("workbench.make.selection-cost") : "";
  if (!cost) return provider;
  return provider ? text("common.punctuation.label-value", { label: provider, value: cost }) : cost;
}

/** Plain data travels to a side view unchanged. The receiving document supplies its own anchor. */
export function viewOf(out: ContextualJudgeResponse, stage: RankStage, mine: string, text: Text) {
  const plan = out.plan, byKey = new Map(plan.candidates.map(item => [item.key, item]));
  const entry = (item: ContextualCandidate) => ({
    key: item.key, label: item.title, disabled: !item.available,
    note: item.available ? actionNote(item, mine, text) : item.reason || text("workbench.context-bar.unavailable"),
  });
  // A creation entry or an append is only ever recommended (context-program §3.3). One the row before held is in the plan for a press on that row, not to be listed.
  const listed = plan.candidates.filter(item => item.origin !== "intake" && item.origin !== "attach" || item.always_card || plan.primary.includes(item.key));
  const groupTitle = (group: { intent: keyof typeof groupTitles; title?: string }) =>
    Object.hasOwn(groupTitles, group.intent) ? text(groupTitles[group.intent]) : group.title || group.intent || "";
  return {
    context_id: plan.context_id, assistant: true, basis: basisOf(out, stage, text),
    actions: plan.primary.map(key => {
      const item = byKey.get(key)!;
      return { key, label: item.title, hint: item.hint, emphasis: plan.emphasis === key, badge: actionNote(item, mine, text) };
    }),
    more: [
      ...plan.more.map(group => ({ title: groupTitle(group), items: group.keys.map(key => entry(byKey.get(key)!)) })),
      { title: text("workbench.context-bar.all-actions-independent-suggestions"), items: listed.map(entry) },
    ],
  };
}

export type ToolbarView = ReturnType<typeof viewOf>;
export interface Hold { interacting: boolean; pinned: string[] }
export type MakeToolbar = (options: {
  translate: Text;
  inset: { top: number; bottom: number };
  width(): number;
  choose(key: string): void;
  assistant(): void;
  dismiss(): void;
  hold(state: Hold): void;
  settled(): void;
}) => {
  show(view: ToolbarView & { touch: boolean; anchor: ReturnType<typeof anchorFor> }): void;
  hide(): void;
  focus(): boolean;
  hidden(): boolean;
  busy(): boolean;
  pinned(): string[];
  pointed(): string[];
  place(): void;
};

export const coarse = () => matchMedia("(pointer: coarse)").matches || innerWidth <= 760;

export function anchorFor(read: () => SurfaceFocus | null) {
  function rect(): SurfaceScreenAnchor["rect"] | null {
    const screen = read()?.screen;
    if (screen?.rect) return screen.rect;
    const selection = getSelection();
    return selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).getBoundingClientRect() : null;
  }
  return { rect, placement: read()?.screen?.placement };
}

type ObjectContext = Partial<Pick<SurfaceFocus, "object" | "plugin_id" | "belongs_to" | "unsaved">> & {
  named_by?: string;
  draft_text?: string;
  open_id?: string;
};

export function readContext(root: Element): ObjectContext | null {
  try { return JSON.parse(root.getAttribute("data-assistant-context") || "null"); }
  catch { return null; }
}

const namedItself = (context: ObjectContext | null) => context?.object && context.named_by !== "workbench";

function forget(surface: Element, context: ObjectContext) {
  const { object, named_by, open_id, ...rest } = context;
  surface.setAttribute("data-assistant-context", JSON.stringify(rest));
}

function selectedItem(event: Event) {
  const item = (event as CustomEvent<{ itemId?: unknown }>).detail?.itemId;
  return typeof item === "string" ? item : "";
}

/** Let a plugin name its object first. Only supply a tab's name for a readable, still-open item. */
export function observeObjects(route: (path: string) => string): KnownSurfaces {
  const surfaces = sharedSurfaces();
  const known: KnownSurfaces = () => document.body.dataset.projectId
    ? surfaces(route("/api/contextual/surfaces")).catch(() => ({})) : Promise.resolve({});
  const unreadable = new WeakMap<Element, Set<string>>();
  const selections = new WeakMap<Element, number>();
  document.addEventListener("molis-work:item-unreadable", event => {
    const surface = event.target instanceof Element ? event.target.closest("[data-work-surface]") : null;
    const id = selectedItem(event);
    if (!surface || !id) return;
    const ids = unreadable.get(surface) ?? new Set<string>();
    ids.add(id);
    unreadable.set(surface, ids);
    const own = readContext(surface);
    if (own?.object?.id === id) forget(surface, own);
  });
  document.addEventListener("molis-work:select-item", event => {
    const surface = event.target;
    if (!(surface instanceof Element) || !surface.hasAttribute("data-work-surface")) return;
    const id = selectedItem(event), seq = (selections.get(surface) ?? 0) + 1;
    selections.set(surface, seq);
    // A page that named its item speaks for itself from then on, also when it says that the item was closed.
    let speaks = false;
    const heard = new MutationObserver(() => { speaks ||= Boolean(namedItself(readContext(surface))); });
    if (id) heard.observe(surface, { attributes: true, attributeFilter: ["data-assistant-context"] });
    setTimeout(async () => {
      if (selections.get(surface) !== seq) return heard.disconnect();
      if (!id) {
        const before = readContext(surface);
        if (before?.named_by === "workbench") forget(surface, before);
        return;
      }
      const settled = () => speaks || selections.get(surface) !== seq || Boolean(namedItself(readContext(surface))) || unreadable.get(surface)?.has(id) === true;
      // A plugin can name its item, and have it closed again, while the declarations are being read.
      const entry = settled() ? undefined : (await known())[surface.getAttribute("data-work-surface")!];
      heard.disconnect();
      if (!entry || !surface.isConnected || settled()) return;
      const own = readContext(surface);
      const tab = [...document.querySelectorAll<HTMLElement>(".tab-item[data-item-id]")].find(node => node.dataset.itemId === id);
      const title = tab?.getAttribute("title");
      surface.setAttribute("data-assistant-context", JSON.stringify({
        ...own, plugin_id: own?.plugin_id || entry.plugin_id,
        object: { kind: entry.kind, id, ...(title ? { title } : {}) }, named_by: "workbench",
      }));
    }, 250);
  }, true);
  return known;
}

function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// Granularity of one unbroken selection. Keep the entire passage for the material, regardless of shape.
function isWord(text: string) {
  const t = text.trim();
  return Boolean(t) && !/[\s，、；：。！？]/.test(t) && (/[㐀-鿿]/.test(t) ? t.length <= 8 : t.length <= 32);
}

function roleOf(el: Element): SurfaceFocusTarget["role"] {
  const block = el.closest("h1, h2, h3, h4, h5, h6, li, td, th, blockquote, pre, p");
  if (!block) return "paragraph";
  if (/^H[1-6]$/.test(block.tagName)) return "heading";
  if (block.tagName === "LI") return block.querySelector('input[type="checkbox"]') ? "task" : "list";
  if (block.tagName === "TD" || block.tagName === "TH") return "table";
  if (block.tagName === "BLOCKQUOTE") return "quote";
  if (block.tagName === "PRE") return "code";
  return "paragraph";
}

// A closed dialog or folded body may still contain headings in the DOM (BL-952).
// Only the first summary in each closed details is visible.
function headingPath(root: Element, node: Node) {
  const stack: { level: number; text: string }[] = [];
  root.querySelectorAll("h1, h2, h3, h4").forEach(heading => {
    if (!(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      || heading.closest('dialog:not([open]),[hidden],[inert],[aria-hidden="true"]')) return;
    for (let ancestor = heading.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName !== "DETAILS" || (ancestor as HTMLDetailsElement).open) continue;
      const summary = [...ancestor.children].find(child => child.tagName === "SUMMARY");
      if (!summary?.contains(heading)) return;
    }
    const level = Number(heading.tagName.slice(1));
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text: heading.textContent.trim() });
  });
  return stack.map(item => item.text).filter(Boolean);
}

// Editors and form fields own their selection. Only a reply in the Assistant declares its own object.
function selectable(node: Node | null) {
  const el = node?.nodeType === 1 ? node as Element : node?.parentElement;
  if (!el || el.closest('[contenteditable=""], [contenteditable="true"], input, textarea, select, [data-surface-focus="own"], .mw-ctx')
    || el.matches('[data-assistant-island] :not([data-assistant-context], [data-assistant-context] *)')) return null;
  return el;
}

function readSelection(): { root: Element; focus: SurfaceFocus } | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const anchor = selectable(selection.anchorNode);
  if (!anchor || !selectable(selection.focusNode)) return null;
  const root = anchor.closest("[data-assistant-context]");
  if (!root || !root.contains(selection.focusNode)) return null;
  const context = readContext(root), object = context?.object;
  if (!context?.plugin_id || !object || typeof object.kind !== "string" || typeof object.id !== "string") return null;
  const selection_text = selection.toString().trim();
  if (!selection_text) return null;

  // Creation entries use these lines as the passage, including indentation and empty paragraphs (decision 91).
  const parts = selection_text.split("\n");
  const role = parts.length > 1 ? "paragraph" : roleOf(anchor);
  const owner = context.belongs_to;
  return { root, focus: {
    context_id: "dom:" + context.plugin_id + ":" + object.id + ":" + hash(selection_text),
    plugin_id: context.plugin_id, activity: "selecting",
    granularity: parts.length > 1 ? "blocks" : isWord(parts[0]) ? "word" : "range",
    object: { kind: object.kind, id: object.id, ...(object.version !== undefined ? { version: object.version } : {}),
      ...(object.title ? { title: String(object.title) } : {}) },
    targets: parts.map(text => ({ kind: "text_range", role, text })), selection_text,
    surroundings: { heading_path: headingPath(root, selection.getRangeAt(0).startContainer) },
    ...(context.unsaved ? { unsaved: true } : {}),
    ...(owner && typeof owner === "object" && typeof owner.plugin_id === "string" && typeof owner.kind === "string"
      && typeof owner.id === "string" && owner.id
      ? { belongs_to: { plugin_id: owner.plugin_id, kind: owner.kind, id: owner.id, title: String(owner.title || "") } } : {}),
  } };
}

/** The same reader runs on the page, in side views and in opaque plugin documents. Gives back what says the selection now. */
export function listenToSelection() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seen: Element | null = null;
  // `selected`: whether words were, when the browser last told of the selection. `letGo`: they have been let go of since `flush` said them.
  let selected = false, letGo = false;
  const empty = () => { const now = getSelection(); return !now || now.isCollapsed; };
  const say = (root: Element, focus: SurfaceFocus | null) => root.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: focus }));
  function flush() {
    timer = undefined;
    const next = readSelection(), before = seen;
    seen = next?.root ?? null;
    // The same words selected anew, there or where they stand again, are new in hand: the bar may have been put away since they were said.
    if (before?.isConnected && (!next || letGo && before === next.root)) say(before, null);
    letGo = false;
    if (next) say(next.root, next.focus);
  }
  document.addEventListener("selectionchange", () => {
    selected = !empty();
    if (!selected) letGo = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 120);
  });
  // The browser tells of a selection a while after it changed, and once for all that changed meanwhile. In a busy page the words are let go of
  // and selected again within that while, and an editor, which reads its own selection when told, sees no change. The next press or key tells it.
  for (const step of ["pointerdown", "keydown"]) document.addEventListener(step, () => {
    if (selected && empty()) document.dispatchEvent(new Event("selectionchange"));
  }, true);
  // Announce the words before a drag: Chrome reads none while following it. A selection
  // can stay highlighted in this frame after another page has taken the workbench focus.
  document.addEventListener("pointerdown", event => {
    if (timer === undefined && !(event.isTrusted && seen && event.target instanceof Node && seen.contains(event.target) && !empty())) return;
    clearTimeout(timer);
    flush();
  }, true);
  const cancel = () => { clearTimeout(timer); timer = undefined; seen = null; };
  window.addEventListener("pagehide", cancel);
  document.addEventListener("molis-work:place-changed", cancel);
  return () => { clearTimeout(timer); flush(); };
}
