import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import { composing, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, mountPluginStage, renderButton, renderMenuItem, renderPageHead, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { askAgain, askQuestion, closeSynthesis, goForModel, installAsks, openSynthesis } from "./asks.js";
import { chooseFolder, commitImport, importAgain, importAs, installDrop, openImport, seeSource, showOnly, stopImport } from "./importing.js";
import { bindRows, clearFilters, setFilters, load, reload, renderAskLine, renderDrafts } from "./list.js";
import { cancelButton, cogniaPage, dialogFailure, domainName, draw, filterValue, localPath, notice, noticeFailure, ownSource, q, type CogniaClientHost, type CogniaPage, type Source } from "./page.js";
import { installReader, peek, turn } from "./navigation.js";
import { fold, installEditor, leaveEditor, openDraft, openEditor, openMaterial, placeNow, stepBack, toggleRaw, unsaved } from "./reading.js";
import { paintRechecks, settleRecheck, toggleChange } from "./recheck.js";

const uiText = globalThis.t;
const SEARCH_DELAY_MS = 220;
type Handler = (page: CogniaPage, element: HTMLElement) => unknown;
const idOf = (element: HTMLElement): string => element.dataset.id ?? "";

/** The search box grows with a long question, so it is a textarea; like any search field, what is in it is not unsaved work (`data-draft-kept`). */
function mountCogniaWorkbench(root: HTMLElement): void {
  const stageButton = (label: string, action: string, glyph: Parameters<typeof icon>[0], cls = "", extra = "") =>
    `<button type="button" class="mw-btn mw-btn--ghost${cls}" data-cognia-action="${action}"${extra ? " " + extra : ""}>${icon(glyph)}<span>${label}</span></button>`;
  mountPluginStage(root, { label: "Cognia", dataset: "cognia", body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree cognia-list" data-cognia="directory">
      ${renderPageHead({ title: uiText.text("cognia.directory.name"), actions: renderButton({ label: uiText.text("cognia.action.add"), icon: "plus", variant: "secondary", attrs: { "data-cognia-action": "add" } }),
        more: { id: "cognia-page-more", help: true, items: renderMenuItem({ label: uiText.text("cognia.action.import"), iconName: "upload", attrs: { "data-cognia-action": "import" } }) } })}
      <div class="cognia-find" data-cognia-find hidden>
        <div class="cognia-query"><label class="cognia-search">${icon("search")}<textarea class="mw-input" rows="1" data-fit data-draft-kept data-cognia-search spellcheck="false" aria-label="${uiText("cognia.search.label")}" placeholder="${uiText("cognia.search.placeholder")}"></textarea></label><div data-cognia-ask-slot></div></div>
        <div class="cognia-filters"><select class="mw-select" data-cognia-domain aria-label="${uiText("cognia.field.domain")}"><option value="">${uiText("cognia.filter.all-domains")}</option></select><select class="mw-select" data-cognia-source aria-label="${uiText("cognia.field.source")}"><option value="">${uiText("cognia.filter.all-sources")}</option></select><span data-cognia-count></span>${
          renderButton({ label: uiText.text("cognia.manage.title"), icon: "settings", iconOnly: true, variant: "ghost", attrs: { "data-cognia-action": "manage", title: uiText.text("cognia.manage.title") } })}</div>
        <p class="cognia-low" data-cognia-scope hidden></p>
      </div>
      <div data-cognia-rechecks hidden></div>
      <div data-cognia-drafts></div>
      <div class="cognia-rows" data-cognia-rows role="listbox" aria-multiselectable="true" aria-label="${uiText("cognia.list.label")}" hidden></div>
      <button type="button" class="mw-btn mw-btn--ghost cognia-more" data-cognia-action="more" hidden>${uiText("cognia.list.more")}</button>
      <div data-cognia-empty><p class="mw-loading cognia-loading">${uiText("cognia.list.loading")}</p></div>
      ${renderSelectionBar({ count: "", label: uiText.text("cognia.selection.label"), clearLabel: uiText.text("cognia.selection.clear"), hidden: true,
        actions: renderButton({ label: uiText.text("cognia.action.synthesize"), icon: "sparkles", variant: "ghost", size: "sm", attrs: { "data-cognia-action": "synthesize" } })
          + renderButton({ label: uiText.text("cognia.action.remove-picked"), icon: "trash", variant: "ghost", size: "sm", attrs: { "data-cognia-action": "remove-picked" } }) })}
    </div>
    <section class="plugin-stage-workspace cognia-workspace" data-cognia-workspace hidden>
      <div class="cognia-pane">
      <header class="plugin-stage-detail-bar">
        <button type="button" class="plugin-stage-back" data-cognia-action="back" aria-label="${uiText("cognia.reading.back")}">${icon("chevron-right")}<span></span></button>
        <div class="cognia-steps" hidden>
          ${renderButton({ label: uiText.text("cognia.reading.previous"), icon: "chevron-up", iconOnly: true, variant: "ghost", attrs: { "data-cognia-action": "previous" } })}
          <details class="plugin-stage-more"><summary class="mw-btn mw-btn--ghost" aria-label="${uiText("cognia.list.label")}"></summary><div class="plugin-stage-more-actions"></div></details>
          ${renderButton({ label: uiText.text("cognia.reading.next"), icon: "chevron-down", iconOnly: true, variant: "ghost", attrs: { "data-cognia-action": "next" } })}
        </div>
        <span data-placement-slot data-placement-saved="off"></span>
        <button type="button" class="mw-btn mw-btn--ghost cognia-sources" data-cognia-action="sources" aria-controls="cognia-proof" aria-expanded="false" hidden>${icon("book")}<span>${uiText("cognia.reading.references")}</span><small></small></button>
        <div class="cognia-bar-set" data-cognia-bar="material" hidden>
          ${stageButton(uiText("cognia.action.synthesize"), "synthesize-current", "sparkles", " cognia-organize")}
          <button type="button" class="mw-btn mw-btn--secondary" data-cognia-action="edit-material">${icon("edit")}<span>${uiText("cognia.action.edit")}</span></button>
          <details class="plugin-stage-more" data-cognia-more>
            <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("cognia.action.more")}" title="${uiText("cognia.action.more")}">${icon("more")}</summary>
            <div class="plugin-stage-more-actions">${stageButton(uiText("cognia.action.synthesize"), "synthesize-current", "sparkles", " cognia-condensed")}<a class="mw-btn mw-btn--ghost" data-cognia-download>${icon("download")}<span>${uiText("cognia.reading.download")}</span></a>${
              stageButton(uiText("cognia.reading.view-raw"), "raw", "code", "", 'aria-pressed="false"')}${stageButton(uiText("cognia.action.remove"), "delete-material", "trash", "", "data-stage-danger")}</div>
          </details>
        </div>
        <div class="cognia-bar-set" data-cognia-bar="draft" hidden>
          <button type="button" class="mw-btn mw-btn--primary" data-cognia-action="save-draft">${uiText("cognia.draft.save")}</button>
          <details class="plugin-stage-more"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("cognia.action.more")}">${icon("more")}</summary>
            <div class="plugin-stage-more-actions">${stageButton(uiText("cognia.draft.remove"), "delete-draft", "trash", "", "data-stage-danger")}</div>
          </details>
        </div>
        <div class="cognia-bar-set" data-cognia-bar="editor" hidden>
          <button type="submit" class="mw-btn mw-btn--primary" form="cognia-editor" data-cognia-save disabled></button>
          <details class="plugin-stage-more"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("cognia.action.more")}">${icon("more")}</summary>
            <div class="plugin-stage-more-actions">${stageButton(uiText("cognia.edit.discard-action"), "discard", "x", "", "data-stage-danger")}</div>
          </details>
        </div>
      </header>
      <div class="cognia-reading" data-cognia-reading></div>
      <form class="cognia-reading cognia-editor" id="cognia-editor" data-cognia-editor hidden></form>
      </div><aside id="cognia-proof" aria-label="${uiText("cognia.reading.references")}" hidden></aside>
    </section>
    <p class="cognia-notice" role="status" data-cognia-notice hidden></p>
    <form class="mw-popover cognia-synthesis" data-cognia-synthesis role="dialog" aria-label="${uiText("cognia.action.synthesize")}" hidden></form>
    <input class="cognia-folder" type="file" webkitdirectory multiple data-cognia-folder tabindex="-1" aria-hidden="true" hidden>
    <dialog class="mw-dialog mw-dialog--form cognia-dialog" data-cognia-dialog tabindex="-1" aria-labelledby="cognia-dialog-title"></dialog>
  ` });
}

/** The domains and imported sources of the library, each renamed where it stands. */
function openManage(page: CogniaPage, focus?: string): void {
  const row = (kind: "domains" | "sources", id: string, name: string, note: string, deleteLabel: string) =>
    `<div class="cognia-manage-row"><input class="mw-input" value="${esc(name)}" data-cognia-rename="${kind}" data-id="${esc(id)}" data-name="${esc(name)}" aria-label="${
      uiText(kind === "domains" ? "cognia.domain.name" : "cognia.source.name")}">${note ? `<small title="${esc(note)}">${esc(note)}</small>` : ""}${
      renderButton({ label: deleteLabel, icon: "trash", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-cognia-action": kind === "domains" ? "delete-domain" : "delete-source", "data-id": id, title: deleteLabel } })}</div>`;
  const imported = page.state.sources.filter(source => !ownSource(source.id));
  const place = (source: Source) => localPath(source) || uiText.text("cognia.manage.dropped");
  draw(page, {
    title: uiText.text("cognia.manage.title"),
    body: `<section class="cognia-manage"><h3>${uiText("cognia.manage.domains")}</h3>${page.state.domains.map(domain => row("domains", domain.id, domain.name, "", uiText.text("cognia.manage.delete-domain", { name: domain.name }))).join("")}`
      + `<div class="cognia-manage-row" data-new>${icon("plus")}<input class="mw-input" data-cognia-new-domain aria-label="${uiText("cognia.manage.add-domain")}" placeholder="${uiText("cognia.manage.add-domain")}"></div></section>`
      + `<section class="cognia-manage"><h3>${uiText("cognia.manage.sources")}</h3>${imported.map(source => row("sources", source.id, source.name, place(source), uiText.text("cognia.manage.delete-source", { name: source.name }))).join("") || `<p class="cognia-low">${uiText("cognia.manage.no-sources")}</p>`}</section>`,
    foot: cancelButton(uiText.text("cognia.dialog.close")),
  });
  if (focus) page.dialog.querySelector<HTMLElement>(focus)?.focus();
}

/** Runs one change of the open dialog: the list follows it, and a failure leaves what was typed where it is. */
async function changeManage(page: CogniaPage, run: () => Promise<unknown>, then: () => void): Promise<void> {
  try { await page.work.inTurn(run); await load(page); }
  catch (error) { if (page.dialog.open) dialogFailure(page, error); return; }
  if (page.dialog.open && page.dialog.querySelector(".cognia-manage")) then();
}

async function deleteDomain(page: CogniaPage, id: string): Promise<void> {
  if (!await page.host.confirm({ title: uiText.text("cognia.confirm.delete-domain", { name: domainName(page, id) }), body: uiText.text("cognia.confirm.delete-domain-note"), confirmLabel: uiText.text("cognia.confirm.delete-domain-action"), tone: "danger" })) return;
  await changeManage(page, async () => {
    await page.api(`/domains/${encodeURIComponent(id)}/delete`, {});
    if (filterValue(page, "domain") === id) q<HTMLSelectElement>(page, "[data-cognia-domain]").value = "";
  }, () => openManage(page, "[data-cognia-new-domain]"));
}

async function deleteSource(page: CogniaPage, id: string): Promise<void> {
  const source = page.state.sources.find(item => item.id === id);
  if (!source || !await page.host.confirm({ title: uiText.text("cognia.confirm.delete-source", { name: source.name }), body: uiText.text("cognia.confirm.delete-source-note"), confirmLabel: uiText.text("cognia.confirm.delete-source-action"), tone: "danger" })) return;
  await changeManage(page, async () => {
    await page.api(`/sources/${encodeURIComponent(id)}/delete`, {});
    if (filterValue(page, "source") === id) q<HTMLSelectElement>(page, "[data-cognia-source]").value = "";
    if (page.cur?.material.source_id === id) fold(page);
  }, () => openManage(page, "[data-cognia-new-domain]"));
}

function installManage(page: CogniaPage): void {
  page.dialog.addEventListener("keydown", event => {
    const field = event.target;
    if (event.key !== "Enter" || composing(event) || !(field instanceof HTMLInputElement)) return;
    if (field.matches("[data-cognia-rename]")) { event.preventDefault(); field.blur(); }
    if (!field.matches("[data-cognia-new-domain]")) return;
    event.preventDefault();
    const name = field.value.trim();
    // One press adds one domain: the field takes the next name once this one is in.
    if (!name || field.readOnly) return;
    field.readOnly = true;
    void changeManage(page, () => page.api("/domains", { name }), () => openManage(page, "[data-cognia-new-domain]")).finally(() => { field.readOnly = false; });
  });
  page.dialog.addEventListener("change", event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.matches("[data-cognia-rename]")) return;
    const name = field.value.trim();
    // A name taken away is not a name: the old one is back.
    if (!name || name === field.dataset.name) { field.value = field.dataset.name ?? ""; return; }
    void changeManage(page, () => page.api(`/${field.dataset.cogniaRename}/${encodeURIComponent(field.dataset.id ?? "")}/update`, { name }), () => { field.dataset.name = name; });
  });
}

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
  const { material } = await page.api<{ material: { id: string; title: string } }>(`/drafts/${encodeURIComponent(draft.id)}/save`, {});
  const domain = domainName(page, draft.domain_id);
  page.host.showToast(draft.replaces ? uiText.text("cognia.draft.updated", { title: material.title }) : domain ? uiText.text("cognia.draft.saved-to", { name: domain }) : uiText.text("cognia.draft.saved-unfiled"), { tone: "success" });
  if (page.draft?.id === draft.id) await openMaterial(page, material.id);
  await reload(page);
}

