import { INBOX_VIEWS, inboxEmptyState, inboxViewCounts, type InboxView, type InboxViewCounts } from "./workbench.js";
import { inView, isActive, keyOf, type InboxPage } from "./page.js";

const uiText = globalThis.t;

/** The words a row is found by: what it shows (its title, why it is here and where it is from), not its hidden fields. */
const searchable = (row: HTMLElement) => [row.dataset.frameAssetTitle, row.dataset.frameReadingReason, row.dataset.frameReadingRelation].join("\n").toLocaleLowerCase();

/**
 * The views over the list and the search (product-experience-polish §3.2, UXP-21): every view button carries how many of what
 * is searched for it holds, so the counts and the rows are one scope; a view or search with nothing in it says so and offers the way
 * out (clearing the search, or the view that has some). The list itself is drawn once; a view or search only shows and hides rows.
 */
export function installViews(page: InboxPage): void {
  const { root, state } = page;

  const paintEmpty = (counts: InboxViewCounts) => {
    const empty = page.q("[data-inbox-empty]"), title = page.q("[data-inbox-empty-title]"), text = page.q("[data-inbox-empty-text]");
    const clear = page.q("[data-inbox-search-clear]"), go = page.q("[data-inbox-empty-go]");
    if (!empty || !title || !text || !clear || !go) return;
    const said = inboxEmptyState(state.view, state.query, counts);
    empty.hidden = !said;
    if (!said) return;
    title.textContent = said.title;
    text.textContent = said.text;
    text.hidden = !said.text;
    clear.hidden = !state.query;
    go.hidden = !said.go;
    go.textContent = said.go?.words ?? "";
    if (said.go) go.dataset.inboxGoView = said.go.view; else delete go.dataset.inboxGoView;
  };

  /** The reading page's 「1 / 6」: where the open entry is among the rows shown. An entry the list does not show has no place in it. */
  const paintPager = () => {
    const pager = page.q("[data-inbox-pager]"), position = page.q("[data-inbox-position]");
    if (!pager || !position) return;
    const shown = page.shownRows().map(keyOf);
    const at = state.selected ? shown.indexOf(state.selected) : -1;
    pager.hidden = at < 0;
    if (at < 0) return;
    position.textContent = `${at + 1} / ${shown.length}`;
    position.setAttribute("aria-label", uiText.text("inbox.pager.position", { index: at + 1, total: shown.length }));
    const [back, next] = page.all<HTMLButtonElement>("[data-inbox-step]", pager);
    if (back) back.disabled = at === 0;
    if (next) next.disabled = at === shown.length - 1;
  };

  page.applyView = () => {
    const query = state.query.toLocaleLowerCase();
    const found: string[] = [];
    for (const row of page.rows()) {
      const status = row.dataset.inboxStatus;
      const hit = !query || searchable(row).includes(query);
      if (hit) found.push(status ?? "");
      row.hidden = !(hit && inView(status, state.view));
    }
    const counts = inboxViewCounts(found);
    root.dataset.inboxShowing = state.view;
    for (const button of page.all("[data-inbox-view]")) {
      const view = button.dataset.inboxView as InboxView;
      const current = view === state.view;
      button.classList.toggle("is-current", current);
      button.setAttribute("aria-pressed", String(current));
      const count = page.q("[data-inbox-view-count]", button);
      if (count) count.textContent = String(counts[view]);
    }
    paintEmpty(counts);
    paintPager();
    // Asking the rule again needs a rule that can run and something still waiting; while it runs, the button is busy.
    const evaluate = page.q<HTMLButtonElement>(".inbox-more [data-inbox-evaluate]");
    if (evaluate && !evaluate.hasAttribute("aria-busy")) evaluate.disabled = evaluate.dataset.ruleAvailable !== "true" || !page.rows().some(row => isActive(row.dataset.inboxStatus));
  };

  page.setView = (view) => {
    if (!INBOX_VIEWS.includes(view)) return;
    state.view = view;
    page.applyView();
    page.paintPicks();
  };

  const search = page.q<HTMLInputElement>("[data-inbox-search]");
  search?.addEventListener("input", () => {
    state.query = search.value.trim();
    page.applyView();
    page.paintPicks();
  }, { signal: page.host.scope.signal });
  page.q("[data-inbox-search-clear]")?.addEventListener("click", () => {
    if (!search) return;
    search.value = "";
    state.query = "";
    page.applyView();
    page.paintPicks();
    search.focus();
  }, { signal: page.host.scope.signal });
}
