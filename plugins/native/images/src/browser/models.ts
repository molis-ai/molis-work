import { renderChoice } from "@molis-ai/molis-work-plugin-sdk/ui";
import { paintEmpty } from "./history.js";
import { parseDimensions, sameModel, type ImageModel, type ImagesPage } from "./page.js";

const uiText = globalThis.t;

/** The little frame beside a size, in its proportions. A model takes either `1024x1024` or `3:2`; a value like `auto` has none. */
const shapeOf = (size: string): string => {
  const dimensions = parseDimensions(size);
  if (!dimensions) return "";
  const [width, height] = dimensions;
  const unit = 14 / Math.max(width, height);
  return `--shape-w:${(width * unit).toFixed(1)}px;--shape-h:${(height * unit).toFixed(1)}px`;
};

/**
 * The size (or ratio) of the picked model: its own values as choices, with the service's default first and the person's own words last. The
 * field under them is the value sent, whatever put it there; it shows for words of one's own, and for a model whose values are its own to know.
 */
function syncSizes(page: ImagesPage, model: ImageModel | undefined): void {
  const name = model?.api_format === "gemini-images" ? "ratio" : "size", input = page.el[name], sizes = model?.sizes;
  const options = page.field(`${name}-options`);
  const own = !sizes || page.s.ownSize || (input.value !== "" && !sizes.includes(input.value));
  options.hidden = !sizes;
  input.hidden = !own;
  page.field(`${name}-help`).hidden = !!sizes;
  if (!sizes) return;
  const held = options.contains(document.activeElement) ? document.activeElement?.getAttribute("data-images-pick-size") : null;
  const choice = (value: string, label: string, selected: boolean) =>
    renderChoice({ label, role: "radio", selected, attrs: { "data-images-pick-size": value, style: shapeOf(value) } });
  options.innerHTML = choice("", uiText.text("images.compose.size-default"), !own && input.value === "")
    + sizes.map(size => choice(size, size === "auto" ? uiText.text("images.compose.size-auto") : size.replace("x", " × "), !own && input.value === size)).join("")
    + choice(OWN_SIZE, uiText.text("images.compose.size-own"), own);
  if (held != null) options.querySelector<HTMLElement>(`[data-images-pick-size="${CSS.escape(held)}"]`)?.focus();
}

const OWN_SIZE = "own";
export function pickSize(page: ImagesPage, value: string): void {
  const { s, el } = page;
  s.draftVersion++;
  const input = page.pickedModel()?.api_format === "gemini-images" ? el.ratio : el.size;
  s.ownSize = value === OWN_SIZE;
  if (!s.ownSize) input.value = value;
  syncSizes(page, page.pickedModel());
  if (s.ownSize) input.focus();
  page.saveDraft();
}

/** The composer as the picked model wants it. Until there is an image model, setting one up is the step; the rest of the form waits. */
export function syncModel(page: ImagesPage): void {
  const { s, el } = page, model = page.pickedModel(), none = s.models.length === 0;
  page.field("model-field").hidden = none;
  page.field("model-empty").hidden = !none || s.modelsRead !== "read";
  page.field("submit-facts").hidden = page.field("submit-row").hidden = none;
  paintEmpty(page);
  // A pick that is gone keeps its place in the list, so nothing else is taken instead of it.
  el.model.querySelector("[data-images-model-gone]")?.remove();
  const missing = !none && !model;
  const reselect = page.field("model-reselect");
  reselect.hidden = !missing;
  if (missing) {
    const changed = s.models.some(item => sameModel(item, s.model ?? s.pending?.model));
    reselect.textContent = changed ? uiText.text("images.service.size-changed") : uiText.text("images.service.choose-another");
    const gone = new Option(uiText.text("images.service.option-unavailable"), "", true, true);
    gone.disabled = true;
    gone.dataset.imagesModelGone = "";
    el.model.prepend(gone);
  } else if (model) el.model.value = JSON.stringify([model.provider_id, model.model_id]);
  page.field("model-unavailable").hidden = !model || model.available;
  page.field("size-field").hidden = model?.api_format !== "openai-images";
  page.field("ratio-field").hidden = model?.api_format !== "gemini-images";
  syncSizes(page, model);
  page.syncGenerate();
}

function paintModels(page: ImagesPage): void {
  page.el.model.replaceChildren(...page.s.models.map(model => new Option(
    [`${model.provider_name} · ${model.model_name}`, ...(model.available ? [] : [uiText.text("images.service.option-unavailable")])].join(" · "),
    JSON.stringify([model.provider_id, model.model_id]))));
  syncModel(page);
}

/** The person picks another model: kept with the draft, and sent by its own ids. */
export function pickModel(page: ImagesPage): void {
  const [provider_id, model_id] = JSON.parse(page.el.model.value) as [string, string];
  const model = page.s.models.find(item => sameModel(item, { provider_id, model_id }));
  if (!model) return;
  page.s.draftVersion++;
  page.s.model = { provider_id, model_id, api_format: model.api_format };
  page.s.ownSize = false;
  syncModel(page);
  page.saveDraft();
}

export async function loadModels(page: ImagesPage, signal = page.life.signal): Promise<void> {
  const { s } = page, context = page.projectId(), seq = ++s.loadSeq;
  const current = () => !signal.aborted && page.life.alive && page.root.isConnected && context === page.projectId() && seq === s.loadSeq;
  try {
    const { models } = await page.request<{ models: readonly ImageModel[] }>("GET", "/models", undefined, signal);
    if (!current()) return;
    if (s.modelsRead === "read" && JSON.stringify(s.models) === JSON.stringify(models)) return;
    s.modelsRead = "read";
    // The words written for one model's size are not another's: a default that moved starts with its own choices.
    const before = page.pickedModel();
    s.models = models;
    if (before && !sameModel(before, page.pickedModel())) s.ownSize = false;
    paintModels(page);
  } catch (error) {
    if (current() && !s.modelsRead) { s.modelsRead = "failed"; paintEmpty(page); }
    throw error;
  }
}