/** The conclusion stands: it leaves the list, and the same words bring it back. */
async function settle(page: CogniaPage, element: HTMLElement): Promise<void> {
  const row = element.closest<HTMLElement>("[data-cognia-recheck]"), item = page.state.rechecks.find(one => one.id === idOf(element));
  if (!row || !item) return;
  const say = settleRecheck(page, row);
  await say(true);
  page.host.showToast(uiText.text("cognia.recheck.settled", { title: item.title }), { undo: () => void say(false).then(() => reload(page), (error: unknown) => noticeFailure(page, error)) });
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
  back: page => page.editing ? leaveEditor(page, false) : stepBack(page),
  discard: page => leaveEditor(page, true),
  previous: page => turn(page, -1, openMaterial),
  next: page => turn(page, 1, openMaterial),
  jump: (page, element) => openMaterial(page, idOf(element)),
  sources: (page, element) => peek(page, element),
  cite: (page, element) => peek(page, element),
  more: page => load(page, undefined, true),
  "clear-filters": page => clearFilters(page),
  link: (page, element) => openMaterial(page, idOf(element), undefined, { from: placeNow(page) }),
  reference: (page, element) => element.classList.contains("cognia-cite") ? peek(page, element) : openMaterial(page, idOf(element), Number(element.dataset.revision) || undefined, { from: placeNow(page) }),
  current: (page, element) => openMaterial(page, idOf(element), undefined, { trail: page.trail }),
  draft: (page, element) => openDraft(page, idOf(element)),
  "save-draft": page => saveDraft(page),
  "delete-draft": page => discardDraft(page),
  "see-change": (page, element) => toggleChange(page, element),
  recheck: (page, element) => askAgain(page, idOf(element)),
  "settle-recheck": (page, element) => settle(page, element),
  "all-rechecks": page => { page.allRechecks = true; paintRechecks(page); },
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
  const waits = element.matches("[data-cognia-action=save-draft], [data-cognia-action=more], [data-cognia-action=see-change], [data-cognia-action=settle-recheck]") && element instanceof HTMLButtonElement ? element : null;
  try { await page.work.press(waits, async () => { await handler(page, element); }); }
  // A write whose outcome is not known is checked by reading the library again.
  catch (error) { noticeFailure(page, error, { retry: () => void press(page, element), check_result: () => void reload(page) }); }
}

