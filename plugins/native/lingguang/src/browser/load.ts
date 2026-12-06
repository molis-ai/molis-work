import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { LingguangPage, Spark, SparkSummary } from "./types.js";

const uiText = globalThis.t;

/** Loading the list: the read, the failure card with its retry, and the spark a link asked for. */
export function installLoad(page: LingguangPage): void {
  const { el, s, request, api } = page;
  // A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
  page.listFailed = (error) => {
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = '<span class="mw-empty__mark"><svg aria-hidden="true"><use href="#icon-circle-alert"></use></svg></span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
    const heading = box.querySelector("strong"), text = box.querySelector("p"), retry = box.querySelector("button");
    if (!heading || !text || !retry) return;
    heading.textContent = uiText.text("lingguang.list.failed-title");
    text.textContent = messageOf(error) || uiText.text("lingguang.list.failed-hint");
    retry.textContent = uiText.text("lingguang.list.retry");
    retry.addEventListener("click", () => {
      retry.disabled = true;
      void page.loadList().then(() => box.remove(), (next: unknown) => { retry.disabled = false; text.textContent = messageOf(next) || uiText.text("lingguang.list.failed-hint"); });
    });
    el.rowsEl.replaceChildren(box);
  };

  page.openWanted = async () => {
    const id = s.wantedId, byLink = s.wantedByLink;
    if (!id || s.loadingFor === id) return;
    if (s.selected?.id === id) { s.wantedId = null; page.resumeEditor(id); return; }
    s.loadingFor = id;
    try {
      if (s.selected) await page.save();
      if (s.wantedId !== id) return;
      let spark: Spark | undefined;
      try { spark = (await request<{ spark: Spark }>("GET", `${api}/${encodeURIComponent(id)}`)).spark; }
      catch (error) { if (![403, 404].includes((error as { status?: number }).status ?? 0)) throw error; }
      if (s.wantedId !== id || !page.life.alive) return;
      if (spark?.status === "inbox") {
        s.picks = new Set([id]);
        page.fillEditor(spark);
        page.markSelected(id);
      } else if (byLink) {
        el.workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
        if (byLink !== "quiet") page.showNote(uiText.text("lingguang.error.gone"), true);
      }
    } finally {
      if (s.wantedId === id) { s.wantedId = null; s.wantedByLink = false; }
      if (s.loadingFor === id) s.loadingFor = null;
    }
  };

  page.loadList = async (mode, signal) => {
    const seq = ++s.listSeq;
    const current = () => !signal?.aborted && page.life.alive && seq === s.listSeq;
    if (!current()) return;
    const append = mode === "more" || mode === "all";
    let cursor = append ? s.nextCursor : null;
    if (append && cursor === null) return;
    const items: SparkSummary[] = append ? [...s.records] : [];
    do {
      const query = new URLSearchParams();
      if (cursor !== null) query.set("cursor", cursor);
      else if (s.records.length > 30) query.set("page_size", String(s.records.length));
      const result = await request<Page<SparkSummary>>("GET", query.size ? api + "?" + query : api, undefined, signal);
      if (!current()) return;
      for (const spark of result.items) items.push(spark);
      cursor = result.next_cursor;
    } while (mode === "all" && cursor !== null);
    s.records = items;
    s.nextCursor = cursor;
    if (cursor === null) {
      const present = new Set(items.map(row => row.id));
      s.picks = new Set([...s.picks].filter(id => present.has(id)));
      if (s.selected && !present.has(s.selected.id) && el.saveStatus.dataset.mwState === "saved") page.closeWorkspace();
    }
    page.renderList(signal);
    if (s.selected) page.markSelected(s.selected.id);
  };
}
