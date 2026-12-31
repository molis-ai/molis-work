import type { StudioPlan } from "../plan.js";

const TOKENS = ["--ink", "--muted", "--faint", "--line", "--paper", "--rail", "--blue", "--green", "--amber", "--red", "--font"];

/**
 * A way's sketch, drawn by the assistant as plain HTML: a frame of its own that runs nothing, reaches nothing and takes no press, in the
 * colours the person has on. It is a picture of an idea, so it is nothing to a screen reader: the card's words say it.
 */
export function drawSketches(root: HTMLElement, plan: StudioPlan | null): void {
  for (const place of root.querySelectorAll<HTMLElement>("[data-sketch]")) {
    const sketch = plan?.options.find(({ id }) => id === place.dataset.sketch)?.sketch;
    if (!sketch || place.childElementCount) continue;
    const own = getComputedStyle(root), frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>:root{${TOKENS.map(name => `${name}:${own.getPropertyValue(name)}`).join(";")}}html{overflow:hidden}body{display:flex;flex-direction:column;justify-content:safe center;min-height:100vh;margin:0;padding:14px;color:var(--ink);background:var(--paper);font:12px/1.5 var(--font)}*{box-sizing:border-box}</style><div>${sketch}</div>`;
    place.append(frame);
  }
}