function installActions(page: CogniaPage): void {
  const { root } = page, { signal } = page.host.scope, search = q<HTMLTextAreaElement>(page, "[data-cognia-search]");
  root.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null;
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
    const menu = root.querySelector<HTMLDetailsElement>(".cognia-pane details[open]");
    if (menu) { menu.open = false; menu.querySelector("summary")?.focus({ preventScroll: true }); event.preventDefault(); return; }
    if (!q(page, "#cognia-proof").hidden) { peek(page); event.preventDefault(); event.stopPropagation(); return; }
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

/**
 * Cognia's page in the workbench: the library list, whose search box also asks the model; the sheet a material or a draft is read
 * and written on; and the dialogs that bring in a folder and keep the domains and sources. The Host answers every request through
 * the plugin's library routes; the page keeps only what it shows.
 */
export function cogniaClient(host: CogniaClientHost): void {
  const { root } = host;
  mountCogniaWorkbench(root);
  const page = cogniaPage(host, root);
  const open = (id: string) => {
    notice(page, "");
    void openMaterial(page, id).catch((error: unknown) => noticeFailure(page, error, { retry: () => open(id) }));
  };
  bindRows(page, open);
  installActions(page);
  installEditor(page);
  installReader(page);
  installManage(page);
  installDrop(page);

  // The workbench directory also lists materials outside this page's filters and loaded rows.
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; intent?: string; quiet?: boolean; directory?: DirectoryPageQuery }>).detail;
    const id = detail?.itemId;
    if (id === null) {
      // Returning from settings restores the pane, which may have its own reader open.
      if (detail.intent !== "restore" && !page.dialog.open) fold(page);
      if (detail.directory && !page.dialog.open) {
        const { search, filters } = detail.directory;
        const choice = (key: string) => filters?.find(field => field.id === key)?.value ?? "";
        setFilters(page, search ?? "", choice("domain"), choice("source"));
        void reload(page);
      }
      return;
    }
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    // The material being written on is already the one open.
    if (page.dialog.open || page.editing?.id === id) return;
    if (!page.opening && !page.editing && page.cur?.material.id === id && page.fixedRevision === undefined && root.dataset.expanded === "true") return;
    void openMaterial(page, id, undefined, { quiet: detail.quiet }).catch((error: unknown) => {
      const status = statusOf(error);
      if (status === 403 || status === 404) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      }
      if (!detail.quiet || status !== 404) noticeFailure(page, error);
    });
  }, { signal: host.scope.signal });

  if (host.onRefresh) host.scope.own(host.onRefresh(async ({ signal }) => {
    const open = page.cur;
    // The list is read to its end even when the next refresh is already asked for: this read took the place of the one typing started.
    await load(page);
    // What is being written is left as it is. A fixed version stays that version, and says so once the library has a newer one.
    if (!open || signal.aborted || page.cur !== open || page.opening || page.editing) return;
    try { await openMaterial(page, open.material.id, page.fixedRevision, { refresh: signal }); }
    catch (error) {
      if (page.cur === open && !page.opening && !signal.aborted && !page.editing && statusOf(error) === 404) fold(page);
      else throw error;
    }
  }));
  const modelReady = () => void reload(page);
  document.addEventListener("molis-work:model-ready", modelReady);
  host.scope.own(() => {
    document.removeEventListener("molis-work:model-ready", modelReady);
    clearTimeout(page.timer);
    page.editing?.kept.stop();
  });
  page.dialog.addEventListener("close", () => stopImport(page));
  void reload(page);
  installAsks(page);
}
