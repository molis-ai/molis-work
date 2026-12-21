import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { askQuestion, closeSynthesis, goForModel, openSynthesis } from "./asks.js";
import { leaveEditor, openEditor, unsaved } from "./editor.js";
import { chooseFolder, commitImport, importAgain, importAs, openImport, seeSource, showOnly } from "./importing.js";
import { clearFilters, load, reload, renderAskLine, renderDrafts } from "./list.js";
import { deleteDomain, deleteSource, openManage } from "./manage.js";
import { domainName, notice, noticeFailure, q, type CogniaPage } from "./page.js";
import { fold, openDraft, openMaterial, placeNow, stepBack, toggleRaw } from "./reading.js";

const uiText = globalThis.t;
const SEARCH_DELAY_MS = 220;

type Handler = (page: CogniaPage, element: HTMLElement) => unknown;
const idOf = (element: HTMLElement): string => element.dataset.id ?? "";

/** Takes materials out of the library, after the person said so. The versions answers cite stay readable. */
async function remove(page: CogniaPage, ids: readonly string[]): Promise<void> {
  if (!ids.length || !await page.host.confirm({ title: uiText.text("cognia.confirm.remove-materials", { count: ids.length }), body: uiText.text("cognia.confirm.remove-note"), confirmLabel: uiText.text("cognia.confirm.remove-action", { count: ids.length }), tone: "danger" })) return;
  try {
    for (const id of ids) {
      await page.api(`/materials/${encodeURIComponent(id)}/delete`, {});
      page.picks.delete(id);
      if (page.cur?.material.id === id) fold(page);
    }
  } finally { await reload(page); }
}

async function discardDraft(page: CogniaPage): Promise<void> {
  const { draft } = page;
  if (!draft || !await page.host.confirm({ title: uiText.text("cognia.confirm.remove-draft"), body: uiText.text("cognia.confirm.remove-draft-note"), confirmLabel: uiText.text("cognia.confirm.remove-draft-action"), tone: "danger" })) return;
  await page.api(`/drafts/${encodeURIComponent(draft.id)}/delete`, {});
  if (page.draft?.id === draft.id) fold(page);
  await reload(page);
}

/** The draft joins the library, and the sheet goes on showing it as the material it became. */
async function saveDraft(page: CogniaPage): Promise<void> {
  const { draft } = page;
  if (!draft) return;
  const { material } = await page.api<{ material: { id: string } }>(`/drafts/${encodeURIComponent(draft.id)}/save`, {});
  const domain = domainName(page, draft.domain_id);
  page.host.showToast(domain ? uiText.text("cognia.draft.saved-to", { name: domain }) : uiText.text("cognia.draft.saved-unfiled"), { tone: "success" });
  if (page.draft?.id === draft.id) await openMaterial(page, material.id);
  await reload(page);
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  import: page => openImport(page),
  "choose-folder": page => chooseFolder(page),
  "import-as": (page, element) => importAs(page, element.dataset.update === "true"),
  "import-only": (page, element) => showOnly(page, element.dataset.status ?? ""),
  "import-again": page => importAgain(page),
  "import-commit": (page, element) => commitImport(page, element as HTMLButtonElement),
  "see-source": (page, element) => seeSource(page, idOf(element)),
  manage: page => openManage(page),
  "delete-domain": (page, element) => deleteDomain(page, idOf(element)),
  "delete-source": (page, element) => deleteSource(page, idOf(element)),
  close: page => page.dialog.close(),
  add: page => openEditor(page, null),
  "edit-material": page => page.cur && openEditor(page, page.cur.material),
  "delete-material": page => page.cur && remove(page, [page.cur.material.id]),
  "remove-picked": page => remove(page, [...page.picks]),
  raw: page => toggleRaw(page),
  back: page => page.editing ? leaveEditor(page) : stepBack(page),
  more: page => load(page, undefined, true),
  "clear-filters": page => clearFilters(page),
  link: (page, element) => openMaterial(page, idOf(element), undefined, { from: placeNow(page) }),
  reference: (page, element) => openMaterial(page, idOf(element), Number(element.dataset.revision) || undefined, { from: placeNow(page) }),
  current: async (page, element) => {
    // The present version takes the place of the cited one: Back still leads to where the citation was.
    const trail = page.trail;
    await openMaterial(page, idOf(element));
    if (page.cur?.material.id === idOf(element)) page.trail = trail;
  },
  draft: (page, element) => openDraft(page, idOf(element)),
  "save-draft": page => saveDraft(page),
  "delete-draft": page => discardDraft(page),
  query: page => askQuestion(page),
  synthesize: (page, element) => openSynthesis(page, element.closest<HTMLElement>("[data-selection-bar]")!, false),
  "synthesize-current": page => openSynthesis(page, q(page, ".plugin-stage-detail-bar"), true),
  "model-settings": page => goForModel(page),
};

