import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Failure, LingguangPage, Spark, SparkSummary } from "./types.js";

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

  // A selection and a record request for the same spark share the answer, including the editor read.
  let opening: { id: string; place: string; shown: Promise<boolean> } | undefined;
  page.openWanted = signal => {
    const id = s.wantedId, place = page.host.placeKey;
    if (!id || signal?.aborted) return Promise.resolve(false);
    if (opening?.id === id && opening.place === place) return opening.shown;
    const current = (): boolean => page.life.alive && !signal?.aborted && opening?.shown === shown && s.wantedId === id && page.host.placeKey === place;
    const unreadable = () => el.workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    const missing = () => {
      unreadable();
      if (s.wantedByLink !== "quiet") page.showNote(uiText.text("lingguang.error.gone"), true);
      return false;
    };
    const listed = () => s.records.some(item => item.id === id);
    const shown = Promise.resolve().then(async () => {
      if (!current()) return false;
      if (!listed()) {
        await (s.loadingFor ?? page.loadList().catch(error => {
          if (current() && s.wantedByLink !== "quiet") page.listFailed(error);
          throw error;
        }));
        if (!current()) return false;
        if (!listed()) return missing();
      }
      if (s.selected?.id === id) { page.resumeEditor(id); return true; }
      if (s.selected) {
        try { await page.save(); }
        catch (error) {
          // A failed draft save says nothing about access to the requested spark.
          if (current()) page.showNote(messageOf(error), true);
          return false;
        }
      }
      if (!current()) return false;
      // Check the place and the selection again before filling the editor, even for a late reply.
      const { spark } = await request<{ spark: Spark }>("GET", api + "/" + encodeURIComponent(id), undefined, signal || undefined);
      if (!current()) return false;
      if (spark.id !== id || spark.status !== "inbox") return missing();
      s.picks = new Set([id]);
      page.fillEditor(spark);
      page.renderList();
      return true;
    }).catch((error: Failure) => {
      if (!current() || error.name === "AbortError") return false;
      if (error.status === 403 || error.status === 404) unreadable();
      if (s.wantedByLink !== "quiet") page.showNote(messageOf(error), true);
      return false;
    }).finally(() => {
      if (opening?.shown !== shown) return;
      opening = undefined;
      s.wantedId = null;
      s.wantedByLink = false;
    });
    opening = { id, place, shown };
    return shown;
  };

  const moreButton = el.list.querySelector<HTMLButtonElement>("[data-lingguang-more]");
  moreButton?.addEventListener("click", () => {
    moreButton.disabled = true;
    void page.loadList(undefined, true).catch(error => page.showNote(messageOf(error), true)).finally(() => { moreButton.disabled = false; });
  }, { signal: page.life.signal });

  const readList = async (signal?: AbortSignal, more = false): Promise<void> => {
    const seq = ++s.listSeq;
    const records = more ? [...s.records] : [];
    // Keep existing picks and a requested deep link reachable even if new sparks pushed them onto a later page.
    const held = new Set(s.picks);
    if (s.selected) held.add(s.selected.id);
    for (const item of records) held.delete(item.id);
    let cursor = more ? s.nextCursor : null;
    do {
      const query = new URLSearchParams();
      if (cursor !== null) query.set("cursor", cursor);
      else if (s.records.length > 50) query.set("page_size", String(s.records.length));
      const payload: Page<SparkSummary> = await request("GET", api + (query.size ? "?" + query : ""), undefined, signal);
      page.life.assertCurrent(signal);
      if (seq !== s.listSeq) return;
      for (const item of payload.items) { records.push(item); held.delete(item.id); }
      cursor = payload.next_cursor;
      // The first selection can arrive while the initial page is in flight.
    } while (cursor !== null && (held.size || s.wantedId && !records.some(item => item.id === s.wantedId)));
    s.nextCursor = cursor;
    if (moreButton) moreButton.hidden = cursor === null;
    s.records = records;
    s.picks = new Set([...s.picks].filter((id) => s.records.some((item) => item.id === id)));
    if (s.selected && el.saveStatus.dataset.mwState === "saved" && !s.records.some((item) => item.id === s.selected?.id)) page.closeWorkspace();
    page.renderList();
    if (s.selected) {
      const open = s.selected, next = s.records.find((item) => item.id === open.id);
      if (next) page.markSelected(next.id);
    }
  };
  // A refresh can overtake the startup list. Its result settles the pending link without waiting for the older read.
  let follow: ((next: Promise<void>) => void) | undefined;
  page.loadList = (signal, more) => {
    const previous = follow;
    const loading = new Promise<void>((resolve, reject) => {
      follow = resolve;
      void readList(signal, more).then(resolve, reject);
    }).finally(() => {
      if (s.loadingFor !== loading) return;
      s.loadingFor = null;
      follow = undefined;
    });
    s.loadingFor = loading;
    previous?.(loading);
    return loading;
  };
}
