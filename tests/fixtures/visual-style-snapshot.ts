import type { TestContext } from "node:test";
import { pluginFrameBrowser } from "./plugin-frame-browser.js";

type Browser = Parameters<typeof pluginFrameBrowser>[1];
type Snapshot = { props: string[]; vectors: (string | number)[][]; elements: [string, string, number][] };
type Frame = { id: string; selector: string; key: string };

const CAPTURE_STYLES = `(() => {
  const running = document.getAnimations().filter(animation => animation.effect?.getTiming().iterations === Infinity)
    .map(animation => ({ animation, time: animation.currentTime, playing: animation.playState === "running" }));
  for (const { animation } of running) { animation.pause(); animation.currentTime = 0; }
  const skip = new Set(["caret-color"]);
  const props = [], index = new Map(), vectors = [], keys = new Map(), elements = [];
  const values = style => {
    const out = new Map();
    for (let i = 0; i < style.length; i++) { const name = style.item(i); if (!skip.has(name)) out.set(name, style.getPropertyValue(name)); }
    return out;
  };
  const vector = (own, parent) => {
    const delta = [];
    for (const [name, value] of own) {
      if (parent && parent.get(name) === value) continue;
      if (!index.has(name)) { index.set(name, props.length); props.push(name); }
      delta.push(index.get(name), value);
    }
    const key = JSON.stringify(delta);
    if (!keys.has(key)) { keys.set(key, vectors.length); vectors.push(delta); }
    return keys.get(key);
  };
  const label = node => node.localName + (node.id ? "#" + node.id : "") + [...node.classList].slice(0, 3).map(name => "." + name).join("")
    + ([...node.attributes].filter(attribute => attribute.name.startsWith("data-")).slice(0, 1).map(attribute => "[" + attribute.name + "]").join(""));
  const pending = [[document.documentElement, "0", null]];
  try {
    while (pending.length) {
      const [node, path, parent] = pending.pop();
      if (node.localName === "head" || node.localName === "script" || node.localName === "style") continue;
      const computed = getComputedStyle(node);
      if (!node.isConnected || computed.length === 0) throw new Error("Computed style unavailable for " + path);
      const own = values(computed);
      elements.push([path, label(node), vector(own, parent)]);
      for (const pseudo of ["::before", "::after"]) {
        const style = getComputedStyle(node, pseudo);
        if (style.content && style.content !== "none" && style.content !== "normal") elements.push([path + pseudo, label(node) + pseudo, vector(values(style), own)]);
      }
      for (let i = node.children.length - 1; i >= 0; i--) pending.push([node.children[i], path + "/" + i, own]);
    }
    return { props, vectors, elements };
  } finally {
    for (const { animation, time, playing } of running) { animation.currentTime = time; if (playing) animation.play(); }
  }
})()`;

/** Read each sandbox in its own execution context. A document root has no parent in the shell's cascade. */
export async function visualStyleSnapshot(t: TestContext, browser: Browser): Promise<Snapshot> {
  const snapshot = await browser.evaluate<Snapshot>(CAPTURE_STYLES);
  const frames = await browser.evaluate<Frame[]>(`[...document.querySelectorAll("iframe[data-plugin-frame]")].map(frame => {
    const parts = [];
    for (let node = frame; node.parentElement; node = node.parentElement) {
      parts.unshift(":nth-child(" + ([...node.parentElement.children].indexOf(node) + 1) + ")");
    }
    return { id: frame.dataset.pluginFrame, selector: "html > " + parts.join(" > "), key: parts.join(".") };
  })`);
  for (const { id, selector, key } of frames) {
    const frame = await pluginFrameBrowser(t, browser, id, undefined, selector);
    const child = await frame.evaluate<Snapshot>(CAPTURE_STYLES);
    const propOffset = snapshot.props.length, vectorOffset = snapshot.vectors.length;
    snapshot.props.push(...child.props);
    for (const vector of child.vectors) snapshot.vectors.push(vector.map((value, i) => i % 2 ? value : Number(value) + propOffset));
    for (const [path, label, vector] of child.elements) {
      snapshot.elements.push([`frame-${encodeURIComponent(id)}-${key}#${path}`, label, vector + vectorOffset]);
    }
  }
  return snapshot;
}