async function press(page: CogniaPage, element: HTMLElement): Promise<void> {
  const action = element.dataset.cogniaAction ?? "", handler = Object.hasOwn(HANDLERS, action) ? HANDLERS[action] : undefined;
  if (!handler) return;
  // A pressed menu item has been answered: its menu closes.
  const menu = element.closest(".plugin-stage-more-actions")?.parentElement as HTMLDetailsElement | null | undefined;
  if (menu) menu.open = false;
  notice(page, "");
  // A wait shows on the button that saves; a row, a link or a window has no waiting look.
  const waits = element.matches("[data-cognia-action=save-draft], [data-cognia-action=more]") && element instanceof HTMLButtonElement ? element : null;
  try { await page.work.press(waits, async () => { await handler(page, element); }); }
  // A write whose outcome is not known is checked by reading the library again.
  catch (error) { noticeFailure(page, error, { retry: () => void press(page, element), check_result: () => void reload(page) }); }
}

export function installActions(page: CogniaPage): void {
  const { root } = page, { signal } = page.host.scope, search = q<HTMLTextAreaElement>(page, "[data-cognia-search]");
  root.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-selection-clear]")) { page.picks.clear(); page.paintPicks(); return; }
    const element = target?.closest<HTMLElement>("[data-cognia-action]");
    if (!target?.closest("[data-cognia-synthesis]") && !element?.matches("[data-cognia-action^=synthesize]")) closeSynthesis(page);
    if (element) void press(page, element);
  });
  root.addEventListener("change", event => {
    if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-cognia-domain], [data-cognia-source]")) return;
    page.picks.clear();
    page.paintPicks();
    renderAskLine(page);
    void reload(page);
  });
  search.addEventListener("input", () => {
    page.modelReady = false;
    renderAskLine(page);
    renderDrafts(page);
    clearTimeout(page.timer);
    page.timer = window.setTimeout(() => void reload(page), SEARCH_DELAY_MS);
  });
  search.addEventListener("keydown", event => {
    if (composing(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // The line under the box says what this does now: it asks, or goes for the model that is missing.
      if (event.metaKey || event.ctrlKey) q(page, "[data-cognia-ask-slot]").querySelector<HTMLElement>("button")?.click();
      else q(page, "[data-cognia-rows]").querySelector<HTMLElement>("[role=option]")?.focus();
    } else if (event.key === "Escape" && search.value) {
      event.preventDefault();
      search.value = "";
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || page.dialog.open) return;
    if (closeSynthesis(page, true)) { event.preventDefault(); event.stopPropagation(); return; }
    // Escape goes back from reading. From a sheet with words not saved yet only Cancel does.
    if (root.dataset.expanded === "true" && !unsaved(page)) { event.preventDefault(); void press(page, q(page, "[data-cognia-action=back]")); }
  });
  // Pointing at a number, or at its source beside the text, shows the two belong together.
  const lit = (event: Event, on: boolean) => {
    const cite = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-cite]")?.dataset.cite : undefined;
    if (cite) root.querySelectorAll(`[data-cite="${CSS.escape(cite)}"]`).forEach(element => element.toggleAttribute("data-lit", on));
  };
  for (const [name, on] of [["pointerover", true], ["pointerout", false], ["focusin", true], ["focusout", false]] as const) root.addEventListener(name, event => lit(event, on), { signal });
}
