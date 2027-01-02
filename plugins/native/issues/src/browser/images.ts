import { isAbort, readFileAsDataUrl, reflow, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { retainDraft } from "./detail.js";
import type { IssueImage, IssuesPage, MediaZoom } from "./types.js";

const t = globalThis.t;

/** A required element of the mounted page. */
export const required = requiredQuery(selector => `Issue page is missing ${selector}`);

const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_ONE_BYTES = 2 << 20; // 2 MiB
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_LONG_SIDE = 2560;
const MAX_PIXELS = 64_000_000;
const DRAFT_KEY = "issue-draft-pictures";
/** The first bytes a file of each accepted type starts with: a renamed file decodes in the browser, yet its declared type must match. */
const SIGNATURES: Record<string, string> = { "image/png": "137,80,78", "image/jpeg": "255,216,255", "image/webp": "82,73,70" };

const bytes = (items: IssueImage[]) => items.reduce((sum, image) => sum + atob(image.data_url.split(",")[1] ?? "").length, 0);
const sameImage = (a: IssueImage, b: IssueImage) => a.name === b.name && a.data_url === b.data_url;
const tipBox = (form: HTMLFormElement) => required<HTMLElement>(form, "[data-issue-tip]");

async function imageInput(file: File): Promise<IssueImage> {
  if (!(file.type in SIGNATURES) || file.size > MAX_SOURCE_BYTES) throw new Error(t.text("issues.shots.type-or-size"));
  let bitmap: ImageBitmap;
  try {
    const prefix = [...new Uint8Array(await file.slice(0, 3).arrayBuffer())].join(",");
    if (prefix !== SIGNATURES[file.type]) throw new Error("type does not match");
    bitmap = await createImageBitmap(file);
  } catch { throw new Error(t.text("issues.shots.unreadable")); }
  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error(t.text("issues.shots.too-large"));
    let blob: Blob | null = file;
    if (file.size > MAX_ONE_BYTES || Math.max(bitmap.width, bitmap.height) > MAX_LONG_SIDE) {
      const canvas = document.createElement("canvas"), scale = Math.min(1, MAX_LONG_SIDE / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error(t.text("issues.shots.unreadable"));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    }
    if (!blob) throw new Error(t.text("issues.shots.unreadable"));
    if (blob.size > MAX_ONE_BYTES) throw new Error(t.text("issues.shots.still-large"));
    return { name: file.name.trim() ? file.name : "image.png", data_url: await readFileAsDataUrl(blob) };
  } finally { bitmap.close(); }
}

/** Remove one matching screenshot: prefer the exact reference or slot when still present, else match by content key so CAS retries on parsed clones still delete it. */
export function removeIssueImage(items: readonly IssueImage[], removed: IssueImage, preferredIndex = -1): IssueImage[] {
  const byRef = items.indexOf(removed);
  const at = byRef >= 0
    ? byRef
    : preferredIndex >= 0 && preferredIndex < items.length && sameImage(items[preferredIndex]!, removed)
      ? preferredIndex
      : items.findIndex((image) => sameImage(image, removed));
  return at < 0 ? [...items] : items.filter((_, index) => index !== at);
}

/** The enlarged picture: opened from a thumbnail, zoomed by the shared media-zoom helper, closed by a click beside it. */
function installPreview(page: IssuesPage): void {
  const { el, scope, $ } = page;
  // Media zoom (VUX-32), made on first open; the button says what it does next. Without the helper: fit / own size.
  const view = required<HTMLElement>($("preview"), "[data-issue-picture]");
  const viewed = required<HTMLImageElement>(view, "img");
  let zoom: MediaZoom | null | undefined;
  const fits = () => { if (zoom) $("zoom").hidden = zoom.state() === "fit" && zoom.fitsAtActual(); };
  const zoomer = (): MediaZoom | null => {
    if (zoom === undefined) {
      zoom = globalThis.molisMediaZoom?.(view, viewed, { onChange: (next) => { $("zoom").textContent = next === "fit" ? t.text("issues.shots.actual-size") : t.text("issues.shots.fit"); fits(); } }) ?? null;
    }
    return zoom;
  };
  scope.listen(el.root, "click", (event) => {
    const button = (event.target as Element).closest("button");
    if (button?.hasAttribute("data-preview")) {
      const dialog = $<HTMLDialogElement>("preview"), img = required<HTMLImageElement>(dialog, "img"), source = required<HTMLImageElement>(button, "img");
      img.src = source.src;
      img.alt = source.alt;
      delete dialog.dataset.zoom;
      $("zoom").textContent = t.text("issues.shots.actual-size");
      view.scrollTo(0, 0);
      dialog.showModal();
      zoomer()?.fit(false);
      fits();
    } else if (button?.hasAttribute("data-issue-zoom")) {
      const zoomed = zoomer();
      if (zoomed) { if (zoomed.state() === "fit") zoomed.actual(); else zoomed.fit(); }
      else {
        const on = $("preview").toggleAttribute("data-zoom");
        button.textContent = t.text(on ? "issues.shots.fit" : "issues.shots.actual-size");
        view.scrollTo(0, 0);
      }
    }
  });
  scope.own(() => zoom?.dispose());
  scope.listen(viewed, "load", fits);
  // A click on the backdrop or beside the picture closes it; a drag that started on the picture does not.
  for (const dialog of el.root.querySelectorAll("dialog")) {
    let down: EventTarget | null = null;
    scope.listen(dialog, "pointerdown", (event) => { down = event.target; });
    scope.listen(dialog, "click", (event) => {
      if (down === event.target && (event.target === dialog || (event.target as Element).matches(".issues-preview-body, [data-issue-picture]"))) dialog.close();
      down = null;
    });
  }
}

/** Screenshots the person took themselves: pasted, dropped or picked, into the composer or the record being edited. */
export function installImages(page: IssuesPage): void {
  const { el, state, scope, $ } = page;
  const { composer, editor, root } = el;

  // Screenshots are the page's draft (`page.drafts`), kept locally within this installation; no business record is created.
  // `update` applies each change to the latest value so concurrent views merge cleanly via CAS retry and undo on failure.
  page.pictures = async (change, options = { undoOnFailure: true }) => {
    try {
      let entry = await page.drafts.read<IssueImage[]>(DRAFT_KEY);
      if (change) entry = await page.drafts.update<IssueImage[]>(DRAFT_KEY, (items) => change(items ?? []), options);
      state.images = entry.value ?? [];
      if (!change) return;
      try { await entry.saved; } finally { state.images = entry.value ?? []; }
    } finally { if (scope.alive) page.paint(); }
  };
  const removeLabel = () => esc(t.text("issues.shots.remove"));
  page.shots = (items, editable) => items.map((image) => '<figure><button type="button" data-preview><img src="' + esc(image.data_url) + '" alt="' + esc(image.name) + '"></button>'
    + (editable ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-remove aria-label="' + removeLabel() + '" title="' + removeLabel() + '">' + icon("x") + "</button>" : "")
    + "</figure>").join("");
  const tip = (form: HTMLFormElement, text = "", error = false) => {
    const box = tipBox(form);
    box.textContent = text;
    box.classList.toggle("is-error", error);
  };
  const failed = (form: HTMLFormElement, error: unknown) => {
    if (!scope.alive || isAbort(error)) return;
    const box = tipBox(form);
    box.classList.add("is-error");
    molisWorkRequest.show(box, error, t.text("issues.shots.draft-unsaved"));
  };
  const counted = (form: HTMLFormElement, items: IssueImage[]) => tip(form, items.length ? t.text("issues.shots.counted", { count: items.length }) : "");
  // Drawn again only when pictures differ so in-place removal (and reflow) is not overwritten by the draft answer.
  const drawn = new WeakMap<HTMLElement, IssueImage[]>();
  const same = (a: readonly IssueImage[], b: readonly IssueImage[]) => a.length === b.length && a.every((image, index) => sameImage(image, b[index]!));
  const draw = (box: HTMLElement, items: IssueImage[]) => {
    const before = drawn.get(box);
    drawn.set(box, items);
    if (!before || !same(before, items) || box.childElementCount !== items.length) box.innerHTML = page.shots(items, true);
  };
  page.paint = () => {
    draw($("thumbs"), state.images);
    draw($("edit-shots"), state.edits);
    counted(composer, state.images);
    counted(editor, state.edits);
    page.ready();
  };
  const takeOut = (figure: HTMLElement, rest: IssueImage[]) => {
    const box = figure.parentElement!, form = figure.closest("form");
    const next = (figure.nextElementSibling ?? figure.previousElementSibling)?.querySelector<HTMLElement>("[data-remove]");
    const hadFocus = figure.contains(document.activeElement);
    reflow(box, () => { figure.remove(); drawn.set(box, rest); });
    if (form) counted(form, rest);
    if (hadFocus) (next ?? form?.querySelector<HTMLElement>("[data-issue-pick]"))?.focus();
  };

  let restored: Promise<void> = Promise.resolve();
  const attach = async (files: File[], form: HTMLFormElement) => {
    const into = form === editor, owner = state.current;
    const active = () => scope.alive && (!into || (state.current === owner && state.editing));
    await restored;
    if (!active()) return;
    state.importing++;
    page.ready();
    tip(form, t.text("issues.shots.reading"));
    try {
      const added = await Promise.all(files.map((file) => imageInput(file)));
      if (!active()) return;
      const combine = (items: IssueImage[]) => {
        const combined = [...items, ...added];
        if (bytes(combined) > MAX_TOTAL_BYTES) throw new Error(t.text("issues.shots.max-bytes"));
        return combined;
      };
      if (into) {
        state.edits = combine(state.edits);
        retainDraft(page);
      } else await page.pictures(combine);
      page.paint();
    } catch (error) { if (active()) failed(form, error); }
    finally { state.importing--; page.ready(); }
  };
  const files = $<HTMLInputElement>("files");
  let target = composer;
  let pickedFor = state.current;
  for (const form of [composer, editor]) {
    scope.listen(form, "dragover", (event) => { if ((event as DragEvent).dataTransfer?.types.includes("Files")) event.preventDefault(); });
    globalThis.molisDropZone?.(form, (on) => form.classList.toggle("is-drop", on));
    scope.listen(form, "drop", (event) => {
      const list = [...((event as DragEvent).dataTransfer?.files ?? [])];
      if (list.length) { event.preventDefault(); void attach(list, form); }
    });
  }
  scope.listen(root, "paste", (event) => {
    const list = [...((event as ClipboardEvent).clipboardData?.files ?? [])];
    if (!list.length || (!el.detail.hidden && !state.editing)) return;
    event.preventDefault();
    void attach(list, el.detail.hidden ? composer : editor);
  });
  scope.listen(files, "change", () => {
    const list = [...(files.files ?? [])];
    files.value = "";
    if (list.length && (target !== editor || pickedFor === state.current)) void attach(list, target);
  });
  scope.listen(root, "click", (event) => page.run(async () => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-issue-pick")) { target = button.closest("form") ?? composer; pickedFor = state.current; files.click(); }
    else if (button.hasAttribute("data-remove")) {
      const figure = button.closest("figure"), form = button.closest("form");
      if (!figure?.parentElement) return;
      const index = [...figure.parentElement.children].indexOf(figure);
      if (form === editor) {
        state.edits = state.edits.filter((_, at) => at !== index);
        retainDraft(page);
        takeOut(figure, state.edits);
        page.paint();
        return;
      }
      const shown = drawn.get(figure.parentElement) ?? state.images, removed = shown[index];
      if (!removed) return;
      takeOut(figure, shown.filter((_, at) => at !== index));
      await page.pictures((items) => removeIssueImage(items, removed, index));
    }
  }));
  restored = Promise.all([
    page.pictures().catch((error: unknown) => { failed(composer, error); }),
    page.composerDraft.restore(),
  ]).then(() => {}).finally(() => { state.restoring = false; page.ready(); });
  installPreview(page);
}
