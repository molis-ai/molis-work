import { STUDIO_LAYOUT_WIDTHS, type StudioLayoutSample } from "@molis-ai/molis-work-plugin-studio";
import type { BrowserHost } from "@molis-ai/molis-work-service-browser";

type Page = ReturnType<BrowserHost["page"]>;
type Session = Awaited<ReturnType<Page["session"]>>;

// Only this fixed function runs in the isolated world of the one draft iframe. The label is a CDP argument, never code.
// Neither the text it reads, the location of controls nor an image is returned to the model.
const inspect = String.raw`async function(label, theme) {
  const root = document.documentElement, old = root.dataset.resolvedTheme, choice = root.dataset.theme;
  const focused = document.activeElement;
  try {
    if (theme) {
      root.dataset.theme = theme;
      root.dataset.resolvedTheme = theme;
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
    const issues = new Set();
    const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
    const within = rect => rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
    function clipped(el, rect) {
      let x = true, y = true;
      for (let p = el; p; p = p.parentElement) {
        const style = getComputedStyle(p), box = p.getBoundingClientRect();
        const clip = value => value === "clip" || value === "hidden";
        const scroll = value => value === "auto" || value === "scroll";
        if (x && clip(style.overflowX) && (rect.left < box.left - 1 || rect.right > box.right + 1)) return true;
        if (y && clip(style.overflowY) && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) return true;
        if (scroll(style.overflowX)) x = false;
        if (scroll(style.overflowY)) y = false;
      }
      return false;
    }
    // Compare only opaque, known color pairs. A gradient, image or translucent layer needs a person's judgment.
    function light(color) {
      if (!color.startsWith("rgb(")) return null;
      const values = color.slice(4, -1).split(",").map(n => Number(n) / 255).map(n => n <= 0.04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
      return .2126 * values[0] + .7152 * values[1] + .0722 * values[2];
    }
    function contrast(el) {
      const style = getComputedStyle(el), ink = light(style.color);
      if (ink === null) return;
      for (let p = el; p; p = p.parentElement) {
        const bg = getComputedStyle(p);
        if (bg.backgroundImage !== "none" || bg.opacity !== "1") return;
        if (bg.backgroundColor === "rgba(0, 0, 0, 0)") continue;
        const paper = light(bg.backgroundColor);
        if (paper === null) return;
        const size = parseFloat(style.fontSize), large = size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700);
        if ((Math.max(ink, paper) + .05) / (Math.min(ink, paper) + .05) < (large ? 3 : 4.5)) issues.add("contrast");
        return;
      }
    }
    let found = false, controls = 0;
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = nodes.nextNode());) {
      if (node.data.trim() !== label.trim()) continue;
      const el = node.parentElement;
      if (!el || !visible(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (clipped(el, rect)) { issues.add("clipped"); continue; }
      if (!theme && !within(rect)) continue;
      if (within(rect)) {
        const hit = document.elementFromPoint((Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2,
          (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2);
        if (!hit || !el.contains(hit) && !hit.contains(el)) { issues.add("covered"); continue; }
      }
      found = true;
      if (!theme) return true;
      contrast(el);
    }
    if (!theme) return false;
    if (!found) issues.add("missing");
    if (root.scrollWidth > root.clientWidth + 1) issues.add("overflow");
    for (const el of document.querySelectorAll("button, a[href], input, select, textarea, [role=button], [tabindex]")) {
      if (!visible(el) || el.matches(":disabled, [aria-disabled=true]") || el.closest("[inert],[aria-hidden=true]")) continue;
      const r = el.getBoundingClientRect();
      if (!r.height || r.width <= 1 || r.height <= 1) continue;
      controls++;
      if (clipped(el, r)) issues.add("clipped");
      if (!within(r) || getComputedStyle(el).pointerEvents === "none") continue;
      const left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
      const reachable = [.5, .2, .8].some(at => el.contains(document.elementFromPoint(left + (right-left)*at, (top+bottom)/2)));
      if (!reachable && !el.labels?.length) issues.add("blocked");
    }
    if (focused && focused !== document.body && (focused !== document.activeElement || !visible(focused))) issues.add("focus");
    return { width: innerWidth, theme: root.dataset.resolvedTheme, controls, issues: [...issues] };
  } finally {
    if (theme) {
      if (old === undefined) delete root.dataset.resolvedTheme;
      else root.dataset.resolvedTheme = old;
      if (choice === undefined) delete root.dataset.theme;
      else root.dataset.theme = choice;
    }
  }
}`;

async function observe(session: Session, label: string, theme?: StudioLayoutSample["theme"]): Promise<unknown> {
  const tree = await session.send("Page.getFrameTree") as { frameTree?: { childFrames?: { frame: { id: string } }[] } };
  const children = tree.frameTree?.childFrames, id = children?.length === 1 ? children[0]?.frame.id : undefined;
  if (!id) throw new Error("The draft frame is no longer present");
  const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: id, worldName: "studio-layout" });
  if (typeof executionContextId !== "number") throw new Error("The draft could not be inspected");
  const answer = await session.send("Runtime.callFunctionOn", { executionContextId, functionDeclaration: inspect,
    arguments: [{ value: label }, { value: theme ?? null }], returnByValue: true, awaitPromise: true });
  session.assertCurrent();
  if (answer.exceptionDetails || !answer.result || typeof answer.result !== "object" || !("value" in answer.result)) throw new Error("The layout observation did not finish");
  return answer.result.value;
}

export async function containsVisible(page: Page, label: string, current: () => void): Promise<boolean> {
  return await observe(await page.session(current), label) === true;
}

export async function measureLayout(page: Page, label: string, current: () => void): Promise<StudioLayoutSample[]> {
  const session = await page.session(current), results: StudioLayoutSample[] = [];
  try {
    for (const width of STUDIO_LAYOUT_WIDTHS) {
      current();
      await page.layOut({ width, mobile: false }, current);
      for (const theme of ["light", "dark"] as const) {
        current();
        const result = await observe(session, label, theme) as StudioLayoutSample;
        if (result?.width !== width || result.theme !== theme || !Array.isArray(result.issues)) throw new Error("The requested layout was not applied");
        results.push(result);
      }
    }
    return results;
  } finally {
    await page.layOut(null);
  }
}
