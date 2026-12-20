import { escapeHtml as esc, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { required } from "./dom.js";
import { installPreview } from "./preview.js";
import type { IssueImage, IssuesPage } from "./types.js";

const t = globalThis.t;

const MAX_SHOTS = 6;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_ONE_BYTES = 2 << 20; // 2 MiB
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_LONG_SIDE = 2560;
const MAX_PIXELS = 64_000_000;
const DRAFT_KEY = "issue-draft-pictures";
/** The first bytes a file of each accepted type starts with: a renamed file decodes in the browser, yet its declared type must match. */
const SIGNATURES: Record<string, string> = { "image/png": "137,80,78", "image/jpeg": "255,216,255", "image/webp": "82,73,70" };

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});
const bytes = (items: IssueImage[]) => items.reduce((sum, image) => sum + atob(image.data_url.split(",")[1] ?? "").length, 0);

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
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    }
    if (!blob || blob.size > MAX_ONE_BYTES) throw new Error(t.text("issues.shots.still-large"));
    return { name: file.name.trim() ? file.name : "image.png", data_url: await dataUrl(blob) };
  } finally { bitmap.close(); }
}

const sameImage = (a: IssueImage, b: IssueImage) => a.name === b.name && a.data_url === b.data_url;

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

/** Screenshots the person took themselves: pasted, dropped or picked, into the composer or the record being edited. */
export function installImages(page: IssuesPage): void {
  const { el, state, scope, $ } = page;
  const { composer, editor, root } = el;

  // Screenshots are the page's draft (`page.drafts`), kept locally within this installation; no business record is created.
  // `update` reads the kept draft once and applies each change to the latest value, so a later drop or removal builds on the
  // one before it while that write is still on its way; when another Issues view changed the pictures first, the change is made
  // again on theirs, so the list is taken again once the write is done. A write that is not made puts the list back as it was
  // (`undoOnFailure`): the page shows only pictures the draft keeps, and the next change builds on those. A change that refuses
  // (too many, too large) says why in its own words; only a draft that cannot be read or kept is a fault.
  page.pictures = async (change) => {
    try {
      let entry = await page.drafts.read<IssueImage[]>(DRAFT_KEY);
      if (change) entry = await page.drafts.update<IssueImage[]>(DRAFT_KEY, (items) => change(items ?? []), { undoOnFailure: true });
      state.images = entry.value ?? [];
      if (!change) return;
      try { await entry.saved; } finally { state.images = entry.value ?? []; }
    } finally { if (scope.alive) page.paint(); }
  };
  // Which picture a remove button takes is its place among the thumbnails at the moment it is pressed, so removing one never renumbers the rest.
  const removeLabel = () => esc(t.text("issues.shots.remove"));
  page.shots = (items, editable) => items.map((image) => '<figure><button type="button" data-preview><img src="' + esc(image.data_url) + '" alt="' + esc(image.name) + '"></button>'
    + (editable ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-remove aria-label="' + removeLabel() + '" title="' + removeLabel() + '">' + icon("x") + "</button>" : "")
    + "</figure>").join("");
  const tip = (form: HTMLFormElement, text = "", error = false) => {
    const box = required<HTMLElement>(form, "[data-issue-tip]");
    box.textContent = text;
    box.classList.toggle("is-error", error);
  };
  const failed = (form: HTMLFormElement, error: unknown) => {
    if (!scope.alive || isAbort(error)) return;
    const box = required<HTMLElement>(form, "[data-issue-tip]");
    box.classList.add("is-error");
    molisWorkRequest.show(box, error, t.text("issues.shots.draft-unsaved"));
  };
  const counted = (form: HTMLFormElement, items: IssueImage[]) => tip(form, items.length ? t.text("issues.shots.counted", { count: items.length }) : "");
  // The thumbnails shown in each box: drawn again only when the pictures differ, so one taken out in place (and its neighbours
  // closing up) is not drawn over by the draft's own answer.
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
  /** The thumbnail leaves at once and its neighbours close up (`molisReflow`); the keyboard stays on the next one, else the picture button. */
  const takeOut = (figure: HTMLElement, rest: IssueImage[]) => {
    const box = figure.parentElement!, form = figure.closest("form");
    const next = (figure.nextElementSibling ?? figure.previousElementSibling)?.querySelector<HTMLElement>("[data-remove]");
    const hadFocus = figure.contains(document.activeElement);
    const change = () => { figure.remove(); drawn.set(box, rest); };
    if (window.molisReflow) window.molisReflow(box, change); else change();
    if (form) counted(form, rest);
    if (hadFocus) (next ?? form?.querySelector<HTMLElement>("[data-issue-pick]"))?.focus();
  };

  let restored: Promise<void> = Promise.resolve();
  // Files land where they were dropped or pasted: the record being edited, otherwise the composer.
  const attach = async (files: File[], form: HTMLFormElement) => {
    const into = form === editor, owner = state.current;
    await restored;
    const have = into ? state.edits : state.images;
    if (have.length + files.length > MAX_SHOTS) { tip(form, t.text("issues.shots.max-count"), true); return; }
    state.importing++;
    page.ready();
    tip(form, t.text("issues.shots.reading"));
    try {
      const added = await Promise.all(files.map((file) => imageInput(file)));
      // Pictures decoded for a record the person has since left belong to no draft now.
      if (into && (state.current !== owner || !state.editing)) return;
      const combine = (items: IssueImage[]) => {
        const combined = [...items, ...added];
        if (combined.length > MAX_SHOTS) throw new Error(t.text("issues.shots.max-count"));
        if (bytes(combined) > MAX_TOTAL_BYTES) throw new Error(t.text("issues.shots.max-bytes"));
        return combined;
      };
      if (into) state.edits = combine(state.edits); else await page.pictures(combine);
      page.paint();
    } catch (error) { failed(form, error); }
    finally { state.importing--; page.ready(); }
  };
  const files = $<HTMLInputElement>("files");
  let target = composer;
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
    if (list.length) void attach(list, target);
  });

  scope.listen(root, "click", (event) => page.run(async () => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-issue-pick")) { target = button.closest("form") ?? composer; files.click(); }
    else if (button.hasAttribute("data-remove")) {
      const figure = button.closest("figure"), form = button.closest("form");
      if (!figure?.parentElement) return;
      const index = [...figure.parentElement.children].indexOf(figure);
      if (form === editor) {
        state.edits = state.edits.filter((_, at) => at !== index);
        takeOut(figure, state.edits);
        page.paint();
        return;
      }
      // The picture is the one shown there (an earlier removal may still be on its way to the draft), and the draft is changed by
      // its content key rather than object reference: another view's edit triggers a DraftStore CAS retry that parses fresh copies.
      const shown = drawn.get(figure.parentElement) ?? state.images, removed = shown[index];
      if (!removed) return;
      takeOut(figure, shown.filter((_, at) => at !== index));
      await page.pictures((items) => removeIssueImage(items, removed, index));
    }
  }));
  // The composer's words and pictures come back together; sending waits for both (`state.restoring`). The words come back with an
  // input event, which fits the box and readies the button; a draft that cannot be read leaves the composer as it is.
  restored = Promise.all([
    page.pictures().catch((error: unknown) => { failed(composer, error); }),
    page.composerDraft.restore(),
  ]).then(() => {}).finally(() => { state.restoring = false; page.ready(); });
  installPreview(page);
}
