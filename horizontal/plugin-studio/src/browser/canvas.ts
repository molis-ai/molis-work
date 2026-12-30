import { inkPath, inkSheet } from "@molis-ai/molis-work-plugin-sdk/browser";
import { esc, press, t } from "./page.js";

const SIZE = { width: 1200, height: 720 };

/** The drawing as a picture on white paper, so that whoever looks at it sees the strokes in either appearance. */
async function pictureOf(strokes: readonly (readonly number[])[]): Promise<File> {
  const canvas = document.createElement("canvas"), paper = canvas.getContext("2d")!;
  Object.assign(canvas, SIZE);
  Object.assign(paper, { fillStyle: "#ffffff", strokeStyle: "#1a1a1a", lineWidth: 5, lineCap: "round", lineJoin: "round" });
  paper.fillRect(0, 0, SIZE.width, SIZE.height);
  for (const stroke of strokes) paper.stroke(new Path2D(inkPath(stroke)));
  const blob = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, "image/png"); });
  if (!blob) throw new Error("The drawing could not be saved");
  return new File([blob], "drawing.png", { type: "image/png" });
}

/** A sheet to draw on: roughly is enough. `done` gets it as a picture; null when the person does without. */
export function drawingPad(root: HTMLElement, signal: AbortSignal, done: (picture: File | null) => Promise<void>): void {
  root.innerHTML = `<div class="as-pad as-arrive" role="group" aria-label="${esc(t("plugin-builder.page.draw.name"))}"><svg viewBox="0 0 ${SIZE.width} ${SIZE.height}" preserveAspectRatio="none" role="img" aria-label="${esc(t("plugin-builder.page.draw.paper"))}"></svg><p class="as-pad__hint">${esc(t("plugin-builder.page.draw.hint"))}</p>`
    + `<div class="as-buttons">${press("pad-show", t("plugin-builder.page.draw.show"), { variant: "primary", disabled: true })}${press("pad-undo", t("plugin-builder.page.draw.undo"), { disabled: true })}${press("pad-leave", t("plugin-builder.page.draw.leave"))}</div></div>`;
  const hint = root.querySelector<HTMLElement>(".as-pad__hint")!, button = (act: string) => root.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
  const settle = () => { const none = !ink.strokes.length; hint.hidden = !none; button("pad-show").disabled = none; button("pad-undo").disabled = none; };
  const ink = inkSheet(root.querySelector("svg")!, signal, settle);
  button("pad-undo").addEventListener("click", event => { event.stopPropagation(); ink.undo(); }, { signal });
  button("pad-leave").addEventListener("click", event => { event.stopPropagation(); void done(null); }, { signal });
  button("pad-show").addEventListener("click", event => {
    event.stopPropagation();
    button("pad-show").disabled = true;
    void pictureOf(ink.strokes).then(done).finally(settle);
  }, { signal });
}
