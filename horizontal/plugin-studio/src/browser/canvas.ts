import { inkPath, inkSheet } from "@molis-ai/molis-work-plugin-sdk/browser";
import { esc, press, t } from "./page.js";

/** The drawing as a picture on white paper, so that whoever looks at it sees the strokes in either appearance. */
async function pictureOf(strokes: readonly (readonly number[])[], { width, height }: { readonly width: number; readonly height: number }): Promise<File> {
  const canvas = document.createElement("canvas"), paper = canvas.getContext("2d")!;
  // Twice as large as it was drawn, so that thin strokes are still strokes.
  Object.assign(canvas, { width: width * 2, height: height * 2 });
  paper.scale(2, 2);
  Object.assign(paper, { fillStyle: "#ffffff", strokeStyle: "#1a1a1a", lineWidth: 2.2, lineCap: "round", lineJoin: "round" });
  paper.fillRect(0, 0, width, height);
  for (const stroke of strokes) paper.stroke(new Path2D(inkPath(stroke)));
  const blob = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, "image/png"); });
  if (!blob) throw new Error("The canvas gave no picture");
  return new File([blob], "drawing.png", { type: "image/png" });
}

/** A sheet to draw on: roughly is enough. `done` gets it as a picture; null when the person does without. */
export function drawingPad(root: HTMLElement, signal: AbortSignal, done: (picture: File | null) => Promise<void>, failed: () => void): void {
  root.innerHTML = `<div class="as-pad as-arrive" role="group" tabindex="-1" aria-label="${esc(t("plugin-builder.page.draw.name"))}"><svg role="img" aria-label="${esc(t("plugin-builder.page.draw.paper"))}"></svg><p class="as-pad__hint">${esc(t("plugin-builder.page.draw.hint"))}</p>`
    + `<div class="as-buttons">${press("pad-show", t("plugin-builder.page.draw.show"), { variant: "primary", disabled: true })}${press("pad-undo", t("plugin-builder.page.draw.undo"), { disabled: true })}${press("pad-leave", t("plugin-builder.page.draw.leave"))}</div></div>`;
  const pad = root.querySelector<HTMLElement>(".as-pad")!, hint = root.querySelector<HTMLElement>(".as-pad__hint")!, button = (act: string) => root.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
  const settle = () => { if (!root.querySelector(".as-pad")) return; const none = !ink.strokes.length; hint.hidden = !none; button("pad-show").disabled = none; button("pad-undo").disabled = none; };
  // The sheet is measured in what is seen of it, also when the pane changes: a circle drawn on a wide one would else reach the assistant as an egg.
  const sheet = root.querySelector("svg")!, size = { width: 0, height: 0 };
  const measure = () => { Object.assign(size, { width: sheet.clientWidth || size.width || 600, height: sheet.clientHeight || size.height || 300 }); sheet.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`); };
  const seen = new ResizeObserver(measure);
  measure();
  seen.observe(sheet);
  signal.addEventListener("abort", () => seen.disconnect(), { once: true });
  const ink = inkSheet(sheet, signal, settle);
  pad.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void done(null); } }, { signal });
  button("pad-undo").addEventListener("click", event => { event.stopPropagation(); ink.undo(); }, { signal });
  button("pad-leave").addEventListener("click", event => { event.stopPropagation(); void done(null); }, { signal });
  button("pad-show").addEventListener("click", event => {
    event.stopPropagation();
    button("pad-show").disabled = true;
    void pictureOf(ink.strokes, { ...size, width: Math.max(size.width, ...ink.strokes.flatMap(stroke => stroke.filter((_value, index) => index % 2 === 0).map(x => x + 8))) }).then(done, failed).finally(settle);
  }, { signal });
  pad.focus({ preventScroll: true });
}
